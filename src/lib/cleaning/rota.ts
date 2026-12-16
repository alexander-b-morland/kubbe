import { addDays, daysBetween } from "@/lib/time";
import { en, type Translate } from "@/lib/i18n";

// The cleaning rota, as pure functions. Turns are never stored: who cleans what, and when,
// follows from each room's start day and interval and the order people joined in.
// Only the exceptions are stored: a turn that was done, and a turn someone took over.

export type RotaArea = {
  id: string;
  /** The first day of the room's first period, as YYYY-MM-DD in the household's zone. */
  startDay: string;
  intervalDays: number;
};

/** A weekly rhythm should run Monday to Sunday, so anchor those rooms to a Monday. */
export function startDayFor(today: string, intervalDays: number): string {
  if (intervalDays % 7 !== 0) return today;
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 is Sunday
  return addDays(today, -((weekday + 6) % 7));
}

/** Which period of the room a day falls in. Period 0 starts on the start day. */
export function periodOn(area: RotaArea, day: string): number {
  return Math.max(0, Math.floor(daysBetween(area.startDay, day) / area.intervalDays));
}

/** The first and last day of a period. */
export function periodDays(area: RotaArea, period: number): { from: string; to: string } {
  const from = addDays(area.startDay, period * area.intervalDays);
  return { from, to: addDays(from, area.intervalDays - 1) };
}

/**
 * Whose turn a period is. People take turns in the order they joined. Each room starts
 * the rotation one person further along, so one person does not get every room at once.
 * A period somebody took over belongs to them, as long as they still live there.
 */
export function assigneeFor(input: {
  period: number;
  /** The room's place among the household's rooms: 0 for the first, 1 for the second. */
  areaIndex: number;
  /** Member ids, in the order they joined. */
  memberIds: readonly string[];
  /** Who took this period over, if anyone. */
  takenBy?: string;
}): string | null {
  const { period, areaIndex, memberIds, takenBy } = input;
  if (memberIds.length === 0) return null;
  if (takenBy && memberIds.includes(takenBy)) return takenBy;
  return memberIds[(period + areaIndex) % memberIds.length];
}

/** How many days after a household is started its people are still arriving. */
export const GATHERING_DAYS = 7;

/**
 * Is the household still gathering? Rooms are usually added by whoever starts it, while
 * they are the only one there, so every first turn is theirs: nobody else exists to give
 * one to. Pinning those turns when the roommates then join would leave the founder with
 * every room for the first round. So for the first GATHERING_DAYS a join pins nothing
 * that is still to do: the rooms are dealt out between everyone who has arrived, each
 * room starting one person further along. After that, a turn under way never moves.
 */
export function stillGathering(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() < GATHERING_DAYS * 86_400_000;
}

/** The name two rooms may not share: without capitals or the spaces around it. */
export const roomKey = (name: string) => name.trim().toLowerCase();

export type TurnAction = "done" | "undo" | "take" | "give-back";
export type TurnRefusal = "not-started" | "not-yours" | "already-done" | "not-allowed";

/**
 * Whether someone may do something to the turn that is running, and if not, why.
 *
 * - Nothing can be done to a rota whose first turn has not begun.
 * - Only whoever holds the turn marks it done. Anyone else takes it over first
 *   ("I'll take it"), which makes them the holder: two presses on purpose, so the
 *   credit for a turn is never taken by accident or behind someone's back.
 * - A "done" is undone by whoever ticked it, by whoever holds the turn, or by an admin.
 * - A turn that is done stays with whoever has it: it is not taken over or given back.
 */
export function turnRefusal(input: {
  action: TurnAction;
  /** False while the rota's start day is still ahead. */
  started: boolean;
  /** Whose turn it is now, after any takeover. */
  holderId: string | null;
  /** Who marked it done, or null while it is not done. */
  doneBy: string | null;
  userId: string;
  isAdmin: boolean;
}): TurnRefusal | null {
  const { action, started, holderId, doneBy, userId, isAdmin } = input;
  if (!started) return "not-started";
  if (action === "done") return doneBy !== null || holderId === userId ? null : "not-yours";
  if (action === "undo") return doneBy === null || doneBy === userId || holderId === userId || isAdmin ? null : "not-allowed";
  return doneBy !== null ? "already-done" : null;
}

/** "Every week", "Every 2 weeks", "Every 3 days". */
export function describeInterval(intervalDays: number, t: Translate = en): string {
  if (intervalDays === 1) return t("Every day");
  if (intervalDays === 7) return t("Every week");
  if (intervalDays % 7 === 0) return t`Every ${intervalDays / 7} weeks`;
  return t`Every ${intervalDays} days`;
}

/** "Due today", "1 day left", "5 days left". */
export function describeDue(today: string, lastDay: string, t: Translate = en): string {
  const left = daysBetween(today, lastDay);
  if (left <= 0) return t("Due today");
  return left === 1 ? t("1 day left") : t`${left} days left`;
}
