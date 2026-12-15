import { en, m, type Translate } from "@/lib/i18n";

// What a new household starts with. An admin can change all of it later. Changing a
// number here changes it for households made from then on, never for ones that exist.
const hour = 60;

export const DEFAULT_RESOURCES = [
  // A morning and an evening shower. The cap is what makes "not two in a row" work:
  // with a third slot to spare, 06:00 and 06:40 gets round the rule at no cost to
  // whoever does it. With two, it costs them the evening.
  { kind: "shower", name: m("Shower"), enabled: true, slotMinutes: 20, opensAt: 6 * hour, closesAt: 23 * hour, maxPerDay: 2, allowBackToBack: false },
  // Two loads in a row is how people wash, so the machines allow it.
  { kind: "washer", name: m("Washing machine"), enabled: true, slotMinutes: 120, opensAt: 7 * hour, closesAt: 23 * hour, maxPerDay: 2, allowBackToBack: true },
  // Not every household has a dryer, so it starts switched off.
  { kind: "dryer", name: m("Dryer"), enabled: false, slotMinutes: 120, opensAt: 7 * hour, closesAt: 23 * hour, maxPerDay: 2, allowBackToBack: true },
] as const;

export const DEFAULT_BOOK_AHEAD_DAYS = 7;

export function defaultResourcesFor(householdId: string, t: Translate = en) {
  return DEFAULT_RESOURCES.map((defaults) => ({
    ...defaults,
    name: t(defaults.name),
    householdId,
    bookAheadDays: DEFAULT_BOOK_AHEAD_DAYS,
  }));
}
