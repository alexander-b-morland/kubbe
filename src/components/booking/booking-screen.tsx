import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { AreaHeader, areaStyle } from "@/components/area/area-header";
import { AutoRefresh } from "@/components/booking/auto-refresh";
import { SlotList, type SlotRow } from "@/components/booking/slot-list";
import type { Room } from "@/components/illustrations/room-art";
import type { Resource } from "@/db/schema";
import { bookResource, cancelBookingForMember, cancelResourceBooking } from "@/lib/booking/actions";
import { neighbourOf, refusalFor, slotsForDay, withKindRule } from "@/lib/booking/rules";
import { listDayBookings, listOwnElsewhereOn, listResources } from "@/lib/booking/service";
import { clockLabel, describeGap, describeNow, describeRule } from "@/lib/booking/status";
import { addDays, clockTime, dayInZone, describeDay, isDay } from "@/lib/time";
import { getT } from "@/lib/i18n/server";

export type BookingTheme = {
  /** Class for the row of a slot you have. */
  mine: string;
  /** Colour of the pen circle. */
  pen: string;
};

type Props = {
  /** "/shower" or "/laundry". */
  basePath: string;
  /** Extra query parameters to keep when changing day, such as the chosen machine. */
  query?: Record<string, string>;
  room: Room;
  /** The word used in the small line above the headline: "Shower", "Washing machine". */
  label: string;
  theme: BookingTheme;
  resource: Resource;
  household: { id: string; name: string; timeZone: string };
  userId: string;
  requestedDay: unknown;
  /** An admin may cancel a roommate's booking, for someone who booked and is away. The server checks again. */
  isAdmin?: boolean;
  /** Where an admin changes this thing's rules. Left out for everyone else. */
  manageHref?: string;
  /** Shown in the header under the headline, for example a machine switcher. */
  headerExtra?: ReactNode;
  /** Shown above the slots, and given the chosen day. */
  children?: (context: { day: string; now: Date }) => ReactNode;
};

const focusRing = "outline-none focus-visible:ring-4 focus-visible:ring-fjord";

/** The whole booking screen for one resource: header, day picker and slots. */
export async function BookingScreen(props: Props) {
  const t = await getT();
  const { basePath, query = {}, room, label, theme, household, userId } = props;
  const timeZone = household.timeZone;
  const now = new Date();
  const today = dayInZone(now, timeZone);
  const lastDay = addDays(today, props.resource.bookAheadDays);
  const requested = props.requestedDay;
  const day = isDay(requested) && requested >= today && requested <= lastDay ? requested : today;
  const isToday = day === today;

  const [bookings, ownElsewhere, all] = await Promise.all([
    listDayBookings(props.resource.id, household.id, day, timeZone),
    listOwnElsewhereOn(household.id, userId, props.resource, day, timeZone),
    listResources(household.id),
  ]);
  // The daily cap and "two in a row" are one rule for the kind, whichever one is shown.
  const resource = withKindRule(props.resource, all);
  const upcoming = slotsForDay(day, resource, timeZone).filter((slot) => slot.endsAt > now);

  const rows: SlotRow[] = upcoming.map((slot) => {
    const key = slot.startsAt.toISOString();
    const time = clockTime(slot.startsAt, timeZone);
    // A slot that has started can still be taken, but say that part of it is gone.
    const underWay = slot.startsAt <= now ? t`Now, until ${clockTime(slot.endsAt, timeZone)}` : undefined;
    const booked = bookings.find((b) => b.startsAt < slot.endsAt && b.endsAt > slot.startsAt);
    if (booked?.userId === userId) {
      return { key, time, state: "mine", bookingId: booked.id, cancellable: booked.endsAt > now, underWay };
    }
    if (booked) return { key, time, state: "taken", name: booked.name, colour: booked.colour, underWay, bookingId: props.isAdmin ? booked.id : undefined };

    const refusal = refusalFor({ slot, rules: resource, timeZone, now, dayBookings: bookings, userId, ownElsewhere });
    if (refusal === "back-to-back") {
      const neighbour = neighbourOf({ slot, dayBookings: bookings, userId, ownElsewhere });
      return { key, time, state: "blocked", reason: neighbour ? describeGap(neighbour, timeZone, t) : t("Leave a gap next to your slot") };
    }
    if (refusal === "own-overlap") return { key, time, state: "blocked", reason: resource.kind === "shower" ? t("You have another shower then") : resource.kind === "washer" ? t("You have another wash then") : t("You have another dryer slot then") };
    if (refusal === "daily-limit") {
      // Said once above the list, not on every row.
      return { key, time, state: "blocked", reason: "" };
    }
    return { key, time, state: "free", underWay };
  });

  // A booking made before an admin changed the hours or slot length may no longer line
  // up with any slot. It is still a booking, so it gets a row of its own.
  for (const booked of bookings) {
    const onGrid = upcoming.some((slot) => booked.startsAt < slot.endsAt && booked.endsAt > slot.startsAt);
    if (onGrid || booked.endsAt <= now) continue;
    const key = booked.startsAt.toISOString();
    const time = clockTime(booked.startsAt, timeZone);
    rows.push(
      booked.userId === userId
        ? { key, time, state: "mine", bookingId: booked.id, cancellable: true }
        : { key, time, state: "taken", name: booked.name, colour: booked.colour, bookingId: props.isAdmin ? booked.id : undefined },
    );
  }
  rows.sort((a, b) => a.key.localeCompare(b.key));
  const atLimit = rows.some((row) => row.state === "blocked" && row.reason === "");

  // The headline says what matters right now: who has it, or how long it is free.
  const describe = describeDay(day, t);
  const headline = isToday
    ? describeNow({ rules: resource, bookings, now, timeZone, userId, t })
    : describe.weekday;

  const hrefFor = (option: string) => {
    const params = new URLSearchParams(query);
    if (option !== today) params.set("day", option);
    const search = params.toString();
    return search ? `${basePath}?${search}` : basePath;
  };
  const days = Array.from({ length: resource.bookAheadDays + 1 }, (_, index) => addDays(today, index));
  const rules = describeRule(resource, t);
  const canBookTomorrow = resource.bookAheadDays > 0;

  return (
    <main className="mx-auto flex w-full max-w-md flex-col lg:max-w-3xl lg:pt-6" style={areaStyle(room, { "--pen": theme.pen } as CSSProperties)}>
      <AutoRefresh />

      <AreaHeader area={room} eyebrow={`${label}, ${isToday ? t("today") : `${describe.dayOfMonth} ${describe.monthShort}`}`} extra={props.headerExtra}>
        {headline}
      </AreaHeader>

      <nav aria-label={t("Day")} className="flex gap-2 overflow-x-auto px-4 py-4">
        {days.map((option) => {
          const optionLabel = describeDay(option, t);
          const active = option === day;
          return (
            <Link
              key={option}
              href={hrefFor(option)}
              aria-current={active ? "date" : undefined}
              className={`flex min-w-14 flex-col items-center rounded-2xl border-2 border-ink px-3 py-2 ${active ? "bg-ink text-paper" : ""} ${focusRing}`}
            >
              <span className="text-sm font-semibold">{option === today ? t("Today") : optionLabel.weekdayShort}</span>
              <span className="type-display text-2xl">{optionLabel.dayOfMonth}</span>
            </Link>
          );
        })}
      </nav>

      <section className="flex flex-col gap-2 px-3 pb-10">
        {props.children?.({ day, now })}
        <p className="flex flex-wrap items-center gap-x-3 px-3 text-sm text-ink-soft">
          <span data-testid="rule-line">{rules}</span>
          {props.manageHref ? (
            <Link href={props.manageHref} data-testid="manage" className={`flex min-h-11 items-center rounded font-bold text-ink underline underline-offset-4 ${focusRing}`}>
              {t("Change the rules")}
            </Link>
          ) : null}
        </p>
        {atLimit ? (
          <p className="mx-3 rounded-2xl bg-ink px-4 py-3 font-semibold text-paper" data-testid="at-limit">
            {isToday ? t`You've booked your ${resource.maxPerDay} for today. Cancel one to take another.` : t`You've booked your ${resource.maxPerDay} for this day. Cancel one to take another.`}
          </p>
        ) : null}
        {rows.length > 0 ? (
          <SlotList
            key={`${resource.id}-${day}`}
            rows={rows}
            mineClassName={theme.mine}
            book={bookResource.bind(null, resource.id)}
            cancel={cancelResourceBooking}
            cancelFor={props.isAdmin ? cancelBookingForMember : undefined}
          />
        ) : (
          <div className="flex flex-col items-start gap-3 px-3 pt-6">
            <h2 className="type-display text-3xl">{isToday ? t("No slots left today") : t("No slots left this day")}</h2>
            {canBookTomorrow && isToday ? (
              <Link href={hrefFor(addDays(today, 1))} className="flex h-11 items-center font-bold underline underline-offset-4">
                {t("Book for tomorrow")}
              </Link>
            ) : (
              <p>{t`Booking opens again at ${clockLabel(resource.opensAt)} tomorrow.`}</p>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
