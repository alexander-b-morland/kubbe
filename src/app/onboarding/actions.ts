"use server";

import { redirect } from "next/navigation";
import type { FormState } from "@/lib/form-state";
import { createHousehold, joinHousehold } from "@/lib/households";
import { isJoinCode, normaliseJoinCode } from "@/lib/join-code";
import { allowAttempt, clientAddress, tooManyAttempts } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n/server";
import { planSetup, type SetupStep } from "@/lib/setup";

export type SetupState = { error: string; step: SetupStep } | undefined;

/**
 * The end of the first-time setup: check everything that was chosen, then create the
 * household with it. `values` is the whole form and arrives from the browser, so nothing
 * in it is trusted: planSetup checks it with the rules the Household screens use.
 */
export async function setUpHouseholdAction(_previous: SetupState, values: unknown): Promise<SetupState> {
  const user = await requireUser();
  const planned = planSetup(values, await getT());
  if (!planned.ok) return { error: planned.error, step: planned.step };

  const created = await createHousehold(user.id, planned.plan);
  // Already in a household (a second tab, a double press): home is the place.
  redirect(created.ok ? "/onboarding/invite" : "/home");
}

export async function joinHouseholdAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const user = await requireUser();
  const typed = String(form.get("code") ?? "");
  const code = normaliseJoinCode(typed);
  if (!isJoinCode(code)) {
    return {
      error: "A join code is 6 letters and numbers. Check it and try again.",
      values: { code: typed },
    };
  }

  // A join code is short enough to guess at, given enough tries. So tries are counted.
  const [byUser, byAddress] = await Promise.all([
    allowAttempt(`join:user:${user.id}`, 10, 3600),
    allowAttempt(`join:address:${await clientAddress()}`, 30, 3600),
  ]);
  if (!byUser || !byAddress) return { error: tooManyAttempts, values: { code: typed } };

  const result = await joinHousehold(user.id, code);
  if (!result.ok && result.reason === "not-found") {
    return {
      error: "No household has that code. Check it with the person who shared it.",
      values: { code: typed },
    };
  }
  if (!result.ok && result.reason === "full") {
    return { error: "That household is full. Ask its admin to make room.", values: { code: typed } };
  }
  redirect("/home");
}
