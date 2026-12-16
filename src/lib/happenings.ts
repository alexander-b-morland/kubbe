import { and, asc, count, eq, gte, inArray, lt } from "drizzle-orm";
import { db, type Transaction } from "@/db";
import { happening, happeningReply, household } from "@/db/schema";
import { tell } from "@/lib/notices";
import { dayInZone } from "@/lib/time";

// Happenings: something to do together, and who is in. Callers have already established
// who is asking and which household they are in (see requireExtra).

export type HappeningInput = { title: string; startsAt: Date; place: string; details: string };

export const MAX_UPCOMING = 50;

/** What is coming up, soonest first. Something that started in the last three hours still counts. */
export async function listUpcoming(householdId: string, now: Date) {
  return listBetween(householdId, new Date(now.getTime() - 3 * 3_600_000), null);
}

/** Happenings that start in a stretch of time, soonest first, with who answered what. */
export async function listBetween(householdId: string, from: Date, to: Date | null) {
  const rows = await db
    .select()
    .from(happening)
    .where(and(eq(happening.householdId, householdId), gte(happening.startsAt, from), to ? lt(happening.startsAt, to) : undefined))
    .orderBy(asc(happening.startsAt))
    .limit(300);
  if (rows.length === 0) return [];
  const replies = await db
    .select()
    .from(happeningReply)
    .where(inArray(happeningReply.happeningId, rows.map((row) => row.id)));
  return rows.map((row) => ({
    ...row,
    going: replies.filter((reply) => reply.happeningId === row.id && reply.going).map((reply) => reply.userId),
    notGoing: replies.filter((reply) => reply.happeningId === row.id && !reply.going).map((reply) => reply.userId),
  }));
}

/** Suggest something. Whoever suggests it is in. */
export async function addHappening(householdId: string, userId: string, input: HappeningInput): Promise<"ok" | "full"> {
  const [ahead] = await db
    .select({ happenings: count() })
    .from(happening)
    .where(and(eq(happening.householdId, householdId), gte(happening.startsAt, new Date())));
  if (ahead.happenings >= MAX_UPCOMING) return "full";
  await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(happening)
      .values({ householdId, createdBy: userId, ...input })
      .returning({ id: happening.id });
    await tx.insert(happeningReply).values({ happeningId: created.id, userId, going: true });
  });
  return "ok";
}

/** Change a happening. Whoever suggested it can, and so can an admin. Everyone's answers stay. */
export async function updateHappening(householdId: string, userId: string, happeningId: string, isAdmin: boolean, input: HappeningInput): Promise<"ok" | "gone" | "not-yours"> {
  const found = and(eq(happening.id, happeningId), eq(happening.householdId, householdId));
  const changed = await db
    .update(happening)
    .set(input)
    .where(isAdmin ? found : and(found, eq(happening.createdBy, userId)))
    .returning({ id: happening.id });
  if (changed.length > 0) return "ok";
  const [still] = await db.select({ id: happening.id }).from(happening).where(found);
  return still ? "not-yours" : "gone";
}

/** Say whether you are in. */
export async function setReply(householdId: string, userId: string, happeningId: string, going: boolean) {
  const [found] = await db
    .select({ id: happening.id })
    .from(happening)
    .where(and(eq(happening.id, happeningId), eq(happening.householdId, householdId)));
  if (!found) return false;
  await db
    .insert(happeningReply)
    .values({ happeningId, userId, going })
    .onConflictDoUpdate({ target: [happeningReply.happeningId, happeningReply.userId], set: { going } });
  return true;
}

/**
 * Call it off. Whoever suggested it can, and so can an admin. When it was still to come,
 * whoever suggested it and everyone who said they were in are told.
 */
export async function removeHappening(householdId: string, userId: string, happeningId: string, isAdmin: boolean, now: Date = new Date()): Promise<"ok" | "gone" | "not-yours"> {
  return db.transaction(async (tx) => {
    const here = and(eq(happening.id, happeningId), eq(happening.householdId, householdId));
    const [found] = await tx.select().from(happening).where(here).for("update");
    if (!found) return "gone";
    if (!isAdmin && found.createdBy !== userId) return "not-yours";
    if (found.startsAt > now) {
      const [home] = await tx.select({ timeZone: household.timeZone }).from(household).where(eq(household.id, householdId));
      const going = await tx.select({ userId: happeningReply.userId }).from(happeningReply).where(and(eq(happeningReply.happeningId, happeningId), eq(happeningReply.going, true)));
      await tell(tx, {
        householdId,
        to: [found.createdBy, ...going.map((reply) => reply.userId)].filter((each): each is string => each !== null),
        actorId: userId,
        kind: "happening-removed",
        data: { what: found.title.slice(0, 80), day: dayInZone(found.startsAt, home?.timeZone ?? "UTC") },
        href: "/happenings",
      });
    }
    await tx.delete(happening).where(here);
    return "ok";
  });
}

/** When someone leaves, their answers to what is still to come go with them, so nothing comes back if they move in again. */
export async function forgetReplies(tx: Transaction, householdId: string, userId: string, now: Date) {
  const ahead = await tx.select({ id: happening.id }).from(happening).where(and(eq(happening.householdId, householdId), gte(happening.startsAt, now)));
  if (ahead.length === 0) return;
  await tx.delete(happeningReply).where(and(eq(happeningReply.userId, userId), inArray(happeningReply.happeningId, ahead.map((row) => row.id))));
}
