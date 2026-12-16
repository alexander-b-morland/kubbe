import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getHouseholdFor, requireUser } from "@/lib/session";
import { SetupWizard } from "./setup-wizard";

// This screen depends on who is signed in, so it is rendered per request.
export const instant = false;

export const metadata: Metadata = { title: "Set up your household" };

/** The first-time setup: a few steps, each filled in already, and the household exists at the end. */
export default async function SetupPage() {
  const user = await requireUser();
  // Setup is for a household that does not exist yet. One that does is changed under Household.
  if (await getHouseholdFor(user.id)) redirect("/home");
  // The zones this server knows. "UTC" is a zone a device can report, but the list leaves it out.
  const zones = [...new Set(["UTC", ...Intl.supportedValuesOf("timeZone")])].sort();
  return <SetupWizard zones={zones} />;
}
