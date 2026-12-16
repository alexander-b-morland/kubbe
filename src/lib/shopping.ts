import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt } from "drizzle-orm";
import { db } from "@/db";
import { dinner, dinnerReply, dish, dishIngredient, membership, removedShoppingItem, shoppingItem } from "@/db/schema";
import { resyncIngredient, resyncIngredientIn } from "@/lib/dinner/service";
import { insertExpense, membersAmong } from "@/lib/expenses";
import { en, type Translate } from "@/lib/i18n";
import { shoppingDescription, splitEvenly } from "@/lib/money";
import { tell, untell } from "@/lib/notices";
import { BAG_DAYS, UNDO_MINUTES } from "@/lib/shopping-rules";

// The shopping list, and turning what was bought into an expense. Expenses themselves
// live in src/lib/expenses.ts. Callers have already established who is
// asking and which household they are in (see requireExtra).

export const MAX_ITEMS = 200;
export const ITEM_LENGTH = 80;

// An item, with the dinner it is for when it is an ingredient.
const itemFields = {
  id: shoppingItem.id,
  name: shoppingItem.name,
  addedBy: shoppingItem.addedBy,
  claimedBy: shoppingItem.claimedBy,
  boughtAt: shoppingItem.boughtAt,
  boughtBy: shoppingItem.boughtBy,
  ingredientId: shoppingItem.ingredientId,
  createdAt: shoppingItem.createdAt,
  dinnerId: dish.dinnerId,
  dinnerDay: dinner.day,
  dishTitle: dish.title,
};

const items = () =>
  db
    .select(itemFields)
    .from(shoppingItem)
    .leftJoin(dishIngredient, eq(dishIngredient.id, shoppingItem.ingredientId))
    .leftJoin(dish, eq(dish.id, dishIngredient.dishId))
    .leftJoin(dinner, eq(dinner.id, dish.dinnerId));

/** What still needs buying, oldest first, so the list keeps its order as people add to it. */
export async function listToBuy(householdId: string) {
  return items()
    .where(and(eq(shoppingItem.householdId, householdId), isNull(shoppingItem.boughtAt)))
    // A dinner's ingredients arrive together, so the name settles their order.
    .orderBy(asc(shoppingItem.createdAt), asc(shoppingItem.name));
}

/** Who said they are in for a dinner: the people a dinner's shopping is split between. */
export async function goingTo(dinnerId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: dinnerReply.userId })
    .from(dinnerReply)
    .where(and(eq(dinnerReply.dinnerId, dinnerId), eq(dinnerReply.going, true)));
  return rows.map((row) => row.userId);
}

/** What has been bought but not paid up for yet, from the last two weeks. */
export async function listBought(householdId: string, now: Date) {
  const since = new Date(now.getTime() - BAG_DAYS * 86_400_000);
  return items()
    .where(
      and(
        eq(shoppingItem.householdId, householdId),
        isNotNull(shoppingItem.boughtAt),
        isNull(shoppingItem.expenseId),
        gte(shoppingItem.boughtAt, since),
      ),
    )
    .orderBy(desc(shoppingItem.boughtAt));
}

export async function addItem(householdId: string, userId: string, name: string): Promise<"ok" | "full" | "already"> {
  const open = await db
    .select({ name: shoppingItem.name })
    .from(shoppingItem)
    .where(and(eq(shoppingItem.householdId, householdId), isNull(shoppingItem.boughtAt)));
  if (open.length >= MAX_ITEMS) return "full";
  if (open.some((item) => item.name.trim().toLowerCase() === name.toLowerCase())) return "already";
  await db.insert(shoppingItem).values({ householdId, name, addedBy: userId });
  return "ok";
}

const inHousehold = (householdId: string, itemId: string) =>
  and(eq(shoppingItem.id, itemId), eq(shoppingItem.householdId, householdId));

/** Why a press on the list changed nothing, when it did not. */
async function whyNot(householdId: string, itemId: string) {
  const [found] = await db
    .select({ claimedBy: shoppingItem.claimedBy, boughtAt: shoppingItem.boughtAt, boughtBy: shoppingItem.boughtBy, expenseId: shoppingItem.expenseId })
    .from(shoppingItem)
    .where(inHousehold(householdId, itemId));
  return found ?? null;
}

export type ClaimResult = "ok" | "gone" | "bought" | "taken" | "theirs";

/**
 * Say "I'll buy it", or take that back. Nobody takes over or drops someone else's claim.
 * When nothing changed, the answer says why: it is gone, already ticked off, someone
 * else has it ("taken"), or the claim to drop is not the caller's ("theirs").
 */
export async function setClaim(householdId: string, userId: string, itemId: string, claim: boolean): Promise<ClaimResult> {
  const [changed] = await db
    .update(shoppingItem)
    .set({ claimedBy: claim ? userId : null })
    .where(
      and(
        inHousehold(householdId, itemId),
        isNull(shoppingItem.boughtAt),
        claim ? isNull(shoppingItem.claimedBy) : eq(shoppingItem.claimedBy, userId),
      ),
    )
    .returning({ ingredientId: shoppingItem.ingredientId });
  // The dinner remembers the promise too, so it survives the vote being opened again.
  if (changed?.ingredientId) {
    await db.update(dishIngredient).set({ claimedBy: claim ? userId : null }).where(eq(dishIngredient.id, changed.ingredientId));
  }
  if (changed) return "ok";
  const now = await whyNot(householdId, itemId);
  if (!now) return "gone";
  if (now.boughtAt) return "bought";
  // Pressing twice is not a mistake: it already is the way the person asked for.
  if (claim) return now.claimedBy === userId ? "ok" : "taken";
  return now.claimedBy === null ? "ok" : "theirs";
}

/**
 * "I'll buy everything left" for a dinner's dish: every thing on the list for it that is
 * not bought and that nobody has said they will buy. What someone else took stays theirs.
 */
export async function claimAllForDish(householdId: string, userId: string, dishId: string): Promise<number> {
  const open = await db
    .select({ id: shoppingItem.id })
    .from(shoppingItem)
    .innerJoin(dishIngredient, eq(shoppingItem.ingredientId, dishIngredient.id))
    .where(and(eq(shoppingItem.householdId, householdId), eq(dishIngredient.dishId, dishId), isNull(shoppingItem.boughtAt), isNull(shoppingItem.claimedBy)));
  if (open.length === 0) return 0;
  // Claimed only if still free at this moment, and the dinner remembers exactly those.
  const taken = await db
    .update(shoppingItem)
    .set({ claimedBy: userId })
    .where(and(inArray(shoppingItem.id, open.map((item) => item.id)), isNull(shoppingItem.claimedBy), isNull(shoppingItem.boughtAt)))
    .returning({ ingredientId: shoppingItem.ingredientId });
  const ingredientIds = taken.map((item) => item.ingredientId).filter((id) => id !== null);
  if (ingredientIds.length > 0) await db.update(dishIngredient).set({ claimedBy: userId }).where(inArray(dishIngredient.id, ingredientIds));
  return taken.length;
}

export type BoughtResult = "ok" | "gone" | "paid" | "taken" | "theirs";

/**
 * Tick an item off as bought, or put it back on the list. Only what is not paid up for
 * can go back, and only by whoever ticked it off. Something already ticked off stays
 * with whoever got there first. When nothing changed, the answer says why.
 */
export async function setBought(householdId: string, userId: string, itemId: string, bought: boolean): Promise<BoughtResult> {
  const [changed] = await db
    .update(shoppingItem)
    .set(bought ? { boughtAt: new Date(), boughtBy: userId } : { boughtAt: null, boughtBy: null })
    .where(
      and(
        inHousehold(householdId, itemId),
        isNull(shoppingItem.expenseId),
        bought ? isNull(shoppingItem.boughtAt) : eq(shoppingItem.boughtBy, userId),
      ),
    )
    .returning({ ingredientId: shoppingItem.ingredientId });
  // Back on the list, a dinner ingredient is only wanted if the dinner still needs it.
  if (!bought && changed?.ingredientId) await resyncIngredient(householdId, userId, changed.ingredientId);
  if (changed) return "ok";
  const now = await whyNot(householdId, itemId);
  if (!now) return "gone";
  if (now.expenseId) return "paid";
  if (bought) return now.boughtBy === userId ? "ok" : "taken";
  return now.boughtAt === null ? "ok" : "theirs";
}

/**
 * Who may take an item off the list. Something nobody has said they will buy, and
 * nobody has ticked off, is anyone's to remove. Once someone has claimed it or bought
 * it, it is theirs: only they, or an admin, take it off. A claim or a tick left by
 * someone who has moved out holds nobody back.
 */
export function mayRemoveItem(item: { claimedBy: string | null; boughtBy: string | null; boughtAt?: Date | null }, userId: string, isAdmin: boolean): boolean {
  if (isAdmin) return true;
  const holder = item.boughtAt || item.boughtBy ? item.boughtBy : item.claimedBy;
  return holder === null || holder === userId;
}

/**
 * Take an item off the list. For a dinner ingredient that means nobody needs to buy it,
 * so the dinner then shows it as something the flat already has.
 *
 * "theirs" means someone else has said they will buy it, or has bought it: see mayRemoveItem.
 *
 * Nothing asks "are you sure" first. Instead the item is kept aside for a few minutes
 * (`removed_shopping_item`), as it was, and whoever removed it can put it back with
 * restoreItem. The row really leaves the list, so nothing else needs to know.
 */
export async function removeItem(householdId: string, userId: string, itemId: string, isAdmin: boolean, now: Date = new Date()): Promise<{ result: "ok"; name: string } | { result: "gone" | "theirs" }> {
  return db.transaction(async (tx) => {
    // Locked, so a claim or a tick made in the same moment is either seen here or waits.
    const [found] = await tx
      .select()
      .from(shoppingItem)
      .where(and(inHousehold(householdId, itemId), isNull(shoppingItem.expenseId)))
      .for("update");
    if (!found) return { result: "gone" };
    if (!mayRemoveItem(found, userId, isAdmin)) return { result: "theirs" };
    await tx.delete(shoppingItem).where(eq(shoppingItem.id, found.id));
    if (found.ingredientId && !found.boughtAt) {
      await tx.update(dishIngredient).set({ atHome: true }).where(eq(dishIngredient.id, found.ingredientId));
    }
    // What can no longer be undone is cleared out as the next thing is removed.
    await tx
      .delete(removedShoppingItem)
      .where(and(eq(removedShoppingItem.householdId, householdId), lt(removedShoppingItem.removedAt, new Date(now.getTime() - UNDO_MINUTES * 60_000))));
    await tx.insert(removedShoppingItem).values({
      id: found.id,
      householdId,
      name: found.name,
      addedBy: found.addedBy,
      claimedBy: found.claimedBy,
      boughtAt: found.boughtAt,
      boughtBy: found.boughtBy,
      ingredientId: found.ingredientId,
      forDinner: found.ingredientId !== null,
      createdAt: found.createdAt,
      removedBy: userId,
      removedAt: now,
    });
    // Whoever it belonged to is told: who said they would buy it or ticked it off, and for
    // something put on the list by hand, who added it. (A dinner's ingredients are "added"
    // by whoever happened to decide the dish.)
    await tell(tx, {
      householdId,
      to: [found.claimedBy, found.boughtBy, found.ingredientId ? null : found.addedBy].filter((each): each is string => each !== null),
      actorId: userId,
      kind: "item-removed",
      data: { what: found.name, item: found.id },
      href: "/shopping",
    });
    return { result: "ok", name: found.name };
  });
}

/** What to say when a press on "I'll buy it" changed nothing. Shared with the dinner screen. */
export const claimRefusals: Record<Exclude<ClaimResult, "ok">, string> = {
  gone: "That is no longer on the list.",
  bought: "That is already ticked off as bought.",
  taken: "Someone else already said they will buy that.",
  theirs: "Someone else said they will buy that. Only they can take it back.",
};

/** What to say when a tick changed nothing. */
export const boughtRefusals: Record<Exclude<BoughtResult, "ok">, string> = {
  gone: "That is no longer on the list.",
  paid: "That has been paid up for, so it stays as it is. Change the expense instead.",
  taken: "Someone else already ticked that off.",
  theirs: "Someone else ticked that off. Only they can put it back on the list.",
};

export type RestoreResult = "ok" | "too-late" | "already" | "not-needed";

/**
 * "Undo": put back what the caller just took off the list, as it was. The same id, the
 * same place in the list, the same claim and tick, and for a dinner's ingredient the
 * same dinner, which then needs it bought again.
 *
 * Only whoever removed it, and only for UNDO_MINUTES. A claim by someone who has moved
 * out since is dropped. "already" means the same thing is on the list again by other
 * means; "not-needed" that the dinner it was for has changed and no longer wants it.
 */
export async function restoreItem(householdId: string, userId: string, itemId: string, now: Date = new Date()): Promise<RestoreResult> {
  return db.transaction(async (tx) => {
    const [kept] = await tx
      .select()
      .from(removedShoppingItem)
      .where(and(eq(removedShoppingItem.id, itemId), eq(removedShoppingItem.householdId, householdId), eq(removedShoppingItem.removedBy, userId)))
      .for("update");
    if (!kept || kept.removedAt.getTime() < now.getTime() - UNDO_MINUTES * 60_000) return "too-late";
    const forget = () => tx.delete(removedShoppingItem).where(eq(removedShoppingItem.id, itemId));

    // An ingredient that is still to buy only comes back while its dinner has it.
    if (kept.forDinner && !kept.ingredientId && !kept.boughtAt) {
      await forget();
      return "not-needed";
    }
    if (kept.ingredientId) {
      const [again] = await tx.select({ id: shoppingItem.id }).from(shoppingItem).where(eq(shoppingItem.ingredientId, kept.ingredientId));
      if (again) {
        await forget();
        return "already";
      }
    } else if (!kept.boughtAt) {
      const open = await tx
        .select({ name: shoppingItem.name })
        .from(shoppingItem)
        .where(and(eq(shoppingItem.householdId, householdId), isNull(shoppingItem.boughtAt)));
      if (open.some((item) => item.name.trim().toLowerCase() === kept.name.trim().toLowerCase())) {
        await forget();
        return "already";
      }
    }

    const here = await tx.select({ userId: membership.userId }).from(membership).where(eq(membership.householdId, householdId));
    const livesHere = (someone: string | null) => (someone !== null && here.some((member) => member.userId === someone) ? someone : null);
    const claimedBy = kept.boughtAt ? kept.claimedBy : livesHere(kept.claimedBy);
    await tx.insert(shoppingItem).values({
      id: kept.id,
      householdId,
      name: kept.name,
      addedBy: kept.addedBy,
      claimedBy,
      boughtAt: kept.boughtAt,
      boughtBy: kept.boughtBy,
      ingredientId: kept.ingredientId,
      createdAt: kept.createdAt,
    });
    await forget();
    if (kept.ingredientId && !kept.boughtAt) {
      // Taking it off said "we have it". Putting it back says it needs buying after all;
      // the dinner then decides whether it still wants it on the list.
      await tx.update(dishIngredient).set({ atHome: false, claimedBy }).where(eq(dishIngredient.id, kept.ingredientId));
      await resyncIngredientIn(tx, householdId, userId, kept.ingredientId);
      const [still] = await tx.select({ id: shoppingItem.id }).from(shoppingItem).where(eq(shoppingItem.id, kept.id));
      if (!still) return "not-needed";
    }
    // It was not removed after all, so nobody needs to hear that it was.
    await untell(tx, householdId, "item-removed", "item", kept.id);
    return "ok";
  });
}

/**
 * "This is what I paid for what I bought": turn the items this person has ticked off
 * into one expense. The items then leave the list for good.
 */
export async function payForBought(
  householdId: string,
  userId: string,
  amount: number,
  sharedBy: readonly string[],
  now: Date,
  t: Translate = en,
): Promise<"ok" | "nothing" | "nobody"> {
  const sharers = await membersAmong(householdId, [...new Set(sharedBy)]);
  if (sharers.length === 0) return "nobody";
  // The same things the screen shows as "You got": nothing older is swept along.
  const since = new Date(now.getTime() - BAG_DAYS * 86_400_000);
  return db.transaction(async (tx) => {
    const items = await tx
      .select({ id: shoppingItem.id, name: shoppingItem.name })
      .from(shoppingItem)
      .where(
        and(
          eq(shoppingItem.householdId, householdId),
          eq(shoppingItem.boughtBy, userId),
          isNotNull(shoppingItem.boughtAt),
          isNull(shoppingItem.expenseId),
          gte(shoppingItem.boughtAt, since),
        ),
      )
      // In the order they were ticked off, so the description reads the way the shop went.
      .orderBy(asc(shoppingItem.boughtAt))
      .for("update");
    if (items.length === 0) return "nothing";

    // Short enough for the expense form, so what was paid can be corrected afterwards.
    const description = shoppingDescription(items.map((item) => item.name), t);
    const expenseId = await insertExpense(tx, { householdId, paidBy: userId, createdBy: userId, amount, description }, splitEvenly(amount, sharers));
    await tx
      .update(shoppingItem)
      .set({ expenseId })
      .where(inArray(shoppingItem.id, items.map((item) => item.id)));
    return "ok";
  });
}
