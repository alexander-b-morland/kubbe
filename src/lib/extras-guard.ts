import { redirect } from "next/navigation";
import { hasExtra, type ExtraKey } from "@/lib/extras";
import { requireHousehold } from "@/lib/session";

/** Home is the place to be when the household has switched an area off. */
export function ensureExtra(household: { extras: string[] }, key: ExtraKey) {
  if (!hasExtra(household, key)) redirect("/home");
}

/**
 * The signed-in user and their household, for a screen or action that belongs to an
 * extra. If the household has switched that extra off, Home is the place to be.
 */
export async function requireExtra(key: ExtraKey) {
  const found = await requireHousehold();
  ensureExtra(found.household, key);
  return found;
}

/** The area a bookable thing belongs to: a shower to Shower, a washing machine or dryer to Laundry. */
export function extraOfKind(kind: "shower" | "washer" | "dryer"): "shower" | "laundry" {
  return kind === "shower" ? "shower" : "laundry";
}

/**
 * The same as `requireExtra`, for an action that is shared between areas and only knows
 * which one it is in once it has looked something up: booking and cancelling. `kindOf`
 * gets the household and answers with the kind of the thing acted on, or null when
 * there is no such thing in this household. The area is never taken from the request
 * or from the address it was posted to: a dryer is Laundry's, wherever the press came from.
 */
export async function requireExtraOfKind<Found extends { kind: "shower" | "washer" | "dryer" }>(
  lookUp: (householdId: string, userId: string) => Promise<Found | null>,
) {
  const session = await requireHousehold();
  const found = await lookUp(session.household.id, session.user.id);
  if (found) ensureExtra(session.household, extraOfKind(found.kind));
  return { ...session, found };
}
