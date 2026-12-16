"use server";

import { APIError } from "better-auth/api";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { auth } from "@/lib/auth";
import type { FormState } from "@/lib/form-state";
import { joinHousehold } from "@/lib/households";
import { getLocale, getT, rememberLocale, savedLocale, saveLocale } from "@/lib/i18n/server";
import { isJoinCode, normaliseJoinCode } from "@/lib/join-code";
import { allowAll, allowAttempt, clientAddress, signInLimits, tooManyAttempts } from "@/lib/rate-limit";
import { removeSubscriptionsOf } from "@/lib/push/service";
import { getUser, safeNextPath } from "@/lib/session";
import { line } from "@/lib/text";
import { problemIn } from "@/lib/validation";

const signUpSchema = z.object({
  name: line("Enter your name.").pipe(z.string().min(1, "Enter your name.").max(60, "Keep your name under 60 characters.")),
  email: z.email("Enter a valid email address.").trim().toLowerCase(),
  password: z.string().min(8, "Use at least 8 characters for your password.").max(128, "Use at most 128 characters for your password."),
});

const signInSchema = z.object({
  email: z.email("Enter a valid email address.").trim().toLowerCase(),
  password: z.string().min(1, "Enter your password."),
});

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

export async function signUp(_previous: FormState, form: FormData): Promise<FormState> {
  const values = { name: text(form, "name"), email: text(form, "email") };
  const parsed = signUpSchema.safeParse({ ...values, password: text(form, "password") });
  // Everything that is wrong at once, one line per field, so it takes one try to fix.
  if (!parsed.success) {
    const seen = new Set<PropertyKey>();
    const first = parsed.error.issues.filter((issue) => !seen.has(issue.path[0]) && seen.add(issue.path[0]));
    // Several sentences in one message: each is said in the reader's language here.
    const t = await getT();
    return { error: first.map((issue) => t(issue.message)).join(" "), values };
  }
  // Creating accounts is open to anyone, so one address can only make so many an hour.
  if (!(await allowAttempt(`sign-up:${await clientAddress()}`, 20, 3600))) return { error: tooManyAttempts, values };

  let userId: string | undefined;
  try {
    const created = await auth.api.signUpEmail({ body: parsed.data, headers: await headers() });
    userId = created.user.id;
  } catch (error) {
    if (error instanceof APIError) {
      const taken = error.body?.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" || error.body?.code === "USER_ALREADY_EXISTS";
      return {
        error: taken
          ? "That email already has an account. Sign in instead."
          : "Couldn't create your account. Check your details and try again.",
        values,
      };
    }
    throw error;
  }
  if (userId) await saveLocale(userId, await getLocale());
  const next = safeNextPath(form.get("next"), "/onboarding");
  // An account made from an invitation is for that household: join it now, with no second screen
  // asking the same thing. If the code no longer works, the invitation screen says so.
  const code = normaliseJoinCode(next.replace(/^\/join\//, ""));
  if (next.startsWith("/join/") && isJoinCode(code)) {
    if (userId && (await allowAttempt(`join:user:${userId}`, 10, 3600)) && (await allowAttempt(`join:address:${await clientAddress()}`, 30, 3600))) {
      const joined = await joinHousehold(userId, code);
      if (joined.ok) redirect("/home");
    }
  }
  redirect(next);
}

export async function signIn(_previous: FormState, form: FormData): Promise<FormState> {
  const values = { email: text(form, "email") };
  const parsed = signInSchema.safeParse({ ...values, password: text(form, "password") });
  if (!parsed.success) return { error: problemIn(parsed.error), values };
  // Guessing passwords is slowed down. See signInLimits for what is counted, and why a
  // stranger who knows an address can no longer lock its owner out.
  if (!(await allowAll(signInLimits(parsed.data.email, await clientAddress())))) return { error: tooManyAttempts, values };

  let signedIn: string | undefined;
  try {
    signedIn = (await auth.api.signInEmail({ body: parsed.data, headers: await headers() })).user.id;
  } catch (error) {
    // Only a refusal from the auth library means the details were wrong.
    // Anything else is our fault, and goes to the error screen.
    if (error instanceof APIError && (error.status === "UNAUTHORIZED" || error.statusCode === 401)) {
      // On an invitation, the same words would leave someone who has no account yet stuck.
      // Said to everyone who gets it wrong there, so it tells nobody whether the address has one.
      const invited = safeNextPath(form.get("next"), "").startsWith("/join/");
      return {
        error: invited
          ? "Wrong email or password. Check both and try again. No account yet? Create one with this invitation."
          : "Wrong email or password. Check both and try again.",
        values,
      };
    }
    throw error;
  }
  // The language they chose before comes with them to this device.
  const chosen = signedIn ? await savedLocale(signedIn) : null;
  if (chosen) await rememberLocale(chosen);
  redirect(safeNextPath(form.get("next"), "/home"));
}

/** Ends this session: its row is deleted, so the cookie is worth nothing from the next request on. */
export async function signOut() {
  await auth.api.signOut({ headers: await headers() });
  redirect("/");
}

/**
 * "Sign out everywhere": ends every session of the account, on every phone and laptop,
 * this one included. For a phone that was lost, or a shared computer left signed in.
 */
export async function signOutEverywhere(): Promise<FormState> {
  // Every phone and computer: none of them is reminded any more either.
  const user = await getUser();
  if (user) await removeSubscriptionsOf(user.id);
  try {
    await auth.api.revokeSessions({ headers: await headers() });
  } catch (error) {
    // Not signed in any more: there is nothing left to end, and the front page says so.
    if (!(error instanceof APIError && (error.status === "UNAUTHORIZED" || error.statusCode === 401))) throw error;
  }
  redirect("/");
}
