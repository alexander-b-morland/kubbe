import { clockTime, dayInZone, instantInZone, minutesInZone } from "@/lib/time";
import { slotsForDay, type ResourceRules, type Slot } from "./rules";

// What an admin's change does to bookings that are already made, as pure functions.
// The settings service runs them inside its locked transaction; the same answer words
// the question the admin is asked before anything is saved.

type Grid = Pick<ResourceRules, "slotMinutes" | "opensAt" | "closesAt">;

/** Is this booking exactly one slot of these rules: on the grid, inside the hours, the right length? */
export function fitsRules(booking: Slot, rules: Grid, timeZone: string): boolean {
  const day = dayInZone(booking.startsAt, timeZone);
  return slotsForDay(day, { ...rules, maxPerDay: 1, allowBackToBack: true, bookAheadDays: 0 }, timeZone).some(
    (slot) => slot.startsAt.getTime() === booking.startsAt.getTime() && slot.endsAt.getTime() === booking.endsAt.getTime(),
  );
}

/**
 * The bookings a change of slot length or hours cancels: the ones still to come that are
 * no longer a slot. A booking that has started is left alone, whatever the new rules say.
 */
export function noLongerFitting<T extends Slot>(bookings: readonly T[], rules: Grid, timeZone: string, now: Date): T[] {
  return bookings.filter((booking) => booking.startsAt.getTime() > now.getTime() && !fitsRules(booking, rules, timeZone));
}

/**
 * The same time on the clock, in another zone: 07:00 on Tuesday in Oslo becomes 07:00
 * on Tuesday in Kathmandu. `same` is false when the new zone has no such time that day
 * (the hour a clock change skips), so the time on screen could not stay what it was.
 */
export function reanchor(instant: Date, from: string, to: string): { instant: Date; same: boolean } {
  const day = dayInZone(instant, from);
  const minutes = minutesInZone(instant, from);
  // Seconds and below ride along, so a booking's length is untouched by rounding.
  const rest = instant.getTime() % 60_000;
  const moved = new Date(instantInZone(day, minutes, to).getTime() + rest);
  return { instant: moved, same: dayInZone(moved, to) === day && clockTime(moved, to) === clockTime(instant, from) };
}

export type ZoneBooking = Slot & { id: string; resourceId: string };

/**
 * What a change of time zone does to the bookings that have not ended. A change of zone
 * means the household was set up with the wrong one, so a booking still to come keeps
 * its time on the clock. It cannot be kept when the new zone has no such time, when it
 * would already be over, or when it would land on another booking of the same shower
 * (possible on the day a clock changes). Bookings under way stay where they are.
 */
export function planZoneChange<T extends ZoneBooking>(bookings: readonly T[], from: string, to: string, now: Date) {
  const moved: (T & { startsAt: Date; endsAt: Date })[] = [];
  const cancelled: T[] = [];
  const held = new Map<string, Slot[]>();
  const holdersOf = (resourceId: string) => {
    if (!held.has(resourceId)) held.set(resourceId, []);
    return held.get(resourceId)!;
  };
  const upcoming: T[] = [];
  for (const booking of bookings) {
    if (booking.endsAt.getTime() <= now.getTime()) continue;
    if (booking.startsAt.getTime() <= now.getTime()) holdersOf(booking.resourceId).push(booking);
    else upcoming.push(booking);
  }
  for (const booking of [...upcoming].sort((x, y) => x.startsAt.getTime() - y.startsAt.getTime())) {
    const start = reanchor(booking.startsAt, from, to);
    const slot = { startsAt: start.instant, endsAt: new Date(start.instant.getTime() + booking.endsAt.getTime() - booking.startsAt.getTime()) };
    const holders = holdersOf(booking.resourceId);
    const collides = holders.some((other) => other.startsAt < slot.endsAt && other.endsAt > slot.startsAt);
    if (!start.same || slot.endsAt.getTime() <= now.getTime() || collides) {
      cancelled.push(booking);
      continue;
    }
    holders.push(slot);
    moved.push({ ...booking, ...slot });
  }
  return { moved, cancelled };
}

/** "Jonas 3, Mei 4": whose bookings, and how many each, by name. */
export function whose(people: readonly { name: string }[]): string {
  const counts = new Map<string, number>();
  for (const person of people) counts.set(person.name, (counts.get(person.name) ?? 0) + 1);
  return [...counts]
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([name, total]) => `${name} ${total}`)
    .join(", ");
}
