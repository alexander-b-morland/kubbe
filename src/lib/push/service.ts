import { and, eq, gte, inArray, lt, lte } from "drizzle-orm";
import { db } from "@/db";
import { dinner, dinnerReply, dish, household, membership, profile, pushSubscription, reminderRun, reminderSent } from "@/db/schema";
import { getRota } from "@/lib/cleaning/service";
import { hasExtra } from "@/lib/extras";
import { isLocale, translator, type Translate } from "@/lib/i18n";
import { addDays, dayInZone } from "@/lib/time";
import { isPushEndpoint, type PushConfig } from "./config";
import { cleaningReminders, composeMessage, dinnerReminders, dueNow, lookAhead, sentKey, type PushMessage, type Reminder } from "./due";
import { sendPush, type PushResult, type PushTarget } from "./send";

// Reminders in the database: who asked to be reminded where, and sending what is due.
//
// A subscription belongs to one person on one browser. It follows the person, not the
// household: someone who moves keeps it and is simply reminded of nothing until they
// live somewhere again.

/** How many phones and computers one person can be reminded on. */
export const MAX_SUBSCRIPTIONS = 10;
/** How long it is remembered that a reminder went out. Nothing is reminded of that long after. */
const KEEP_SENT_DAYS = 60;

const KEY = /^[A-Za-z0-9_-]{16,200}$/;

/**
 * Remember this browser for this person. A browser has one subscription whoever is signed
 * in, so one that was someone else's becomes this person's: the last to ask on a shared
 * computer is the one reminded there.
 */
export async function saveSubscription(userId: string, input: { endpoint: unknown; p256dh: unknown; auth: unknown }): Promise<"ok" | "invalid" | "full"> {
  const { endpoint, p256dh, auth } = input;
  if (!isPushEndpoint(endpoint) || typeof p256dh !== "string" || typeof auth !== "string" || !KEY.test(p256dh) || !KEY.test(auth)) return "invalid";
  const mine = await db.select({ endpoint: pushSubscription.endpoint }).from(pushSubscription).where(eq(pushSubscription.userId, userId));
  if (mine.length >= MAX_SUBSCRIPTIONS && !mine.some((row) => row.endpoint === endpoint)) return "full";
  await db
    .insert(pushSubscription)
    .values({ userId, endpoint, p256dh, auth })
    .onConflictDoUpdate({ target: pushSubscription.endpoint, set: { userId, p256dh, auth, lastOkAt: null } });
  return "ok";
}

/** Forget this browser, if it is this person's. */
export async function removeSubscription(userId: string, endpoint: string) {
  await db.delete(pushSubscription).where(and(eq(pushSubscription.userId, userId), eq(pushSubscription.endpoint, endpoint)));
}

/** Forget every phone and computer of this person: what "Sign out everywhere" does. */
export async function removeSubscriptionsOf(userId: string) {
  await db.delete(pushSubscription).where(eq(pushSubscription.userId, userId));
}

/** Is this browser's subscription this person's? */
export async function hasSubscription(userId: string, endpoint: string): Promise<boolean> {
  const [found] = await db
    .select({ id: pushSubscription.id })
    .from(pushSubscription)
    .where(and(eq(pushSubscription.userId, userId), eq(pushSubscription.endpoint, endpoint)));
  return Boolean(found);
}

export type ReminderChoices = { dinners: boolean; cleaning: boolean };

export async function getChoices(userId: string): Promise<ReminderChoices> {
  const [found] = await db.select({ dinners: profile.remindDinners, cleaning: profile.remindCleaning }).from(profile).where(eq(profile.userId, userId));
  return found ?? { dinners: true, cleaning: true };
}

export async function saveChoices(userId: string, choices: ReminderChoices) {
  const values = { remindDinners: choices.dinners, remindCleaning: choices.cleaning };
  await db.insert(profile).values({ userId, ...values }).onConflictDoUpdate({ target: profile.userId, set: values });
}

type Sender = (target: PushTarget, message: PushMessage, ttlSeconds: number) => Promise<PushResult>;

/** Send one message to every phone and computer of a person. Subscriptions the browser dropped are forgotten. */
async function sendTo(targets: readonly (PushTarget & { id: string })[], message: PushMessage, ttlSeconds: number, send: Sender) {
  const results = await Promise.all(targets.map((target) => send(target, message, ttlSeconds)));
  const idsWith = (result: PushResult) => targets.filter((_, index) => results[index] === result).map((target) => target.id);
  const ok = idsWith("ok");
  const gone = idsWith("gone");
  if (ok.length > 0) await db.update(pushSubscription).set({ lastOkAt: new Date() }).where(inArray(pushSubscription.id, ok));
  if (gone.length > 0) await db.delete(pushSubscription).where(inArray(pushSubscription.id, gone));
  return { ok: ok.length, gone: gone.length, failed: results.length - ok.length - gone.length };
}

/** A message to try it out, sent to wherever this person switched reminders on. */
export async function sendTest(config: PushConfig, userId: string, householdName: string, t: Translate): Promise<"ok" | "none" | "failed"> {
  const targets = await db.select().from(pushSubscription).where(eq(pushSubscription.userId, userId));
  if (targets.length === 0) return "none";
  const message = { title: householdName, body: t("This is what a reminder looks like."), url: "/profile", tag: "test" };
  const result = await sendTo(targets, message, 300, (target, text, ttl) => sendPush(config, target, text, ttl));
  return result.ok > 0 ? "ok" : result.gone === targets.length ? "none" : "failed";
}

/** What a household's dinners today and tomorrow, and its running cleaning turns, give to remind of. */
async function remindersFor(home: typeof household.$inferSelect, memberIds: readonly string[], today: string, want: { dinners: boolean; cleaning: boolean }): Promise<Reminder[]> {
  const reminders: Reminder[] = [];
  if (want.dinners && hasExtra(home, "dinner")) {
    const dinners = await db
      .select()
      .from(dinner)
      .where(and(eq(dinner.householdId, home.id), gte(dinner.day, today), lte(dinner.day, addDays(today, 1)), eq(dinner.cancelled, false)));
    if (dinners.length > 0) {
      const ids = dinners.map((row) => row.id);
      const chosen = dinners.flatMap((row) => (row.chosenDishId ? [row.chosenDishId] : []));
      const [replies, dishes] = await Promise.all([
        db.select().from(dinnerReply).where(inArray(dinnerReply.dinnerId, ids)),
        chosen.length > 0 ? db.select({ id: dish.id, title: dish.title }).from(dish).where(inArray(dish.id, chosen)) : [],
      ]);
      reminders.push(
        ...dinnerReminders({
          timeZone: home.timeZone,
          memberIds,
          dinners: dinners.map((row) => {
            const answers = replies.filter((reply) => reply.dinnerId === row.id);
            return {
              id: row.id,
              day: row.day,
              time: row.time,
              cancelled: row.cancelled,
              cookId: row.cookId,
              cleanerId: row.cleanerId,
              dish: dishes.find((found) => found.id === row.chosenDishId)?.title ?? null,
              going: answers.filter((reply) => reply.going).map((reply) => reply.userId),
              answered: answers.map((reply) => reply.userId),
            };
          }),
        }),
      );
    }
  }
  if (want.cleaning && hasExtra(home, "cleaning")) {
    const rota = await getRota(home.id, today);
    reminders.push(
      ...cleaningReminders({
        timeZone: home.timeZone,
        turns: rota.map((row) => ({
          areaId: row.areaId,
          name: row.name,
          period: row.period,
          from: addDays(row.lastDay, 1 - row.intervalDays),
          to: row.lastDay,
          assigneeId: row.assignee?.userId ?? null,
          done: row.done !== null,
          takenOver: row.takenOver,
          started: row.startsOn === null,
        })),
      }),
    );
  }
  return reminders;
}

export type RunResult = {
  /** Households with someone to remind. */
  households: number;
  /** Reminders that went out, and the people they went to. */
  reminders: number;
  people: number;
  /** Subscriptions the browser had dropped, now forgotten. */
  gone: number;
  /** People whose message no push service took. Their reminders are tried again next time. */
  failed: number;
  /** How far ahead this run looked. */
  aheadSeconds: number;
};

/**
 * Work out what is due and send it. Safe to call as often or as seldom as you like, and
 * twice at once: a reminder is first written down as sent, and only whoever wrote it
 * down sends it.
 */
export async function runReminders(config: PushConfig, now: Date = new Date(), send: Sender = (target, message, ttl) => sendPush(config, target, message, ttl)): Promise<RunResult> {
  // When this was last done, to know how far ahead to look.
  const [last] = await db.select().from(reminderRun).where(eq(reminderRun.id, 1));
  const ahead = lookAhead(now, last?.ranAt ?? null, last?.gapSeconds ?? null);
  await db
    .insert(reminderRun)
    .values({ id: 1, ranAt: now, gapSeconds: ahead.gapSeconds })
    .onConflictDoUpdate({ target: reminderRun.id, set: { ranAt: now, gapSeconds: ahead.gapSeconds } });

  // Everyone who can be reached, with where they live and what they want.
  const rows = await db
    .select({
      target: pushSubscription,
      householdId: membership.householdId,
      locale: profile.locale,
      dinners: profile.remindDinners,
      cleaning: profile.remindCleaning,
    })
    .from(pushSubscription)
    .innerJoin(membership, eq(membership.userId, pushSubscription.userId))
    .leftJoin(profile, eq(profile.userId, pushSubscription.userId));
  const result: RunResult = { households: 0, reminders: 0, people: 0, gone: 0, failed: 0, aheadSeconds: ahead.seconds };

  const householdIds = [...new Set(rows.map((row) => row.householdId))];
  for (const householdId of householdIds) {
    const listeners = rows.filter((row) => row.householdId === householdId);
    const [home] = await db.select().from(household).where(eq(household.id, householdId));
    if (!home) continue;
    result.households++;
    const members = await db.select({ userId: membership.userId }).from(membership).where(eq(membership.householdId, householdId));
    const today = dayInZone(now, home.timeZone);
    const wants = (userId: string, kind: "dinners" | "cleaning") => listeners.some((row) => row.target.userId === userId && (row[kind] ?? true));
    const all = await remindersFor(home, members.map((member) => member.userId), today, {
      dinners: listeners.some((row) => row.dinners ?? true),
      cleaning: listeners.some((row) => row.cleaning ?? true),
    });
    const wanted = all.filter((reminder) => wants(reminder.userId, reminder.key.startsWith("clean:") ? "cleaning" : "dinners"));
    if (wanted.length === 0) continue;

    const already = await db
      .select({ userId: reminderSent.userId, key: reminderSent.key })
      .from(reminderSent)
      .where(and(inArray(reminderSent.userId, [...new Set(wanted.map((reminder) => reminder.userId))]), inArray(reminderSent.key, [...new Set(wanted.map((reminder) => reminder.key))])));
    const due = dueNow({ reminders: wanted, now, aheadSeconds: ahead.seconds, timeZone: home.timeZone, sent: new Set(already.map(sentKey)) });

    for (const userId of new Set(due.map((reminder) => reminder.userId))) {
      const mine = due.filter((reminder) => reminder.userId === userId);
      // Written down first. Of two runs at once, only one gets each row back.
      const claimed = await db
        .insert(reminderSent)
        .values(mine.map((reminder) => ({ userId, key: reminder.key, sentAt: now })))
        .onConflictDoNothing()
        .returning({ key: reminderSent.key });
      const keys = new Set(claimed.map((row) => row.key));
      const toSend = mine.filter((reminder) => keys.has(reminder.key));
      if (toSend.length === 0) continue;

      const targets = listeners.filter((row) => row.target.userId === userId);
      const locale = targets[0]?.locale;
      const message = composeMessage(toSend, home.name, today, home.timeZone, translator(isLocale(locale) ? locale : "en"));
      const lastChance = Math.max(...toSend.map((reminder) => reminder.until.getTime()));
      const sent = await sendTo(targets.map((row) => row.target), message, (lastChance - now.getTime()) / 1000, send);
      result.gone += sent.gone;
      if (sent.ok > 0) {
        result.people++;
        result.reminders += toSend.length;
      } else if (sent.failed > 0) {
        // Nothing got through, and not because the browser is gone: let the next run try.
        result.failed++;
        await db.delete(reminderSent).where(and(eq(reminderSent.userId, userId), inArray(reminderSent.key, [...keys])));
      }
    }
  }

  await db.delete(reminderSent).where(lt(reminderSent.sentAt, new Date(now.getTime() - KEEP_SENT_DAYS * 86_400_000)));
  return result;
}
