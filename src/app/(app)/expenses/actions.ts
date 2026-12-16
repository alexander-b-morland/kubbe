"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { addExpense, addRepayment, answerRepayment, descriptionLength, removeExpense, setSimplifyDebts, updateExpense, type ExpenseInput } from "@/lib/expenses";
import { requireExtra } from "@/lib/extras-guard";
import type { FormState } from "@/lib/form-state";
import { cleanText } from "@/lib/text";
import { AMOUNT_MESSAGES, amountProblem, DESCRIPTION_LENGTH, formatAmount, parseAmount, type Split } from "@/lib/money";

export type ExpenseState = (FormState & { saved?: boolean; message?: string }) | undefined;

function refresh() {
  revalidatePath("/expenses", "layout");
  revalidatePath("/shopping");
  revalidatePath("/home");
}

const personSchema = z.string().min(1).max(64);

const twice = "Each person can be named only once. Reload and try again.";
const gone = "Some of those people don't live here any more. Reload and try again.";

/**
 * Read an expense out of its form. `limit` is how long the description may be: longer
 * than usual only for an expense whose description already is.
 */
function readExpense(form: FormData, me: string, currency: string, limit = DESCRIPTION_LENGTH): { input: ExpenseInput; values: Record<string, string> } | { error: string; values: Record<string, string> } {
  const description = cleanText(form.get("description"));
  const typed = String(form.get("amount") ?? "");
  const values = { description, amount: typed };
  if (!description) return { error: "Say what it was for.", values };
  if (description.length > limit) return { error: `Keep the description under ${limit} characters.`, values };
  const problem = amountProblem(typed);
  const amount = parseAmount(typed);
  if (problem || amount === null) return { error: AMOUNT_MESSAGES[problem ?? "not-a-number"], values };

  let split: Split;
  if (form.get("split") === "amounts") {
    const parts: { userId: string; amount: number }[] = [];
    const seen = new Set<string>();
    for (const [name, value] of form) {
      if (!name.startsWith("share-")) continue;
      // A box sent twice for one person is never something the form does: refuse it whole.
      if (seen.has(name)) return { error: twice, values };
      seen.add(name);
      if (String(value).trim() === "") continue;
      // Nothing is nothing, however it is written.
      if (amountProblem(String(value)) === "zero") continue;
      const userId = personSchema.safeParse(name.slice("share-".length));
      const part = parseAmount(String(value));
      if (amountProblem(String(value)) === "negative") return { error: "A part can't be less than nothing. Leave the box empty for someone who pays nothing.", values };
      if (!userId.success || part === null) return { error: "Enter each person's part as an amount, like 120 or 120,50. Leave a box empty for nothing.", values };
      parts.push({ userId: userId.data, amount: part });
    }
    if (parts.length === 0) return { error: "Enter at least one person's part.", values };
    const sum = parts.reduce((total, part) => total + part.amount, 0);
    if (sum !== amount) {
      return { error: `The parts add up to ${formatAmount(sum, currency)}, but the amount is ${formatAmount(amount, currency)}. Make them match.`, values };
    }
    split = { kind: "amounts", parts };
  } else {
    const userIds = form.getAll("sharedBy").map(String);
    if (userIds.length === 0) return { error: "Tick at least one person to split it between.", values };
    if (userIds.some((id) => !personSchema.safeParse(id).success)) return { error: gone, values };
    if (new Set(userIds).size !== userIds.length) return { error: twice, values };
    split = { kind: "even", userIds };
  }
  const paidBy = personSchema.safeParse(form.get("paidBy") ?? me);
  if (!paidBy.success) return { error: gone, values };
  return { input: { paidBy: paidBy.data, amount, description, split }, values };
}

export async function addExpenseAction(_previous: ExpenseState, form: FormData): Promise<ExpenseState> {
  const { user, household } = await requireExtra("expenses");
  const read = readExpense(form, user.id, household.currency);
  if ("error" in read) return read;
  const result = await addExpense(household.id, user.id, read.input);
  if (result === "nobody") return { error: gone, values: read.values };
  if (result === "duplicate") return { error: twice, values: read.values };
  if (result === "mismatch") return { error: "The parts don't add up to the amount. Make them match.", values: read.values };
  if (result === "full") return { error: "The expense list is full. Remove old ones you no longer need.", values: read.values };
  refresh();
  return { saved: true };
}

/** Correct an expense. Whoever paid or entered it can, and so can an admin. */
export async function updateExpenseAction(expenseId: string, _previous: ExpenseState, form: FormData): Promise<ExpenseState> {
  const { user, household, membership } = await requireExtra("expenses");
  if (!z.uuid().safeParse(expenseId).success) return { error: "That expense is gone. Reload to see what is there now." };
  // One made from a long shopping list before descriptions were kept short may stay as long as it is.
  const limit = Math.max(DESCRIPTION_LENGTH, await descriptionLength(household.id, expenseId));
  const read = readExpense(form, user.id, household.currency, limit);
  if ("error" in read) return read;
  const result = await updateExpense(household.id, user.id, expenseId, membership.role === "admin", read.input);
  if (result === "nobody") return { error: gone, values: read.values };
  if (result === "duplicate") return { error: twice, values: read.values };
  if (result === "mismatch") return { error: "The parts don't add up to the amount. Make them match.", values: read.values };
  if (result === "gone") return { error: "That expense is gone. Reload to see what is there now." };
  if (result === "not-yours") return { error: "That expense is not yours to change. Ask whoever paid or entered it, or an admin." };
  refresh();
  return { saved: true };
}

/**
 * Record that one person has paid another back, all of what is left or part of it.
 * Either of the two can, and so can an admin. It counts at once only when the person
 * who was owed records it; otherwise it waits for them to confirm.
 */
export async function repayAction(from: string, to: string, leftOnScreen: number, _previous: ExpenseState, form: FormData): Promise<ExpenseState> {
  const { user, household, membership } = await requireExtra("expenses");
  const typed = String(form.get("amount") ?? "");
  const values = { amount: typed };
  const valid =
    personSchema.safeParse(from).success &&
    personSchema.safeParse(to).success &&
    from !== to &&
    z.number().int().positive().max(2_000_000_000).safeParse(leftOnScreen).success;
  if (!valid) return { error: "That payment doesn't add up. Reload and try again." };
  if (user.id !== from && user.id !== to && membership.role !== "admin") {
    return { error: "Only the two people involved, or an admin, can record this. Ask one of them." };
  }
  const problem = amountProblem(typed);
  const amount = parseAmount(typed);
  if (problem || amount === null) return { error: AMOUNT_MESSAGES[problem ?? "not-a-number"], values };
  if (amount > leftOnScreen) return { error: `That is more than is left to pay. Enter ${formatAmount(leftOnScreen, household.currency)} or less.`, values };

  const result = await addRepayment(household.id, user.id, { from, to, amount, leftOnScreen }, new Date());
  refresh();
  if (result === "settled") return { error: "That is already paid, or waiting to be confirmed. What is left is shown here now." };
  if (result === "changed") return { error: "The amounts have changed since you opened this. Check what is left now and try again." };
  if (result === "too-much") return { error: "That is more than is left to pay. Check what is left now and try again." };
  return { saved: true, message: result === "pending" ? "Recorded. It counts once the person who was owed confirms it." : "It is recorded." };
}

const idSchema = z.uuid();
const noRepayment = "That repayment is gone. Reload to see what is there now.";

/** "Yes, I got it": only the person who was paid back can say so. */
export async function confirmRepaymentAction(expenseId: string): Promise<ExpenseState> {
  const { user, household } = await requireExtra("expenses");
  if (!idSchema.safeParse(expenseId).success) return { error: noRepayment };
  const result = await answerRepayment(household.id, user.id, expenseId, "confirm", new Date());
  refresh();
  if (result === "gone") return { error: noRepayment };
  if (result === "not-yours") return { error: "Only the person who was paid back can confirm it. Ask them." };
  if (result === "already") return { error: "That repayment is already confirmed. Nothing more to do." };
  return { saved: true };
}

/** "I never got this": the repayment stops counting, and both see why. */
export async function disputeRepaymentAction(expenseId: string): Promise<ExpenseState> {
  const { user, household } = await requireExtra("expenses");
  if (!idSchema.safeParse(expenseId).success) return { error: noRepayment };
  const result = await answerRepayment(household.id, user.id, expenseId, "dispute", new Date());
  refresh();
  if (result === "gone") return { error: noRepayment };
  if (result === "not-yours") return { error: "Only the person who was paid back can say it never arrived. Ask them." };
  if (result === "already") return { error: "That repayment already counts. Remove it instead, and the debt comes back." };
  return { saved: true };
}

export async function removeExpenseAction(expenseId: string): Promise<ExpenseState> {
  const { user, household, membership } = await requireExtra("expenses");
  if (!idSchema.safeParse(expenseId).success) return { error: "That is already gone. Reload to see what is there now." };
  const result = await removeExpense(household.id, user.id, expenseId, membership.role === "admin", new Date());
  refresh();
  if (result === "gone") return { error: "That is already gone. Reload to see what is there now." };
  if (result === "not-yours") return { error: "That is not yours to remove. Ask whoever it belongs to, or an admin." };
  return { saved: true };
}

/** Admins choose how debts are shown: pair by pair, or as the fewest payments. */
export async function setSimplifyDebtsAction(simplify: boolean): Promise<ExpenseState> {
  const { household, membership } = await requireExtra("expenses");
  if (membership.role !== "admin") return { error: "Only an admin can change how debts are shown. Ask one." };
  if (typeof simplify !== "boolean") return { error: "That choice doesn't add up. Reload and try again." };
  await setSimplifyDebts(household.id, simplify);
  refresh();
  return { saved: true };
}
