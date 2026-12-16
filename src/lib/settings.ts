import { createHash } from "node:crypto";
import { and, asc, count, eq, gt, inArray, ne } from "drizzle-orm";
import { db, type Transaction } from "@/db";
import { booking, cleaningArea, cleaningTakeover, happening, household, membership, removalNotice, resource, user } from "@/db/schema";
import { releaseTasks } from "@/lib/board";
import { forgetReplies } from "@/lib/happenings";
import { noLongerFitting, planZoneChange, reanchor } from "@/lib/booking/changes";
import { DEFAULT_BOOK_AHEAD_DAYS, DEFAULT_RESOURCES } from "@/lib/booking/defaults";
import { kindRule, type KindRule } from "@/lib/booking/rules";
import { pinCurrentTurns } from "@/lib/cleaning/service";
import { releaseDinnerDuties } from "@/lib/dinner/service";
import { rememberLeaver } from "@/lib/expenses";
import { generateJoinCode } from "@/lib/join-code";
import { MEMBER_COLOURS } from "@/lib/member-colours";
import { forgetNotices, tell } from "@/lib/notices";
import { MAX_PER_KIND, SLOT_LENGTHS } from "@/lib/settings-schema";
import { clockTime, dayInZone, isTimeZone } from "@/lib/time";

// Database changes behind the Household screen. Callers have already established
// who is asking and which household they are in (see requireHousehold).

export { MAX_PER_KIND, SLOT_LENGTHS };

/** What one shower or machine has of its own. The cap and "two in a row" belong to the kind: see setKindRule. */
export type ResourceSettings = {
  name: string;
  enabled: boolean;
  slotMinutes: number;
  opensAt: number;
  closesAt: number;
  bookAheadDays: number;
};

/**
 * A booking an admin's change cancelled, or would cancel. Whoever tells people about
 * it later needs who, which shower or machine, and when.
 */
export type CancelledBooking = { id: string; userId: string; name: string; resourceId: string; resourceName: string; start: Date };

/**
 * Tell each person whose bookings an admin's change took: one notice per person and
 * shower or machine, with how many went and when the first of them was. The times are
 * said in the zone they were booked in.
 */
async function tellCancelled(
  tx: Transaction,
  input: { householdId: string; actorId: string | null; cancelled: readonly CancelledBooking[]; why: "off" | "times" | "removed" | "zone"; timeZone: string; href?: Map<string, string> },
) {
  const groups = new Map<string, CancelledBooking[]>();
  for (const row of input.cancelled) {
    const key = `${row.userId}|${row.resourceId}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  if (groups.size === 0) return;
  const kinds = await tx.select({ id: resource.id, kind: resource.kind }).from(resource).where(eq(resource.householdId, input.householdId));
  for (const rows of groups.values()) {
    const first = rows.reduce((soonest, row) => (row.start < soonest.start ? row : soonest));
    const kind = kinds.find((each) => each.id === first.resourceId)?.kind;
    await tell(tx, {
      householdId: input.householdId,
      to: first.userId,
      actorId: input.actorId,
      kind: "bookings-cancelled",
      data: { what: first.resourceName, count: rows.length, day: dayInZone(first.start, input.timeZone), time: clockTime(first.start, input.timeZone), why: input.why },
      href: kind === "shower" ? "/shower" : kind ? "/laundry" : "/home",
    });
  }
}

/** A short mark of exactly what a question was about, so the answer applies only to that. */
function markOf(parts: readonly (string | number)[]): string {
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16);
}

/** Bookings of the household that have not ended, soonest first, with whose and of what. */
async function bookingsNotEnded(tx: Pick<Transaction, "select">, householdId: string, now: Date, resourceId?: string) {
  return tx
    .select({
      id: booking.id,
      userId: booking.userId,
      name: user.name,
      resourceId: booking.resourceId,
      resourceName: resource.name,
      startsAt: booking.startsAt,
      endsAt: booking.endsAt,
      createdAt: booking.createdAt,
    })
    .from(booking)
    .innerJoin(resource, eq(booking.resourceId, resource.id))
    .innerJoin(user, eq(booking.userId, user.id))
    .where(and(eq(booking.householdId, householdId), gt(booking.endsAt, now), resourceId ? eq(booking.resourceId, resourceId) : undefined))
    .orderBy(asc(booking.startsAt), asc(booking.id));
}

type NotEnded = Awaited<ReturnType<typeof bookingsNotEnded>>[number];
const asCancelled = (row: NotEnded): CancelledBooking => ({
  id: row.id,
  userId: row.userId,
  name: row.name,
  resourceId: row.resourceId,
  resourceName: row.resourceName,
  start: row.startsAt,
});

/** For the rules screen: each shower's and machine's bookings that have not ended. */
export async function listBookingsNotEnded(householdId: string, now: Date): Promise<CancelledBooking[]> {
  return (await bookingsNotEnded(db, householdId, now)).map(asCancelled);
}

export type ResourceChange =
  | { status: "gone" }
  /** Saved. `cancelled` are the bookings that went with it. */
  | { status: "saved"; cancelled: CancelledBooking[] }
  /** Not saved: these bookings would be cancelled, and the admin has not agreed to exactly that. */
  | { status: "ask"; cancelled: CancelledBooking[]; mark: string; reason: "off" | "length" | "hours" };

/**
 * Change one shower or machine. Bookings still to come that are no longer a slot (off
 * the new grid, outside the new hours, the wrong length), or all of them when it is
 * switched off, are cancelled in the same step. That only happens when `agreed` is the
 * mark of exactly those bookings, which the admin gets by being asked first; otherwise
 * nothing is saved and the answer says what to ask. A booking that has started stays.
 */
export async function updateResource(
  householdId: string,
  resourceId: string,
  settings: ResourceSettings,
  agreed?: string,
  now: Date = new Date(),
  actorId: string | null = null,
): Promise<ResourceChange> {
  return db.transaction(async (tx): Promise<ResourceChange> => {
    const locked = await lockHousehold(tx, householdId);
    if (!locked) return { status: "gone" };
    const [found] = await tx.select().from(resource).where(and(eq(resource.id, resourceId), eq(resource.householdId, householdId)));
    if (!found) return { status: "gone" };

    const notEnded = await bookingsNotEnded(tx, householdId, now, resourceId);
    const misfits = settings.enabled
      ? noLongerFitting(notEnded, settings, locked.timeZone, now)
      : notEnded.filter((row) => row.startsAt.getTime() > now.getTime());
    const cancelled = misfits.map(asCancelled);
    if (cancelled.length > 0) {
      const mark = markOf(cancelled.map((row) => row.id));
      if (agreed !== mark) {
        const reason = !settings.enabled ? "off" : settings.slotMinutes !== found.slotMinutes ? "length" : "hours";
        return { status: "ask", cancelled, mark, reason };
      }
      await tx.delete(booking).where(and(eq(booking.householdId, householdId), inArray(booking.id, cancelled.map((row) => row.id))));
      await tellCancelled(tx, { householdId, actorId, cancelled, why: settings.enabled ? "times" : "off", timeZone: locked.timeZone });
    }
    const { name, enabled, slotMinutes, opensAt, closesAt, bookAheadDays } = settings;
    await tx
      .update(resource)
      .set({ name, enabled, slotMinutes, opensAt, closesAt, bookAheadDays })
      .where(and(eq(resource.id, resourceId), eq(resource.householdId, householdId)));
    return { status: "saved", cancelled };
  });
}

type Kind = (typeof DEFAULT_RESOURCES)[number]["kind"];

/**
 * The daily cap and "two in a row" for all showers (or all washers, or all dryers).
 * It is one rule per kind, written to every one of the kind. Nothing is cancelled:
 * a lower cap only stops new bookings.
 */
export async function setKindRule(householdId: string, kind: Kind, rule: KindRule): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await lockHousehold(tx, householdId))) return false;
    const updated = await tx
      .update(resource)
      .set({ maxPerDay: rule.maxPerDay, allowBackToBack: rule.allowBackToBack })
      .where(and(eq(resource.householdId, householdId), eq(resource.kind, kind)))
      .returning({ id: resource.id });
    return updated.length > 0;
  });
}

/**
 * Add another shower, washing machine or dryer. It starts with the slot length and hours
 * of the one the household already has of that kind, since those were set on purpose,
 * and it comes under the kind's one rule for the daily cap and "two in a row".
 */
export async function addResource(householdId: string, kind: Kind): Promise<"ok" | "full"> {
  return db.transaction(async (tx) => {
    await lockHousehold(tx, householdId);
    const existing = await tx
      .select()
      .from(resource)
      .where(and(eq(resource.householdId, householdId), eq(resource.kind, kind)))
      .orderBy(resource.createdAt);
    if (existing.length >= MAX_PER_KIND) return "full";
    // Prefer one that is switched on: a switched-off one may never have been set up.
    const like = existing.find((other) => other.enabled) ?? existing[0];

    const defaults = DEFAULT_RESOURCES.find((candidate) => candidate.kind === kind)!;
    // "Shower 2", "Shower 3": the first number no other one is using.
    let number = existing.length + 1;
    while (existing.some((other) => other.name === `${defaults.name} ${number}`)) number++;
    await tx.insert(resource).values({
      ...defaults,
      householdId,
      name: existing.length === 0 ? defaults.name : `${defaults.name} ${number}`,
      enabled: true,
      bookAheadDays: DEFAULT_BOOK_AHEAD_DAYS,
      ...(like ? { slotMinutes: like.slotMinutes, opensAt: like.opensAt, closesAt: like.closesAt, bookAheadDays: like.bookAheadDays } : {}),
      ...(kindRule(existing, kind) ?? {}),
    });
    return "ok";
  });
}

export type ResourceRemoval =
  | { status: "last" | "gone" }
  /** Not removed: it does not have the number of bookings the admin was told. */
  | { status: "changed" }
  | { status: "removed"; cancelled: CancelledBooking[] };

/**
 * Remove a shower, washing machine or dryer, and its bookings with it. The last one
 * of a kind stays, so there is always something to switch on or off. `expected` is how
 * many bookings not yet over the admin was told would go: with another number, nothing
 * is removed.
 */
export async function removeResource(householdId: string, resourceId: string, expected: number, now: Date = new Date(), actorId: string | null = null): Promise<ResourceRemoval> {
  return db.transaction(async (tx): Promise<ResourceRemoval> => {
    const locked = await lockHousehold(tx, householdId);
    if (!locked) return { status: "gone" };
    const [found] = await tx
      .select({ kind: resource.kind })
      .from(resource)
      .where(and(eq(resource.id, resourceId), eq(resource.householdId, householdId)));
    if (!found) return { status: "gone" };
    const [same] = await tx
      .select({ total: count() })
      .from(resource)
      .where(and(eq(resource.householdId, householdId), eq(resource.kind, found.kind)));
    if (same.total <= 1) return { status: "last" };
    const cancelled = (await bookingsNotEnded(tx, householdId, now, resourceId)).map(asCancelled);
    if (cancelled.length !== expected) return { status: "changed" };
    // Told before it goes, while the database still knows whether it was a shower or a machine.
    await tellCancelled(tx, { householdId, actorId, cancelled, why: "removed", timeZone: locked.timeZone });
    await tx.delete(resource).where(and(eq(resource.id, resourceId), eq(resource.householdId, householdId)));
    return { status: "removed", cancelled };
  });
}

export async function renameHousehold(householdId: string, name: string) {
  await db.update(household).set({ name }).where(eq(household.id, householdId));
}

type PgError = { code?: string; cause?: unknown };

function isUniqueViolation(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error as PgError | undefined;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (current.code === "23505") return true;
    current = current.cause as PgError | undefined;
  }
  return false;
}

/** Replace the join code, so the old one and old invite links stop working. */
export async function replaceJoinCode(householdId: string) {
  // A new code can collide with another household's, however rarely: try a few.
  for (let attempt = 0; ; attempt++) {
    try {
      await db.update(household).set({ joinCode: generateJoinCode() }).where(eq(household.id, householdId));
      return;
    } catch (error) {
      if (!isUniqueViolation(error) || attempt === 4) throw error;
    }
  }
}

/**
 * Lock the household for the rest of the transaction. Everything that changes who is
 * in a household, or who is admin, takes this lock first. That makes the checks and
 * the change one step, so two people pressing at the same moment cannot both pass a
 * check that only one of them should (for example the last two admins both leaving).
 */
export async function lockHousehold(tx: Transaction, householdId: string) {
  const [locked] = await tx
    .select({ id: household.id, timeZone: household.timeZone })
    .from(household)
    .where(eq(household.id, householdId))
    .for("update");
  return locked ?? null;
}

async function otherAdmins(tx: Transaction, householdId: string, userId: string) {
  const [row] = await tx
    .select({ admins: count() })
    .from(membership)
    .where(and(eq(membership.householdId, householdId), eq(membership.role, "admin"), ne(membership.userId, userId)));
  return row.admins;
}

export type MemberChange =
  | { ok: true; householdDeleted?: boolean }
  | { ok: false; reason: "last-admin" | "not-found" };

/**
 * Make someone an admin, or an ordinary member again. Any admin can do either to any
 * other admin: there is no founder who cannot be demoted (the owner's decision). What
 * there is instead is that it never happens silently: whoever's role changed is told
 * who did it, in the same transaction as the change.
 */
export async function setMemberRole(householdId: string, userId: string, role: "admin" | "member", actorId: string | null = null): Promise<MemberChange> {
  return db.transaction(async (tx): Promise<MemberChange> => {
    if (!(await lockHousehold(tx, householdId))) return { ok: false, reason: "not-found" };
    const [target] = await tx
      .select({ role: membership.role })
      .from(membership)
      .where(and(eq(membership.householdId, householdId), eq(membership.userId, userId)));
    if (!target) return { ok: false, reason: "not-found" };
    if (target.role === "admin" && role === "member" && (await otherAdmins(tx, householdId, userId)) === 0) {
      return { ok: false, reason: "last-admin" };
    }
    if (target.role === role) return { ok: true };
    await tx
      .update(membership)
      .set({ role })
      .where(and(eq(membership.householdId, householdId), eq(membership.userId, userId)));
    await tell(tx, { householdId, to: userId, actorId, kind: role === "admin" ? "made-admin" : "made-member", href: "/settings" });
    return { ok: true };
  });
}

/**
 * Take someone out of the household: an admin removing a member, or a person leaving.
 * Their bookings there go with them. The last admin cannot go while others remain,
 * and when the last person leaves, the household is deleted.
 *
 * With `replaceCode`, the join code is replaced in the same step. An admin removing
 * someone else needs that: the person who was removed knows the old code.
 */
export async function removeMember(
  householdId: string,
  userId: string,
  /** `actorId` is the admin who removed them; leave it out when someone leaves by themselves. */
  options: { replaceCode: boolean; tellThem?: boolean; actorId?: string | null },
): Promise<MemberChange> {
  const result = await db.transaction(async (tx): Promise<MemberChange> => {
    const locked = await lockHousehold(tx, householdId);
    if (!locked) return { ok: false, reason: "not-found" };

    const [target] = await tx
      .select({ role: membership.role })
      .from(membership)
      .where(and(eq(membership.householdId, householdId), eq(membership.userId, userId)));
    if (!target) return { ok: false, reason: "not-found" };

    const [everyone] = await tx.select({ members: count() }).from(membership).where(eq(membership.householdId, householdId));
    if (everyone.members === 1) {
      // Deleting the household removes its memberships, resources, bookings and rooms.
      await tx.delete(household).where(eq(household.id, householdId));
      return { ok: true, householdDeleted: true };
    }
    if (target.role === "admin" && (await otherAdmins(tx, householdId, userId)) === 0) {
      return { ok: false, reason: "last-admin" };
    }

    // Keep everyone else's cleaning turn for this period where it is.
    await pinCurrentTurns(tx, householdId, dayInZone(new Date(), locked.timeZone));
    await tx.delete(booking).where(and(eq(booking.householdId, householdId), eq(booking.userId, userId)));
    const now = new Date();
    await releaseDinnerDuties(tx, householdId, userId, dayInZone(now, locked.timeZone));
    await forgetReplies(tx, householdId, userId, now);
    await releaseTasks(tx, householdId, userId);
    // Turns they took over, or that were pinned to them, would be theirs again if they
    // moved back in. Everyone else's are pinned above, so this moves nobody's turn.
    const rooms = await tx.select({ id: cleaningArea.id }).from(cleaningArea).where(eq(cleaningArea.householdId, householdId));
    if (rooms.length > 0) {
      await tx.delete(cleaningTakeover).where(and(eq(cleaningTakeover.userId, userId), inArray(cleaningTakeover.areaId, rooms.map((room) => room.id))));
    }
    // What they were told here ("Kari made you an admin") is no longer theirs to read.
    await forgetNotices(tx, householdId, userId);
    // Their debts stay behind, so their name does too.
    await rememberLeaver(tx, householdId, userId);
    await tx.delete(membership).where(and(eq(membership.householdId, householdId), eq(membership.userId, userId)));
    // The others hear that someone is gone. The name is kept in the notice, since the
    // person is no longer here to be looked up.
    const [gone] = await tx.select({ name: user.name }).from(user).where(eq(user.id, userId));
    const others = await tx.select({ userId: membership.userId }).from(membership).where(eq(membership.householdId, householdId));
    const removedBy = options.actorId && options.actorId !== userId ? options.actorId : null;
    await tell(tx, {
      householdId,
      to: others.map((other) => other.userId),
      actorId: removedBy,
      kind: removedBy ? "member-removed" : "member-left",
      data: { who: gone?.name ?? "" },
      href: "/settings",
    });
    // Removed by an admin, they would otherwise land on the start screen without knowing why.
    if (options.tellThem) {
      const [named] = await tx.select({ name: household.name }).from(household).where(eq(household.id, householdId));
      await tx
        .insert(removalNotice)
        .values({ userId, householdName: named.name })
        .onConflictDoUpdate({ target: removalNotice.userId, set: { householdName: named.name, createdAt: new Date() } });
    }
    return { ok: true };
  });

  if (result.ok && !result.householdDeleted && options.replaceCode) await replaceJoinCode(householdId);
  return result;
}

export async function setMemberColour(householdId: string, userId: string, colour: string): Promise<"ok" | "unknown" | "taken"> {
  if (!(MEMBER_COLOURS as readonly string[]).includes(colour)) return "unknown";
  // Two people in one colour cannot be told apart on the calendar. Only once every colour is in use may one repeat.
  const others = await db
    .select({ colour: membership.colour })
    .from(membership)
    .where(and(eq(membership.householdId, householdId), ne(membership.userId, userId)));
  const inUse = new Set(others.map((other) => other.colour));
  if (inUse.has(colour) && MEMBER_COLOURS.some((option) => !inUse.has(option))) return "taken";
  await db
    .update(membership)
    .set({ colour })
    .where(and(eq(membership.householdId, householdId), eq(membership.userId, userId)));
  return "ok";
}

/** Switch the household's extras on and off. Unknown keys are dropped. */
export async function setExtras(householdId: string, extras: string[]) {
  await db.update(household).set({ extras }).where(eq(household.id, householdId));
}

export type ZoneChange =
  | { status: "unknown" }
  /** Saved. `kept` bookings and `happenings` moved to the same time of day in the new zone. */
  | { status: "saved"; kept: number; happenings: number; cancelled: CancelledBooking[] }
  | { status: "ask"; kept: number; happenings: number; cancelled: CancelledBooking[]; mark: string };

/**
 * Change the household's time zone. A change means it was set up with the wrong one, so
 * what is still to come keeps its time on the clock: a 07:00 shower stays a 07:00 shower
 * and a 19:00 happening stays at 19:00, as a dinner (stored as a day and a time) does
 * anyway. Bookings that cannot be kept are cancelled (see planZoneChange). What has
 * started or is over is left alone.
 *
 * When anything is affected, nothing is saved unless `agreed` is the mark of exactly
 * this outcome, which the admin gets by being asked first.
 */
export async function setTimeZone(householdId: string, timeZone: string, agreed?: string, now: Date = new Date(), actorId: string | null = null): Promise<ZoneChange> {
  if (!isTimeZone(timeZone)) return { status: "unknown" };
  return db.transaction(async (tx): Promise<ZoneChange> => {
    const locked = await lockHousehold(tx, householdId);
    if (!locked) return { status: "unknown" };
    if (locked.timeZone === timeZone) return { status: "saved", kept: 0, happenings: 0, cancelled: [] };

    const notEnded = await bookingsNotEnded(tx, householdId, now);
    const plan = planZoneChange(notEnded, locked.timeZone, timeZone, now);
    const ahead = await tx
      .select({ id: happening.id, startsAt: happening.startsAt })
      .from(happening)
      .where(and(eq(happening.householdId, householdId), gt(happening.startsAt, now)))
      .orderBy(asc(happening.startsAt), asc(happening.id));
    const cancelled = plan.cancelled.map(asCancelled);
    const outcome = { kept: plan.moved.length, happenings: ahead.length, cancelled };

    if (plan.moved.length + cancelled.length + ahead.length > 0) {
      const mark = markOf([timeZone, "kept", ...plan.moved.map((row) => row.id), "cancelled", ...cancelled.map((row) => row.id), "happenings", ...ahead.map((row) => row.id)]);
      if (agreed !== mark) return { status: "ask", ...outcome, mark };
    }

    // Taken out and put back rather than updated one by one: on the way from one zone to
    // the other, a booking would pass over its neighbours, and the database refuses overlaps.
    const touched = [...plan.moved, ...plan.cancelled].map((row) => row.id);
    if (touched.length > 0) await tx.delete(booking).where(and(eq(booking.householdId, householdId), inArray(booking.id, touched)));
    if (plan.moved.length > 0) {
      await tx.insert(booking).values(
        plan.moved.map((row) => ({ id: row.id, resourceId: row.resourceId, householdId, userId: row.userId, startsAt: row.startsAt, endsAt: row.endsAt, createdAt: row.createdAt })),
      );
    }
    for (const row of ahead) {
      await tx
        .update(happening)
        .set({ startsAt: reanchor(row.startsAt, locked.timeZone, timeZone).instant })
        .where(and(eq(happening.id, row.id), eq(happening.householdId, householdId)));
    }
    await tx.update(household).set({ timeZone }).where(eq(household.id, householdId));
    await tellCancelled(tx, { householdId, actorId, cancelled, why: "zone", timeZone: locked.timeZone });
    return { status: "saved", ...outcome };
  });
}
