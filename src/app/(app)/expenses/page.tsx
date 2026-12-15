import type { Metadata } from "next";
import Link from "next/link";
import { AreaPage } from "@/components/area/area-header";
import { Person, type PersonLike } from "@/components/avatar/person";
import { ActionButton } from "@/components/ui/action-button";
import { canChange, HISTORY_PAGE, listExpenses, listHistory, listMoneyPeople } from "@/lib/expenses";
import { requireExtra } from "@/lib/extras-guard";
import { AUTO_CONFIRM_DAYS, between, daysUntilConfirmed, formatAmount, leftToPay, myTotals, openDebts, reopenedBy, type Debt } from "@/lib/money";
import { listNames } from "@/lib/names";
import { dayInZone, describeDay, timeAgo } from "@/lib/time";
import { confirmRepaymentAction, disputeRepaymentAction, removeExpenseAction, setSimplifyDebtsAction } from "./actions";
import { ExpenseForm } from "./expense-form";
import { HistoryList } from "./history";
import { RepayForm } from "./repay-form";
import { getT } from "@/lib/i18n/server";

// This screen depends on who is signed in, so it is rendered per request.
export const instant = false;

export const metadata: Metadata = { title: "Expenses" };

const chevron = (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="size-6 shrink-0 transition-transform group-open:rotate-180">
    <path d="M5 9C8 12 10 14 12 16C14 14 16 12 19 9" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
  </svg>
);

const linkLook = "flex min-h-11 w-fit items-center rounded font-bold underline underline-offset-4 outline-none focus-visible:ring-4 focus-visible:ring-fjord";
const summaryLook = `${linkLook} cursor-pointer list-none gap-1 [&::-webkit-details-marker]:hidden`;
/** How far back the screen looks for why a settled debt came back. */
const LOOK_BACK = 300;

export default async function ExpensesPage({ searchParams }: PageProps<"/expenses">) {
  const t = await getT();
  const { user, household, membership } = await requireExtra("expenses");
  const now = new Date();
  // "Show older" asks for more lines of history: a small whole number, whatever the address says.
  const asked = Number((await searchParams).history);
  const pages = Number.isInteger(asked) && asked > 1 && asked <= 20 ? asked : 1;
  const [entries, everyone, past] = await Promise.all([
    listExpenses(household.id, now),
    listMoneyPeople(household.id),
    listHistory(household.id, Math.max(LOOK_BACK, pages * HISTORY_PAGE)),
  ]);
  const members = everyone.filter((someone) => !someone.former);
  const money = (amount: number) => formatAmount(amount, household.currency);
  // Someone who moved out keeps their name, with a word saying so.
  const person = new Map<string, PersonLike>(everyone.map((someone) => [someone.userId, someone.former ? { ...someone, name: t`${someone.name} (moved out)` } : someone]));
  const nameOf = (userId: string) => person.get(userId)?.name ?? t("Someone who moved out");
  const who = (userId: string) => (userId === user.id ? t("You") : nameOf(userId));
  // "Entered by you" in the middle of a sentence.
  const byWhom = (userId: string) => (userId === user.id ? t("you") : nameOf(userId));
  const shortDay = (then: Date) => {
    const day = describeDay(dayInZone(then, household.timeZone), t);
    return `${day.dayOfMonth} ${day.monthShort}`;
  };
  const wording = { t, me: user.id, nameOf, money, now, timeZone: household.timeZone };

  const simplify = household.simplifyDebts;
  const debts = openDebts(entries, simplify);
  const totals = myTotals(debts, user.id);
  const mine = debts.filter((debt) => debt.from === user.id || debt.to === user.id);
  const others = debts.filter((debt) => debt.from !== user.id && debt.to !== user.id);
  const people = members.map((member) => ({ userId: member.userId, name: member.name }));
  const admin = membership.role === "admin";

  // Repayments that wait for an answer, or were refused: the two people see them, and an admin sees all.
  const receiverOf = (entry: (typeof entries)[number]) => entry.shares[0]?.userId ?? "";
  const open = entries.filter(
    (entry) => entry.isSettlement && entry.state !== "confirmed" && (admin || entry.paidBy === user.id || receiverOf(entry) === user.id),
  );
  // Everyone I have ever had money between us with, for the list behind each number.
  const partners = everyone.filter((someone) => someone.userId !== user.id && entries.some((entry) => between(entry, user.id, someone.userId) !== 0));
  const squareWith = partners.filter((someone) => !mine.some((debt) => debt.from === someone.userId || debt.to === someone.userId));

  const sentenceFor = (debt: Debt) =>
    debt.from === user.id
      ? t`You owe ${nameOf(debt.to)} ${money(debt.amount)}`
      : debt.to === user.id
        ? t`${nameOf(debt.from)} owes you ${money(debt.amount)}`
        : t`${nameOf(debt.from)} owes ${nameOf(debt.to)} ${money(debt.amount)}`;

  const debtLine = (debt: Debt) => {
    const left = leftToPay(debt);
    const other = debt.from === user.id ? debt.to : debt.to === user.id ? debt.from : null;
    const sentence = sentenceFor(debt);
    const reopened = other ? reopenedBy(past.events, user.id, other) : undefined;
    const changed = reopened ? (reopened.after ?? reopened.before) : null;
    return (
      <li key={`${debt.from}-${debt.to}`} data-testid="debt" className="flex flex-col gap-1 border-b-2 border-ink/15 py-3">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-lg font-semibold">
          <span aria-hidden="true" className="flex flex-wrap items-center gap-x-2">
            <Person person={person.get(debt.from)} me={user.id} />
            {debt.from === user.id ? t("owe") : t("owes")}
            <Person person={person.get(debt.to)} me={user.id} inSentence />
            <span className="type-display text-2xl whitespace-nowrap">{money(debt.amount)}</span>
          </span>
          <span className="sr-only">{sentence}</span>
        </span>
        {debt.waiting > 0 ? (
          <p className="font-semibold text-barn" data-testid="debt-waiting">
            {debt.to === user.id ? t`Of which ${money(debt.waiting)} is waiting for you to confirm.` : t`Of which ${money(debt.waiting)} is waiting for ${nameOf(debt.to)} to confirm.`}
          </p>
        ) : null}
        {reopened && changed ? (
          <p className="text-ink-soft" data-testid="debt-reopened">
            {reopened.kind === "removed"
              ? t`Back after you settled: ${changed.description} was removed by ${reopened.actorId ? byWhom(reopened.actorId) : t("someone who moved out")} on ${shortDay(reopened.at)}.`
              : t`Back after you settled: ${changed.description} was changed by ${reopened.actorId ? byWhom(reopened.actorId) : t("someone who moved out")} on ${shortDay(reopened.at)}.`}
          </p>
        ) : null}
        <div className="flex flex-wrap items-start gap-x-5 gap-y-1">
          {left > 0 && (other || admin) ? (
            <details className="group min-w-0 flex-1" data-testid="repay">
              <summary className={summaryLook}>
                <span className="group-open:hidden">{debt.to === user.id ? t("Paid back") : t("Pay back")}</span>
                <span className="hidden group-open:inline">{t("Close")}</span>
                <span className="sr-only">: {sentence}</span>
              </summary>
              <div className="rounded-2xl bg-heather/30 p-4">
                <RepayForm
                  key={`${debt.from}-${debt.to}-${left}`}
                  from={debt.from}
                  to={debt.to}
                  left={left}
                  currency={household.currency}
                  label={debt.from === user.id ? t`What you have paid ${nameOf(debt.to)}` : debt.to === user.id ? t`What ${nameOf(debt.from)} has paid you` : t`What ${nameOf(debt.from)} has paid ${nameOf(debt.to)}`}
                  button={debt.to === user.id ? t("I got this") : debt.from === user.id ? t("I have paid this") : t("Record as paid")}
                />
                <p className="pt-3 text-sm text-ink-soft">
                  {debt.to === user.id
                    ? t("It counts at once, since you are the one who was owed.")
                    : t`It counts when ${nameOf(debt.to)} confirms it, or after ${AUTO_CONFIRM_DAYS} days without an answer.`}
                </p>
              </div>
            </details>
          ) : null}
          {other ? (
            <Link href={`/expenses/with/${encodeURIComponent(other)}`} className={linkLook}>
              {t("What it is made of")}
              <span className="sr-only">: {sentence}</span>
            </Link>
          ) : null}
        </div>
      </li>
    );
  };

  const paid =
    entries.length > 0 ? (
      <section aria-labelledby="paid-heading" className="flex flex-col gap-1">
        <h2 id="paid-heading" className="type-display text-3xl">
          {t("What was paid")}
        </h2>
        <ul className="flex flex-col">
          {entries.slice(0, 60).map((entry) => {
            const mayChange = canChange(entry, user.id, admin, now);
            const parts = entry.shares.map((share) => share.amount);
            const even = parts.length > 0 && Math.max(...parts) - Math.min(...parts) <= 1;
            const sharers = entry.shares.map((share) => share.userId);
            const everyoneShares = members.length > 1 && members.every((member) => sharers.includes(member.userId));
            const receiver = receiverOf(entry);
            const title = !entry.isSettlement
              ? entry.description
              : entry.paidBy === user.id
                ? t`You paid ${nameOf(receiver)} back`
                : receiver === user.id
                  ? t`${nameOf(entry.paidBy)} paid you back`
                  : t`${nameOf(entry.paidBy)} paid ${nameOf(receiver)} back`;
            // Shared by nobody but the one who paid: say so, instead of "split between you".
            const onlyPayer = sharers.length === 1 && sharers[0] === entry.paidBy;
            // Who entered it and who last changed it, so nobody owes money without seeing where it came from.
            const trail = [
              entry.createdBy ? t`Entered by ${byWhom(entry.createdBy)}` : null,
              entry.updatedAt ? t`changed by ${entry.updatedBy ? byWhom(entry.updatedBy) : t("someone who moved out")} ${timeAgo(entry.updatedAt, now, household.timeZone, t)}` : null,
            ].filter((part) => part !== null);
            const standing = !entry.isSettlement
              ? null
              : entry.state === "pending"
                ? receiver === user.id
                  ? t("Waiting for you to confirm. It does not count yet.")
                  : t`Waiting for ${nameOf(receiver)} to confirm. It does not count yet.`
                : entry.state === "disputed"
                  ? receiver === user.id
                    ? t("You said it never arrived. It does not count.")
                    : t`${nameOf(receiver)} says it never arrived. It does not count.`
                  : entry.repaymentState === "pending"
                    ? t`Counted after ${AUTO_CONFIRM_DAYS} days without an answer.`
                    : entry.answeredBy && entry.answeredBy !== entry.createdBy
                      ? t`Confirmed by ${byWhom(entry.answeredBy)}.`
                      : null;
            return (
              <li key={entry.id} data-testid="expense" className="flex flex-col gap-1 border-b-2 border-ink/15 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 text-lg font-semibold break-words">{title}</span>
                  <span className="type-display shrink-0 text-2xl">{money(entry.amount)}</span>
                </div>
                {entry.isSettlement ? (
                  <p className="text-ink-soft">{timeAgo(entry.createdAt, now, household.timeZone, t)}</p>
                ) : (
                  <p className="flex flex-wrap items-center gap-x-2 text-ink-soft">
                    <span aria-hidden="true">
                      <Person person={person.get(entry.paidBy)} me={user.id} size="size-6" className="font-semibold text-ink" />
                    </span>
                    <span>
                      <span className="sr-only">{who(entry.paidBy)} </span>
                      {t("paid,")}{" "}
                      {even
                        ? onlyPayer
                          ? entry.paidBy === user.id
                            ? t("only for yourself")
                            : t("only for themselves")
                          : everyoneShares
                            ? t("split between everyone")
                            : t`split between ${listNames(sharers, user.id, nameOf, t, true)}`
                        : entry.shares.map((share) => `${who(share.userId)} ${money(share.amount)}`).join(", ")}
                      , {timeAgo(entry.createdAt, now, household.timeZone, t)}
                    </span>
                  </p>
                )}
                {standing ? <p className={entry.state === "confirmed" ? "text-ink-soft" : "font-semibold text-barn"}>{standing}</p> : null}
                {trail.length > 0 ? (
                  <p className="text-sm text-ink-soft" data-testid="expense-trail">
                    {trail.join(" · ")}
                  </p>
                ) : null}
                {mayChange ? (
                  <div className="flex flex-wrap items-start gap-x-5 gap-y-1">
                    {!entry.isSettlement ? (
                      <details className="group min-w-0 flex-1">
                        <summary className={summaryLook}>
                          <span className="group-open:hidden">{t("Change")}</span>
                          <span className="hidden group-open:inline">{t("Close")}</span>
                          <span className="sr-only">: {entry.description}</span>
                        </summary>
                        <div className="rounded-2xl bg-heather/30 p-4">
                          <p className="pb-3 text-sm text-ink-soft">{t("Changing it changes what people owe, also where a debt was already paid back. The history keeps what it was.")}</p>
                          <ExpenseForm
                            people={people}
                            me={user.id}
                            currency={household.currency}
                            existing={{
                              id: entry.id,
                              description: entry.description,
                              amount: entry.amount,
                              paidBy: entry.paidBy,
                              paidByName: nameOf(entry.paidBy),
                              shares: Object.fromEntries(entry.shares.map((share) => [share.userId, share.amount])),
                            }}
                          />
                        </div>
                      </details>
                    ) : null}
                    <ActionButton
                      look="link"
                      align="start"
                      about={title}
                      confirm={
                        entry.isSettlement
                          ? entry.state === "confirmed"
                            ? t`Remove this repayment of ${money(entry.amount)}? The debt comes back.`
                            : t`Remove this repayment of ${money(entry.amount)}? It was not counted.`
                          : t`Remove ${entry.description}, ${money(entry.amount)}?`
                      }
                      action={removeExpenseAction.bind(null, entry.id)}
                    >
                      {t("Remove")}
                    </ActionButton>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
    ) : undefined;

  const shown = past.events.slice(0, pages * HISTORY_PAGE);
  const history =
    shown.length > 0 ? (
      <section aria-labelledby="history-heading" className="flex flex-col gap-1" data-testid="history">
        <h2 id="history-heading" className="type-display text-3xl">
          {t("History")}
        </h2>
        <p className="text-sm text-ink-soft">{t("Everything that was added, changed, removed or paid back, and by whom. Nothing here can be removed.")}</p>
        <HistoryList events={shown} wording={wording} />
        {past.events.length > shown.length || past.more ? (
          pages < 20 ? (
            <Link href={`/expenses?history=${pages + 1}`} scroll={false} className={linkLook}>
              {t("Show older")}
            </Link>
          ) : null
        ) : null}
      </section>
    ) : null;

  const aside =
    paid || history ? (
      <div className="flex flex-col gap-8">
        {paid}
        {history}
      </div>
    ) : undefined;

  return (
    <AreaPage
      area="expenses"
      eyebrow={t("Expenses")}
      title={
        totals.owe > 0 && totals.owed > 0
          ? t`You owe ${money(totals.owe)}, and are owed ${money(totals.owed)}`
          : totals.owed > 0
            ? t`You're owed ${money(totals.owed)}`
            : totals.owe > 0
              ? t`You owe ${money(totals.owe)}`
              : t("All square")
      }
      aside={aside}
    >
      {open.length > 0 ? (
        <section aria-labelledby="answer-heading" className="flex flex-col gap-1" data-testid="answers">
          <h2 id="answer-heading" className="type-display text-3xl">
            {t("Repayments to answer")}
          </h2>
          <ul className="flex flex-col">
            {open.map((entry) => {
              const receiver = receiverOf(entry);
              const amount = money(entry.amount);
              const days = daysUntilConfirmed(entry.createdAt, now);
              const sentence =
                entry.state === "pending"
                  ? receiver === user.id
                    ? t`${nameOf(entry.paidBy)} says you have been paid ${amount}. Did you get it?`
                    : entry.paidBy === user.id
                      ? t`Waiting for ${nameOf(receiver)} to confirm the ${amount} you paid`
                      : t`Waiting for ${nameOf(receiver)} to confirm ${amount} from ${nameOf(entry.paidBy)}`
                  : receiver === user.id
                    ? t`You said the ${amount} from ${nameOf(entry.paidBy)} never arrived`
                    : entry.paidBy === user.id
                      ? t`${nameOf(receiver)} says your ${amount} never arrived`
                      : t`${nameOf(receiver)} says the ${amount} from ${nameOf(entry.paidBy)} never arrived`;
              return (
                <li key={entry.id} data-testid="answer" className="flex flex-col gap-2 border-b-2 border-ink/15 py-3">
                  <span className="text-lg font-semibold break-words">{sentence}</span>
                  <span className="text-ink-soft">
                    {entry.state === "pending"
                      ? days === 1
                        ? t("It does not count yet. Without an answer it counts tomorrow.")
                        : t`It does not count yet. Without an answer it counts in ${days} days.`
                      : entry.paidBy === user.id
                        ? t`It does not count, so you still owe it. Sort it out with ${nameOf(receiver)}, then take it back here.`
                        : t("It does not count, so the debt is still there.")}
                  </span>
                  <div className="flex flex-wrap items-start gap-2">
                    {receiver === user.id ? (
                      <ActionButton look="filled" align="start" about={`${nameOf(entry.paidBy)}, ${amount}`} action={confirmRepaymentAction.bind(null, entry.id)}>
                        {entry.state === "pending" ? t("Yes, I got it") : t("I got it after all")}
                      </ActionButton>
                    ) : null}
                    {receiver === user.id && entry.state === "pending" ? (
                      <ActionButton
                        align="start"
                        about={`${nameOf(entry.paidBy)}, ${amount}`}
                        confirm={t`Say that ${amount} from ${nameOf(entry.paidBy)} never arrived? It will not count.`}
                        action={disputeRepaymentAction.bind(null, entry.id)}
                      >
                        {t("I never got this")}
                      </ActionButton>
                    ) : null}
                    {receiver !== user.id ? (
                      <ActionButton
                        align="start"
                        about={sentence}
                        confirm={t`Take back this repayment of ${amount}? It was not counted.`}
                        action={removeExpenseAction.bind(null, entry.id)}
                      >
                        {t("Take it back")}
                      </ActionButton>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {debts.length > 0 ? (
        <section aria-labelledby="settle-heading" className="flex flex-col gap-1" data-testid="settle">
          <h2 id="settle-heading" className="type-display text-3xl">
            {simplify ? t("To get square") : t("Who owes whom")}
          </h2>
          {mine.length > 0 ? <ul className="flex flex-col">{mine.map(debtLine)}</ul> : null}
          {others.length > 0 ? (
            <>
              {mine.length > 0 ? <h3 className="pt-3 font-semibold text-ink-soft">{t("Between the others")}</h3> : null}
              <ul className="flex flex-col">{others.map(debtLine)}</ul>
            </>
          ) : null}
          <p className="pt-2 text-sm text-ink-soft">
            {simplify
              ? t("Debts are added up across the whole flat and paid the shortest way, so who you pay may not be who you shared most with.")
              : t("Each line is between two people only: what each paid for the other, set against each other.")}{" "}
            {t`What the person who owes records as paid counts when the person owed confirms it, or after ${AUTO_CONFIRM_DAYS} days.`}
          </p>
        </section>
      ) : null}

      {(simplify ? partners : squareWith).length > 0 ? (
        <section aria-labelledby="partners-heading" className="flex flex-col gap-1" data-testid="partners">
          <h2 id="partners-heading" className="type-display text-3xl">
            {simplify ? t("You and each roommate") : t("Square with")}
          </h2>
          <ul className="flex flex-col">
            {(simplify ? partners : squareWith).map((someone) => (
              <li key={someone.userId} className="flex flex-wrap items-center justify-between gap-x-3 border-b-2 border-ink/15 py-2">
                <Person person={person.get(someone.userId)} className="text-lg font-semibold" />
                <Link href={`/expenses/with/${encodeURIComponent(someone.userId)}`} className={linkLook}>
                  {t("What was between you")}
                  <span className="sr-only">: {nameOf(someone.userId)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <details className="group rounded-3xl bg-heather/30 px-5" open={entries.length === 0} data-testid="add-expense">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg py-4 outline-none focus-visible:ring-4 focus-visible:ring-fjord [&::-webkit-details-marker]:hidden">
          <span className="type-display text-3xl">{t("Add an expense")}</span>
          {chevron}
        </summary>
        <div className="pb-6">
          <ExpenseForm people={people} me={user.id} currency={household.currency} />
        </div>
      </details>

      {entries.length === 0 ? (
        <p className="text-lg">
          {t("When someone pays for something for the flat, log it here or tick it off on the shopping list. Kubbe keeps track of who owes whom.")}
        </p>
      ) : null}

      {admin || simplify ? (
        <section aria-labelledby="simplify-heading" className="flex flex-col gap-2 rounded-3xl border-2 border-ink/15 p-5" data-testid="simplify">
          <h2 id="simplify-heading" className="text-lg font-bold">
            {simplify ? t("Simplify debts is on") : t("Simplify debts is off")}
          </h2>
          <p className="text-ink-soft">{t("Simplify debts passes debts on through the flat, so there are fewer payments, but you may pay someone you never shared anything with.")}</p>
          {admin ? (
            <ActionButton align="start" about={t("Simplify debts")} action={setSimplifyDebtsAction.bind(null, !simplify)}>
              {simplify ? t("Switch off") : t("Switch on")}
            </ActionButton>
          ) : null}
        </section>
      ) : null}
    </AreaPage>
  );
}
