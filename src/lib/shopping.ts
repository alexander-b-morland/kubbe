import { and, asc, desc, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db";
import { dinner, dinnerReply, dish, dishIngredient, shoppingItem } from "@/db/schema";
import { resyncIngredient } from "@/lib/dinner/service";
import { insertExpense, membersAmong } from "@/lib/expenses";
import { en, type Translate } from "@/lib/i18n";
import { shoppingDescription, splitEvenly } from "@/lib/money";

// The shopping list, and turning what was bought into an expense. Expenses themselves
// live in src/lib/expenses.ts. Callers have already established who is
// asking and which household they are in (see requireExtra).

export const MAX_ITEMS = 200;
export const ITEM_LENGTH = 80;
/** How long something ticked off waits to be paid up for. */
const BAG_DAYS = 14;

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

/** Say "I'll buy it", or take that back. Nobody takes over or drops someone else's claim. */
export async function setClaim(householdId: string, userId: string, itemId: string, claim: boolean) {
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

/**
 * Tick an item off as bought, or put it back on the list. Only what is not paid up for
 * can go back, and only by whoever ticked it off. Something already ticked off stays
 * with whoever got there first.
 */
export async function setBought(householdId: string, userId: string, itemId: string, bought: boolean) {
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
 */
export async function removeItem(householdId: string, userId: string, itemId: string, isAdmin: boolean): Promise<"ok" | "gone" | "theirs"> {
  return db.transaction(async (tx) => {
    // Locked, so a claim or a tick made in the same moment is either seen here or waits.
    const [found] = await tx
      .select({ claimedBy: shoppingItem.claimedBy, boughtBy: shoppingItem.boughtBy, boughtAt: shoppingItem.boughtAt })
      .from(shoppingItem)
      .where(and(inHousehold(householdId, itemId), isNull(shoppingItem.expenseId)))
      .for("update");
    if (!found) return "gone";
    if (!mayRemoveItem(found, userId, isAdmin)) return "theirs";
    const [removed] = await tx
      .delete(shoppingItem)
      .where(and(inHousehold(householdId, itemId), isNull(shoppingItem.expenseId)))
      .returning({ ingredientId: shoppingItem.ingredientId, boughtAt: shoppingItem.boughtAt });
    if (removed?.ingredientId && !removed.boughtAt) {
      await tx.update(dishIngredient).set({ atHome: true }).where(eq(dishIngredient.id, removed.ingredientId));
    }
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
