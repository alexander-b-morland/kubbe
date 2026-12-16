import { describe, expect, it } from "vitest";
import { translator } from "@/lib/i18n";
import { clockTime, dayInZone, instantInZone } from "@/lib/time";
import { fitsRules, noLongerFitting, planZoneChange, reanchor, whose } from "./changes";
import { planSetup, setupDefaults } from "@/lib/setup";
import { DEFAULT_RESOURCES } from "./defaults";
import { kindRule, neighbourOf, refusalFor, withKindRule, type ResourceRules } from "./rules";
import { describeGap } from "./status";

const oslo = "Europe/Oslo";
const kathmandu = "Asia/Kathmandu";
const day = "2026-11-17";
const at = (clock: string, onDay = day, zone = oslo) => {
  const [hours, minutes] = clock.split(":").map(Number);
  return instantInZone(onDay, hours * 60 + minutes, zone);
};
const booking = (clock: string, minutes: number, onDay = day, zone = oslo) => ({
  startsAt: at(clock, onDay, zone),
  endsAt: new Date(at(clock, onDay, zone).getTime() + minutes * 60_000),
});
const grid = { slotMinutes: 20, opensAt: 6 * 60, closesAt: 23 * 60 };
const now = at("05:00");

describe("which bookings fit new rules", () => {
  it("keeps a booking that is still one slot", () => {
    expect(fitsRules(booking("07:00", 20), grid, oslo)).toBe(true);
    // 06:00 to 06:30 is also a slot of a 30-minute grid that opens at 06:00.
    expect(fitsRules(booking("06:00", 30), { ...grid, slotMinutes: 30 }, oslo)).toBe(true);
  });

  it("does not keep one that is off the grid, the wrong length or outside the hours", () => {
    expect(fitsRules(booking("06:20", 20), { ...grid, slotMinutes: 30 }, oslo)).toBe(false);
    expect(fitsRules(booking("06:00", 20), { ...grid, slotMinutes: 30 }, oslo)).toBe(false);
    expect(fitsRules(booking("06:00", 20), { ...grid, opensAt: 10 * 60, closesAt: 20 * 60 }, oslo)).toBe(false);
    expect(fitsRules(booking("21:00", 20), { ...grid, opensAt: 10 * 60, closesAt: 20 * 60 }, oslo)).toBe(false);
    // The grid starts at opening time: opening half an hour later moves every slot.
    expect(fitsRules(booking("07:00", 20), { ...grid, opensAt: 6 * 60 + 30 }, oslo)).toBe(false);
    expect(fitsRules(booking("07:10", 20), { ...grid, opensAt: 6 * 60 + 30 }, oslo)).toBe(true);
  });

  it("cancels only what is still to come and no longer fits", () => {
    const bookings = [
      { id: "started", ...booking("04:50", 20) },
      { id: "fits", ...booking("06:00", 30) },
      { id: "off-grid", ...booking("06:40", 20) },
      { id: "fits-too", ...booking("07:00", 30) },
    ];
    const gone = noLongerFitting(bookings, { ...grid, slotMinutes: 30 }, oslo, now);
    expect(gone.map((row) => row.id)).toEqual(["off-grid"]);
  });

  it("leaves a booking alone once it has started, whatever the rules say", () => {
    const underWay = { id: "now", ...booking("04:50", 20) };
    expect(noLongerFitting([underWay], { ...grid, slotMinutes: 180 }, oslo, now)).toEqual([]);
  });
});

describe("the same time on the clock in another zone", () => {
  it("keeps 06:00 on Tuesday at 06:00 on Tuesday", () => {
    const moved = reanchor(at("06:00"), oslo, kathmandu);
    expect(moved.same).toBe(true);
    expect(dayInZone(moved.instant, kathmandu)).toBe(day);
    expect(clockTime(moved.instant, kathmandu)).toBe("06:00");
    // Kathmandu is 4 hours 45 minutes ahead of Oslo in winter, so the instant is that much earlier.
    expect(at("06:00").getTime() - moved.instant.getTime()).toBe((4 * 60 + 45) * 60_000);
  });

  it("goes there and back to the same instant", () => {
    const there = reanchor(at("19:00"), oslo, "Asia/Tokyo");
    expect(reanchor(there.instant, "Asia/Tokyo", oslo).instant.getTime()).toBe(at("19:00").getTime());
  });

  it("says so when the new zone has no such time, on the day its clock goes forward", () => {
    // 02:30 on 29 March 2026 exists in Kathmandu but not in Oslo, where 02:00 becomes 03:00.
    const moved = reanchor(at("02:30", "2026-03-29", kathmandu), kathmandu, oslo);
    expect(moved.same).toBe(false);
    // 03:30 that day exists in both.
    expect(reanchor(at("03:30", "2026-03-29", kathmandu), kathmandu, oslo).same).toBe(true);
  });
});

describe("what a time zone change does to bookings", () => {
  const row = (id: string, clock: string, onDay = day, zone = oslo, resourceId = "shower") => ({ id, resourceId, ...booking(clock, 30, onDay, zone) });

  it("keeps upcoming bookings at their time of day and leaves the rest", () => {
    const yesterday = "2026-11-16";
    const plan = planZoneChange(
      [row("over", "03:00", yesterday), row("under-way", "11:45", yesterday), row("a", "06:00"), row("b", "21:00")],
      oslo,
      kathmandu,
      at("12:00", yesterday),
    );
    expect(plan.cancelled).toEqual([]);
    expect(plan.moved.map((moved) => [moved.id, clockTime(moved.startsAt, kathmandu), clockTime(moved.endsAt, kathmandu)])).toEqual([
      ["a", "06:00", "06:30"],
      ["b", "21:00", "21:30"],
    ]);
  });

  it("cancels a booking that would already be over in the new zone", () => {
    // 06:00 in Oslo is still to come at 05:00 Oslo time; 06:00 in Kathmandu was hours ago.
    const plan = planZoneChange([row("early", "06:00"), row("late", "21:00")], oslo, kathmandu, at("05:30"));
    expect(plan.cancelled.map((gone) => gone.id)).toEqual(["early"]);
    expect(plan.moved.map((moved) => moved.id)).toEqual(["late"]);
  });

  it("cancels what cannot keep its time on a clock-change day, and nothing collides", () => {
    const spring = "2026-03-29";
    const plan = planZoneChange(
      [row("skipped", "02:30", spring, kathmandu), row("fine", "03:00", spring, kathmandu), row("other-shower", "02:30", spring, kathmandu, "basement")],
      kathmandu,
      oslo,
      at("12:00", "2026-03-20", kathmandu),
    );
    expect(plan.cancelled.map((gone) => gone.id).sort()).toEqual(["other-shower", "skipped"]);
    expect(plan.moved.map((moved) => [moved.id, clockTime(moved.startsAt, oslo)])).toEqual([["fine", "03:00"]]);
  });

  it("cancels a booking that would land on one under way on the same shower, not on another", () => {
    // Now is 12:10 in Oslo. Someone is in the shower until 12:30. Tokyo is 8 hours ahead,
    // so a 20:10 booking in Oslo time re-anchored to Tokyo starts at 12:10 Oslo time.
    const current = { id: "in-there", resourceId: "shower", ...booking("12:00", 30) };
    const later = { id: "later", resourceId: "shower", startsAt: at("20:15"), endsAt: at("20:45") };
    const elsewhere = { ...later, id: "elsewhere", resourceId: "basement" };
    const plan = planZoneChange([current, later, elsewhere], oslo, "Asia/Tokyo", at("12:10"));
    expect(plan.cancelled.map((gone) => gone.id)).toEqual(["later"]);
    expect(plan.moved.map((moved) => moved.id)).toEqual(["elsewhere"]);
  });
});

describe("whose bookings", () => {
  it("counts by name, in name order", () => {
    expect(whose([{ name: "Mei" }, { name: "Jonas" }, { name: "Mei" }, { name: "Mei" }, { name: "Jonas" }])).toBe("Jonas 2, Mei 3");
  });
});

describe("one rule for all of a kind", () => {
  const made = (id: string, kind: string, minute: number, maxPerDay: number, allowBackToBack: boolean) => ({
    id,
    kind,
    createdAt: new Date(Date.UTC(2026, 10, 1, 12, minute)),
    maxPerDay,
    allowBackToBack,
  });
  const upstairs = made("up", "shower", 0, 3, false);
  const basement = made("down", "shower", 5, 12, true);
  const washer = made("wash", "washer", 1, 2, true);
  const all = [basement, washer, upstairs];

  it("is the rule of the first one created of that kind", () => {
    expect(kindRule(all, "shower")).toEqual({ maxPerDay: 3, allowBackToBack: false });
    expect(kindRule(all, "washer")).toEqual({ maxPerDay: 2, allowBackToBack: true });
    expect(kindRule(all, "dryer")).toBeNull();
    expect(withKindRule(basement, all)).toMatchObject({ id: "down", maxPerDay: 3, allowBackToBack: false });
  });

  it("refuses the same whichever shower is pressed", () => {
    const rules = (found: typeof upstairs): ResourceRules => ({ ...withKindRule(found, all), slotMinutes: 30, opensAt: 6 * 60, closesAt: 23 * 60, bookAheadDays: 7 });
    const mine = (clock: string) => ({ userId: "jonas", ...booking(clock, 30) });
    const ask = (found: typeof upstairs, clock: string, here: ReturnType<typeof mine>[], elsewhere: ReturnType<typeof mine>[]) =>
      refusalFor({ slot: booking(clock, 30), rules: rules(found), timeZone: oslo, now, dayBookings: here, userId: "jonas", ownElsewhere: elsewhere });

    // Straight after his own 09:00, in the basement where "12 a day, in a row" was once set.
    expect(ask(basement, "09:30", [mine("09:00")], [])).toBe("back-to-back");
    expect(ask(upstairs, "09:30", [], [mine("09:00")])).toBe("back-to-back");
    // A fourth of the day, on either shower.
    const three = [mine("09:00"), mine("11:00"), mine("13:00")];
    expect(ask(basement, "15:00", three, [])).toBe("daily-limit");
    expect(ask(upstairs, "15:00", [], three)).toBe("daily-limit");
    expect(ask(basement, "15:00", three.slice(0, 2), [])).toBeNull();
  });
});

describe("the gap sentence", () => {
  const nb = translator("nb");
  const wanted = booking("07:20", 20);

  it("is the settled wording when the neighbour is on this sheet", () => {
    const neighbour = neighbourOf({ slot: wanted, dayBookings: [{ userId: "mei", ...booking("07:00", 20) }], userId: "mei" });
    expect(neighbour).toEqual({ startsAt: at("07:00") });
    expect(describeGap(neighbour!, oslo)).toBe("Leave a gap next to your slot");
  });

  it("names the time and the other shower when the neighbour is there", () => {
    const neighbour = neighbourOf({
      slot: wanted,
      dayBookings: [{ userId: "jonas", ...booking("07:00", 20) }],
      userId: "mei",
      ownElsewhere: [{ ...booking("12:00", 20), name: "Basement shower" }, { ...booking("07:40", 20), name: "Basement shower" }],
    });
    expect(describeGap(neighbour!, oslo)).toBe("Leave a gap next to your 07:40 in Basement shower");
    expect(describeGap(neighbour!, oslo, nb)).toBe("La det være en pause ved siden av tiden din 07:40 i Basement shower");
  });

  it("finds nothing when there is a gap", () => {
    expect(neighbourOf({ slot: wanted, dayBookings: [{ userId: "mei", ...booking("06:40", 20) }], userId: "mei" })).toBeNull();
  });
});

describe("what a new household starts with", () => {
  // What the first-time setup creates when every step is left as it is.
  const untouched = planSetup({ ...setupDefaults("Europe/Oslo"), name: "Kollektivet" });
  if (!untouched.ok) throw new Error(untouched.error);
  const byKind = Object.fromEntries(untouched.plan.resources.map((made) => [made.kind, made]));

  it("lets two loads of washing follow each other, and two dryer runs", () => {
    expect(byKind.washer.allowBackToBack).toBe(true);
    expect(byKind.dryer.allowBackToBack).toBe(true);
    expect(byKind.washer.maxPerDay).toBe(2);
  });

  it("gives the shower two slots a day, not in a row", () => {
    expect(byKind.shower).toMatchObject({ maxPerDay: 2, allowBackToBack: false, slotMinutes: 20, bookAheadDays: 7 });
  });

  it("makes the way round 'two in a row' cost the evening shower", () => {
    const rules: ResourceRules = { ...byKind.shower };
    const mine = (clock: string) => ({ userId: "ola", ...booking(clock, 20) });
    const ask = (clock: string, here: ReturnType<typeof mine>[]) =>
      refusalFor({ slot: booking(clock, 20), rules, timeZone: oslo, now, dayBookings: here, userId: "ola" });
    expect(ask("06:20", [mine("06:00")])).toBe("back-to-back");
    expect(ask("06:40", [mine("06:00")])).toBeNull();
    expect(ask("21:00", [mine("06:00"), mine("06:40")])).toBe("daily-limit");
  });

  it("keeps the dryer switched off", () => {
    expect(DEFAULT_RESOURCES.find((made) => made.kind === "dryer")?.enabled).toBe(false);
  });
});
