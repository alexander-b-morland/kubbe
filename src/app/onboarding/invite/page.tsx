import type { Metadata } from "next";
import Link from "next/link";
import { InviteAddress, ShareCode } from "@/app/(app)/home/share-code";
import { getT } from "@/lib/i18n/server";
import { formatJoinCode } from "@/lib/join-code";
import { requireHousehold } from "@/lib/session";

// This screen depends on who is signed in, so it is rendered per request.
export const instant = false;

export const metadata: Metadata = { title: "Invite your roommates" };

/** Where the first-time setup ends: the household exists, and here is how the others get in. */
export default async function InvitePage() {
  const t = await getT();
  const { household } = await requireHousehold();

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-8 p-6 pt-10">
      <header className="flex flex-col gap-2">
        <p className="font-semibold text-spruce" role="status">
          {t("All set")}
        </p>
        <h1 className="type-display text-5xl break-words">{t`${household.name} is ready`}</h1>
      </header>

      <section aria-labelledby="invite-heading" className="flex flex-col items-start gap-3 rounded-3xl bg-ochre/20 p-5" data-testid="invite">
        <h2 id="invite-heading" className="type-display text-3xl">
          {t("Invite your roommates")}
        </h2>
        <p>{t("Send them this link, or give them the code to type in when they have made an account.")}</p>
        <InviteAddress code={household.joinCode} />
        <p className="type-display text-4xl tracking-widest whitespace-nowrap" data-testid="join-code">
          {formatJoinCode(household.joinCode)}
        </p>
        <ShareCode code={household.joinCode} />
      </section>

      <p className="text-ink-soft">{t("Everything you just chose can be changed under Household, and the code is there too.")}</p>

      <Link
        href="/home"
        className="flex h-14 w-full items-center justify-center rounded-full border-2 border-ink px-6 text-lg font-bold outline-none transition-transform focus-visible:ring-4 focus-visible:ring-fjord focus-visible:ring-offset-2 focus-visible:ring-offset-paper active:scale-[0.98]"
      >
        {t("Go to Home")}
      </Link>
    </main>
  );
}
