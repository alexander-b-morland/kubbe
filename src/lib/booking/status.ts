import { clockTime, dayInZone, daysBetween, describeDay, instantInZone } from "@/lib/time";
import { slotsForDay, type ResourceRules } from "./rules";
import { en, type Translate } from "@/lib/i18n";

type BookedSlot = { userId: string; name: string; startsAt: Date; endsAt: Date };

/**
 * One line about a resource right now: who has it, or how long it is free.
 * `bookings` are today's bookings of the resource, in time order.
 */
export function describeNow(input: {
  rules: ResourceRules;
  bookings: readonly BookedSlot[];
  now: Date;
  timeZone: string;
  userId: string;
  t?: Translate;
}): string {
  const { rules, bookings, now, timeZone, userId, t = en } = input;
  const today = dayInZone(now, timeZone);
  const current = bookings.find((b) => b.startsAt <= now && b.endsAt > now);
  if (current) {
    return current.userId === userId ? t`Yours until ${clockTime(current.endsAt, timeZone)}` : t`${current.name} until ${clockTime(current.endsAt, timeZone)}`;
  }

  const opens = instantInZone(today, rules.opensAt, timeZone);
  if (now < opens) return t`Opens ${clockTime(opens, timeZone)}`;
  const slotsLeft = slotsForDay(today, rules, timeZone).some((slot) => slot.endsAt > now);
  if (!slotsLeft) return t("Closed for today");

  const next = bookings.find((b) => b.startsAt > now);
  if (next) return t`Free until ${clockTime(next.startsAt, timeZone)}`;
  // "All day" is the wrong thing to say when the day is nearly over.
  const closes = instantInZone(today, rules.closesAt, timeZone);
  const nearlyClosed = closes.getTime() - now.getTime() <= 3 * 3_600_000;
  return nearlyClosed ? t`Free until ${clockTime(closes, timeZone)}` : t("Free all day");
}

/** "07:00 today", "07:00 tomorrow", "07:00 on Thursday", and further off "07:00 on Sat 28 Nov". */
export function describeWhen(startsAt: Date, now: Date, timeZone: string, t: Translate = en): string {
  const time = clockTime(startsAt, timeZone);
  const day = dayInZone(startsAt, timeZone);
  const today = dayInZone(now, timeZone);
  if (day === today) return t`${time} today`;
  const tomorrow = dayInZone(new Date(instantInZone(today, 0, timeZone).getTime() + 36 * 3_600_000), timeZone);
  if (day === tomorrow) return t`${time} tomorrow`;
  const parts = describeDay(day, t);
  // Beyond a week, a weekday alone would be taken for the coming one.
  if (daysBetween(today, day) > 6) return t`${time} on ${`${parts.weekdayShort} ${parts.dayOfMonth} ${parts.monthShort}`}`;
  return t`${time} on ${parts.weekday}`;
}

/** "20-minute" or "2-hour": the one way a slot length is written, wherever it shows. */
export function describeSlotLength(minutes: number, t: Translate = en): string {
  return minutes % 60 === 0 ? t`${minutes / 60}-hour` : t`${minutes}-minute`;
}

/**
 * The rule line on a booking screen, as one sentence: "20-minute slots, up to 2 a day
 * each, not two in a row." Each case is a text of its own, so it reads right in either
 * language; it is never put together from an English half and a translated half.
 */
export function describeRule(rules: { slotMinutes: number; maxPerDay: number; allowBackToBack: boolean }, t: Translate = en): string {
  const length = describeSlotLength(rules.slotMinutes, t);
  // With one a day there is no second slot to put next to the first.
  if (rules.maxPerDay === 1) return t`${length} slots, one a day each.`;
  return rules.allowBackToBack ? t`${length} slots, up to ${rules.maxPerDay} a day each.` : t`${length} slots, up to ${rules.maxPerDay} a day each, not two in a row.`;
}

/** "20 minutes", "1 hour", "2 hours": a slot length as a choice in a list. */
export function describeDuration(minutes: number, t: Translate = en): string {
  return minutes < 60 ? t`${minutes} minutes` : minutes === 60 ? t("1 hour") : t`${minutes / 60} hours`;
}

/** Every half hour of a day as minutes after midnight, 00:00 to 24:00: what opening hours are picked from. */
export const HALF_HOURS: readonly number[] = Array.from({ length: 49 }, (_, index) => index * 30);

/** "06:00" from minutes after midnight. */
export function clockLabel(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * One line for several of the same thing, such as two showers. With one, it is that
 * one's own line. With more, it says how many are free right now.
 */
export function describeNowAcross(lines: readonly string[], t: Translate = en): string {
  if (lines.length === 0) return t("Switched off");
  if (lines.length === 1) return lines[0];
  // Every line about something free starts with the same word, in either language.
  const free = lines.filter((line) => line.startsWith(t("Free"))).length;
  if (free > 0) return t`${free} of ${lines.length} free`;
  // All closed, or all not open yet: they share one line.
  if (lines.every((line) => line === lines[0])) return lines[0];
  return t("All taken right now");
}

/**
 * Why a slot straight before or after one of your own is closed to you. When your slot
 * is on another shower or machine, say which: the sheet being looked at does not show it.
 */
export function describeGap(neighbour: { startsAt: Date; elsewhere?: string }, timeZone: string, t: Translate = en): string {
  return neighbour.elsewhere
    ? t`Leave a gap next to your ${clockTime(neighbour.startsAt, timeZone)} in ${neighbour.elsewhere}`
    : t("Leave a gap next to your slot");
}
