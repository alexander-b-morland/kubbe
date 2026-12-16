import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { signOut } from "@/app/(auth)/actions";
import { leftBehind } from "@/lib/expenses";
import { getRemovalNotice } from "@/lib/households";
import { formatAmount } from "@/lib/money";
import { getHouseholdFor, requireUser } from "@/lib/session";
import { JoinHouseholdForm } from "./onboarding-forms";
import { getT } from "@/lib/i18n/server";

// This screen depends on who is signed in, so it is rendered per request.
export const instant = false;

export const metadata: Metadata = { title: "Set up your household" };

export default async function OnboardingPage({ searchParams }: PageProps<"/onboarding">) {
  const t = await getT();
  const user = await requireUser();
  const left = (await searchParams).left === "1";
  if (await getHouseholdFor(user.id)) redirect("/home");
  const removed = left ? null : await getRemovalNotice(user.id);
  // What they still owe and are owed where they used to live: their own lines only, to read.
  const debts = await leftBehind(user.id, new Date());

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-10 p-6 pt-10">
      {removed ? (
        <p role="status" className="rounded-xl border-2 border-barn px-4 py-3 font-semibold" data-testid="removed">
          {t`An admin removed you from ${removed.householdName}. Your bookings there are cancelled. Start a new household or join another below.`}
        </p>
      ) : null}
      {left ? (
        <p role="status" className="rounded-xl border-2 border-ink px-4 py-3 font-semibold">
          {t("You've left your household. Start a new one or join another below.")}
        </p>
      ) : null}
      <h1 className="type-display text-5xl break-words">{t`Hi ${user.name}. Where do you live?`}</h1>

      {debts.map((place) => {
        const money = (amount: number) => formatAmount(amount, place.currency);
        return (
          <section key={place.householdId} className="flex flex-col gap-2 rounded-3xl bg-heather/30 p-5" data-testid="left-behind">
            <h2 className="type-display text-3xl break-words">{t`Still open in ${place.householdName}`}</h2>
            <ul className="flex flex-col">
              {[...place.owe.map((debt) => ({ debt, owing: true })), ...place.owed.map((debt) => ({ debt, owing: false }))].map(({ debt, owing }) => (
                <li key={`${debt.from}-${debt.to}`} className="flex flex-col border-b-2 border-ink/15 py-2">
                  <span className="text-lg font-semibold break-words">{owing ? t`You owe ${debt.name} ${money(debt.amount)}` : t`${debt.name} owes you ${money(debt.amount)}`}</span>
                  {debt.waiting > 0 ? (
                    <span className="font-semibold text-barn">
                      {owing ? t`Of which ${money(debt.waiting)} is waiting for ${debt.name} to confirm.` : t`Of which ${money(debt.waiting)} is recorded as paid and counts within 7 days.`}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            <p className="text-sm text-ink-soft">{t("You moved out, so you can only read this. Settle it with them directly: they can record it in Kubbe when the money has arrived.")}</p>
          </section>
        );
      })}

      <section className="flex flex-col gap-4">
        <h2 className="type-display text-3xl">{t("Start a household")}</h2>
        <p>{t("You become its admin and get a code to share with your roommates.")}</p>
        <p className="text-ink-soft">{t("A few questions first, each already filled in. It takes under a minute, and all of it can be changed later.")}</p>
        <Link
          href="/onboarding/setup"
          className="area-button flex h-14 w-full items-center justify-center rounded-full px-6 text-lg font-bold outline-none transition-transform focus-visible:ring-4 focus-visible:ring-fjord focus-visible:ring-offset-2 focus-visible:ring-offset-paper active:scale-[0.98]"
        >
          {t("Set up a household")}
        </Link>
      </section>

      <section className="flex flex-col gap-4 border-t-2 border-ink/15 pt-8">
        <h2 className="type-display text-3xl">{t("Join one")}</h2>
        <p>{t("Got a code from a roommate? Enter it here.")}</p>
        <JoinHouseholdForm />
      </section>

      <footer className="flex flex-col gap-1 border-t-2 border-ink/15 pt-6">
        <p className="text-ink-soft break-words">{t`Signed in as ${user.email}`}</p>
        <form action={signOut}>
          <button
            type="submit"
            className="flex min-h-11 items-center rounded font-bold underline underline-offset-4 outline-none focus-visible:ring-4 focus-visible:ring-fjord"
          >
            {t("Sign out")}
          </button>
        </form>
      </footer>
    </main>
  );
}
