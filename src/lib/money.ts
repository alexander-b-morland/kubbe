import { en, type Translate } from "@/lib/i18n";

// Money maths, as pure functions. Amounts are whole minor units (øre, cents): never
// fractions, so nothing is lost to rounding and every split adds up exactly.

/** "349", "349,50" or "349.5" as minor units. Null when it is not an amount. */
export function parseAmount(input: string): number | null {
  const text = input.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return amount > 0 ? amount : null;
}

/**
 * Why a text is not an amount, for saying what to fix. Null when it is one.
 * "zero" also covers an empty box.
 */
export function amountProblem(input: string): "empty" | "zero" | "negative" | "decimals" | "too-big" | "not-a-number" | null {
  const text = input.trim().replace(/\s/g, "").replace(",", ".");
  if (text === "") return "empty";
  if (/^-/.test(text)) return "negative";
  if (!/^\d+(\.\d*)?$/.test(text)) return "not-a-number";
  if (/\.\d{3,}$/.test(text)) return "decimals";
  if (text.split(".")[0].length > 7) return "too-big";
  return Number(text) > 0 ? null : "zero";
}

/** The sentence for each problem, ending in what to do. */
export const AMOUNT_MESSAGES: Record<NonNullable<ReturnType<typeof amountProblem>>, string> = {
  empty: "Enter an amount, like 349 or 349,50.",
  zero: "The amount must be more than 0.",
  negative: "The amount can't be negative. Enter what was paid.",
  decimals: "Use at most two decimals, like 349,50.",
  "too-big": "That is more than Kubbe keeps track of. Enter an amount under 10 million.",
  "not-a-number": "Enter an amount in numbers, like 349 or 349,50.",
};

/** "349 kr", "349,50 kr" or "24 000 kr": a comma for decimals, as the amount is typed, and a space between thousands. */
export function formatAmount(amount: number, currency: string): string {
  const absolute = Math.abs(amount);
  const whole = String(Math.floor(absolute / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
  const rest = absolute % 100;
  return `${whole}${rest ? `,${String(rest).padStart(2, "0")}` : ""} ${currency}`.trim();
}

/** Split an amount between people as evenly as whole units allow. The first ones get the odd units. */
export function splitEvenly(amount: number, userIds: readonly string[]): { userId: string; amount: number }[] {
  if (userIds.length === 0) return [];
  const base = Math.floor(amount / userIds.length);
  const extra = amount - base * userIds.length;
  return userIds.map((userId, index) => ({ userId, amount: base + (index < extra ? 1 : 0) }));
}

/** How a cost is shared: evenly between some people, or as an amount each. */
export type Split = { kind: "even"; userIds: readonly string[] } | { kind: "amounts"; parts: readonly { userId: string; amount: number }[] };

/**
 * Each person's part of a cost. "empty" when nobody shares it, "mismatch" when the
 * amounts typed in do not add up to the whole.
 */
export function sharesFor(amount: number, split: Split): { userId: string; amount: number }[] | "empty" | "mismatch" {
  if (split.kind === "even") return split.userIds.length === 0 ? "empty" : splitEvenly(amount, split.userIds);
  const parts = split.parts.filter((part) => part.amount > 0);
  if (parts.length === 0) return "empty";
  return parts.reduce((sum, part) => sum + part.amount, 0) === amount ? parts.map(({ userId, amount: part }) => ({ userId, amount: part })) : "mismatch";
}

/** What one person owes and is owed, out of the payments that make everyone square. */
export function mySettlements<T extends Transfer>(transfers: readonly T[], me: string): { owe: T[]; owed: T[] } {
  return { owe: transfers.filter((transfer) => transfer.from === me), owed: transfers.filter((transfer) => transfer.to === me) };
}

export type Entry = { paidBy: string; amount: number; shares: readonly { userId: string; amount: number }[] };

/**
 * Where everyone stands: positive means the flat owes you, negative means you owe.
 * Paying counts for you, your share of each expense counts against you.
 */
export function balances(entries: readonly Entry[]): Map<string, number> {
  const net = new Map<string, number>();
  const add = (userId: string, amount: number) => net.set(userId, (net.get(userId) ?? 0) + amount);
  for (const entry of entries) {
    add(entry.paidBy, entry.amount);
    for (const share of entry.shares) add(share.userId, -share.amount);
  }
  return net;
}

export type Transfer = { from: string; to: string; amount: number };

/**
 * The payments that would make everyone square: whoever owes most pays whoever is
 * owed most, and so on. This gives few payments, which is what people want.
 */
export function settleUp(net: ReadonlyMap<string, number>): Transfer[] {
  const owes = [...net].filter(([, amount]) => amount < 0).map(([userId, amount]) => ({ userId, amount: -amount }));
  const owed = [...net].filter(([, amount]) => amount > 0).map(([userId, amount]) => ({ userId, amount }));
  // Largest first; ties by id, so the same balances always give the same payments.
  const order = (a: { userId: string; amount: number }, b: { userId: string; amount: number }) =>
    b.amount - a.amount || a.userId.localeCompare(b.userId);
  owes.sort(order);
  owed.sort(order);

  const transfers: Transfer[] = [];
  let i = 0;
  let j = 0;
  while (i < owes.length && j < owed.length) {
    const amount = Math.min(owes[i].amount, owed[j].amount);
    if (amount > 0) transfers.push({ from: owes[i].userId, to: owed[j].userId, amount });
    owes[i].amount -= amount;
    owed[j].amount -= amount;
    if (owes[i].amount === 0) i++;
    if (owed[j].amount === 0) j++;
  }
  return transfers;
}

// ---------------------------------------------------------------------------
// Repayments. One person paying another back is an entry whose only share is the
// receiver's. It is two-sided: what the person who owes records is "pending" until the
// person owed confirms it, and counts for nothing if they dispute it.
// ---------------------------------------------------------------------------

/** A pending repayment nobody answered counts as confirmed after this many days. */
export const AUTO_CONFIRM_DAYS = 7;

export type RepaymentState = "pending" | "confirmed" | "disputed";

/**
 * The state of a repayment at a moment. Worked out when it is read, so nothing has to
 * run on a timer: a pending one becomes confirmed the moment it is old enough. Anything
 * the table does not know (and every row from before repayments had a state) is confirmed.
 */
export function repaymentState(stored: string, recordedAt: Date, now: Date): RepaymentState {
  if (stored === "disputed") return "disputed";
  if (stored !== "pending") return "confirmed";
  return now.getTime() - recordedAt.getTime() >= AUTO_CONFIRM_DAYS * 86_400_000 ? "confirmed" : "pending";
}

/** The day count left before a pending repayment counts by itself. At least 1 while it is pending. */
export function daysUntilConfirmed(recordedAt: Date, now: Date): number {
  return Math.max(1, Math.ceil((recordedAt.getTime() + AUTO_CONFIRM_DAYS * 86_400_000 - now.getTime()) / 86_400_000));
}

/** An entry as the books see it: an expense, or a repayment in some state. */
export type BookEntry = Entry & { isSettlement?: boolean; state?: RepaymentState };

/** The entries that count: every expense, and the repayments that are confirmed. */
export function counting<T extends BookEntry>(entries: readonly T[]): T[] {
  return entries.filter((entry) => !entry.isSettlement || (entry.state ?? "confirmed") === "confirmed");
}

/** The repayments still waiting for the person owed to answer. */
export function waiting<T extends BookEntry>(entries: readonly T[]): T[] {
  return entries.filter((entry) => entry.isSettlement && entry.state === "pending");
}

/**
 * How one entry moves the money between two people: positive means `other` owes `me`
 * that much more, negative that `me` owes `other` more. Nothing when the entry is not
 * between the two (one of them paid and the other shares it).
 */
export function between(entry: Entry, me: string, other: string): number {
  if (me === other) return 0;
  const share = (userId: string) => entry.shares.reduce((sum, part) => sum + (part.userId === userId ? part.amount : 0), 0);
  if (entry.paidBy === me) return share(other);
  if (entry.paidBy === other) return -share(me);
  return 0;
}

/**
 * Who owes whom, pair by pair: for every two people, what one owes the other once
 * what they paid for each other is set against each other. Nothing is passed on through
 * a third person, so nobody is told to pay someone they never shared anything with.
 * Largest first; ties by id, so the same books always give the same list.
 */
export function pairwiseDebts(entries: readonly Entry[]): Transfer[] {
  // Keyed by the pair in id order; positive means the second owes the first.
  const pairs = new Map<string, { a: string; b: string; amount: number }>();
  for (const entry of entries) {
    for (const share of entry.shares) {
      if (share.userId === entry.paidBy || share.amount === 0) continue;
      const [a, b] = entry.paidBy < share.userId ? [entry.paidBy, share.userId] : [share.userId, entry.paidBy];
      const pair = pairs.get(`${a}\u0000${b}`) ?? { a, b, amount: 0 };
      pair.amount += entry.paidBy === a ? share.amount : -share.amount;
      pairs.set(`${a}\u0000${b}`, pair);
    }
  }
  return [...pairs.values()]
    .filter((pair) => pair.amount !== 0)
    .map((pair) => (pair.amount > 0 ? { from: pair.b, to: pair.a, amount: pair.amount } : { from: pair.a, to: pair.b, amount: -pair.amount }))
    .sort((x, y) => y.amount - x.amount || x.from.localeCompare(y.from) || x.to.localeCompare(y.to));
}

/** A debt, and how much of it the one who owes says is already paid and waits to be confirmed. */
export type Debt = Transfer & { waiting: number };

/**
 * The debts to show: pair by pair, or (with "Simplify debts") the fewest payments that
 * make everyone square. Only what counts moves a debt; a pending repayment does not make
 * it smaller, it is shown beside it ("of which 150 kr waiting"), so nothing looks paid
 * before the person owed agrees.
 */
export function openDebts(entries: readonly BookEntry[], simplify: boolean): Debt[] {
  const counted = counting(entries);
  const debts = simplify ? settleUp(balances(counted)) : pairwiseDebts(counted);
  const pending = waiting(entries);
  return debts.map((debt) => {
    const sent = pending.reduce((sum, entry) => sum + Math.max(0, between(entry, debt.from, debt.to)), 0);
    return { ...debt, waiting: Math.min(debt.amount, sent) };
  });
}

/** What can still be paid back on a debt: all of it, less what already waits to be confirmed. */
export function leftToPay(debt: Debt): number {
  return debt.amount - debt.waiting;
}

/**
 * Whether a repayment may be recorded: it applies to what was on screen, so the debt
 * must still be there with the same amount left, and the payment is anything from the
 * smallest unit up to that.
 */
export function repaymentProblem(debts: readonly Debt[], from: string, to: string, amount: number, leftOnScreen: number): "ok" | "settled" | "changed" | "too-much" {
  const debt = debts.find((candidate) => candidate.from === from && candidate.to === to);
  const left = debt ? leftToPay(debt) : 0;
  if (left === 0) return "settled";
  if (left !== leftOnScreen) return "changed";
  if (!Number.isInteger(amount) || amount < 1 || amount > left) return "too-much";
  return "ok";
}

// ---------------------------------------------------------------------------
// History. Every change to the money is kept as what the entry was before and after.
// ---------------------------------------------------------------------------

/** An expense or repayment as it stood at one moment. */
export type MoneySnapshot = {
  description: string;
  amount: number;
  paidBy: string;
  shares: { userId: string; amount: number }[];
  isSettlement: boolean;
};

/** Everyone whose money a change touches, other than whoever made it. */
export function affectedBy(before: MoneySnapshot | null, after: MoneySnapshot | null, actor: string): string[] {
  const people = new Set<string>();
  for (const snapshot of [before, after]) {
    if (!snapshot) continue;
    people.add(snapshot.paidBy);
    for (const share of snapshot.shares) people.add(share.userId);
  }
  people.delete(actor);
  return [...people].sort();
}

/** What differs between two versions of an expense. */
export function whatChanged(before: MoneySnapshot, after: MoneySnapshot): ("description" | "amount" | "payer" | "split")[] {
  const parts = (snapshot: MoneySnapshot) => [...snapshot.shares].sort((a, b) => a.userId.localeCompare(b.userId)).map((share) => `${share.userId}:${share.amount}`).join();
  const changed: ("description" | "amount" | "payer" | "split")[] = [];
  if (before.description !== after.description) changed.push("description");
  if (before.amount !== after.amount) changed.push("amount");
  if (before.paidBy !== after.paidBy) changed.push("payer");
  if (parts(before) !== parts(after)) changed.push("split");
  return changed;
}

type PastEvent = { kind: string; expenseId: string; at: Date; before: MoneySnapshot | null; after: MoneySnapshot | null };

/**
 * Why two people have a debt again after one paid the other back: the latest change to,
 * or removal of, an expense between them that was already there when they last settled.
 * Undefined when nothing of the kind happened, or when they never repaid anything.
 */
export function reopenedBy<T extends PastEvent>(events: readonly T[], me: string, other: string): T | undefined {
  const moves = (event: PastEvent) => (event.before ? between(event.before, me, other) : 0) !== (event.after ? between(event.after, me, other) : 0);
  const isRepayment = (event: PastEvent) => Boolean((event.after ?? event.before)?.isSettlement);
  // The last time a repayment between the two was recorded or confirmed.
  const settled = events
    .filter((event) => isRepayment(event) && (event.kind === "confirmed" || event.kind === "repaid") && event.after && between(event.after, me, other) !== 0)
    .reduce<Date | undefined>((latest, event) => (!latest || event.at > latest ? event.at : latest), undefined);
  if (!settled) return undefined;
  const addedLater = new Set(events.filter((event) => event.kind === "added" && event.at > settled).map((event) => event.expenseId));
  return events
    .filter((event) => (event.kind === "changed" || event.kind === "removed") && !isRepayment(event) && event.at > settled && !addedLater.has(event.expenseId) && moves(event))
    .reduce<T | undefined>((latest, event) => (!latest || event.at > latest.at ? event : latest), undefined);
}

// ---------------------------------------------------------------------------
// The description of an expense made from the shopping list.
// ---------------------------------------------------------------------------

/** How long the description of an expense may be. */
export const DESCRIPTION_LENGTH = 80;

/**
 * "Shopping: Oat milk, Bread", or "Shopping: Oat milk, Bread and 5 more" when the whole
 * list would not fit. Always within what the expense form accepts, so it can be corrected.
 */
export function shoppingDescription(names: readonly string[], t: Translate = en, limit = DESCRIPTION_LENGTH): string {
  const all = t`Shopping: ${names.join(", ")}`;
  if (all.length <= limit) return all;
  for (let shown = names.length - 1; shown >= 1; shown--) {
    const more = names.length - shown;
    const first = names.slice(0, shown).join(", ");
    const text = more === 1 ? t`Shopping: ${first} and 1 more` : t`Shopping: ${first} and ${more} more`;
    if (text.length <= limit) return text;
  }
  // One name too long to fit even alone: cut it.
  return `${all.slice(0, limit - 1).trimEnd()}…`;
}

/** What one person owes in all and is owed in all, out of the debts shown. */
export function myTotals(debts: readonly Transfer[], me: string): { owe: number; owed: number } {
  const sum = (list: readonly Transfer[]) => list.reduce((total, debt) => total + debt.amount, 0);
  return { owe: sum(debts.filter((debt) => debt.from === me)), owed: sum(debts.filter((debt) => debt.to === me)) };
}
