import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { db, type Transaction } from "@/db";
import { expense, expenseEvent, expenseShare, formerMember, household, membership, profile, user } from "@/db/schema";
import {
  affectedBy,
  openDebts,
  repaymentProblem,
  repaymentState,
  sharesFor,
  type Debt,
  type MoneySnapshot,
  type RepaymentState,
  type Split,
} from "@/lib/money";
import { tell, type NoticeKind } from "@/lib/notices";
import { lockHousehold } from "@/lib/settings";

// Expenses, repayments and their history. Callers have already established who is
// asking and which household they are in (see requireExtra).
//
// Every change to the money goes through recordMoneyEvent, in the same transaction as
// the change itself. That is the one place to hook in anything that must follow a
// change (telling the people it affects, for one).

export const MAX_EXPENSES = 5000;
/** How many lines of history the screen shows at a time. */
export const HISTORY_PAGE = 30;

type Executor = typeof db | Transaction;

export type MoneyEventKind = "added" | "changed" | "removed" | "repaid" | "confirmed" | "disputed";

/**
 * Keep what happened: who did what to which expense or repayment, as it was before and
 * after, and tell the people it affects (everyone who paid or shares it, before or
 * after, except whoever did it) with a notice on Home. All writes to the money end here.
 */
export async function recordMoneyEvent(
  tx: Transaction,
  event: { householdId: string; expenseId: string; kind: MoneyEventKind; actorId: string; before: MoneySnapshot | null; after: MoneySnapshot | null },
): Promise<{ affected: string[] }> {
  const affected = affectedBy(event.before, event.after, event.actorId);
  await tx.insert(expenseEvent).values({ ...event, affected });

  // Only people who live here read Home. Someone who moved out sees what is left on the start screen.
  const readers = await membersAmong(event.householdId, affected, tx);
  const now = event.after ?? event.before;
  if (readers.length === 0 || !now) return { affected };
  const [place] = await tx.select({ currency: household.currency }).from(household).where(eq(household.id, event.householdId));
  const kind = noticeKindOf(event.kind, now.isSettlement);
  for (const reader of readers) {
    await tell(tx, {
      householdId: event.householdId,
      to: reader,
      actorId: event.actorId,
      kind,
      href: "/expenses",
      data: now.isSettlement
        ? { amount: now.amount, currency: place?.currency ?? "kr", from: now.paidBy, to: now.shares[0]?.userId ?? "" }
        : {
            what: now.description,
            amount: now.amount,
            currency: place?.currency ?? "kr",
            paidBy: now.paidBy,
            part: now.shares.find((share) => share.userId === reader)?.amount ?? 0,
          },
    });
  }
  return { affected };
}

function noticeKindOf(kind: MoneyEventKind, isRepayment: boolean): NoticeKind {
  if (kind === "repaid") return "repayment-recorded";
  if (kind === "confirmed") return "repayment-confirmed";
  if (kind === "disputed") return "repayment-disputed";
  if (kind === "removed") return isRepayment ? "repayment-removed" : "expense-removed";
  return kind === "added" ? "expense-added" : "expense-changed";
}

type Row = typeof expense.$inferSelect & { shares: { userId: string; amount: number }[] };

const snapshot = (row: Pick<Row, "description" | "amount" | "paidBy" | "shares" | "isSettlement">): MoneySnapshot => ({
  description: row.description,
  amount: row.amount,
  paidBy: row.paidBy,
  shares: row.shares.map(({ userId, amount }) => ({ userId, amount })),
  isSettlement: row.isSettlement,
});

async function withShares(executor: Executor, rows: (typeof expense.$inferSelect)[]): Promise<Row[]> {
  if (rows.length === 0) return [];
  const shares = await executor
    .select()
    .from(expenseShare)
    .where(inArray(expenseShare.expenseId, rows.map((row) => row.id)));
  return rows.map((row) => ({
    ...row,
    shares: shares.filter((share) => share.expenseId === row.id).map(({ userId, amount }) => ({ userId, amount })),
  }));
}

async function readBooks(executor: Executor, householdId: string, now: Date) {
  const rows = await executor.select().from(expense).where(eq(expense.householdId, householdId)).orderBy(desc(expense.createdAt));
  return (await withShares(executor, rows)).map((row) => ({
    ...row,
    /** Where a repayment stands right now. Always "confirmed" for an ordinary expense. */
    state: (row.isSettlement ? repaymentState(row.repaymentState, row.createdAt, now) : "confirmed") as RepaymentState,
  }));
}

export type BookRow = Awaited<ReturnType<typeof readBooks>>[number];

/** Every expense and repayment of the household with its shares, newest first. */
export async function listExpenses(householdId: string, now: Date) {
  return readBooks(db, householdId, now);
}

/** One expense of this household with its shares, locked for the rest of the transaction. */
async function findExpense(tx: Transaction, householdId: string, expenseId: string): Promise<Row | null> {
  const rows = await tx
    .select()
    .from(expense)
    .where(and(eq(expense.id, expenseId), eq(expense.householdId, householdId)))
    .for("update");
  return (await withShares(tx, rows))[0] ?? null;
}

/** The ids among these that are members of the household, in the order they joined. */
export async function membersAmong(householdId: string, userIds: readonly string[], executor: Executor = db) {
  if (userIds.length === 0) return [];
  const rows = await executor
    .select({ userId: membership.userId })
    .from(membership)
    .where(and(eq(membership.householdId, householdId), inArray(membership.userId, [...userIds])))
    .orderBy(asc(membership.joinedAt), asc(membership.userId));
  return rows.map((row) => row.userId);
}

export type ExpenseInput = { paidBy: string; amount: number; description: string; split: Split };

/**
 * Who paid and each person's part, once everyone named is known to live here, nobody is
 * named twice and the parts add up. `alsoPayer` is someone who may stay the payer though
 * they have moved out: whoever paid the expense being corrected.
 */
async function checkExpense(executor: Executor, householdId: string, input: ExpenseInput, alsoPayer?: string) {
  const named = input.split.kind === "even" ? input.split.userIds : input.split.parts.map((part) => part.userId);
  if (new Set(named).size !== named.length) return "duplicate" as const;
  const [payers, inOrder] = await Promise.all([membersAmong(householdId, [input.paidBy], executor), membersAmong(householdId, named, executor)]);
  const payer = payers[0] ?? (alsoPayer === input.paidBy ? alsoPayer : undefined);
  if (!payer) return "nobody" as const;
  // Only people who live here share a cost. Someone named who does not is an error, never quietly dropped.
  if (inOrder.length !== named.length) return "nobody" as const;
  // When an amount does not divide evenly, whoever paid takes the odd øre, not a roommate.
  // The rest in the order they joined, so the odd unit lands the same way each time.
  const sharers = [...inOrder].sort((a, b) => Number(b === payer) - Number(a === payer));
  const shares = sharesFor(input.amount, input.split.kind === "even" ? { kind: "even", userIds: sharers } : input.split);
  if (shares === "empty") return "nobody" as const;
  if (shares === "mismatch") return "mismatch" as const;
  return { payer, shares };
}

/**
 * Record that someone paid for something, shared between some of the household. Anyone
 * may enter an expense for anyone; who entered it is kept and shown.
 */
export async function addExpense(householdId: string, createdBy: string, input: ExpenseInput): Promise<"ok" | "nobody" | "mismatch" | "duplicate" | "full"> {
  return db.transaction(async (tx) => {
    await lockHousehold(tx, householdId);
    const checked = await checkExpense(tx, householdId, input);
    if (typeof checked === "string") return checked;
    const [existing] = await tx.select({ expenses: count() }).from(expense).where(eq(expense.householdId, householdId));
    if (existing.expenses >= MAX_EXPENSES) return "full";
    await insertExpense(tx, { householdId, paidBy: checked.payer, createdBy, amount: input.amount, description: input.description }, checked.shares);
    return "ok";
  });
}

/** Store a new expense with its shares and its first line of history. Returns its id. */
export async function insertExpense(
  tx: Transaction,
  values: { householdId: string; paidBy: string; createdBy: string; amount: number; description: string },
  shares: { userId: string; amount: number }[],
): Promise<string> {
  const [created] = await tx.insert(expense).values(values).returning({ id: expense.id });
  await tx.insert(expenseShare).values(shares.map((share) => ({ expenseId: created.id, ...share })));
  await recordMoneyEvent(tx, {
    householdId: values.householdId,
    expenseId: created.id,
    kind: "added",
    actorId: values.createdBy,
    before: null,
    after: snapshot({ ...values, shares, isSettlement: false }),
  });
  return created.id;
}

/** An expense is its payer's, its enterer's and any admin's to change or remove. */
const mayChange = (row: Row, userId: string, isAdmin: boolean) => isAdmin || row.paidBy === userId || row.createdBy === userId;

/**
 * A repayment is the receiver's and any admin's to remove. Whoever paid may take it
 * back only while it does not count: waiting to be confirmed, or disputed.
 */
function mayRemoveRepayment(row: Row, userId: string, isAdmin: boolean, now: Date) {
  if (isAdmin || row.shares.some((share) => share.userId === userId)) return true;
  return row.paidBy === userId && repaymentState(row.repaymentState, row.createdAt, now) !== "confirmed";
}

/** How long the description of this expense is now, so correcting it may keep it that long. */
export async function descriptionLength(householdId: string, expenseId: string): Promise<number> {
  const [found] = await db
    .select({ description: expense.description })
    .from(expense)
    .where(and(eq(expense.id, expenseId), eq(expense.householdId, householdId)));
  return found?.description.length ?? 0;
}

/** Take an expense or a repayment back. An expense's shopping items return to "bought". */
export async function removeExpense(householdId: string, userId: string, expenseId: string, isAdmin: boolean, now: Date): Promise<"ok" | "gone" | "not-yours"> {
  return db.transaction(async (tx) => {
    await lockHousehold(tx, householdId);
    const found = await findExpense(tx, householdId, expenseId);
    if (!found) return "gone";
    if (!(found.isSettlement ? mayRemoveRepayment(found, userId, isAdmin, now) : mayChange(found, userId, isAdmin))) return "not-yours";
    await tx.delete(expense).where(eq(expense.id, expenseId));
    await recordMoneyEvent(tx, { householdId, expenseId, kind: "removed", actorId: userId, before: snapshot(found), after: null });
    return "ok";
  });
}

/** Correct an expense: what it was for, the amount, who paid and how it is shared. Not for repayments. */
export async function updateExpense(
  householdId: string,
  userId: string,
  expenseId: string,
  isAdmin: boolean,
  input: ExpenseInput,
): Promise<"ok" | "nobody" | "mismatch" | "duplicate" | "gone" | "not-yours" | "same"> {
  return db.transaction(async (tx) => {
    await lockHousehold(tx, householdId);
    const found = await findExpense(tx, householdId, expenseId);
    if (!found || found.isSettlement) return "gone";
    if (!mayChange(found, userId, isAdmin)) return "not-yours";
    const checked = await checkExpense(tx, householdId, input, found.paidBy);
    if (typeof checked === "string") return checked;
    const before = snapshot(found);
    const after = snapshot({ description: input.description, amount: input.amount, paidBy: checked.payer, shares: checked.shares, isSettlement: false });
    // Saving without changing anything is not a change: no "changed by", no line of history.
    if (JSON.stringify(sorted(before)) === JSON.stringify(sorted(after))) return "same";
    await tx
      .update(expense)
      .set({ paidBy: checked.payer, amount: input.amount, description: input.description, updatedBy: userId, updatedAt: new Date() })
      .where(eq(expense.id, expenseId));
    await tx.delete(expenseShare).where(eq(expenseShare.expenseId, expenseId));
    await tx.insert(expenseShare).values(checked.shares.map((share) => ({ expenseId, ...share })));
    await recordMoneyEvent(tx, { householdId, expenseId, kind: "changed", actorId: userId, before, after });
    return "ok";
  });
}

const sorted = (value: MoneySnapshot) => ({ ...value, shares: [...value.shares].sort((a, b) => a.userId.localeCompare(b.userId)) });

/**
 * One person paying another back, all of a debt or part of it. Stored as an expense
 * whose only share is the receiver's.
 *
 * It is two-sided. Recorded by the person owed, it counts at once. Recorded by anyone
 * else (the one who owes, or an admin), it waits for the person owed to confirm it.
 *
 * It applies to what was on screen: the household is locked, the debts are worked out
 * again, and the payment is recorded only while that much is still left to pay between
 * those two (what already waits to be confirmed is not left). So two presses record it
 * once, and nobody pays back more than is owed.
 */
export async function addRepayment(
  householdId: string,
  actorId: string,
  repayment: { from: string; to: string; amount: number; leftOnScreen: number },
  now: Date,
): Promise<"ok" | "pending" | "settled" | "changed" | "too-much"> {
  return db.transaction(async (tx) => {
    await lockHousehold(tx, householdId);
    const [settings] = await tx.select({ simplify: household.simplifyDebts }).from(household).where(eq(household.id, householdId));
    const debts = openDebts(await readBooks(tx, householdId, now), settings?.simplify ?? false);
    const problem = repaymentProblem(debts, repayment.from, repayment.to, repayment.amount, repayment.leftOnScreen);
    if (problem !== "ok") return problem;
    const confirmed = actorId === repayment.to;
    const [created] = await tx
      .insert(expense)
      .values({
        householdId,
        paidBy: repayment.from,
        createdBy: actorId,
        amount: repayment.amount,
        description: "Paid back",
        isSettlement: true,
        repaymentState: confirmed ? "confirmed" : "pending",
        ...(confirmed ? { answeredBy: actorId, answeredAt: now } : {}),
      })
      .returning({ id: expense.id });
    const shares = [{ userId: repayment.to, amount: repayment.amount }];
    await tx.insert(expenseShare).values({ expenseId: created.id, ...shares[0] });
    await recordMoneyEvent(tx, {
      householdId,
      expenseId: created.id,
      kind: "repaid",
      actorId,
      before: null,
      after: { description: "Paid back", amount: repayment.amount, paidBy: repayment.from, shares, isSettlement: true },
    });
    return confirmed ? "ok" : "pending";
  });
}

/**
 * The person owed answers a repayment: "I got it" or "I never got this". Only they can.
 * A disputed one does not count, and can still be confirmed if the money turns up. One
 * that already counts cannot be disputed; the person owed removes it instead.
 */
export async function answerRepayment(householdId: string, userId: string, expenseId: string, answer: "confirm" | "dispute", now: Date): Promise<"ok" | "gone" | "not-yours" | "already"> {
  return db.transaction(async (tx) => {
    await lockHousehold(tx, householdId);
    const found = await findExpense(tx, householdId, expenseId);
    if (!found || !found.isSettlement) return "gone";
    if (!found.shares.some((share) => share.userId === userId)) return "not-yours";
    const state = repaymentState(found.repaymentState, found.createdAt, now);
    if (answer === "confirm" ? found.repaymentState === "confirmed" : state !== "pending") return "already";
    await tx
      .update(expense)
      .set({ repaymentState: answer === "confirm" ? "confirmed" : "disputed", answeredBy: userId, answeredAt: now })
      .where(eq(expense.id, expenseId));
    await recordMoneyEvent(tx, { householdId, expenseId, kind: answer === "confirm" ? "confirmed" : "disputed", actorId: userId, before: snapshot(found), after: snapshot(found) });
    return "ok";
  });
}

/** Show debts as the fewest payments across the household, or pair by pair. */
export async function setSimplifyDebts(householdId: string, simplify: boolean) {
  await db.update(household).set({ simplifyDebts: simplify }).where(eq(household.id, householdId));
}

/** What happened to the money, newest first: one page more than asked for tells whether there is more. */
export async function listHistory(householdId: string, limit: number) {
  const rows = await db
    .select()
    .from(expenseEvent)
    .where(eq(expenseEvent.householdId, householdId))
    .orderBy(desc(expenseEvent.createdAt), desc(expenseEvent.id))
    .limit(limit + 1);
  return {
    events: rows.slice(0, limit).map((row) => ({ ...row, at: row.createdAt, before: row.before as MoneySnapshot | null, after: row.after as MoneySnapshot | null })),
    more: rows.length > limit,
  };
}

export type MoneyEvent = Awaited<ReturnType<typeof listHistory>>["events"][number];

// ---------------------------------------------------------------------------
// People who moved out. Their debts stay, with their name.
// ---------------------------------------------------------------------------

/**
 * Keep the name and look of someone who is about to leave a household. Call it inside
 * the transaction that removes their membership, before the membership is deleted.
 */
export async function rememberLeaver(tx: Transaction, householdId: string, userId: string) {
  const [leaver] = await tx
    .select({ name: user.name, colour: membership.colour, avatar: profile.avatar })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .leftJoin(profile, eq(profile.userId, membership.userId))
    .where(and(eq(membership.householdId, householdId), eq(membership.userId, userId)));
  if (!leaver) return;
  await tx
    .insert(formerMember)
    .values({ householdId, userId, ...leaver })
    .onConflictDoUpdate({ target: [formerMember.householdId, formerMember.userId], set: { ...leaver, leftAt: new Date() } });
}

/** Everyone who used to live here and does not now. */
export async function listFormerMembers(householdId: string) {
  return db
    .select({ userId: formerMember.userId, name: formerMember.name, colour: formerMember.colour, avatar: formerMember.avatar, leftAt: formerMember.leftAt })
    .from(formerMember)
    .where(
      and(
        eq(formerMember.householdId, householdId),
        sql`not exists (select 1 from ${membership} where ${membership.householdId} = ${formerMember.householdId} and ${membership.userId} = ${formerMember.userId})`,
      ),
    );
}

export type LeftBehind = {
  householdId: string;
  householdName: string;
  currency: string;
  /** What this person still owes there, and is still owed, each with the other person's name. */
  owe: (Debt & { name: string })[];
  owed: (Debt & { name: string })[];
};

/**
 * What someone who moved out still owes and is owed in the households they left. Only
 * the lines they are one side of, and only the other person's name: nothing else of the
 * household is read out. Households where they are square are left out.
 */
export async function leftBehind(userId: string, now: Date): Promise<LeftBehind[]> {
  const places = await db
    .select({ householdId: household.id, householdName: household.name, currency: household.currency, simplify: household.simplifyDebts })
    .from(formerMember)
    .innerJoin(household, eq(household.id, formerMember.householdId))
    .where(eq(formerMember.userId, userId))
    .orderBy(desc(formerMember.leftAt));
  const result: LeftBehind[] = [];
  for (const place of places) {
    const debts = openDebts(await readBooks(db, place.householdId, now), place.simplify).filter((debt) => debt.from === userId || debt.to === userId);
    if (debts.length === 0) continue;
    const others = debts.map((debt) => (debt.from === userId ? debt.to : debt.from));
    const names = new Map<string, string>();
    for (const row of await db.select({ userId: formerMember.userId, name: formerMember.name }).from(formerMember).where(and(eq(formerMember.householdId, place.householdId), inArray(formerMember.userId, others)))) {
      names.set(row.userId, row.name);
    }
    // Someone who lives there now goes by the name they have now.
    for (const row of await db
      .select({ userId: membership.userId, name: user.name })
      .from(membership)
      .innerJoin(user, eq(user.id, membership.userId))
      .where(and(eq(membership.householdId, place.householdId), inArray(membership.userId, others)))) {
      names.set(row.userId, row.name);
    }
    const named = (debt: Debt, other: string) => ({ ...debt, name: names.get(other) ?? "" });
    result.push({
      householdId: place.householdId,
      householdName: place.householdName,
      currency: place.currency,
      owe: debts.filter((debt) => debt.from === userId).map((debt) => named(debt, debt.to)),
      owed: debts.filter((debt) => debt.to === userId).map((debt) => named(debt, debt.from)),
    });
  }
  return result;
}

/** Whether this expense is one the person may change, for showing the buttons. The service checks again. */
export function canChange(row: BookRow, userId: string, isAdmin: boolean, now: Date): boolean {
  return row.isSettlement ? mayRemoveRepayment(row, userId, isAdmin, now) : mayChange(row, userId, isAdmin);
}

/**
 * Everyone a debt here can be with: who lives here now, and who moved out. The ones who
 * moved out keep their name; `former` lets the screen say so.
 */
export async function listMoneyPeople(householdId: string) {
  const [current, former] = await Promise.all([
    db
      .select({ userId: membership.userId, name: user.name, colour: membership.colour, avatar: profile.avatar, joinedAt: membership.joinedAt })
      .from(membership)
      .innerJoin(user, eq(membership.userId, user.id))
      .leftJoin(profile, eq(profile.userId, user.id))
      .where(eq(membership.householdId, householdId)),
    listFormerMembers(householdId),
  ]);
  current.sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || a.userId.localeCompare(b.userId));
  return [
    ...current.map(({ userId, name, colour, avatar }) => ({ userId, name, colour, avatar, former: false })),
    ...former.map(({ userId, name, colour, avatar }) => ({ userId, name, colour, avatar, former: true })),
  ];
}
