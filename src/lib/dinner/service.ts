import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lt, lte } from "drizzle-orm";
import { db, type Transaction } from "@/db";
import { dinner, dinnerReply, dinnerRule, dish, dishIngredient, dishVote, membership, profile, shoppingItem } from "@/db/schema";
import { tell, type NoticeData } from "@/lib/notices";
import { bagSince } from "@/lib/shopping-rules";
import { inChargeOfDinner, MAX_DISHES, MAX_INGREDIENTS, missingDinnerDays, weekdayOf, type DinnerRule } from "./plan";

// Dinners in the database. Callers have already established who is asking and which
// household they are in (see requireExtra); every query here is scoped to that household.

export type Dinner = typeof dinner.$inferSelect;

export async function listRules(householdId: string): Promise<DinnerRule[]> {
  return db
    .select({ weekday: dinnerRule.weekday, time: dinnerRule.time })
    .from(dinnerRule)
    .where(eq(dinnerRule.householdId, householdId))
    .orderBy(asc(dinnerRule.weekday));
}

/**
 * Set the fixed dinner days. Dinners already made from a day that is dropped or moved
 * to another time are removed, unless someone has put something on them.
 */
export async function saveRules(householdId: string, rules: readonly DinnerRule[], today: string) {
  await db.transaction(async (tx) => {
    const before = await tx.select().from(dinnerRule).where(eq(dinnerRule.householdId, householdId));
    const after = new Map(rules.map((rule) => [rule.weekday, rule.time]));
    await tx.delete(dinnerRule).where(eq(dinnerRule.householdId, householdId));
    if (rules.length > 0) {
      await tx.insert(dinnerRule).values(rules.map((rule) => ({ householdId, weekday: rule.weekday, time: rule.time })));
    }

    const stale = new Map(before.filter((rule) => after.get(rule.weekday) !== rule.time).map((rule) => [rule.weekday, rule.time]));
    if (stale.size === 0) return;
    const untouched = await tx
      .select({ id: dinner.id, day: dinner.day, time: dinner.time, dishes: count(dish.id) })
      .from(dinner)
      .leftJoin(dish, eq(dish.dinnerId, dinner.id))
      .where(
        and(
          eq(dinner.householdId, householdId),
          gte(dinner.day, today),
          eq(dinner.cancelled, false),
          isNull(dinner.cookId),
          isNull(dinner.cleanerId),
        ),
      )
      .groupBy(dinner.id);
    const gone = untouched.filter((row) => row.dishes === 0 && stale.get(weekdayOf(row.day)) === row.time).map((row) => row.id);
    if (gone.length > 0) await tx.delete(dinner).where(inArray(dinner.id, gone));
  });
}

/**
 * Dinners from today on, soonest first, with what the list needs to say about each.
 * Fixed dinner days that have no dinner yet get one here, so they exist once seen.
 */
export async function listUpcomingDinners(householdId: string, today: string, nowMinutes = -1) {
  const upcoming = and(eq(dinner.householdId, householdId), gte(dinner.day, today));
  const [rules, found] = await Promise.all([listRules(householdId), db.select().from(dinner).where(upcoming)]);
  let rows = found;
  const missing = missingDinnerDays(rules, new Set(rows.map((row) => row.day)), today, undefined, nowMinutes);
  if (missing.length > 0) {
    await db.insert(dinner).values(missing.map((slot) => ({ householdId, ...slot }))).onConflictDoNothing();
    rows = await db.select().from(dinner).where(upcoming);
  }
  return describeDinners(rows);
}

/** Dinners on a stretch of days, as they are: nothing is made from the fixed days here. */
export async function listDinnersBetween(householdId: string, fromDay: string, toDay: string) {
  if (fromDay > toDay) return [];
  return describeDinners(await db.select().from(dinner).where(and(eq(dinner.householdId, householdId), gte(dinner.day, fromDay), lte(dinner.day, toDay))));
}

/** What the lists need to say about each dinner: its ideas, who answered, who voted. */
async function describeDinners(rows: Dinner[]) {
  rows.sort((a, b) => a.day.localeCompare(b.day));
  if (rows.length === 0) return [];

  const ids = rows.map((row) => row.id);
  const chosenIds = rows.map((row) => row.chosenDishId).filter((id): id is string => id !== null);
  const [dishes, replies, votes, needs] = await Promise.all([
    db.select({ id: dish.id, dinnerId: dish.dinnerId, title: dish.title }).from(dish).where(inArray(dish.dinnerId, ids)),
    db.select().from(dinnerReply).where(inArray(dinnerReply.dinnerId, ids)),
    db
      .selectDistinct({ dinnerId: dish.dinnerId, userId: dishVote.userId })
      .from(dishVote)
      .innerJoin(dish, eq(dish.id, dishVote.dishId))
      .where(inArray(dish.dinnerId, ids)),
    // What the decided dishes still need from the shop.
    chosenIds.length === 0
      ? []
      : db
          .select({ dishId: dishIngredient.dishId, claimedBy: dishIngredient.claimedBy, boughtAt: shoppingItem.boughtAt })
          .from(dishIngredient)
          .leftJoin(shoppingItem, eq(shoppingItem.ingredientId, dishIngredient.id))
          .where(and(inArray(dishIngredient.dishId, chosenIds), eq(dishIngredient.atHome, false))),
  ]);
  return rows.map((row) => {
    const ideas = dishes.filter((idea) => idea.dinnerId === row.id);
    const open = needs.filter((need) => need.dishId === row.chosenDishId && !need.boughtAt);
    return {
      ...row,
      /** For a decided dish: how much is left to buy, and how much of that nobody has taken. */
      toBuy: open.length,
      untaken: open.filter((need) => !need.claimedBy).length,
      ideas: ideas.length,
      chosenTitle: ideas.find((idea) => idea.id === row.chosenDishId)?.title ?? null,
      /** Who said they are in, and who said they are not. Everyone else has not answered. */
      going: replies.filter((reply) => reply.dinnerId === row.id && reply.going).map((reply) => reply.userId),
      notGoing: replies.filter((reply) => reply.dinnerId === row.id && !reply.going).map((reply) => reply.userId),
      /** Everyone who has voted for at least one idea. */
      voters: votes.filter((vote) => vote.dinnerId === row.id).map((vote) => vote.userId),
    };
  });
}

export type UpcomingDinner = Awaited<ReturnType<typeof listUpcomingDinners>>[number];

/** One dinner with everything on it, or null when it is not this household's. */
export async function getDinner(householdId: string, dinnerId: string) {
  const [found] = await db.select().from(dinner).where(and(eq(dinner.id, dinnerId), eq(dinner.householdId, householdId)));
  if (!found) return null;
  const [dishes, replies] = await Promise.all([
    db.select().from(dish).where(eq(dish.dinnerId, dinnerId)).orderBy(asc(dish.createdAt)),
    db.select({ userId: dinnerReply.userId, going: dinnerReply.going }).from(dinnerReply).where(eq(dinnerReply.dinnerId, dinnerId)),
  ]);
  const dishIds = dishes.map((row) => row.id);
  const [votes, ingredients] =
    dishIds.length === 0
      ? [[], []]
      : await Promise.all([
          db.select().from(dishVote).where(inArray(dishVote.dishId, dishIds)),
          db
            .select({
              id: dishIngredient.id,
              dishId: dishIngredient.dishId,
              name: dishIngredient.name,
              atHome: dishIngredient.atHome,
              itemId: shoppingItem.id,
              claimedBy: dishIngredient.claimedBy,
              boughtAt: shoppingItem.boughtAt,
              boughtBy: shoppingItem.boughtBy,
            })
            .from(dishIngredient)
            .leftJoin(shoppingItem, eq(shoppingItem.ingredientId, dishIngredient.id))
            .where(inArray(dishIngredient.dishId, dishIds))
            .orderBy(asc(dishIngredient.name)),
        ]);
  return {
    ...found,
    going: replies.filter((reply) => reply.going).map((reply) => reply.userId),
    notGoing: replies.filter((reply) => !reply.going).map((reply) => reply.userId),
    dishes: dishes.map((row) => ({
      ...row,
      votes: votes.filter((vote) => vote.dishId === row.id).map((vote) => vote.userId),
      // In the order of the alphabet, whatever the capitals.
      ingredients: ingredients.filter((ingredient) => ingredient.dishId === row.id).sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" })),
    })),
  };
}

export type DinnerDetail = NonNullable<Awaited<ReturnType<typeof getDinner>>>;

/** What the household settled on lately, newest first. Used to avoid suggesting the same again. */
export async function recentDishTitles(householdId: string, today: string, limit = 10): Promise<string[]> {
  const rows = await db
    .select({ title: dish.title })
    .from(dinner)
    .innerJoin(dish, eq(dish.id, dinner.chosenDishId))
    .where(and(eq(dinner.householdId, householdId), lt(dinner.day, today)))
    .orderBy(desc(dinner.day))
    .limit(limit);
  return rows.map((row) => row.title);
}

/** How an allergy is written in the list that dinner ideas are made from. */
const asAllergy = (text: string) => `Allergy: ${text}`;

/**
 * What the people coming to a dinner cannot or would rather not eat.
 *
 * `avoids` is everything as plain texts with no names attached, allergies first: that is
 * what dinner ideas are made from, and all that is ever sent anywhere. `allergies` says
 * whose each allergy is, for the dinner's own screen, where the cook needs to know.
 */
export async function avoidsOfThoseComing(
  householdId: string,
  comingIds: readonly string[],
): Promise<{ people: number; avoids: string[]; allergies: { userId: string; text: string }[]; preferences: string[] }> {
  const going = [...new Set(comingIds)];
  const rows = await db
    .select({ userId: membership.userId, avoids: profile.avoids, allergies: profile.allergies })
    .from(membership)
    .leftJoin(profile, eq(profile.userId, membership.userId))
    .where(eq(membership.householdId, householdId));
  const coming = rows.filter((row) => going.includes(row.userId));
  const allergies = coming.map((row) => ({ userId: row.userId, text: (row.allergies ?? "").trim() })).filter((row) => row.text);
  const preferences = coming.map((row) => (row.avoids ?? "").trim()).filter(Boolean);
  return { people: coming.length, avoids: [...allergies.map((row) => asAllergy(row.text)), ...preferences], allergies, preferences };
}

// ---------------------------------------------------------------------------
// Changing things. Each change runs in one transaction and ends by making the
// shopping list match the dinner.
// ---------------------------------------------------------------------------

async function lockDinner(tx: Transaction, householdId: string, dinnerId: string) {
  const [found] = await tx
    .select()
    .from(dinner)
    .where(and(eq(dinner.id, dinnerId), eq(dinner.householdId, householdId)))
    .for("update");
  return found ?? null;
}

/** The dinner a dish belongs to, locked, if it is this household's. */
async function lockDinnerOfDish(tx: Transaction, householdId: string, dishId: string) {
  const [found] = await tx.select({ dinnerId: dish.dinnerId, suggestedBy: dish.suggestedBy }).from(dish).where(eq(dish.id, dishId));
  if (!found) return null;
  const locked = await lockDinner(tx, householdId, found.dinnerId);
  return locked ? { dinner: locked, suggestedBy: found.suggestedBy } : null;
}

/**
 * Make the shopping list match the dinner: what the chosen dish needs and nobody has
 * at home is on the list, and nothing else from this dinner is. What is already
 * bought stays where it is.
 */
async function syncShopping(tx: Transaction, householdId: string, userId: string, dinnerId: string) {
  const [current] = await tx.select({ chosenDishId: dinner.chosenDishId, cancelled: dinner.cancelled }).from(dinner).where(eq(dinner.id, dinnerId));
  if (!current) return;
  const rows = await tx
    .select({
      id: dishIngredient.id,
      dishId: dishIngredient.dishId,
      name: dishIngredient.name,
      atHome: dishIngredient.atHome,
      claimedBy: dishIngredient.claimedBy,
      itemId: shoppingItem.id,
      boughtAt: shoppingItem.boughtAt,
    })
    .from(dishIngredient)
    .innerJoin(dish, eq(dish.id, dishIngredient.dishId))
    .leftJoin(shoppingItem, eq(shoppingItem.ingredientId, dishIngredient.id))
    .where(eq(dish.dinnerId, dinnerId));
  const wanted = (row: (typeof rows)[number]) => !current.cancelled && row.dishId === current.chosenDishId && !row.atHome;

  const drop = rows.filter((row) => row.itemId && !row.boughtAt && !wanted(row)).map((row) => row.itemId!);
  // Someone may have ticked one off since it was read: what is bought is never dropped.
  if (drop.length > 0) await tx.delete(shoppingItem).where(and(inArray(shoppingItem.id, drop), isNull(shoppingItem.boughtAt)));
  const add = rows.filter((row) => !row.itemId && wanted(row));
  if (add.length > 0) {
    // A promise to buy it, made before the dish was changed or the vote reopened, still stands.
    await tx.insert(shoppingItem).values(add.map((row) => ({ householdId, name: row.name, addedBy: userId, ingredientId: row.id, claimedBy: row.claimedBy })));
  }
}

/** Shopping items that are bought keep existing when their ingredient goes away. */
async function detachBought(tx: Transaction, ingredientIds: readonly string[]) {
  if (ingredientIds.length === 0) return;
  await tx
    .update(shoppingItem)
    .set({ ingredientId: null })
    .where(and(inArray(shoppingItem.ingredientId, [...ingredientIds]), isNotNull(shoppingItem.boughtAt)));
}

/**
 * Tell the people a dinner belongs to that someone else changed it. "part" is whoever
 * planned it, cooks, cleans up or has said they are in; "voted" is whoever planned it
 * or voted on one of its dishes.
 */
async function tellDinner(
  tx: Transaction,
  found: Dinner,
  actorId: string,
  kind: "dinner-called-off" | "dinner-back" | "dish-decided" | "dish-reopened",
  who: "part" | "voted",
  data: NoticeData = {},
) {
  const others =
    who === "part"
      ? await tx.select({ userId: dinnerReply.userId }).from(dinnerReply).where(and(eq(dinnerReply.dinnerId, found.id), eq(dinnerReply.going, true)))
      : await tx.select({ userId: dishVote.userId }).from(dishVote).innerJoin(dish, eq(dish.id, dishVote.dishId)).where(eq(dish.dinnerId, found.id));
  const duties = who === "part" ? [found.cookId, found.cleanerId] : [];
  const to = [found.plannedBy, ...duties, ...others.map((row) => row.userId)].filter((userId): userId is string => userId !== null);
  await tell(tx, { householdId: found.householdId, to, actorId, kind, data: { day: found.day, ...data }, href: `/dinner/${found.id}` });
}

/**
 * Plan a dinner on a day. A day has one dinner. One that was called off comes back, with
 * what was on it, if whoever asks is in charge of it; anyone else is told it was called
 * off ("called-off"), since bringing it back is not theirs to do.
 */
export async function addDinner(
  householdId: string,
  userId: string,
  day: string,
  time: number,
  /** Whether whoever plans it is coming. Nobody else is in until they say so. */
  plannerIsIn: boolean,
  isAdmin: boolean,
): Promise<{ id: string } | "taken" | "called-off"> {
  return db.transaction(async (tx) => {
    const answer = async (dinnerId: string) => {
      if (!plannerIsIn) return;
      await tx
        .insert(dinnerReply)
        .values({ dinnerId, userId, going: true })
        .onConflictDoUpdate({ target: [dinnerReply.dinnerId, dinnerReply.userId], set: { going: true } });
    };
    const [created] = await tx.insert(dinner).values({ householdId, day, time, plannedBy: userId }).onConflictDoNothing().returning({ id: dinner.id });
    if (created) {
      await answer(created.id);
      return created;
    }
    const [existing] = await tx.select().from(dinner).where(and(eq(dinner.householdId, householdId), eq(dinner.day, day))).for("update");
    if (!existing?.cancelled) return "taken";
    if (!inChargeOfDinner(existing, userId, isAdmin)) return "called-off";
    await tx.update(dinner).set({ cancelled: false, cancelledBy: null, time }).where(eq(dinner.id, existing.id));
    await answer(existing.id);
    await tellDinner(tx, existing, userId, "dinner-back", "part");
    // It comes back with its dish, so what that dish needs goes back on the list.
    await syncShopping(tx, householdId, userId, existing.id);
    return { id: existing.id };
  });
}

/**
 * Call a dinner off, or bring it back. Only whoever is in charge of it can (see
 * inChargeOfDinner); who called it off is kept, to be shown. A called-off dinner stays,
 * so a fixed day does not make it again.
 */
export async function setCancelled(householdId: string, userId: string, dinnerId: string, cancelled: boolean, isAdmin: boolean): Promise<"ok" | "gone" | "not-yours"> {
  return db.transaction(async (tx) => {
    const found = await lockDinner(tx, householdId, dinnerId);
    if (!found) return "gone";
    if (!inChargeOfDinner(found, userId, isAdmin)) return "not-yours";
    if (found.cancelled === cancelled) return "ok";
    await tx.update(dinner).set({ cancelled, cancelledBy: cancelled ? userId : null }).where(eq(dinner.id, dinnerId));
    await syncShopping(tx, householdId, userId, dinnerId);
    await tellDinner(tx, found, userId, cancelled ? "dinner-called-off" : "dinner-back", "part");
    return "ok";
  });
}

/** "I'm in", or "Not this time". Someone who is not coming neither cooks nor cleans up. */
export async function setGoing(householdId: string, userId: string, dinnerId: string, going: boolean): Promise<"ok" | "gone"> {
  return db.transaction(async (tx) => {
    const found = await lockDinner(tx, householdId, dinnerId);
    if (!found) return "gone";
    await tx
      .insert(dinnerReply)
      .values({ dinnerId, userId, going })
      .onConflictDoUpdate({ target: [dinnerReply.dinnerId, dinnerReply.userId], set: { going } });
    if (going) return "ok";
    await tx
      .update(dinner)
      .set({ cookId: found.cookId === userId ? null : found.cookId, cleanerId: found.cleanerId === userId ? null : found.cleanerId })
      .where(eq(dinner.id, dinnerId));
    return "ok";
  });
}

export type Duty = "cook" | "cleaner";

/** Volunteer to cook or to clean up, or step back. Returns "taken" when someone else already has it. */
export async function setDuty(householdId: string, userId: string, dinnerId: string, duty: Duty, take: boolean): Promise<"ok" | "taken" | "gone"> {
  return db.transaction(async (tx) => {
    const found = await lockDinner(tx, householdId, dinnerId);
    if (!found) return "gone";
    const holder = duty === "cook" ? found.cookId : found.cleanerId;
    if (take && holder && holder !== userId) return "taken";
    if (!take && holder !== userId) return "ok";
    await tx
      .update(dinner)
      .set(duty === "cook" ? { cookId: take ? userId : null } : { cleanerId: take ? userId : null })
      .where(eq(dinner.id, dinnerId));
    // Whoever cooks or cleans up is coming.
    if (take) {
      await tx
        .insert(dinnerReply)
        .values({ dinnerId, userId, going: true })
        .onConflictDoUpdate({ target: [dinnerReply.dinnerId, dinnerReply.userId], set: { going: true } });
    }
    return "ok";
  });
}

/**
 * Put a dish up for the vote. Whoever puts it up votes for it. `fromHelper` marks an
 * idea that came from the suggestions rather than from the person.
 */
export async function addDish(
  householdId: string,
  userId: string,
  dinnerId: string,
  input: { title: string; ingredients: readonly string[]; fromHelper: boolean },
): Promise<"ok" | "full" | "gone"> {
  return db.transaction(async (tx) => {
    if (!(await lockDinner(tx, householdId, dinnerId))) return "gone";
    const [existing] = await tx.select({ dishes: count() }).from(dish).where(eq(dish.dinnerId, dinnerId));
    if (existing.dishes >= MAX_DISHES) return "full";
    const [created] = await tx
      .insert(dish)
      .values({ dinnerId, title: input.title, suggestedBy: userId, fromHelper: input.fromHelper })
      .returning({ id: dish.id });
    await tx.insert(dishVote).values({ dishId: created.id, userId });
    const names = input.ingredients.slice(0, MAX_INGREDIENTS);
    if (names.length > 0) await tx.insert(dishIngredient).values(names.map((name) => ({ dishId: created.id, name })));
    return "ok";
  });
}

/** Take an idea down. Whoever put it up can, and so can an admin. An idea whose author moved out is anyone's to remove. */
export async function removeDish(householdId: string, userId: string, dishId: string, isAdmin: boolean): Promise<"ok" | "gone" | "not-yours" | "decided"> {
  return db.transaction(async (tx) => {
    const found = await lockDinnerOfDish(tx, householdId, dishId);
    if (!found) return "gone";
    if (!isAdmin && found.suggestedBy !== null && found.suggestedBy !== userId) return "not-yours";
    // Taking down the dish that was decided on opens the vote again, which is for whoever is in charge.
    if (found.dinner.chosenDishId === dishId && !inChargeOfDinner(found.dinner, userId, isAdmin)) return "decided";
    const ingredients = await tx.select({ id: dishIngredient.id }).from(dishIngredient).where(eq(dishIngredient.dishId, dishId));
    await detachBought(tx, ingredients.map((row) => row.id));
    if (found.dinner.chosenDishId === dishId) {
      await tx.update(dinner).set({ chosenDishId: null }).where(eq(dinner.id, found.dinner.id));
      // Told before the dish goes, while its votes still say who had a say.
      await tellDinner(tx, found.dinner, userId, "dish-reopened", "voted");
    }
    await tx.delete(dish).where(eq(dish.id, dishId));
    return "ok";
  });
}

export async function setVote(householdId: string, userId: string, dishId: string, vote: boolean): Promise<"ok" | "gone"> {
  return db.transaction(async (tx) => {
    if (!(await lockDinnerOfDish(tx, householdId, dishId))) return "gone";
    if (vote) await tx.insert(dishVote).values({ dishId, userId }).onConflictDoNothing();
    else await tx.delete(dishVote).where(and(eq(dishVote.dishId, dishId), eq(dishVote.userId, userId)));
    return "ok";
  });
}

/**
 * Settle on a dish, or open the vote again with `null`. What needs buying moves to the
 * shopping list. Everyone votes; whoever is in charge of the dinner decides (see
 * inChargeOfDinner), so a decision is not overturned by whoever presses last.
 *
 * What the flat already said about an ingredient carries over to the new dish: if
 * onions were "we have it" for the lasagne, they are for the bolognese too, and whoever
 * promised to buy the tomatoes still has them.
 */
export async function chooseDish(householdId: string, userId: string, dinnerId: string, dishId: string | null, isAdmin: boolean): Promise<"ok" | "gone" | "not-yours"> {
  return db.transaction(async (tx) => {
    const locked = await lockDinner(tx, householdId, dinnerId);
    if (!locked) return "gone";
    if (!inChargeOfDinner(locked, userId, isAdmin)) return "not-yours";
    let chosen = "";
    if (dishId) {
      const [found] = await tx.select({ id: dish.id, title: dish.title }).from(dish).where(and(eq(dish.id, dishId), eq(dish.dinnerId, dinnerId)));
      if (!found) return "gone";
      chosen = found.title;
      const all = await tx
        .select({ id: dishIngredient.id, dishId: dishIngredient.dishId, name: dishIngredient.name, atHome: dishIngredient.atHome, claimedBy: dishIngredient.claimedBy })
        .from(dishIngredient)
        .innerJoin(dish, eq(dish.id, dishIngredient.dishId))
        .where(eq(dish.dinnerId, dinnerId));
      const key = (name: string) => name.trim().toLowerCase();
      for (const mine of all.filter((ingredient) => ingredient.dishId === dishId)) {
        const same = all.filter((other) => other.dishId !== dishId && key(other.name) === key(mine.name));
        const atHome = mine.atHome || same.some((other) => other.atHome);
        const claimedBy = mine.claimedBy ?? same.find((other) => other.claimedBy)?.claimedBy ?? null;
        if (atHome !== mine.atHome || claimedBy !== mine.claimedBy) {
          await tx.update(dishIngredient).set({ atHome, claimedBy }).where(eq(dishIngredient.id, mine.id));
        }
      }
    }
    await tx.update(dinner).set({ chosenDishId: dishId, decidedBy: dishId ? userId : null }).where(eq(dinner.id, dinnerId));
    await syncShopping(tx, householdId, userId, dinnerId);
    // Pressing "decide" on what is already decided changes nothing, so it tells nobody.
    if (dishId !== locked.chosenDishId) {
      if (dishId) await tellDinner(tx, locked, userId, "dish-decided", "voted", { dish: chosen.slice(0, 80) });
      else await tellDinner(tx, locked, userId, "dish-reopened", "voted");
    }
    return "ok";
  });
}

/** Add to what a dish needs. Names it already has, in any capitals, are skipped. Returns how many were new. */
export async function addIngredients(householdId: string, userId: string, dishId: string, names: readonly string[]): Promise<number | "full" | "gone"> {
  return db.transaction(async (tx) => {
    const found = await lockDinnerOfDish(tx, householdId, dishId);
    if (!found) return "gone";
    const existing = await tx.select({ name: dishIngredient.name }).from(dishIngredient).where(eq(dishIngredient.dishId, dishId));
    const have = new Set(existing.map((row) => row.name.trim().toLowerCase()));
    const fresh = names.filter((name) => !have.has(name.toLowerCase()));
    if (existing.length + fresh.length > MAX_INGREDIENTS) return "full";
    if (fresh.length > 0) await tx.insert(dishIngredient).values(fresh.map((name) => ({ dishId, name })));
    await syncShopping(tx, householdId, userId, found.dinner.id);
    return fresh.length;
  });
}

/** The dinner an ingredient belongs to, locked, if it is this household's. */
async function lockDinnerOfIngredient(tx: Transaction, householdId: string, ingredientId: string) {
  const [found] = await tx.select({ dishId: dishIngredient.dishId }).from(dishIngredient).where(eq(dishIngredient.id, ingredientId));
  return found ? lockDinnerOfDish(tx, householdId, found.dishId) : null;
}

/** "We have it", or "we need to buy it after all". */
export async function setAtHome(householdId: string, userId: string, ingredientId: string, atHome: boolean): Promise<"ok" | "gone"> {
  return db.transaction(async (tx) => {
    const found = await lockDinnerOfIngredient(tx, householdId, ingredientId);
    if (!found) return "gone";
    // Something the flat has needs no buyer.
    await tx.update(dishIngredient).set(atHome ? { atHome, claimedBy: null } : { atHome }).where(eq(dishIngredient.id, ingredientId));
    await syncShopping(tx, householdId, userId, found.dinner.id);
    return "ok";
  });
}

/**
 * Make the shopping list match the dinner an ingredient belongs to, inside a change that
 * is already under way. False when the ingredient is not this household's, or is gone.
 */
export async function resyncIngredientIn(tx: Transaction, householdId: string, userId: string, ingredientId: string): Promise<boolean> {
  const found = await lockDinnerOfIngredient(tx, householdId, ingredientId);
  if (found) await syncShopping(tx, householdId, userId, found.dinner.id);
  return Boolean(found);
}

/** Make the shopping list match the dinner an ingredient belongs to. For changes made from the list itself. */
export async function resyncIngredient(householdId: string, userId: string, ingredientId: string) {
  await db.transaction((tx) => resyncIngredientIn(tx, householdId, userId, ingredientId));
}

export async function removeIngredient(householdId: string, ingredientId: string): Promise<"ok" | "gone"> {
  return db.transaction(async (tx) => {
    if (!(await lockDinnerOfIngredient(tx, householdId, ingredientId))) return "gone";
    await detachBought(tx, [ingredientId]);
    await tx.delete(dishIngredient).where(eq(dishIngredient.id, ingredientId));
    return "ok";
  });
}

/**
 * When someone leaves the household, they no longer cook or clean up, are no longer in
 * charge of the dinners they planned, and what they said they would buy is open again:
 * on the shopping list and on the dinner, so both show the same thing and the dinner
 * offers "I'll buy it" again. What they ticked off but never entered a price for goes
 * back to be bought. Their answers and votes for dinners still to come are removed, so
 * nothing "comes back" if they move in again. Their ideas stay.
 *
 * Ends, like every change to a dinner, by making the shopping list match each dinner touched.
 */
export async function releaseDinnerDuties(tx: Transaction, householdId: string, userId: string, today: string) {
  const touched = new Set<string>();
  const dinnerOf = async (ingredientIds: readonly string[]) => {
    if (ingredientIds.length === 0) return;
    const rows = await tx
      .select({ dinnerId: dish.dinnerId })
      .from(dishIngredient)
      .innerJoin(dish, eq(dish.id, dishIngredient.dishId))
      .where(inArray(dishIngredient.id, [...ingredientIds]));
    rows.forEach((row) => touched.add(row.dinnerId));
  };

  // Promises to buy, on the list…
  await tx
    .update(shoppingItem)
    .set({ claimedBy: null })
    .where(and(eq(shoppingItem.householdId, householdId), eq(shoppingItem.claimedBy, userId), isNull(shoppingItem.boughtAt)));
  // …and on the dinners, which remember them separately. Only this household's dinners.
  const promised = await tx
    .select({ id: dishIngredient.id })
    .from(dishIngredient)
    .innerJoin(dish, eq(dish.id, dishIngredient.dishId))
    .innerJoin(dinner, eq(dinner.id, dish.dinnerId))
    .where(and(eq(dinner.householdId, householdId), eq(dishIngredient.claimedBy, userId)));
  if (promised.length > 0) {
    await tx.update(dishIngredient).set({ claimedBy: null }).where(inArray(dishIngredient.id, promised.map((row) => row.id)));
    await dinnerOf(promised.map((row) => row.id));
  }

  // Ticked off, never paid up for: nobody is left to enter the price, so it is to buy again.
  const ticked = await tx
    .update(shoppingItem)
    .set({ boughtAt: null, boughtBy: null, claimedBy: null })
    // Only what the list still shows as bought: an old tick nobody sees is not brought back.
    .where(and(eq(shoppingItem.householdId, householdId), eq(shoppingItem.boughtBy, userId), gte(shoppingItem.boughtAt, bagSince(new Date())), isNull(shoppingItem.expenseId)))
    .returning({ ingredientId: shoppingItem.ingredientId });
  await dinnerOf(ticked.map((row) => row.ingredientId).filter((id): id is string => id !== null));

  // Nobody who has moved out is in charge of a dinner: it passes to whoever cooks, or an admin.
  await tx.update(dinner).set({ plannedBy: null }).where(and(eq(dinner.householdId, householdId), eq(dinner.plannedBy, userId)));
  await tx.update(dinner).set({ cookId: null }).where(and(eq(dinner.householdId, householdId), eq(dinner.cookId, userId)));
  await tx.update(dinner).set({ cleanerId: null }).where(and(eq(dinner.householdId, householdId), eq(dinner.cleanerId, userId)));

  // Answers for dinners still to come, and votes where nothing is decided yet.
  const ahead = await tx
    .select({ id: dinner.id, chosenDishId: dinner.chosenDishId })
    .from(dinner)
    .where(and(eq(dinner.householdId, householdId), gte(dinner.day, today)));
  if (ahead.length > 0) {
    await tx.delete(dinnerReply).where(and(eq(dinnerReply.userId, userId), inArray(dinnerReply.dinnerId, ahead.map((row) => row.id))));
    const open = ahead.filter((row) => row.chosenDishId === null).map((row) => row.id);
    if (open.length > 0) {
      const dishes = await tx.select({ id: dish.id }).from(dish).where(inArray(dish.dinnerId, open));
      if (dishes.length > 0) await tx.delete(dishVote).where(and(eq(dishVote.userId, userId), inArray(dishVote.dishId, dishes.map((row) => row.id))));
    }
  }

  for (const dinnerId of touched) await syncShopping(tx, householdId, userId, dinnerId);
}

/** How many dinners still to come someone cooks or cleans up for, and how many things they said they would buy. */
export async function dinnerDutiesOf(householdId: string, today: string) {
  const [duties, claims, ticks] = await Promise.all([
    db
      .select({ cookId: dinner.cookId, cleanerId: dinner.cleanerId })
      .from(dinner)
      .where(and(eq(dinner.householdId, householdId), gte(dinner.day, today), eq(dinner.cancelled, false))),
    db
      .select({ userId: shoppingItem.claimedBy })
      .from(shoppingItem)
      .where(and(eq(shoppingItem.householdId, householdId), isNotNull(shoppingItem.claimedBy), isNull(shoppingItem.boughtAt))),
    db
      .select({ userId: shoppingItem.boughtBy })
      .from(shoppingItem)
      .where(and(eq(shoppingItem.householdId, householdId), isNotNull(shoppingItem.boughtBy), gte(shoppingItem.boughtAt, bagSince(new Date())), isNull(shoppingItem.expenseId))),
  ]);
  return { duties, claims: claims.map((row) => row.userId!), ticks: ticks.map((row) => row.userId!) };
}
