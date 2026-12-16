import { and, asc, eq, gt, gte, lt, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { tell } from "@/lib/notices";
import { booking, household, membership, resource, user, type Resource } from "@/db/schema";
import { addDays, clockTime, dayInZone, instantInZone } from "@/lib/time";
import { canCancel, refusalFor, withKindRule, type Refusal } from "./rules";

type PgError = { code?: string; cause?: unknown };

// Postgres reports a broken exclusion constraint with 23P01. Two people pressing Book on
// the same slot in the same instant can also end as 40P01: each insert waits for the
// other while checking that constraint, and Postgres stops one of them. The other goes
// through, so the answer is the same: taken. Nothing else here waits in a circle (the
// household lock is taken first, with nothing held). Drizzle wraps driver errors, so
// look down the chain of causes.
function isOverlap(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error as PgError | undefined;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (current.code === "23P01" || current.code === "40P01") return true;
    current = current.cause as PgError | undefined;
  }
  return false;
}

/** The household's resource of a kind, if it has one switched on. */
export async function findResource(householdId: string, kind: Resource["kind"]) {
  const [found] = await db
    .select()
    .from(resource)
    .where(and(eq(resource.householdId, householdId), eq(resource.kind, kind), eq(resource.enabled, true)))
    .orderBy(asc(resource.createdAt))
    .limit(1);
  return found ?? null;
}

/** The household's switched-on resources of these kinds, in a stable order. */
export async function listEnabled(householdId: string, kinds: Resource["kind"][]) {
  const all = await listResources(householdId);
  return all.filter((candidate) => candidate.enabled && kinds.includes(candidate.kind));
}

/** One resource by id, only if it belongs to this household and is switched on. */
export async function findResourceById(householdId: string, resourceId: string) {
  const [found] = await db
    .select()
    .from(resource)
    .where(and(eq(resource.id, resourceId), eq(resource.householdId, householdId), eq(resource.enabled, true)))
    .limit(1);
  return found ?? null;
}

/** Every resource of the household, switched on or not, in a stable order. */
export async function listResources(householdId: string) {
  const order = { shower: 0, washer: 1, dryer: 2 } as const;
  const rows = await db.select().from(resource).where(eq(resource.householdId, householdId));
  return rows.sort((x, y) => order[x.kind] - order[y.kind] || x.createdAt.getTime() - y.createdAt.getTime());
}

const dayRange = (day: string, timeZone: string) =>
  [instantInZone(day, 0, timeZone), instantInZone(addDays(day, 1), 0, timeZone)] as const;

/** Bookings of a resource on one day, with who made them. */
export async function listDayBookings(resourceId: string, householdId: string, day: string, timeZone: string) {
  const [from, to] = dayRange(day, timeZone);
  return db
    .select({
      id: booking.id,
      userId: booking.userId,
      startsAt: booking.startsAt,
      endsAt: booking.endsAt,
      name: user.name,
      colour: membership.colour,
    })
    .from(booking)
    .innerJoin(user, eq(booking.userId, user.id))
    .innerJoin(membership, and(eq(membership.userId, booking.userId), eq(membership.householdId, booking.householdId)))
    .where(
      and(
        eq(booking.resourceId, resourceId),
        eq(booking.householdId, householdId),
        gte(booking.startsAt, from),
        lt(booking.startsAt, to),
      ),
    )
    .orderBy(asc(booking.startsAt));
}

/**
 * A person's bookings of the household's other resources of one kind, in a stretch of
 * time. Used so the daily limit counts across all showers, not per shower.
 */
export async function listOwnElsewhere(
  executor: Pick<typeof db, "select">,
  input: { householdId: string; userId: string; kind: Resource["kind"]; exceptResourceId: string; from: Date; to: Date },
) {
  return executor
    .select({ startsAt: booking.startsAt, endsAt: booking.endsAt, name: resource.name })
    .from(booking)
    .innerJoin(resource, eq(booking.resourceId, resource.id))
    .where(
      and(
        eq(booking.householdId, input.householdId),
        eq(booking.userId, input.userId),
        eq(resource.kind, input.kind),
        // A switched-off shower's bookings are cancelled with it; one left from before that
        // was so must not use up a ration nobody can see.
        eq(resource.enabled, true),
        ne(booking.resourceId, input.exceptResourceId),
        gte(booking.startsAt, input.from),
        lt(booking.startsAt, input.to),
      ),
    );
}

/** The same, for one day in the household's zone: what a booking screen needs for its hints. */
export async function listOwnElsewhereOn(householdId: string, userId: string, found: Resource, day: string, timeZone: string) {
  const [from, to] = dayRange(day, timeZone);
  const margin = 24 * 3_600_000;
  return listOwnElsewhere(db, {
    householdId,
    userId,
    kind: found.kind,
    exceptResourceId: found.id,
    from: new Date(from.getTime() - margin),
    to: new Date(to.getTime() + margin),
  });
}

/** A person's bookings that have not ended yet, soonest first. */
export async function listMyUpcoming(householdId: string, userId: string, now: Date) {
  return db
    .select({ id: booking.id, kind: resource.kind, startsAt: booking.startsAt, endsAt: booking.endsAt })
    .from(booking)
    .innerJoin(resource, eq(booking.resourceId, resource.id))
    .where(and(eq(booking.householdId, householdId), eq(booking.userId, userId), gt(booking.endsAt, now), eq(resource.enabled, true)))
    .orderBy(asc(booking.startsAt))
    .limit(20);
}

/** Everyone's bookings that start in a stretch of time, for the calendar. */
export async function listBookingsBetween(householdId: string, from: Date, to: Date) {
  return db
    .select({ id: booking.id, userId: booking.userId, kind: resource.kind, name: resource.name, startsAt: booking.startsAt, endsAt: booking.endsAt })
    .from(booking)
    .innerJoin(resource, eq(booking.resourceId, resource.id))
    .where(and(eq(booking.householdId, householdId), gte(booking.startsAt, from), lt(booking.startsAt, to), eq(resource.enabled, true)))
    .orderBy(asc(booking.startsAt))
    .limit(600);
}

export type BookResult = { ok: true } | { ok: false; reason: Refusal | "not-found" };

/**
 * Book one slot. The rules are checked inside a transaction, and the database's
 * exclusion constraint catches the case where two people press Book at once.
 */
export async function bookSlot(input: {
  userId: string;
  householdId: string;
  /** Unused: the zone is read again under the lock, in case an admin just changed it. */
  timeZone?: string;
  /** Must have been loaded for this household, for example with findResource. */
  resource: Resource;
  startsAt: Date;
  now?: Date;
}): Promise<BookResult> {
  const { userId, householdId, resource: asked, startsAt, now = new Date() } = input;
  const resourceId = asked.id;
  if (asked.householdId !== householdId) return { ok: false, reason: "not-found" };
  try {
    return await db.transaction(async (tx): Promise<BookResult> => {
      // Rule and time zone changes lock the household. Sharing that lock means a booking
      // is checked against the rules as they are now, not as they were when the screen
      // was drawn, and none slips in while an admin's change is cancelling the misfits.
      const [home] = await tx.select({ timeZone: household.timeZone }).from(household).where(eq(household.id, householdId)).for("share");
      if (!home) return { ok: false, reason: "not-found" };
      const timeZone = home.timeZone;
      const sameKind = await tx
        .select()
        .from(resource)
        .where(and(eq(resource.householdId, householdId), eq(resource.kind, asked.kind)));
      const current = sameKind.find((candidate) => candidate.id === resourceId);
      if (!current || !current.enabled) return { ok: false, reason: "not-found" };
      // The daily cap and "two in a row" are one rule for the kind, whichever one is pressed.
      const found = withKindRule(current, sameKind);

      // One attempt at a time per person and kind of thing, so two quick taps, even on
      // two different showers, cannot both slip under the daily limit.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${userId}:${householdId}:${found.kind}`}, 0))`);

      const slot = { startsAt, endsAt: new Date(startsAt.getTime() + found.slotMinutes * 60_000) };
      const [from, to] = dayRange(dayInZone(startsAt, timeZone), timeZone);
      // One slot length either side of the day, so a slot at midnight sees its neighbour.
      const margin = found.slotMinutes * 60_000;
      const dayBookings = await tx
        .select({ userId: booking.userId, startsAt: booking.startsAt, endsAt: booking.endsAt })
        .from(booking)
        .where(
          and(
            eq(booking.resourceId, resourceId),
            gte(booking.startsAt, new Date(from.getTime() - margin)),
            lt(booking.startsAt, new Date(to.getTime() + margin)),
          ),
        );

      const ownElsewhere = await listOwnElsewhere(tx, {
        householdId,
        userId,
        kind: found.kind,
        exceptResourceId: resourceId,
        from: new Date(from.getTime() - 24 * 3_600_000),
        to: new Date(to.getTime() + 24 * 3_600_000),
      });
      const refusal = refusalFor({ slot, rules: found, timeZone, now, dayBookings, userId, ownElsewhere });
      if (refusal) return { ok: false, reason: refusal };

      await tx.insert(booking).values({ resourceId, householdId, userId, ...slot });
      return { ok: true };
    });
  } catch (error) {
    if (isOverlap(error)) return { ok: false, reason: "taken" };
    throw error;
  }
}

/**
 * What a booking is a booking of: the kind decides which area it belongs to, and
 * whether the thing is still switched on. Only inside this household.
 */
export async function findBookingResource(householdId: string, bookingId: string) {
  const [found] = await db
    .select({ kind: resource.kind, enabled: resource.enabled, userId: booking.userId })
    .from(booking)
    .innerJoin(resource, eq(booking.resourceId, resource.id))
    .where(and(eq(booking.id, bookingId), eq(booking.householdId, householdId), eq(resource.householdId, householdId)))
    .limit(1);
  return found ?? null;
}

export type CancelResult = { ok: true } | { ok: false; reason: "gone" | "not-yours" | "ended" };

/**
 * Cancel your own booking, as long as it has not ended. A refusal says which it was:
 * the booking is gone (cancelled already, or never there), it is someone else's, or it
 * is over.
 */
export async function cancelBooking(input: {
  userId: string;
  householdId: string;
  bookingId: string;
  now?: Date;
}): Promise<CancelResult> {
  const { userId, householdId, bookingId, now = new Date() } = input;
  const [found] = await db
    .select({ userId: booking.userId, endsAt: booking.endsAt })
    .from(booking)
    .where(and(eq(booking.id, bookingId), eq(booking.householdId, householdId)))
    .limit(1);
  if (!found) return { ok: false, reason: "gone" };
  if (found.userId !== userId) return { ok: false, reason: "not-yours" };
  if (!canCancel(found, userId, now)) return { ok: false, reason: "ended" };

  const removed = await db.delete(booking).where(and(eq(booking.id, bookingId), eq(booking.userId, userId))).returning({ id: booking.id });
  return removed.length > 0 ? { ok: true } : { ok: false, reason: "gone" };
}

/**
 * An admin cancels someone else's booking that has not ended: for the roommate who
 * booked and then left town. The person is told, in the same transaction, who did it
 * and which slot it was. The caller has already checked that whoever asks is an admin.
 */
export async function cancelBookingFor(input: { adminId: string; householdId: string; bookingId: string; now?: Date }): Promise<CancelResult> {
  const { adminId, householdId, bookingId, now = new Date() } = input;
  return db.transaction(async (tx): Promise<CancelResult> => {
    const [home] = await tx.select({ timeZone: household.timeZone }).from(household).where(eq(household.id, householdId)).for("share");
    const [found] = await tx
      .select({ userId: booking.userId, startsAt: booking.startsAt, endsAt: booking.endsAt, name: resource.name, kind: resource.kind })
      .from(booking)
      .innerJoin(resource, eq(booking.resourceId, resource.id))
      .where(and(eq(booking.id, bookingId), eq(booking.householdId, householdId)))
      .for("update", { of: booking });
    if (!home || !found) return { ok: false, reason: "gone" };
    if (found.endsAt <= now) return { ok: false, reason: "ended" };
    await tx.delete(booking).where(eq(booking.id, bookingId));
    await tell(tx, {
      householdId,
      to: found.userId,
      actorId: adminId,
      kind: "booking-cancelled",
      data: { what: found.name, day: dayInZone(found.startsAt, home.timeZone), time: clockTime(found.startsAt, home.timeZone) },
      href: found.kind === "shower" ? "/shower" : "/laundry",
    });
    return { ok: true };
  });
}
