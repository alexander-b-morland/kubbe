import { and, asc, count, eq, gte, inArray, sum } from "drizzle-orm";
import { db, type Transaction } from "@/db";
import { cleaningArea, cleaningDone, cleaningTakeover, household, membership, user } from "@/db/schema";
import { tell } from "@/lib/notices";
import { ESTIMATES, INTERVALS, MAX_AREAS } from "./schema";
import { assigneeFor, periodDays, periodOn, roomKey, turnRefusal, type TurnAction, type TurnRefusal } from "./rota";

// Database work behind the Cleaning screen. Callers have already established who is
// asking and which household they are in (see requireHousehold).

export { ESTIMATES, INTERVALS, MAX_AREAS };

export type AreaInput = { name: string; intervalDays: number; estimateMinutes: number };

type Person = { userId: string; name: string; colour: string };

export type RotaRow = {
  areaId: string;
  name: string;
  intervalDays: number;
  estimateMinutes: number;
  period: number;
  /** Last day of the current period. */
  lastDay: string;
  /** Whose turn it is now. Null only when nobody lives there. */
  assignee: Person | null;
  /** True when the assignee took this turn over from someone else. */
  takenOver: boolean;
  done: { by: Person | null; at: Date } | null;
  /** Whose turn the next period is. */
  next: Person | null;
  /** The period before this one ended without anyone marking it done. */
  lastWasSkipped: boolean;
  /** The first turn has not begun: the day it does. Until then there is nothing to do or tick off. */
  startsOn: string | null;
  /** Whose turn the rotation made it, when someone else took it over. */
  takenFrom: Person | null;
};

export async function listAreas(householdId: string) {
  return db
    .select()
    .from(cleaningArea)
    .where(eq(cleaningArea.householdId, householdId))
    .orderBy(asc(cleaningArea.createdAt));
}

/** Everything the Cleaning screen shows about the current turns. */
export async function getRota(householdId: string, today: string): Promise<RotaRow[]> {
  const [areas, people] = await Promise.all([
    listAreas(householdId),
    db
      .select({ userId: membership.userId, name: user.name, colour: membership.colour })
      .from(membership)
      .innerJoin(user, eq(membership.userId, user.id))
      .where(eq(membership.householdId, householdId))
      .orderBy(asc(membership.joinedAt), asc(membership.userId)),
  ]);
  if (areas.length === 0) return [];

  const areaIds = areas.map((area) => area.id);
  const [doneRows, takeovers] = await Promise.all([
    db.select().from(cleaningDone).where(inArray(cleaningDone.areaId, areaIds)),
    db.select().from(cleaningTakeover).where(inArray(cleaningTakeover.areaId, areaIds)),
  ]);

  const memberIds = people.map((person) => person.userId);
  const personById = new Map(people.map((person) => [person.userId, person]));

  return areas.map((area, areaIndex) => {
    const period = periodOn(area, today);
    const held = (p: number) => takeovers.find((t) => t.areaId === area.id && t.period === p);
    const takenBy = (p: number) => held(p)?.userId;
    const who = (p: number) => {
      const id = assigneeFor({ period: p, areaIndex, memberIds, takenBy: takenBy(p) });
      return id ? (personById.get(id) ?? null) : null;
    };
    const doneIn = (p: number) => doneRows.find((d) => d.areaId === area.id && d.period === p);
    const done = doneIn(period);
    const current = held(period);
    const takenOver = Boolean(current && !current.pinned && memberIds.includes(current.userId));
    const byRotation = assigneeFor({ period, areaIndex, memberIds });
    // A chore added this week has no "last time" to have been skipped.
    const existedLastTime = period > 0 && area.createdAt.toISOString().slice(0, 10) <= periodDays(area, period - 1).to;

    return {
      areaId: area.id,
      name: area.name,
      intervalDays: area.intervalDays,
      estimateMinutes: area.estimateMinutes,
      period,
      lastDay: periodDays(area, period).to,
      assignee: who(period),
      // A pinned turn is still the rotation's choice, so it is not shown as taken over.
      takenOver,
      takenFrom: takenOver && byRotation ? (personById.get(byRotation) ?? null) : null,
      startsOn: today < area.startDay ? area.startDay : null,
      done: done ? { by: personById.get(done.doneBy) ?? null, at: done.doneAt } : null,
      next: who(period + 1),
      lastWasSkipped: existedLastTime && !doneIn(period - 1),
    };
  });
}

/**
 * Whose turn each room and chore is, for every turn that ends in a stretch of days.
 * Turns ahead follow the rotation as it stands; they move if someone moves in or out.
 */
export async function listTurnsBetween(householdId: string, fromDay: string, toDay: string) {
  const [areas, people] = await Promise.all([
    listAreas(householdId),
    db
      .select({ userId: membership.userId })
      .from(membership)
      .where(eq(membership.householdId, householdId))
      .orderBy(asc(membership.joinedAt), asc(membership.userId)),
  ]);
  if (areas.length === 0) return [];
  const areaIds = areas.map((area) => area.id);
  const [doneRows, takeovers] = await Promise.all([
    db.select({ areaId: cleaningDone.areaId, period: cleaningDone.period }).from(cleaningDone).where(inArray(cleaningDone.areaId, areaIds)),
    db.select().from(cleaningTakeover).where(inArray(cleaningTakeover.areaId, areaIds)),
  ]);
  const memberIds = people.map((person) => person.userId);

  const turns: { areaId: string; name: string; from: string; day: string; assigneeId: string | null; done: boolean; routine: boolean }[] = [];
  areas.forEach((area, areaIndex) => {
    // A daily chore over two months is the most there can be for one row.
    for (let period = periodOn(area, fromDay), guard = 0; guard < 70; period++, guard++) {
      const days = periodDays(area, period);
      if (days.to > toDay) break;
      if (days.to < fromDay) continue;
      turns.push({
        areaId: area.id,
        name: area.name,
        from: days.from,
        day: days.to,
        assigneeId: assigneeFor({
          period,
          areaIndex,
          memberIds,
          takenBy: takeovers.find((held) => held.areaId === area.id && held.period === period)?.userId,
        }),
        done: doneRows.some((done) => done.areaId === area.id && done.period === period),
        routine: area.intervalDays <= 2,
      });
    }
  });
  return turns;
}

/**
 * Freeze the turns that are under way. Whose turn it is depends on who lives there and
 * on the order of the rooms, so call this, inside the same transaction, just before
 * someone moves in or out or a room is removed. Without it, a turn somebody has been
 * counting on all week would silently become someone else's.
 */
export async function pinCurrentTurns(
  tx: Transaction,
  householdId: string,
  today: string,
  /** "done" pins only the turns already ticked off: for a household still gathering, see stillGathering. */
  which: "all" | "done" = "all",
) {
  const areas = await tx
    .select()
    .from(cleaningArea)
    .where(eq(cleaningArea.householdId, householdId))
    .orderBy(asc(cleaningArea.createdAt));
  if (areas.length === 0) return;

  const people = await tx
    .select({ userId: membership.userId })
    .from(membership)
    .where(eq(membership.householdId, householdId))
    .orderBy(asc(membership.joinedAt), asc(membership.userId));
  const memberIds = people.map((person) => person.userId);
  if (memberIds.length === 0) return;

  const held = await tx
    .select()
    .from(cleaningTakeover)
    .where(inArray(cleaningTakeover.areaId, areas.map((area) => area.id)));

  const done = which === "done" ? await tx.select({ areaId: cleaningDone.areaId, period: cleaningDone.period }).from(cleaningDone).where(inArray(cleaningDone.areaId, areas.map((area) => area.id))) : [];

  const pins = areas.flatMap((area, areaIndex) => {
    const period = periodOn(area, today);
    if (held.some((row) => row.areaId === area.id && row.period === period)) return [];
    if (which === "done" && !done.some((row) => row.areaId === area.id && row.period === period)) return [];
    const userId = assigneeFor({ period, areaIndex, memberIds });
    return userId ? [{ areaId: area.id, period, userId, pinned: true }] : [];
  });
  if (pins.length > 0) await tx.insert(cleaningTakeover).values(pins).onConflictDoNothing();
}

export async function createArea(householdId: string, input: AreaInput, startDay: string): Promise<"ok" | "full" | "duplicate"> {
  return db.transaction(async (tx) => {
    // Lock the household so two requests cannot both pass the count, or both add the same name.
    await tx.select({ id: household.id }).from(household).where(eq(household.id, householdId)).for("update");
    const existing = await tx.select({ name: cleaningArea.name }).from(cleaningArea).where(eq(cleaningArea.householdId, householdId));
    if (existing.length >= MAX_AREAS) return "full";
    // Two rooms with one name read as the same turn twice on Home.
    if (existing.some((area) => roomKey(area.name) === roomKey(input.name))) return "duplicate";
    // The first turn starts on the day the admin picked. A weekly rhythm then turns over on that weekday.
    await tx.insert(cleaningArea).values({ householdId, ...input, startDay });
    return "ok";
  });
}

/**
 * Change a room. A new rhythm starts over from today, and with it the record of
 * which periods were done, since the periods are no longer the same ones.
 */
export async function updateArea(householdId: string, areaId: string, input: AreaInput, today: string, startDay?: string): Promise<"ok" | "gone" | "duplicate"> {
  return db.transaction(async (tx) => {
    await tx.select({ id: household.id }).from(household).where(eq(household.id, householdId)).for("update");
    const all = await tx.select().from(cleaningArea).where(eq(cleaningArea.householdId, householdId));
    const found = all.find((area) => area.id === areaId);
    if (!found) return "gone";
    if (all.some((area) => area.id !== areaId && roomKey(area.name) === roomKey(input.name))) return "duplicate";

    // A new rhythm or a new start day makes new periods, so the old ones' ticks no longer mean anything.
    const moved = startDay !== undefined && startDay !== found.startDay;
    if (found.intervalDays !== input.intervalDays || moved) {
      await tx.delete(cleaningDone).where(eq(cleaningDone.areaId, areaId));
      await tx.delete(cleaningTakeover).where(eq(cleaningTakeover.areaId, areaId));
      await tx
        .update(cleaningArea)
        .set({ ...input, startDay: moved ? startDay : today })
        .where(eq(cleaningArea.id, areaId));
    } else {
      await tx.update(cleaningArea).set(input).where(eq(cleaningArea.id, areaId));
    }
    return "ok";
  });
}

export async function deleteArea(householdId: string, areaId: string, today: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Removing a room moves the later rooms up one place in the rotation.
    await pinCurrentTurns(tx, householdId, today);
    const removed = await tx.delete(cleaningArea).where(and(eq(cleaningArea.id, areaId), eq(cleaningArea.householdId, householdId))).returning({ id: cleaningArea.id });
    return removed.length > 0;
  });
}

/**
 * Deal the turns that are under way out again, between everyone who lives there now.
 * Turns normally stay where they are when people move in or out; this is the admin
 * saying "share this round out afresh". Turns already marked done stay done.
 */
export async function redealTurns(householdId: string, today: string, actorId: string | null = null): Promise<number> {
  return db.transaction(async (tx) => {
    const areas = await tx
      .select()
      .from(cleaningArea)
      .where(eq(cleaningArea.householdId, householdId))
      .orderBy(asc(cleaningArea.createdAt));
    const people = await tx
      .select({ userId: membership.userId })
      .from(membership)
      .where(eq(membership.householdId, householdId))
      .orderBy(asc(membership.joinedAt), asc(membership.userId));
    const memberIds = people.map((person) => person.userId);
    let changed = 0;
    for (const [areaIndex, area] of areas.entries()) {
      const period = periodOn(area, today);
      const removed = await tx
        .delete(cleaningTakeover)
        .where(and(eq(cleaningTakeover.areaId, area.id), eq(cleaningTakeover.period, period)))
        .returning({ userId: cleaningTakeover.userId });
      // Only a turn that was held somewhere the rotation would not put it has moved.
      const byRotation = assigneeFor({ period, areaIndex, memberIds });
      const moved = removed.filter((held) => held.userId !== byRotation);
      changed += moved.length;
      // Both ends of a turn that changed hands hear about it.
      if (moved.length > 0) {
        const about = { householdId, actorId, data: { what: area.name }, href: "/cleaning" };
        await tell(tx, { ...about, to: moved.map((held) => held.userId), kind: "turn-moved" });
        if (byRotation) await tell(tx, { ...about, to: byRotation, kind: "turn-yours" });
      }
    }
    return changed;
  });
}

/**
 * "stale" means the screen showed an earlier period than the one that is running now.
 * The rest are refusals: see turnRefusal in rota.ts.
 */
export type TurnResult = "ok" | "gone" | "stale" | TurnRefusal;

/**
 * Do one thing to the turn that is running: mark it done, undo that, take it over or
 * give it back. Everything is read and decided inside one transaction with the room
 * locked, so "I'll take it" and "Done" pressed at the same moment happen one after the
 * other, and the rules in turnRefusal are checked against what is really there.
 *
 * The period comes from the screen the person pressed on: a phone can show last week's
 * screen for days, and then nothing is changed.
 */
async function changeTurn(
  action: TurnAction,
  input: { householdId: string; userId: string; isAdmin: boolean; areaId: string; today: string; period: number },
): Promise<TurnResult> {
  const { householdId, userId, isAdmin, areaId, today, period } = input;
  return db.transaction(async (tx): Promise<TurnResult> => {
    const [found] = await tx
      .select()
      .from(cleaningArea)
      .where(and(eq(cleaningArea.id, areaId), eq(cleaningArea.householdId, householdId)))
      .for("update");
    if (!found) return "gone";
    if (periodOn(found, today) !== period) return "stale";

    // Whose turn it is depends on the room's place among the rooms and on who lives here.
    const [areas, people, [held], [done]] = await Promise.all([
      tx.select({ id: cleaningArea.id }).from(cleaningArea).where(eq(cleaningArea.householdId, householdId)).orderBy(asc(cleaningArea.createdAt)),
      tx.select({ userId: membership.userId }).from(membership).where(eq(membership.householdId, householdId)).orderBy(asc(membership.joinedAt), asc(membership.userId)),
      tx.select().from(cleaningTakeover).where(and(eq(cleaningTakeover.areaId, areaId), eq(cleaningTakeover.period, period))),
      tx.select().from(cleaningDone).where(and(eq(cleaningDone.areaId, areaId), eq(cleaningDone.period, period))),
    ]);
    const memberIds = people.map((person) => person.userId);
    const holderId = assigneeFor({ period, areaIndex: areas.findIndex((area) => area.id === areaId), memberIds, takenBy: held?.userId });

    const refusal = turnRefusal({ action, started: today >= found.startDay, holderId, doneBy: done?.doneBy ?? null, userId, isAdmin });
    if (refusal) return refusal;

    // Whose turn it would be had nobody taken it over: they hear what became of it.
    const byRotation = assigneeFor({ period, areaIndex: areas.findIndex((area) => area.id === areaId), memberIds });
    const about = { householdId, actorId: userId, data: { what: found.name }, href: "/cleaning" };

    if (action === "done") {
      // Whoever holds the turn is recorded as having done it: that is who the tally credits.
      const ticked = await tx.insert(cleaningDone).values({ areaId, period, doneBy: userId }).onConflictDoNothing().returning({ period: cleaningDone.period });
      // Done by someone who took it over: whoever's turn it was by the rotation is told.
      if (ticked.length > 0 && held && !held.pinned && byRotation) await tell(tx, { ...about, to: byRotation, kind: "turn-done" });
    } else if (action === "undo") {
      const unticked = await tx.delete(cleaningDone).where(and(eq(cleaningDone.areaId, areaId), eq(cleaningDone.period, period))).returning({ doneBy: cleaningDone.doneBy });
      if (unticked.length > 0) await tell(tx, { ...about, to: [unticked[0].doneBy, holderId].filter((each): each is string => Boolean(each)), kind: "turn-undone" });
    } else if (action === "take") {
      if (holderId !== userId) {
        await tx
          .insert(cleaningTakeover)
          .values({ areaId, period, userId, pinned: false })
          .onConflictDoUpdate({ target: [cleaningTakeover.areaId, cleaningTakeover.period], set: { userId, pinned: false } });
        if (holderId) await tell(tx, { ...about, to: holderId, kind: "turn-taken" });
      }
    } else {
      const handedBack = await tx
        .delete(cleaningTakeover)
        .where(
          and(
            eq(cleaningTakeover.areaId, areaId),
            eq(cleaningTakeover.period, period),
            eq(cleaningTakeover.userId, userId),
            eq(cleaningTakeover.pinned, false),
          ),
        )
        .returning({ userId: cleaningTakeover.userId });
      if (handedBack.length > 0 && byRotation) await tell(tx, { ...about, to: byRotation, kind: "turn-given-back" });
    }
    return "ok";
  });
}

type TurnInput = Parameters<typeof changeTurn>[1];

/** Mark the current period of a room as cleaned. Only whoever holds the turn can. */
export const markDone = (input: TurnInput) => changeTurn("done", input);

/** Take a "done" back: whoever ticked it, whoever holds the turn, or an admin. */
export const undoDone = (input: TurnInput) => changeTurn("undo", input);

/** Take the current turn of a room over from whoever has it. */
export const takeOver = (input: TurnInput) => changeTurn("take", input);

/** Hand a turn you took over back to whoever's turn it was. */
export const giveBack = (input: TurnInput) => changeTurn("give-back", input);

/**
 * What each person has marked done since a point in time: how many turns, and how many
 * minutes of work those add up to. A five-minute chore and a bathroom are not the same.
 */
export async function tally(householdId: string, since: Date) {
  const rows = await db
    .select({ userId: cleaningDone.doneBy, turns: count(), minutes: sum(cleaningArea.estimateMinutes) })
    .from(cleaningDone)
    .innerJoin(cleaningArea, eq(cleaningDone.areaId, cleaningArea.id))
    .where(and(eq(cleaningArea.householdId, householdId), gte(cleaningDone.doneAt, since)))
    .groupBy(cleaningDone.doneBy);
  return new Map(rows.map((row) => [row.userId, { turns: row.turns, minutes: Number(row.minutes ?? 0) }]));
}
