import { addDays, dayInZone, daysBetween, instantInZone } from "@/lib/time";

// The booking rules, as pure functions. The server runs them inside a transaction
// before every booking; screens may run them too, to explain why a slot is unavailable.

export type ResourceRules = {
  slotMinutes: number;
  /** Minutes after midnight in the household's zone. */
  opensAt: number;
  closesAt: number;
  maxPerDay: number;
  allowBackToBack: boolean;
  bookAheadDays: number;
};

export type Slot = { startsAt: Date; endsAt: Date };

export type Refusal =
  | "not-a-slot"
  | "over"
  | "too-far-ahead"
  | "taken"
  | "daily-limit"
  | "back-to-back"
  | "own-overlap";

/** Every slot of a day, in order. Slots that would run past closing time are left out. */
export function slotsForDay(day: string, rules: ResourceRules, timeZone: string): Slot[] {
  const opens = instantInZone(day, rules.opensAt, timeZone).getTime();
  const closes = instantInZone(day, rules.closesAt, timeZone).getTime();
  const length = rules.slotMinutes * 60_000;
  const slots: Slot[] = [];
  if (length <= 0) return slots;
  // Step in real elapsed time so a clock change never creates overlapping slots.
  for (let start = opens; start + length <= closes; start += length) {
    slots.push({ startsAt: new Date(start), endsAt: new Date(start + length) });
  }
  return slots;
}

/** The last day that can be booked today. */
export function lastBookableDay(now: Date, rules: ResourceRules, timeZone: string): string {
  return addDays(dayInZone(now, timeZone), rules.bookAheadDays);
}

type Check = {
  slot: Slot;
  rules: ResourceRules;
  timeZone: string;
  now: Date;
  /**
   * Bookings of this resource around the slot, by anyone: at least the slot's own day.
   * The server also passes the ones just before and after it, so that "not two in a
   * row" holds across midnight.
   */
  dayBookings: { userId: string; startsAt: Date; endsAt: Date }[];
  userId: string;
  /**
   * This person's bookings of the household's other showers (or other washers, or other
   * dryers) around the slot. The daily limit and "not two in a row" are about the
   * person, so they count across all of a kind: a second shower is not a second ration.
   */
  ownElsewhere?: Slot[];
};

/** The part of the rules that is about a person, not about one shower: one per kind. */
export type KindRule = Pick<ResourceRules, "maxPerDay" | "allowBackToBack">;

type RuleHolder = KindRule & { id: string; kind: string; createdAt: Date };

/**
 * The daily cap and "two in a row" for a kind (all showers; all washers; all dryers).
 * There is one rule per kind, and the first one created of that kind holds it. The
 * settings write it to every one of the kind, but reading it from one place is what
 * makes it the same whichever shower is pressed.
 */
export function kindRule(all: readonly RuleHolder[], kind: string): KindRule | null {
  const holder = all
    .filter((candidate) => candidate.kind === kind)
    .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime() || x.id.localeCompare(y.id))[0];
  return holder ? { maxPerDay: holder.maxPerDay, allowBackToBack: holder.allowBackToBack } : null;
}

/** A resource with its kind's rule in place of whatever its own row says. */
export function withKindRule<T extends RuleHolder>(found: T, all: readonly RuleHolder[]): T {
  return { ...found, ...(kindRule(all, found.kind) ?? {}) };
}

/**
 * The slot of this person's that the wanted slot would sit straight before or after,
 * and where it is when it is on another shower or machine. Null when there is a gap.
 */
export function neighbourOf(input: {
  slot: Slot;
  dayBookings: readonly { userId: string; startsAt: Date; endsAt: Date }[];
  userId: string;
  ownElsewhere?: readonly (Slot & { name?: string })[];
}): { startsAt: Date; elsewhere?: string } | null {
  const { slot, dayBookings, userId, ownElsewhere = [] } = input;
  const touches = (other: Slot) =>
    other.endsAt.getTime() === slot.startsAt.getTime() || other.startsAt.getTime() === slot.endsAt.getTime();
  const here = dayBookings.find((booking) => booking.userId === userId && touches(booking));
  if (here) return { startsAt: here.startsAt };
  const there = ownElsewhere.find(touches);
  return there ? { startsAt: there.startsAt, elsewhere: there.name } : null;
}

/** Why this person cannot book this slot, or null when they can. */
export function refusalFor({ slot, rules, timeZone, now, dayBookings, userId, ownElsewhere = [] }: Check): Refusal | null {
  const day = dayInZone(slot.startsAt, timeZone);
  const onGrid = slotsForDay(day, rules, timeZone).some(
    (candidate) =>
      candidate.startsAt.getTime() === slot.startsAt.getTime() &&
      candidate.endsAt.getTime() === slot.endsAt.getTime(),
  );
  if (!onGrid) return "not-a-slot";

  // A slot that has started can still be taken until it ends.
  if (slot.endsAt.getTime() <= now.getTime()) return "over";
  if (daysBetween(dayInZone(now, timeZone), day) > rules.bookAheadDays) return "too-far-ahead";

  const overlaps = (other: Slot) => other.startsAt < slot.endsAt && other.endsAt > slot.startsAt;
  if (dayBookings.some(overlaps)) return "taken";
  // Nobody is in two showers at once.
  if (ownElsewhere.some(overlaps)) return "own-overlap";

  const mine: Slot[] = [...dayBookings.filter((booking) => booking.userId === userId), ...ownElsewhere];
  const mineThatDay = mine.filter((booking) => dayInZone(booking.startsAt, timeZone) === day);
  if (mineThatDay.length >= rules.maxPerDay) return "daily-limit";

  const touches = (other: Slot) =>
    other.endsAt.getTime() === slot.startsAt.getTime() ||
    other.startsAt.getTime() === slot.endsAt.getTime();
  if (!rules.allowBackToBack && mine.some(touches)) return "back-to-back";

  return null;
}

/** A booking can be cancelled by its owner until it has ended. */
export function canCancel(booking: { userId: string; endsAt: Date }, userId: string, now: Date): boolean {
  return booking.userId === userId && booking.endsAt.getTime() > now.getTime();
}
