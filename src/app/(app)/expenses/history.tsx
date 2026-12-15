import type { MoneyEvent } from "@/lib/expenses";
import type { Translate } from "@/lib/i18n";
import { whatChanged, type MoneySnapshot } from "@/lib/money";
import { timeAgo } from "@/lib/time";

export type Wording = {
  t: Translate;
  me: string;
  /** A person's name, also when they have moved out. */
  nameOf: (userId: string) => string;
  money: (amount: number) => string;
  now: Date;
  timeZone: string;
};

const parts = (snapshot: MoneySnapshot, { nameOf, money }: Wording) =>
  [...snapshot.shares].sort((a, b) => nameOf(a.userId).localeCompare(nameOf(b.userId))).map((share) => `${nameOf(share.userId)} ${money(share.amount)}`).join(", ");

/** One line of history as a sentence, with what changed from what to what under it. */
export function describeEvent(event: MoneyEvent, wording: Wording): { what: string; details: string[] } {
  const { t, me, nameOf, money } = wording;
  const actor = event.actorId === me ? t("You") : event.actorId ? nameOf(event.actorId) : t("Someone who moved out");
  const now = event.after ?? event.before;
  if (!now) return { what: actor, details: [] };
  const receiver = now.shares[0]?.userId ?? "";

  if (now.isSettlement) {
    const from = nameOf(now.paidBy);
    const to = nameOf(receiver);
    const amount = money(now.amount);
    if (event.kind === "repaid") {
      if (event.actorId === now.paidBy) return { what: t`${actor} recorded paying ${to} back ${amount}`, details: [t("Waiting to be confirmed.")] };
      if (event.actorId === receiver) return { what: t`${actor} recorded getting ${amount} back from ${from}`, details: [] };
      return { what: t`${actor} recorded that ${from} paid ${to} back ${amount}`, details: [t("Waiting to be confirmed.")] };
    }
    if (event.kind === "confirmed") return { what: t`${actor} confirmed getting ${amount} back from ${from}`, details: [] };
    if (event.kind === "disputed") return { what: t`${actor} said the ${amount} from ${from} never arrived`, details: [t("It does not count.")] };
    return { what: t`${actor} removed the repayment of ${amount} from ${from} to ${to}`, details: [] };
  }

  if (event.kind === "added") {
    return { what: t`${actor} added ${now.description}, ${money(now.amount)}`, details: [t`Paid by ${nameOf(now.paidBy)}. Shared: ${parts(now, wording)}.`] };
  }
  if (event.kind === "removed") {
    return { what: t`${actor} removed ${now.description}, ${money(now.amount)}`, details: [t`It was paid by ${nameOf(now.paidBy)}. Shared: ${parts(now, wording)}.`] };
  }
  const details: string[] = [];
  if (event.before && event.after) {
    for (const change of whatChanged(event.before, event.after)) {
      if (change === "description") details.push(t`Was called ${event.before.description}.`);
      if (change === "amount") details.push(t`Amount: ${money(event.before.amount)} → ${money(event.after.amount)}.`);
      if (change === "payer") details.push(t`Paid by: ${nameOf(event.before.paidBy)} → ${nameOf(event.after.paidBy)}.`);
      if (change === "split") details.push(t`Shared: ${parts(event.before, wording)} → ${parts(event.after, wording)}.`);
    }
  }
  return { what: t`${actor} changed ${now.description}`, details };
}

/** What happened to the money, newest first. */
export function HistoryList({ events, wording }: { events: readonly MoneyEvent[]; wording: Wording }) {
  return (
    <ul className="flex flex-col">
      {events.map((event) => {
        const { what, details } = describeEvent(event, wording);
        return (
          <li key={event.id} data-testid="history-line" className="flex flex-col gap-0.5 border-b-2 border-ink/15 py-3">
            <span className="font-semibold break-words">{what}</span>
            {details.map((detail) => (
              <span key={detail} className="text-sm break-words text-ink-soft">
                {detail}
              </span>
            ))}
            <span className="text-sm text-ink-soft">{timeAgo(event.at, wording.now, wording.timeZone, wording.t)}</span>
          </li>
        );
      })}
    </ul>
  );
}
