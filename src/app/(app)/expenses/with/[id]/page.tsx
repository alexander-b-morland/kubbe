import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AreaPage } from "@/components/area/area-header";
import { listExpenses, listHistory, listMoneyPeople } from "@/lib/expenses";
import { requireExtra } from "@/lib/extras-guard";
import { getT } from "@/lib/i18n/server";
import { AUTO_CONFIRM_DAYS, between, counting, formatAmount, waiting } from "@/lib/money";
import { timeAgo } from "@/lib/time";
import { HistoryList } from "../../history";

// This screen depends on who is signed in, so it is rendered per request.
export const instant = false;

export const metadata: Metadata = { title: "Between you two" };

/** How many lines the list shows, and how far back it looks for changes. */
const MAX_LINES = 150;
const LOOK_BACK = 300;

/** What is between the reader and one other person: every expense and repayment behind the number. */
export default async function BetweenPage({ params }: PageProps<"/expenses/with/[id]">) {
  const t = await getT();
  const { user, household } = await requireExtra("expenses");
  const otherId = decodeURIComponent((await params).id);
  const now = new Date();
  const [entries, everyone, past] = await Promise.all([listExpenses(household.id, now), listMoneyPeople(household.id), listHistory(household.id, LOOK_BACK)]);
  // Only someone who lives here, or did: anything else is not a person to show.
  const other = everyone.find((someone) => someone.userId === otherId && someone.userId !== user.id);
  if (!other) redirect("/expenses");

  const money = (amount: number) => formatAmount(amount, household.currency);
  const name = other.former ? t`${other.name} (moved out)` : other.name;
  const names = new Map(everyone.map((someone) => [someone.userId, someone.former ? t`${someone.name} (moved out)` : someone.name]));
  const nameOf = (userId: string) => names.get(userId) ?? t("Someone who moved out");
  const wording = { t, me: user.id, nameOf, money, now, timeZone: household.timeZone };

  const lines = entries.filter((entry) => between(entry, user.id, other.userId) !== 0);
  // Positive: they owe the reader. Only what counts.
  const net = counting(lines).reduce((sum, entry) => sum + between(entry, user.id, other.userId), 0);
  const pending = waiting(lines).reduce((sum, entry) => sum + Math.abs(between(entry, user.id, other.userId)), 0);
  // What was changed or removed between the two: what is gone from the list above still shows here.
  const changes = past.events.filter(
    (event) =>
      (event.kind === "changed" || event.kind === "removed") &&
      (event.before ? between(event.before, user.id, other.userId) : 0) !== (event.after ? between(event.after, user.id, other.userId) : 0),
  );

  return (
    <AreaPage
      area="expenses"
      eyebrow={t`You and ${name}`}
      back={{ href: "/expenses", label: "Expenses" }}
      title={net > 0 ? t`${name} owes you ${money(net)}` : net < 0 ? t`You owe ${name} ${money(-net)}` : t("You are square")}
    >
      {pending > 0 ? (
        <p className="rounded-xl border-2 border-barn px-4 py-3 font-semibold" data-testid="between-waiting">
          {t`${money(pending)} is recorded as paid back and waits to be confirmed. It counts when it is confirmed, or after ${AUTO_CONFIRM_DAYS} days.`}
        </p>
      ) : null}
      {household.simplifyDebts ? (
        <p className="text-ink-soft">{t("This is between the two of you only. With Simplify debts on, the payments on the Expenses screen are worked out across the whole flat, so they can differ.")}</p>
      ) : null}

      <section aria-labelledby="made-heading" className="flex flex-col gap-1">
        <h2 id="made-heading" className="type-display text-3xl">
          {t("What it is made of")}
        </h2>
        {lines.length === 0 ? <p className="text-lg">{t("Nothing is between you two right now.")}</p> : null}
        <ul className="flex flex-col">
          {lines.slice(0, MAX_LINES).map((entry) => {
            const effect = between(entry, user.id, other.userId);
            const mine = entry.paidBy === user.id;
            const title = !entry.isSettlement ? entry.description : mine ? t`You paid ${name} back` : t`${name} paid you back`;
            const detail = entry.isSettlement
              ? entry.state === "pending"
                ? t("Waiting to be confirmed. It does not count yet.")
                : entry.state === "disputed"
                  ? t("Said to have never arrived. It does not count.")
                  : mine
                    ? t`You owe ${money(Math.abs(effect))} less.`
                    : t`${name} owes ${money(Math.abs(effect))} less.`
              : mine
                ? t`You paid ${money(entry.amount)}. ${name}'s part is ${money(effect)}.`
                : t`${name} paid ${money(entry.amount)}. Your part is ${money(-effect)}.`;
            const counts = !entry.isSettlement || entry.state === "confirmed";
            return (
              <li key={entry.id} data-testid="between-line" className="flex flex-col gap-0.5 border-b-2 border-ink/15 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 text-lg font-semibold break-words">{title}</span>
                  <span className={`type-display shrink-0 text-2xl ${counts ? "" : "text-ink-soft line-through"}`}>{money(Math.abs(effect))}</span>
                </div>
                <span className={counts ? "text-ink-soft" : "font-semibold text-barn"}>{detail}</span>
                <span className="text-sm text-ink-soft">{timeAgo(entry.createdAt, now, household.timeZone, t)}</span>
              </li>
            );
          })}
        </ul>
      </section>

      {changes.length > 0 ? (
        <section aria-labelledby="changes-heading" className="flex flex-col gap-1" data-testid="between-changes">
          <h2 id="changes-heading" className="type-display text-3xl">
            {t("Changed or removed")}
          </h2>
          <p className="text-sm text-ink-soft">{t("These moved what is between you two after they were first entered.")}</p>
          <HistoryList events={changes} wording={wording} />
        </section>
      ) : null}
    </AreaPage>
  );
}
