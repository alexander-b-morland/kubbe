import { z } from "zod";
import { DEFAULT_BOOK_AHEAD_DAYS, DEFAULT_RESOURCES } from "@/lib/booking/defaults";
import { clockLabel } from "@/lib/booking/status";
import { areaSchema, MAX_AREAS, SUGGESTED_AREAS } from "@/lib/cleaning/schema";
import { EXTRA_KEYS, type ExtraKey } from "@/lib/extras";
import { en, type Translate } from "@/lib/i18n";
import { householdNameSchema, kindRuleSchema, MAX_PER_KIND, resourceSchema } from "@/lib/settings-schema";
import { isTimeZone } from "@/lib/time";
import { problemIn } from "@/lib/validation";

// The first-time setup: what whoever starts a household is asked, what is filled in
// before they touch anything, and what a finished setup turns into. Pure: the browser
// checks each step with planSetup, and the server checks all of it again with the same
// function before anything is created. The checks themselves are the ones the Household
// screens use (settings-schema.ts, cleaning/schema.ts), so a value setup accepts is one
// the settings would accept too.

export const DEFAULT_TIME_ZONE = "Europe/Oslo";

/** The steps, in the order they are asked. The invite link comes after, once the household exists. */
export const SETUP_STEPS = ["household", "shower", "laundry", "cleaning", "more"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** What the setup form holds. Text as typed or picked, so it can be sent as it is. */
export type SetupForm = {
  name: string;
  timeZone: string;
  showers: string;
  showerSlot: string;
  showerMax: string;
  showerInRow: boolean;
  showerOpens: string;
  showerCloses: string;
  washers: string;
  dryers: string;
  laundrySlot: string;
  laundryInRow: boolean;
  laundryOpens: string;
  laundryCloses: string;
  cleaning: boolean;
  areas: string[];
  cleaningEvery: string;
  dinner: boolean;
  shopping: boolean;
  expenses: boolean;
};

const defaultOf = (kind: (typeof DEFAULT_RESOURCES)[number]["kind"]) => DEFAULT_RESOURCES.find((made) => made.kind === kind)!;

/** How many of the suggested rooms are ticked to begin with. */
const ROOMS_TICKED = 3;
const DEFAULT_ESTIMATE = 30;

/**
 * The form as it is first shown. Every value here is one planSetup accepts, so pressing
 * Next all the way through works. The booking values are the new-household defaults
 * (booking/defaults.ts): one shower, one washing machine, no dryer.
 */
export function setupDefaults(timeZone: string, t: Translate = en): SetupForm {
  const shower = defaultOf("shower");
  const washer = defaultOf("washer");
  return {
    name: "",
    timeZone: isTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE,
    showers: "1",
    showerSlot: String(shower.slotMinutes),
    showerMax: String(shower.maxPerDay),
    showerInRow: shower.allowBackToBack,
    showerOpens: clockLabel(shower.opensAt),
    showerCloses: clockLabel(shower.closesAt),
    washers: "1",
    dryers: "0",
    laundrySlot: String(washer.slotMinutes),
    laundryInRow: washer.allowBackToBack,
    laundryOpens: clockLabel(washer.opensAt),
    laundryCloses: clockLabel(washer.closesAt),
    cleaning: true,
    areas: SUGGESTED_AREAS.slice(0, ROOMS_TICKED).map((room) => t(room.name)),
    cleaningEvery: "7",
    dinner: true,
    shopping: true,
    expenses: true,
  };
}

export type PlannedResource = {
  kind: "shower" | "washer" | "dryer";
  name: string;
  enabled: boolean;
  slotMinutes: number;
  opensAt: number;
  closesAt: number;
  maxPerDay: number;
  allowBackToBack: boolean;
  bookAheadDays: number;
};

/** Everything creating the household writes, worked out and checked. */
export type SetupPlan = {
  name: string;
  timeZone: string;
  extras: ExtraKey[];
  resources: PlannedResource[];
  areas: { name: string; intervalDays: number; estimateMinutes: number }[];
};

export type SetupResult = { ok: true; plan: SetupPlan } | { ok: false; error: string; step: SetupStep };

const countSchema = z.coerce.number("Pick how many from the list.").int("Pick how many from the list.").min(0, "Pick how many from the list.").max(MAX_PER_KIND, "Pick how many from the list.");

const formSchema = z.object({
  name: z.unknown(),
  timeZone: z.unknown(),
  showers: z.unknown(),
  showerSlot: z.unknown(),
  showerMax: z.unknown(),
  showerInRow: z.unknown(),
  showerOpens: z.unknown(),
  showerCloses: z.unknown(),
  washers: z.unknown(),
  dryers: z.unknown(),
  laundrySlot: z.unknown(),
  laundryInRow: z.unknown(),
  laundryOpens: z.unknown(),
  laundryCloses: z.unknown(),
  cleaning: z.unknown(),
  areas: z.unknown(),
  cleaningEvery: z.unknown(),
  dinner: z.unknown(),
  shopping: z.unknown(),
  expenses: z.unknown(),
});

/** "Shower", "Shower 2", "Shower 3": the names a household's showers start with. */
function numbered(name: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => (index === 0 ? name : `${name} ${index + 1}`));
}

/**
 * Check a filled-in setup and work out what it creates. The first problem comes back as
 * a sentence with the step it belongs to, so the form can show it where it can be fixed.
 *
 * - "None" of a kind still makes one, switched off: a household always has one of each
 *   to switch on later (the settings never remove the last one either). No shower
 *   switches the Shower area off; no washing machine and no dryer switches Laundry off.
 * - The daily cap and "two in a row" are one rule per kind, so every shower gets the
 *   same, and washers and dryers share what is chosen for laundry.
 * - Happenings and the noticeboard are not asked about and start switched on.
 *
 * `t` words the names of the showers and machines, which are data from then on.
 */
export function planSetup(input: unknown, t: Translate = en): SetupResult {
  const refused = (step: SetupStep, error: { issues: readonly { message: string }[] }): SetupResult => ({ ok: false, step, error: problemIn(error) });
  const shape = formSchema.safeParse(input);
  if (!shape.success) return refused("household", shape.error);
  const form = shape.data;

  const name = householdNameSchema.safeParse(form.name);
  if (!name.success) return refused("household", name.error);
  if (!isTimeZone(form.timeZone)) return { ok: false, step: "household", error: "Pick a time zone from the list." };

  const resources: PlannedResource[] = [];
  // One kind's showers or machines. With none, the one that is made keeps the defaults.
  const add = (step: SetupStep, kind: PlannedResource["kind"], count: number, asked: { slot: unknown; opens: unknown; closes: unknown; max: unknown; inRow: unknown }): SetupResult | null => {
    const defaults = defaultOf(kind);
    const names = numbered(t(defaults.name), Math.max(count, 1));
    if (count === 0) {
      resources.push({ ...defaults, name: names[0], enabled: false, bookAheadDays: DEFAULT_BOOK_AHEAD_DAYS });
      return null;
    }
    const own = resourceSchema.safeParse({ name: names[0], enabled: true, slotMinutes: asked.slot, opensAt: asked.opens, closesAt: asked.closes, bookAheadDays: DEFAULT_BOOK_AHEAD_DAYS });
    if (!own.success) return refused(step, own.error);
    const rule = kindRuleSchema.safeParse({ maxPerDay: asked.max, allowBackToBack: asked.inRow });
    if (!rule.success) return refused(step, rule.error);
    for (const each of names) resources.push({ kind, ...own.data, ...rule.data, name: each });
    return null;
  };

  const showers = countSchema.safeParse(form.showers);
  if (!showers.success) return refused("shower", showers.error);
  const showerProblem = add("shower", "shower", showers.data, { slot: form.showerSlot, opens: form.showerOpens, closes: form.showerCloses, max: form.showerMax, inRow: form.showerInRow });
  if (showerProblem) return showerProblem;

  const washers = countSchema.safeParse(form.washers);
  if (!washers.success) return refused("laundry", washers.error);
  const dryers = countSchema.safeParse(form.dryers);
  if (!dryers.success) return refused("laundry", dryers.error);
  for (const [kind, count] of [["washer", washers.data], ["dryer", dryers.data]] as const) {
    // How many loads a day is not asked: it starts as the default and is under the rules.
    const problem = add("laundry", kind, count, { slot: form.laundrySlot, opens: form.laundryOpens, closes: form.laundryCloses, max: defaultOf(kind).maxPerDay, inRow: form.laundryInRow });
    if (problem) return problem;
  }

  const cleaning = form.cleaning === true;
  const areas: SetupPlan["areas"] = [];
  if (cleaning) {
    const named = z.array(z.unknown()).max(MAX_AREAS, `A household can have ${MAX_AREAS} rooms and chores. Remove one to add another.`).safeParse(form.areas);
    if (!named.success) return refused("cleaning", named.error);
    for (const entry of named.data) {
      // A suggested room keeps its own rough time; anything else gets half an hour.
      const suggested = SUGGESTED_AREAS.find((room) => t(room.name) === entry || room.name === entry);
      const area = areaSchema.safeParse({ name: entry, intervalDays: form.cleaningEvery, estimateMinutes: suggested?.minutes ?? DEFAULT_ESTIMATE });
      if (!area.success) return refused("cleaning", area.error);
      // The same room ticked and typed is one room.
      if (!areas.some((other) => other.name.toLowerCase() === area.data.name.toLowerCase())) areas.push(area.data);
    }
  }

  const on: Record<ExtraKey, boolean> = {
    shower: showers.data > 0,
    laundry: washers.data + dryers.data > 0,
    cleaning,
    dinner: form.dinner === true,
    shopping: form.shopping === true,
    expenses: form.expenses === true,
    happenings: true,
    board: true,
  };

  return { ok: true, plan: { name: name.data, timeZone: form.timeZone, extras: EXTRA_KEYS.filter((key) => on[key]), resources, areas } };
}

/**
 * What stands in the way of leaving this step: the first problem, if it is on this step
 * or an earlier one. A problem further on is that step's to show.
 */
export function problemAtStep(form: SetupForm, step: SetupStep): string | null {
  const result = planSetup(form);
  if (result.ok) return null;
  return SETUP_STEPS.indexOf(result.step) <= SETUP_STEPS.indexOf(step) ? result.error : null;
}
