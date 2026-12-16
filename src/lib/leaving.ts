import { and, count, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/db";
import { booking, household, note } from "@/db/schema";
import { dinnerDutiesOf } from "@/lib/dinner/service";
import { listExpenses } from "@/lib/expenses";
import { en, type Translate } from "@/lib/i18n";
import { formatAmount, myTotals, openDebts } from "@/lib/money";
import { dayInZone } from "@/lib/time";

// What moving out does, said before it happens: on "Leave the household" and before an
// admin removes someone. The numbers are read when the screen is drawn; the removal
// itself works from what the database holds at that moment (see removeMember).

export type Leaving = {
  /** In øre: what they owe the others, and what the others owe them. Both stay after they leave. */
  owes: number;
  owed: number;
  /** Bookings not over yet, which are cancelled. */
  bookings: number;
  /** Dinners still to come that they cook or clean up for. */
  dinners: number;
  /** Things on the list they said they would buy. */
  claims: number;
  /** Things they ticked off and never entered a price for, which go back on the list. */
  ticks: number;
  /** Open to-dos given to them, which become anyone's. */
  todos: number;
};

const nothing: Leaving = { owes: 0, owed: 0, bookings: 0, dinners: 0, claims: 0, ticks: 0, todos: 0 };

/** What leaving would do, for everyone in the household at once (the Household screen lists them all). */
export async function leavingFor(householdId: string, userIds: readonly string[], now: Date): Promise<Map<string, Leaving>> {
  const [home] = await db.select({ timeZone: household.timeZone, simplify: household.simplifyDebts }).from(household).where(eq(household.id, householdId));
  if (!home) return new Map();
  const [expenses, bookings, dinner, todos] = await Promise.all([
    listExpenses(householdId, now),
    db.select({ userId: booking.userId, bookings: count() }).from(booking).where(and(eq(booking.householdId, householdId), gt(booking.endsAt, now))).groupBy(booking.userId),
    dinnerDutiesOf(householdId, dayInZone(now, home.timeZone)),
    db
      .select({ userId: note.assigneeId, todos: count() })
      .from(note)
      .where(and(eq(note.householdId, householdId), eq(note.isTask, true), isNull(note.doneAt)))
      .groupBy(note.assigneeId),
  ]);
  const debts = openDebts(expenses, home.simplify);
  const many = (list: readonly string[], userId: string) => list.filter((each) => each === userId).length;
  return new Map(
    userIds.map((userId) => {
      const money = myTotals(debts, userId);
      return [
        userId,
        {
          ...nothing,
          owes: money.owe,
          owed: money.owed,
          bookings: bookings.find((row) => row.userId === userId)?.bookings ?? 0,
          dinners: dinner.duties.filter((row) => row.cookId === userId || row.cleanerId === userId).length,
          claims: many(dinner.claims, userId),
          ticks: many(dinner.ticks, userId),
          todos: todos.find((row) => row.userId === userId)?.todos ?? 0,
        },
      ];
    }),
  );
}

/**
 * The same as lines to read, in the reader's language. Worded without "you" or a name,
 * so one set of lines serves the person leaving and the admin removing them; the
 * heading above them says who it is about.
 */
export function describeLeaving(leaving: Leaving, currency: string, t: Translate = en): string[] {
  const lines: string[] = [];
  if (leaving.owes > 0) lines.push(t`Owes ${formatAmount(leaving.owes, currency)}. The debt stays, with the name on it.`);
  if (leaving.owed > 0) lines.push(t`Is owed ${formatAmount(leaving.owed, currency)}. That stays owed too.`);
  if (leaving.owes === 0 && leaving.owed === 0) lines.push(t("Nothing is owed either way."));
  if (leaving.bookings > 0) lines.push(leaving.bookings === 1 ? t("1 upcoming booking is cancelled.") : t`${leaving.bookings} upcoming bookings are cancelled.`);
  if (leaving.dinners > 0) lines.push(leaving.dinners === 1 ? t("Cooking or cleaning up for 1 dinner is open again.") : t`Cooking or cleaning up for ${leaving.dinners} dinners is open again.`);
  if (leaving.claims > 0) lines.push(leaving.claims === 1 ? t("1 thing to buy goes back to nobody.") : t`${leaving.claims} things to buy go back to nobody.`);
  if (leaving.ticks > 0) lines.push(leaving.ticks === 1 ? t("1 thing ticked off but not paid for goes back on the list.") : t`${leaving.ticks} things ticked off but not paid for go back on the list.`);
  if (leaving.todos > 0) lines.push(leaving.todos === 1 ? t("1 to-do becomes anyone's.") : t`${leaving.todos} to-dos become anyone's.`);
  lines.push(t("Answers to what is coming up are removed."));
  return lines;
}
