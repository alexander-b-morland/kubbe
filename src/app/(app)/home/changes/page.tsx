import type { Metadata } from "next";
import Link from "next/link";
import { TabHeader } from "@/components/area/area-header";
import { NoticeRow } from "@/components/notices/notice-row";
import { ActionButton } from "@/components/ui/action-button";
import type { PersonLike } from "@/components/avatar/person";
import { listFormerMembers } from "@/lib/expenses";
import { listMembers } from "@/lib/households";
import { getT } from "@/lib/i18n/server";
import { describeNotice, KEEP_DAYS, listRecent } from "@/lib/notices";
import { requireHousehold } from "@/lib/session";
import { addDays, clockTime, dayInZone, shortDate } from "@/lib/time";
import { allNoticesSeenAction } from "../actions";

// This screen depends on who is signed in, so it is rendered per request.
export const instant = false;

export const metadata: Metadata = { title: "What changed" };

const ring = "outline-none focus-visible:ring-4 focus-visible:ring-fjord";
const turn = `flex min-h-11 items-center rounded-full border-2 border-ink px-4 text-sm font-bold ${ring}`;

/**
 * Everything this person was told in the last weeks, seen or not, newest first, a page
 * at a time. Reading it changes nothing: what is new stays marked "New" until "Got it",
 * so opening the screen by accident (or the browser fetching it ahead) loses nothing.
 */
export default async function ChangesPage({ searchParams }: PageProps<"/home/changes">) {
  const t = await getT();
  const { user, household } = await requireHousehold();
  const asked = Number((await searchParams).page);
  const page = Number.isInteger(asked) && asked > 0 && asked < 1000 ? asked : 0;
  const now = new Date();
  const timeZone = household.timeZone;
  const today = dayInZone(now, timeZone);

  const [{ notices, more }, members, movedOut] = await Promise.all([listRecent(household.id, user.id, page, now), listMembers(household.id), listFormerMembers(household.id)]);
  const people = new Map<string, PersonLike>(members.map((member) => [member.userId, member]));
  const names = new Map<string, string>(members.map((member) => [member.userId, member.name]));
  for (const former of movedOut) names.set(former.userId, t`${former.name} (moved out)`);
  const nameOf = (userId: string) => names.get(userId) ?? t("Someone who moved out");

  // One heading per day, in the household's zone.
  const days: { day: string; rows: typeof notices }[] = [];
  for (const each of notices) {
    const day = dayInZone(each.createdAt, timeZone);
    const last = days.at(-1);
    if (last?.day === day) last.rows.push(each);
    else days.push({ day, rows: [each] });
  }
  const dayLabel = (day: string) => (day === today ? t("Today") : day === addDays(today, -1) ? t("Yesterday") : shortDate(day, t));
  const unseen = notices.filter((each) => !each.seenAt);
  const at = (address: number) => (address === 0 ? "/home/changes" : `/home/changes?page=${address}`);

  return (
    <main className="mx-auto flex w-full max-w-md flex-col lg:max-w-3xl lg:pt-6">
      <TabHeader art="home" name={t("What changed")} eyebrow={household.name} back={{ href: "/home", label: "Home" }}>
        {t("What changed")}
      </TabHeader>

      <div className="flex flex-col gap-6 p-6">
        <p className="text-ink-soft">{t`What others changed that was yours: money, dinners, turns, bookings. Kept for ${KEEP_DAYS} days.`}</p>

        {unseen.length > 0 ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1" data-testid="unseen">
            <p className="font-semibold">{unseen.length === 1 ? t("1 is new.") : t`${unseen.length} are new.`}</p>
            <ActionButton align="start" action={allNoticesSeenAction.bind(null, unseen[0].createdAt.toISOString())}>
              {t("Got it")}
            </ActionButton>
          </div>
        ) : null}

        {notices.length === 0 ? (
          <p className="rounded-3xl border-2 border-ink/20 p-5 text-lg font-semibold" data-testid="no-changes">
            {page === 0 ? t("Nothing of yours has been changed by anyone else lately.") : t("Nothing older than that.")}
          </p>
        ) : (
          days.map(({ day, rows }) => (
            <section key={day} aria-labelledby={`day-${day}`} className="flex flex-col">
              <h2 id={`day-${day}`} className="type-display text-2xl">
                {dayLabel(day)}
              </h2>
              <ul className="flex flex-col">
                {rows.map((each) => (
                  <NoticeRow
                    key={each.id}
                    kind={each.kind}
                    actor={each.actorId ? people.get(each.actorId) : undefined}
                    sentence={describeNotice(each, nameOf, t) ?? ""}
                    href={each.href}
                    when={clockTime(each.createdAt, timeZone)}
                    tag={
                      each.seenAt ? null : (
                        <span data-testid="new" className="rounded-full bg-barn px-2 text-xs font-bold text-paper">
                          {t("New")}
                        </span>
                      )
                    }
                  />
                ))}
              </ul>
            </section>
          ))
        )}

        {page > 0 || more ? (
          <nav aria-label={t("Pages")} className="flex flex-wrap justify-between gap-3">
            {page > 0 ? (
              <Link href={at(page - 1)} className={turn}>
                {t("Newer")}
              </Link>
            ) : (
              <span />
            )}
            {more ? (
              <Link href={at(page + 1)} className={turn}>
                {t("Older")}
              </Link>
            ) : null}
          </nav>
        ) : null}
      </div>
    </main>
  );
}
