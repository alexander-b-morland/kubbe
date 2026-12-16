import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Transaction } from "@/db";
import { notice } from "@/db/schema";
import { en, type Translate } from "@/lib/i18n";
import { formatAmount } from "@/lib/money";
import { isDay, shortDate } from "@/lib/time";

// Notices: something that happened to one person while they were not looking, said as
// one sentence on Home ("Kari made you an admin.") until they have seen it.
//
// A change that someone else should hear about calls `tell` inside its own transaction,
// so the notice exists exactly when the change does. A new kind of notice is a name in
// NOTICE_KINDS and a sentence in describeNotice; nothing else needs to know about it.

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
  // A to-do they gave someone is anyone's again, because that person moved out.
  "todo-released",
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** The values a notice's sentence needs. Strings and numbers only: they are kept as they were. */
export type NoticeData = Record<string, string | number>;

export type Notice = typeof notice.$inferSelect;

/** How many notices Home is ever handed at once. */
export const MAX_NOTICES = 30;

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
  const readers = [...new Set(everyone)].filter((userId) => userId !== input.actorId);
  if (readers.length === 0) return;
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

/** A person's notices in a household: the ones not seen yet first, newest first, at most MAX_NOTICES. */
export async function listNotices(householdId: string, userId: string): Promise<Notice[]> {
  return db
    .select()
    .from(notice)
    .where(and(eq(notice.householdId, householdId), eq(notice.userId, userId)))
    .orderBy(sql`${notice.seenAt} is not null`, desc(notice.createdAt))
    .limit(MAX_NOTICES);
}

/** Mark a person's notices as seen: the ones named, or all of them. Only their own, only in this household. */
export async function markSeen(householdId: string, userId: string, ids?: readonly string[]) {
  if (ids && ids.length === 0) return;
  await db
    .update(notice)
    .set({ seenAt: new Date() })
    .where(and(eq(notice.householdId, householdId), eq(notice.userId, userId), isNull(notice.seenAt), ids ? inArray(notice.id, [...ids]) : undefined));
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
