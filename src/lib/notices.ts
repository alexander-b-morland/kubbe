import { and, count, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { db, type Transaction } from "@/db";
import { membership, notice } from "@/db/schema";
import { en, type Translate } from "@/lib/i18n";
import { formatAmount } from "@/lib/money";
import { isDay, shortDate } from "@/lib/time";

// Notices: something that happened to one person while they were not looking, said as
// one sentence ("Kari made you an admin."). Home shows the ones not seen yet under "Since
// you last looked"; /home/changes lists the last weeks, seen or not.
//
// Whatever changes something of someone else's tells them: the change calls `tell`
// inside its own transaction, so the notice exists exactly when the change does. A new
// kind of notice is a name in NOTICE_KINDS, a topic in TOPIC_OF and a sentence in
// describeNotice; nothing else needs to know about it.
//
// What is not told: ordinary shared activity (someone booked their own shower, someone
// added milk to the list). A notice is about something that was the reader's.

export const NOTICE_KINDS = [
  "made-admin",
  "made-member",
  // Money: written by recordMoneyEvent for everyone a change touches.
  "expense-added",
  "expense-changed",
  "expense-removed",
  "repayment-recorded",
  "repayment-confirmed",
  "repayment-disputed",
  "repayment-removed",
  // An admin cancelled a booking of theirs, for example while they were away.
  "booking-cancelled",
  // An admin's change took bookings of theirs with it: a shower switched off, removed,
  // given other times, or the household's time zone changed. One notice per shower or machine.
  "bookings-cancelled",
  // A to-do they gave someone is anyone's again, because that person moved out.
  "todo-released",
  // A dinner they planned, cook, clean up after or are in for.
  "dinner-called-off",
  "dinner-back",
  // The dish of a dinner they planned or voted on.
  "dish-decided",
  "dish-reopened",
  // Something they added, said they would buy, or ticked off was taken off the list.
  "item-removed",
  // Their cleaning turn: taken over, handed back, done by whoever took it, unticked, dealt out again.
  "turn-taken",
  "turn-given-back",
  "turn-done",
  "turn-undone",
  "turn-yours",
  "turn-moved",
  // Who lives here.
  "member-joined",
  "member-left",
  "member-removed",
  // A happening they were in for was called off.
  "happening-removed",
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** The values a notice's sentence needs. Strings and numbers only: they are kept as they were. */
export type NoticeData = Record<string, string | number>;

export type Notice = typeof notice.$inferSelect;

/** How many notices Home is ever handed at once. */
export const MAX_NOTICES = 30;
/** How long a notice is kept. Older ones are cleared out as new ones are written. */
export const KEEP_DAYS = 60;
/** How many the full list shows on one page. */
export const PAGE_SIZE = 40;

const keptSince = (now: Date) => new Date(now.getTime() - KEEP_DAYS * 24 * 60 * 60_000);
const known = inArray(notice.kind, [...NOTICE_KINDS]);

// ---------------------------------------------------------------------------
// Topics. With many unseen notices, Home says "3 changes to what you owe" instead of
// three lines; the topic is what they are counted under.
// ---------------------------------------------------------------------------

export type NoticeTopic = "money" | "dinner" | "shopping" | "cleaning" | "booking" | "household" | "happenings" | "board";

const TOPIC_OF: Record<NoticeKind, NoticeTopic> = {
  "made-admin": "household",
  "made-member": "household",
  "expense-added": "money",
  "expense-changed": "money",
  "expense-removed": "money",
  "repayment-recorded": "money",
  "repayment-confirmed": "money",
  "repayment-disputed": "money",
  "repayment-removed": "money",
  "booking-cancelled": "booking",
  "bookings-cancelled": "booking",
  "todo-released": "board",
  "dinner-called-off": "dinner",
  "dinner-back": "dinner",
  "dish-decided": "dinner",
  "dish-reopened": "dinner",
  "item-removed": "shopping",
  "turn-taken": "cleaning",
  "turn-given-back": "cleaning",
  "turn-done": "cleaning",
  "turn-undone": "cleaning",
  "turn-yours": "cleaning",
  "turn-moved": "cleaning",
  "member-joined": "household",
  "member-left": "household",
  "member-removed": "household",
  "happening-removed": "happenings",
};

/** What a notice is counted under, or null for a kind this version does not know. */
export function topicOf(kind: string): NoticeTopic | null {
  return Object.hasOwn(TOPIC_OF, kind) ? TOPIC_OF[kind as NoticeKind] : null;
}

/** Up to this many unseen notices are each said in full on Home. */
export const UNGROUPED = 5;

export type NoticeLine<T> = { type: "one"; notice: T } | { type: "group"; topic: NoticeTopic; notices: T[] };

/**
 * The lines Home shows for the notices handed in (newest first). A few are each said in
 * full. With more than `UNGROUPED`, the ones about the same topic become one line with
 * a count, placed where the newest of them was; a topic with a single notice is still
 * said in full. Kinds this version does not know are left out.
 */
export function groupNotices<T extends { kind: string }>(notices: readonly T[], ungrouped = UNGROUPED): NoticeLine<T>[] {
  const readable = notices.filter((each) => topicOf(each.kind) !== null);
  if (readable.length <= ungrouped) return readable.map((each) => ({ type: "one", notice: each }));
  const lines: NoticeLine<T>[] = [];
  const groups = new Map<NoticeTopic, T[]>();
  for (const each of readable) {
    const topic = topicOf(each.kind)!;
    const group = groups.get(topic);
    if (group) {
      group.push(each);
      continue;
    }
    const started = [each];
    groups.set(topic, started);
    lines.push({ type: "group", topic, notices: started });
  }
  return lines.map((line) => (line.type === "group" && line.notices.length === 1 ? { type: "one", notice: line.notices[0] } : line));
}

/** A group of two or more as one line: "3 changes to what you owe or are owed". */
export function describeGroup(topic: NoticeTopic, total: number, t: Translate = en): string {
  switch (topic) {
    case "money":
      return t`${total} changes to what you owe or are owed`;
    case "dinner":
      return t`${total} changes to dinners you are part of`;
    case "shopping":
      return t`${total} things of yours were taken off the shopping list`;
    case "cleaning":
      return t`${total} changes to your cleaning turns`;
    case "booking":
      return t`${total} changes to your bookings`;
    case "household":
      return t`${total} changes in the household`;
    case "happenings":
      return t`${total} happenings you were in for were called off`;
    case "board":
      return t`${total} to-dos you gave someone are now for anyone`;
  }
}

/**
 * Tell one person, or several, that something happened. Whoever did it is never told
 * about their own action, and nobody is told twice.
 */
export async function tell(
  tx: Transaction,
  input: {
    householdId: string;
    /** Who to tell: one user id, or several. */
    to: string | readonly string[];
    /** Who did it. */
    actorId: string | null;
    kind: NoticeKind;
    data?: NoticeData;
    /** An address in the app that the notice leads to. */
    href?: string | null;
  },
) {
  const everyone = typeof input.to === "string" ? [input.to] : input.to;
  const asked = [...new Set(everyone)].filter((userId) => userId && userId !== input.actorId);
  if (asked.length === 0) return;
  // Only people who live here read Home. A name left on something by someone who moved
  // out (who added an item, who planned a dinner) is not somebody to tell.
  const here = await tx
    .select({ userId: membership.userId })
    .from(membership)
    .where(and(eq(membership.householdId, input.householdId), inArray(membership.userId, asked)));
  const readers = here.map((row) => row.userId);
  if (readers.length === 0) return;
  // What is too old to be shown is cleared out for the same people, as rate_limit clears its own.
  await tx.delete(notice).where(and(inArray(notice.userId, readers), lt(notice.createdAt, keptSince(new Date()))));
  await tx.insert(notice).values(
    readers.map((userId) => ({
      householdId: input.householdId,
      userId,
      actorId: input.actorId,
      kind: input.kind,
      data: input.data ?? {},
      href: input.href ?? null,
    })),
  );
}

/** A person's unseen notices in a household, newest first, at most MAX_NOTICES: what Home shows. */
export async function listUnseen(householdId: string, userId: string): Promise<Notice[]> {
  return db
    .select()
    .from(notice)
    .where(and(eq(notice.householdId, householdId), eq(notice.userId, userId), isNull(notice.seenAt), known))
    .orderBy(desc(notice.createdAt), desc(notice.id))
    .limit(MAX_NOTICES);
}

/** How many notices a person has not seen: the number on the Home tab. */
export async function countUnseen(householdId: string, userId: string): Promise<number> {
  const [row] = await db
    .select({ unseen: count() })
    .from(notice)
    .where(and(eq(notice.householdId, householdId), eq(notice.userId, userId), isNull(notice.seenAt), known));
  return row?.unseen ?? 0;
}

/**
 * One page of everything a person was told in the last KEEP_DAYS days, seen or not,
 * newest first. `more` says whether an older page exists.
 */
export async function listRecent(householdId: string, userId: string, page: number, now: Date = new Date()): Promise<{ notices: Notice[]; more: boolean }> {
  const rows = await db
    .select()
    .from(notice)
    .where(and(eq(notice.householdId, householdId), eq(notice.userId, userId), gte(notice.createdAt, keptSince(now)), known))
    .orderBy(desc(notice.createdAt), desc(notice.id))
    .limit(PAGE_SIZE + 1)
    .offset(page * PAGE_SIZE);
  return { notices: rows.slice(0, PAGE_SIZE), more: rows.length > PAGE_SIZE };
}

/** Take back notices that no longer hold: an item put back on the list was not removed after all. */
export async function untell(tx: Transaction, householdId: string, kind: NoticeKind, key: string, value: string) {
  await tx.delete(notice).where(and(eq(notice.householdId, householdId), eq(notice.kind, kind), sql`${notice.data}->>${key} = ${value}`));
}

/**
 * Mark a person's notices as seen: the ones named, or all of them up to a moment (the
 * newest one their screen showed). Only their own, only in this household.
 */
export async function markSeen(householdId: string, userId: string, ids?: readonly string[], upTo?: Date) {
  if (ids && ids.length === 0) return;
  await db
    .update(notice)
    .set({ seenAt: new Date() })
    .where(
      and(
        eq(notice.householdId, householdId),
        eq(notice.userId, userId),
        isNull(notice.seenAt),
        ids ? inArray(notice.id, [...ids]) : undefined,
        // The screen knows the moment to the millisecond, the database to the microsecond:
        // everything inside that millisecond was on the screen too.
        upTo ? lt(notice.createdAt, new Date(upTo.getTime() + 1)) : undefined,
      ),
    );
}

/** When someone leaves a household, or is removed, what they were told there goes with them. */
export async function forgetNotices(tx: Transaction, householdId: string, userId: string) {
  await tx.delete(notice).where(and(eq(notice.householdId, householdId), eq(notice.userId, userId)));
}

/**
 * A notice as one sentence in the reader's language. `nameOf` turns a user id into a
 * name (or into "Someone who moved out"). Null for a kind this version does not know,
 * so a notice written by newer code is left out rather than shown wrongly.
 */
export function describeNotice(
  found: { kind: string; actorId: string | null; data: NoticeData; userId?: string },
  nameOf: (userId: string) => string,
  t: Translate = en,
): string | null {
  const actor = found.actorId ? nameOf(found.actorId) : t("Someone who moved out");
  // Money notices carry amounts in øre, the currency as it was, and people as ids.
  const data = found.data ?? {};
  const money = (key: string) => formatAmount(Number(data[key] ?? 0), String(data.currency ?? "kr"));
  const what = String(data.what ?? "");
  const from = String(data.from ?? "");
  const to = String(data.to ?? "");
  switch (found.kind as NoticeKind) {
    case "expense-added":
      if (data.paidBy === found.userId) return t`${actor} added ${what}, ${money("amount")}, as paid by you.`;
      return t`${actor} added ${what}, ${money("amount")}. Your part is ${money("part")}.`;
    case "expense-changed":
      if (Number(data.part ?? 0) > 0) return t`${actor} changed ${what}, ${money("amount")}. Your part is now ${money("part")}.`;
      return t`${actor} changed ${what}, ${money("amount")}. See what it does to what you owe.`;
    case "expense-removed":
      return t`${actor} removed ${what}, ${money("amount")}. It no longer counts.`;
    case "repayment-recorded":
      if (found.userId === from) {
        // Recorded by the person owed, it counts already. By an admin, it waits for the person owed.
        if (found.actorId === to) return t`${actor} recorded getting ${money("amount")} back from you.`;
        return t`${actor} recorded that you paid ${nameOf(to)} back ${money("amount")}. It counts once it is confirmed.`;
      }
      if (found.actorId === from) return t`${actor} says you have been paid back ${money("amount")}. Confirm it, or say it never arrived.`;
      return t`${actor} recorded that ${nameOf(from)} paid you back ${money("amount")}. Confirm it, or say it never arrived.`;
    case "repayment-confirmed":
      return t`${actor} confirmed getting ${money("amount")} back from you.`;
    case "repayment-disputed":
      return t`${actor} says your ${money("amount")} never arrived. It does not count, so you still owe it.`;
    case "repayment-removed":
      if (found.userId === from) return t`${actor} removed your repayment of ${money("amount")} to ${nameOf(to)}.`;
      return t`${actor} removed the repayment of ${money("amount")} from ${nameOf(from)} to you.`;
    case "booking-cancelled":
      // The day is kept as a date and worded for whoever reads it.
      return t`${actor} cancelled your booking of ${what}, ${isDay(data.day) ? shortDate(data.day, t) : ""} at ${String(data.time ?? "")}.`;
    case "bookings-cancelled": {
      const many = Number(data.count ?? 1);
      const day = isDay(data.day) ? shortDate(data.day, t) : "";
      const time = String(data.time ?? "");
      switch (data.why) {
        case "off":
          return many === 1
            ? t`${actor} switched off ${what}. Your booking ${day} at ${time} was cancelled.`
            : t`${actor} switched off ${what}. Your ${many} bookings were cancelled, the first ${day} at ${time}.`;
        case "removed":
          return many === 1
            ? t`${actor} removed ${what}. Your booking ${day} at ${time} went with it.`
            : t`${actor} removed ${what}. Your ${many} bookings went with it, the first ${day} at ${time}.`;
        case "zone":
          return many === 1
            ? t`${actor} changed the time zone. Your booking of ${what}, ${day} at ${time}, could not be kept.`
            : t`${actor} changed the time zone. ${many} of your bookings of ${what} could not be kept, the first ${day} at ${time}.`;
        default:
          return many === 1
            ? t`${actor} changed the times for ${what}. Your booking ${day} at ${time} no longer fits and was cancelled.`
            : t`${actor} changed the times for ${what}. ${many} of your bookings no longer fit and were cancelled, the first ${day} at ${time}.`;
      }
    }
    case "dinner-called-off":
      return t`${actor} called off dinner on ${isDay(data.day) ? shortDate(data.day, t) : ""}.`;
    case "dinner-back":
      return t`${actor} put dinner on ${isDay(data.day) ? shortDate(data.day, t) : ""} back on.`;
    case "dish-decided":
      return t`${actor} decided on ${String(data.dish ?? "")} for dinner on ${isDay(data.day) ? shortDate(data.day, t) : ""}.`;
    case "dish-reopened":
      return t`${actor} opened the vote again for dinner on ${isDay(data.day) ? shortDate(data.day, t) : ""}.`;
    case "item-removed":
      return t`${actor} took ${what} off the shopping list.`;
    case "turn-taken":
      return t`${actor} took over your turn: ${what}.`;
    case "turn-given-back":
      return t`${actor} gave your turn back to you: ${what}.`;
    case "turn-done":
      return t`${actor} did your turn: ${what}.`;
    case "turn-undone":
      return t`${actor} marked ${what} as not done after all.`;
    case "turn-yours":
      return t`${actor} dealt the turns out again. ${what} is yours now.`;
    case "turn-moved":
      return t`${actor} dealt the turns out again. ${what} is no longer yours.`;
    case "member-joined":
      return t`${String(data.who ?? "")} moved in.`;
    case "member-left":
      return t`${String(data.who ?? "")} moved out.`;
    case "member-removed":
      return t`${actor} removed ${String(data.who ?? "")} from the household.`;
    case "happening-removed":
      return t`${actor} called off ${what}, ${isDay(data.day) ? shortDate(data.day, t) : ""}.`;
    case "todo-released":
      return t`${String(data.who ?? "")} moved out, so the to-do "${what}" is now for anyone.`;
    case "made-admin":
      return t`${actor} made you an admin. You can now change the rules and who lives here.`;
    case "made-member":
      return t`${actor} took away your admin role. You can no longer change the rules or who lives here.`;
    default:
      return null;
  }
}
