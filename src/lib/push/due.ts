import { describeDinnerDay } from "@/lib/dinner/plan";
import { en, type Translate } from "@/lib/i18n";
import { addDays, clockTime, instantInZone, minutesInZone, shortDate } from "@/lib/time";

// Which reminders are due, as pure functions. Nothing here touches the database or sends
// anything: it takes what a household's dinners and cleaning turns look like and the
// time, and says who should be told what. See service.ts for the part that sends.
//
// Every reminder has a key. A key is sent to a person at most once, ever, so the key
// says exactly which occasion it is: "dinner:<id>:cook", "clean:<room>:<period>:start".

/** What a reminder is about, with the values its sentence needs. */
export type ReminderWhat =
  | { kind: "cook"; day: string; time: number; dish: string | null }
  | { kind: "dinner"; day: string; time: number; dish: string | null; cleansUp: boolean }
  | { kind: "answer"; day: string; time: number }
  | { kind: "turn"; room: string; lastDay: string; oneDay: boolean }
  | { kind: "last-day"; room: string };

export type Reminder = {
  userId: string;
  key: string;
  /** From when it is worth saying. */
  dueAt: Date;
  /** From when it is too late to say. */
  until: Date;
  /** The screen it opens. */
  href: string;
  what: ReminderWhat;
};

const HOUR = 3_600_000;
const DAY_SECONDS = 86_400;

/** How long before a dinner whoever cooks is reminded, and everyone who is in. */
export const COOK_AHEAD_HOURS = 3;
export const DINNER_AHEAD_HOURS = 1;
/** When, the day before, someone who has not answered is asked: minutes after midnight. */
export const ASK_AT = 18 * 60;
/** When a cleaning turn is brought up on its first and on its last day. */
export const CLEANING_AT = 9 * 60;
/** Nobody is woken: between these, a reminder waits for the morning if it can. */
export const QUIET_FROM = 22 * 60;
export const QUIET_UNTIL = 7 * 60;

export type DinnerFact = {
  id: string;
  /** YYYY-MM-DD in the household's zone. */
  day: string;
  /** Minutes after midnight. */
  time: number;
  cancelled: boolean;
  cookId: string | null;
  cleanerId: string | null;
  /** The dish that was decided, if one was. */
  dish: string | null;
  /** Everyone who answered "I'm in". */
  going: readonly string[];
  /** Everyone who answered at all. */
  answered: readonly string[];
};

/**
 * Reminders for a household's dinners.
 *
 * - Whoever cooks: three hours before.
 * - Everyone else who is in, and whoever cleans up: one hour before.
 * - Someone who has not answered: the evening before, and only when somebody is in, so
 *   a fixed dinner day nobody has touched asks nobody.
 */
export function dinnerReminders(input: { timeZone: string; memberIds: readonly string[]; dinners: readonly DinnerFact[] }): Reminder[] {
  const { timeZone, memberIds } = input;
  const lives = new Set(memberIds);
  const reminders: Reminder[] = [];
  for (const dinner of input.dinners) {
    if (dinner.cancelled) continue;
    const start = instantInZone(dinner.day, dinner.time, timeZone);
    const href = `/dinner/${dinner.id}`;
    const { day, time, dish } = dinner;
    const going = new Set(dinner.going.filter((id) => lives.has(id)));
    // Cooking or cleaning up makes you in.
    for (const id of [dinner.cookId, dinner.cleanerId]) if (id && lives.has(id)) going.add(id);

    for (const userId of going) {
      if (userId === dinner.cookId) {
        reminders.push({
          userId,
          key: `dinner:${dinner.id}:cook`,
          dueAt: new Date(start.getTime() - COOK_AHEAD_HOURS * HOUR),
          until: start,
          href,
          what: { kind: "cook", day, time, dish },
        });
      } else {
        reminders.push({
          userId,
          key: `dinner:${dinner.id}:soon`,
          dueAt: new Date(start.getTime() - DINNER_AHEAD_HOURS * HOUR),
          until: start,
          href,
          what: { kind: "dinner", day, time, dish, cleansUp: userId === dinner.cleanerId },
        });
      }
    }

    if (going.size === 0) continue;
    const answered = new Set(dinner.answered);
    for (const userId of memberIds) {
      if (going.has(userId) || answered.has(userId)) continue;
      reminders.push({
        userId,
        key: `dinner:${dinner.id}:answer`,
        dueAt: instantInZone(addDays(day, -1), ASK_AT, timeZone),
        until: start,
        href,
        what: { kind: "answer", day, time },
      });
    }
  }
  return reminders;
}

export type TurnFact = {
  areaId: string;
  name: string;
  period: number;
  /** First and last day of the turn, YYYY-MM-DD in the household's zone. */
  from: string;
  to: string;
  /** Whose turn it is, after any takeover. */
  assigneeId: string | null;
  done: boolean;
  /** They took it over themselves: they know. */
  takenOver: boolean;
  /** False while the rota's start day is still ahead. */
  started: boolean;
};

/**
 * Reminders for the cleaning turns that are running.
 *
 * - On the day a turn becomes yours.
 * - Again on its last day, if it is not done. A turn of one day has only the first.
 */
export function cleaningReminders(input: { timeZone: string; turns: readonly TurnFact[] }): Reminder[] {
  const { timeZone } = input;
  const reminders: Reminder[] = [];
  for (const turn of input.turns) {
    if (!turn.started || turn.done || !turn.assigneeId) continue;
    const oneDay = turn.from === turn.to;
    const dayAfter = instantInZone(addDays(turn.to, 1), 0, timeZone);
    const lastMorning = instantInZone(turn.to, CLEANING_AT, timeZone);
    const base = { userId: turn.assigneeId, href: "/cleaning" };
    if (!turn.takenOver) {
      reminders.push({
        ...base,
        key: `clean:${turn.areaId}:${turn.period}:start`,
        dueAt: instantInZone(turn.from, CLEANING_AT, timeZone),
        // From the last morning on, the other reminder says it.
        until: oneDay ? dayAfter : lastMorning,
        what: { kind: "turn", room: turn.name, lastDay: turn.to, oneDay },
      });
    }
    if (!oneDay) {
      reminders.push({
        ...base,
        key: `clean:${turn.areaId}:${turn.period}:last`,
        dueAt: lastMorning,
        until: dayAfter,
        what: { kind: "last-day", room: turn.name },
      });
    }
  }
  return reminders;
}

/**
 * How far ahead this run should look, in seconds, and what to remember for next time.
 *
 * The reminders are worked out whenever the route is called, and how often that is
 * depends on the plan: once a day on Vercel's Hobby plan, as often as every minute on
 * Pro. Nothing here assumes either. A run sends what falls due before the next run is
 * expected, and the next run is expected as far away as the last ones were: the longer
 * of the last two gaps, so one extra call by hand does not shorten the view. Called
 * once a day, that makes a morning summary of the day; called every ten minutes, each
 * reminder goes out within ten minutes of its time.
 */
export function lookAhead(now: Date, lastRanAt: Date | null, lastGapSeconds: number | null): { seconds: number; gapSeconds: number | null } {
  const gapSeconds = lastRanAt ? Math.max(0, Math.round((now.getTime() - lastRanAt.getTime()) / 1000)) : null;
  // With nothing to go by, assume a day: too early once is better than never.
  const longest = Math.max(gapSeconds ?? DAY_SECONDS, lastGapSeconds ?? DAY_SECONDS);
  // A little over, for a run that comes late. Never more than a day and a half: if the
  // runs stopped for a week, the first one back does not announce the week ahead.
  const seconds = Math.round(Math.min(Math.max(longest, 60), 1.5 * DAY_SECONDS) * 1.05);
  return { seconds, gapSeconds };
}

/**
 * The reminders to send in a run at `now`, out of everything that could be said.
 *
 * One is sent when it has not been sent, it is not too late, and its time has come or
 * comes before the next run. At night it waits for the morning, unless the next run
 * would be too late for it.
 */
export function dueNow(input: {
  reminders: readonly Reminder[];
  now: Date;
  /** How long until the next run is expected, from lookAhead. */
  aheadSeconds: number;
  timeZone: string;
  /** "userId key" for everything already sent. */
  sent: ReadonlySet<string>;
}): Reminder[] {
  const { now, timeZone, sent } = input;
  const nextRun = now.getTime() + input.aheadSeconds * 1000;
  const minutes = minutesInZone(now, timeZone);
  const night = minutes >= QUIET_FROM || minutes < QUIET_UNTIL;
  const seen = new Set<string>();
  return input.reminders.filter((reminder) => {
    const id = sentKey(reminder);
    if (sent.has(id) || seen.has(id)) return false;
    if (now.getTime() >= reminder.until.getTime()) return false;
    if (reminder.dueAt.getTime() >= nextRun) return false;
    if (night && nextRun < reminder.until.getTime()) return false;
    seen.add(id);
    return true;
  });
}

export const sentKey = (reminder: { userId: string; key: string }) => `${reminder.userId} ${reminder.key}`;

/** One reminder as a sentence, in the reader's language. `today` is the day it is read on. */
export function wordReminder(what: ReminderWhat, today: string, timeZone: string, t: Translate = en): string {
  if (what.kind === "turn") {
    return what.oneDay || what.lastDay <= today ? t`${what.room} is your turn today.` : t`${what.room} is your turn, until ${shortDate(what.lastDay, t)}.`;
  }
  if (what.kind === "last-day") return t`Last day for your turn: ${what.room}.`;
  const when = describeDinnerDay(what.day, today, t, true);
  const at = clockTime(instantInZone(what.day, what.time, timeZone), timeZone);
  if (what.kind === "answer") return t`Dinner ${when} at ${at}: are you in?`;
  if (what.kind === "cook") return what.dish ? t`You cook ${when} at ${at}: ${what.dish}.` : t`You cook dinner ${when} at ${at}.`;
  const dinner = what.dish ? t`Dinner ${when} at ${at}: ${what.dish}.` : t`Dinner ${when} at ${at}.`;
  return what.cleansUp ? `${dinner} ${t("You clean up after.")}` : dinner;
}

export type PushMessage = { title: string; body: string; url: string; tag: string };

/** How many reminders one message spells out before it says "and 2 more". */
export const MESSAGE_LINES = 4;

/**
 * What one person is sent for everything due in one run: a single message. One reminder
 * opens its own screen; several are listed, soonest first, and open Home.
 */
export function composeMessage(reminders: readonly Reminder[], householdName: string, today: string, timeZone: string, t: Translate = en): PushMessage {
  const sorted = [...reminders].sort((a, b) => a.until.getTime() - b.until.getTime() || a.key.localeCompare(b.key));
  const lines = sorted.slice(0, MESSAGE_LINES).map((reminder) => wordReminder(reminder.what, today, timeZone, t));
  const left = sorted.length - lines.length;
  if (left > 0) lines.push(left === 1 ? t("And 1 more.") : t`And ${left} more.`);
  const one = sorted.length === 1 ? sorted[0] : null;
  return {
    title: householdName,
    body: lines.join("\n"),
    url: one ? one.href : "/home",
    // A later message about the same thing replaces the earlier one on the phone.
    tag: one ? one.key : `summary:${today}`,
  };
}
