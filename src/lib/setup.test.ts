import { describe, expect, it } from "vitest";
import { DEFAULT_RESOURCES } from "@/lib/booking/defaults";
import { translator } from "@/lib/i18n";
import { planSetup, problemAtStep, SETUP_STEPS, setupDefaults, type SetupForm, type SetupPlan } from "./setup";

const nb = translator("nb");
const filled = (changes: Partial<SetupForm> = {}): SetupForm => ({ ...setupDefaults("Europe/Oslo"), name: "Kollektivet", ...changes });
const plan = (changes: Partial<SetupForm> = {}): SetupPlan => {
  const result = planSetup(filled(changes));
  if (!result.ok) throw new Error(`${result.step}: ${result.error}`);
  return result.plan;
};
const refusal = (input: unknown) => {
  const result = planSetup(input);
  if (result.ok) throw new Error("accepted");
  return result;
};
const ofKind = (made: SetupPlan, kind: string) => made.resources.filter((resource) => resource.kind === kind);

describe("what the setup starts with", () => {
  it("asks for nothing but a name: with one typed, every step passes", () => {
    const form = filled();
    for (const step of SETUP_STEPS) expect(problemAtStep(form, step)).toBeNull();
    expect(planSetup(form).ok).toBe(true);
  });

  it("stops on the first step until there is a name", () => {
    const form = setupDefaults("Europe/Oslo");
    expect(problemAtStep(form, "household")).toBe("Give your household a name.");
    expect(refusal(form).step).toBe("household");
  });

  it("takes the device's time zone when the server knows it, and Oslo's otherwise", () => {
    expect(setupDefaults("America/New_York").timeZone).toBe("America/New_York");
    expect(setupDefaults("Mars/Olympus_Mons").timeZone).toBe("Europe/Oslo");
    expect(setupDefaults("").timeZone).toBe("Europe/Oslo");
  });

  it("is prefilled with the defaults a new household had before there was a setup", () => {
    const made = plan();
    const defaults = (kind: string) => DEFAULT_RESOURCES.find((resource) => resource.kind === kind)!;
    expect(made.resources).toHaveLength(3);
    for (const kind of ["shower", "washer", "dryer"]) {
      expect(ofKind(made, kind)).toEqual([{ ...defaults(kind), bookAheadDays: 7 }]);
    }
    expect(ofKind(made, "dryer")[0].enabled).toBe(false);
    expect(made.extras).toEqual(["shower", "laundry", "cleaning", "dinner", "shopping", "expenses", "happenings", "board"]);
    expect(made.timeZone).toBe("Europe/Oslo");
  });

  it("ticks three rooms, cleaned weekly", () => {
    expect(plan().areas).toEqual([
      { name: "Bathroom", intervalDays: 7, estimateMinutes: 30 },
      { name: "Kitchen", intervalDays: 7, estimateMinutes: 30 },
      { name: "Living room", intervalDays: 7, estimateMinutes: 20 },
    ]);
  });
});

describe("showers", () => {
  it("makes as many as asked for, all under the one rule", () => {
    const made = plan({ showers: "3", showerSlot: "15", showerMax: "1", showerInRow: true, showerOpens: "05:30", showerCloses: "24:00" });
    const showers = ofKind(made, "shower");
    expect(showers.map((shower) => shower.name)).toEqual(["Shower", "Shower 2", "Shower 3"]);
    for (const shower of showers) {
      expect(shower).toMatchObject({ enabled: true, slotMinutes: 15, maxPerDay: 1, allowBackToBack: true, opensAt: 330, closesAt: 1440, bookAheadDays: 7 });
    }
  });

  it("with none, keeps one switched off and switches the area off", () => {
    const made = plan({ showers: "0", showerOpens: "23:00", showerCloses: "06:00" });
    expect(ofKind(made, "shower")).toEqual([{ ...DEFAULT_RESOURCES[0], enabled: false, bookAheadDays: 7 }]);
    expect(made.extras).not.toContain("shower");
  });

  it("refuses what the rules screen would refuse, in the same words", () => {
    expect(refusal(filled({ showerOpens: "22:00", showerCloses: "06:00" }))).toEqual({ ok: false, step: "shower", error: "Closing time must be after opening time." });
    expect(refusal(filled({ showerSlot: "180", showerOpens: "06:00", showerCloses: "07:00" })).error).toBe("The opening hours are shorter than one slot.");
    expect(refusal(filled({ showerSlot: "17" })).error).toBe("Pick a slot length from the list.");
    expect(refusal(filled({ showerMax: "0" })).error).toBe("Allow at least 1 slot a day.");
    expect(refusal(filled({ showerMax: "2.5" })).error).toBe("Enter slots a day as a whole number, from 1 to 12.");
    expect(refusal(filled({ showerMax: "" })).step).toBe("shower");
    expect(refusal(filled({ showers: "7" }))).toEqual({ ok: false, step: "shower", error: "Pick how many from the list." });
  });

  it("holds a problem back until its step", () => {
    const form = filled({ showerMax: "99" });
    expect(problemAtStep(form, "household")).toBeNull();
    expect(problemAtStep(form, "shower")).toBe("Allow at most 12 slots a day.");
    expect(problemAtStep(form, "more")).toBe("Allow at most 12 slots a day.");
  });
});

describe("laundry", () => {
  it("gives washers and dryers the same cycle, hours and 'in a row'", () => {
    const made = plan({ washers: "2", dryers: "1", laundrySlot: "90", laundryInRow: false, laundryOpens: "08:00", laundryCloses: "22:00" });
    expect(ofKind(made, "washer").map((washer) => washer.name)).toEqual(["Washing machine", "Washing machine 2"]);
    expect(ofKind(made, "dryer").map((dryer) => dryer.name)).toEqual(["Dryer"]);
    for (const machine of [...ofKind(made, "washer"), ...ofKind(made, "dryer")]) {
      expect(machine).toMatchObject({ enabled: true, slotMinutes: 90, allowBackToBack: false, opensAt: 480, closesAt: 1320, maxPerDay: 2 });
    }
  });

  it("with no machines at all, switches the area off and keeps one of each for later", () => {
    const made = plan({ washers: "0", dryers: "0" });
    expect(made.extras).not.toContain("laundry");
    expect(ofKind(made, "washer")).toMatchObject([{ enabled: false }]);
    expect(ofKind(made, "dryer")).toMatchObject([{ enabled: false }]);
  });

  it("with only a dryer, keeps laundry on and the washer off", () => {
    const made = plan({ washers: "0", dryers: "1" });
    expect(made.extras).toContain("laundry");
    expect(ofKind(made, "washer")[0].enabled).toBe(false);
    expect(ofKind(made, "dryer")[0].enabled).toBe(true);
  });

  it("puts a problem with the hours on the laundry step", () => {
    expect(refusal(filled({ laundryOpens: "12:00", laundryCloses: "12:00" }))).toEqual({ ok: false, step: "laundry", error: "Closing time must be after opening time." });
  });
});

describe("cleaning", () => {
  it("switched off, makes no rooms whatever is ticked", () => {
    const made = plan({ cleaning: false });
    expect(made.areas).toEqual([]);
    expect(made.extras).not.toContain("cleaning");
  });

  it("gives every room the chosen rhythm, a suggestion its own rough time and anything else half an hour", () => {
    expect(plan({ areas: ["Take out the trash", "  Balcony  "], cleaningEvery: "14" }).areas).toEqual([
      { name: "Take out the trash", intervalDays: 14, estimateMinutes: 5 },
      { name: "Balcony", intervalDays: 14, estimateMinutes: 30 },
    ]);
  });

  it("makes one room of the same name twice", () => {
    expect(plan({ areas: ["Kitchen", "kitchen ", "KITCHEN"] }).areas).toHaveLength(1);
  });

  it("may be on with no rooms yet", () => {
    expect(plan({ areas: [] })).toMatchObject({ areas: [] });
    expect(plan({ areas: [] }).extras).toContain("cleaning");
  });

  it("refuses a rhythm off the list, a name too long, and more rooms than a household can have", () => {
    expect(refusal(filled({ cleaningEvery: "5" }))).toEqual({ ok: false, step: "cleaning", error: "Pick how often from the list." });
    expect(refusal(filled({ areas: ["x".repeat(31)] })).error).toBe("Keep the name under 30 characters.");
    expect(refusal(filled({ areas: Array.from({ length: 21 }, (_, index) => `Room ${index}`) })).error).toBe("A household can have 20 rooms and chores. Remove one to add another.");
  });
});

describe("what else is switched on", () => {
  it("follows the three ticks, and leaves happenings and the noticeboard on", () => {
    expect(plan({ dinner: false, shopping: false, expenses: false }).extras).toEqual(["shower", "laundry", "cleaning", "happenings", "board"]);
    expect(plan({ shopping: false }).extras).toEqual(["shower", "laundry", "cleaning", "dinner", "expenses", "happenings", "board"]);
  });
});

describe("in Norwegian", () => {
  it("names the showers, machines and suggested rooms in the language of whoever starts the household", () => {
    const form = { ...setupDefaults("Europe/Oslo", nb), name: "Kollektivet", showers: "2" };
    const result = planSetup(form, nb);
    if (!result.ok) throw new Error(result.error);
    expect(result.plan.resources.map((resource) => resource.name)).toEqual(["Dusj", "Dusj 2", "Vaskemaskin", "Tørketrommel"]);
    // A suggested room is recognised by its Norwegian name, so it keeps its own rough time.
    expect(result.plan.areas).toHaveLength(3);
    expect(result.plan.areas[2].estimateMinutes).toBe(20);
  });
});

describe("what a forged request sends", () => {
  it("never gets the validator's own wording back", () => {
    const sentence = "That didn't look right. Check what you entered and try again.";
    expect(refusal(null)).toEqual({ ok: false, step: "household", error: sentence });
    expect(refusal("name=x").error).toBe(sentence);
    expect(refusal({ ...filled(), areas: "Kitchen" })).toEqual({ ok: false, step: "cleaning", error: sentence });
    expect(refusal({ ...filled(), areas: [{ name: "Kitchen" }] }).step).toBe("cleaning");
    expect(refusal({ ...filled(), showers: -1 }).error).toBe("Pick how many from the list.");
    expect(refusal({ ...filled(), showerInRow: "yes" }).error).toBe(sentence);
  });

  it("refuses a time zone the server does not know, and a name that is too long", () => {
    expect(refusal(filled({ timeZone: "Mars/Olympus_Mons" }))).toEqual({ ok: false, step: "household", error: "Pick a time zone from the list." });
    expect(refusal({ ...filled(), timeZone: 7 }).error).toBe("Pick a time zone from the list.");
    expect(refusal(filled({ name: "x".repeat(41) })).error).toBe("Keep the name under 40 characters.");
  });

  it("gives nobody a role and sets no money rule: the plan has no place for either", () => {
    const result = planSetup({ ...filled(), role: "admin", currency: "EUR", simplifyDebts: true, extras: ["expenses"] });
    if (!result.ok) throw new Error(result.error);
    expect(Object.keys(result.plan).sort()).toEqual(["areas", "extras", "name", "resources", "timeZone"]);
  });

  it("counts only a real tick as switched on", () => {
    const result = planSetup({ ...filled(), dinner: "on", cleaning: 1 });
    if (!result.ok) throw new Error(result.error);
    expect(result.plan.extras).not.toContain("dinner");
    expect(result.plan.extras).not.toContain("cleaning");
  });
});
