"use server";

import { getT } from "@/lib/i18n/server";
import { allowAttempt, tooManyAttempts } from "@/lib/rate-limit";
import { getHouseholdFor, requireUser } from "@/lib/session";
import { pushConfig } from "./config";
import { hasSubscription, removeSubscription, saveChoices, saveSubscription, sendTest } from "./service";

// What the reminder switch under You does. A subscription is the person's own, so these
// need someone signed in, not a household. Every argument comes from the browser and is
// checked here or in the service.

type Result = { error?: string; saved?: boolean; message?: string } | undefined;

const off = "Reminders are not set up for this app yet.";

/** Remember this browser's subscription for whoever is signed in. */
export async function subscribePushAction(subscription: unknown): Promise<Result> {
  const user = await requireUser();
  if (!pushConfig()) return { error: off };
  const given = typeof subscription === "object" && subscription !== null ? (subscription as Record<string, unknown>) : {};
  const keys = typeof given.keys === "object" && given.keys !== null ? (given.keys as Record<string, unknown>) : {};
  const saved = await saveSubscription(user.id, { endpoint: given.endpoint, p256dh: keys.p256dh, auth: keys.auth });
  if (saved === "invalid") return { error: "This browser's reminders could not be switched on. Try again, or try another browser." };
  if (saved === "full") return { error: "You are reminded on ten phones and computers already. Switch one off first." };
  return undefined;
}

/** Forget this browser's subscription. */
export async function unsubscribePushAction(endpoint: unknown): Promise<Result> {
  const user = await requireUser();
  if (typeof endpoint === "string" && endpoint.length <= 1000) await removeSubscription(user.id, endpoint);
  return undefined;
}

/** Is this browser's subscription the signed-in person's? Someone else may have used the browser since. */
export async function pushIsMineAction(endpoint: unknown): Promise<boolean> {
  const user = await requireUser();
  return typeof endpoint === "string" && endpoint.length <= 1000 && (await hasSubscription(user.id, endpoint));
}

/** Which reminders the person wants. */
export async function saveReminderChoicesAction(dinners: unknown, cleaning: unknown): Promise<Result> {
  const user = await requireUser();
  if (typeof dinners !== "boolean" || typeof cleaning !== "boolean") return { error: "Choose which reminders you want." };
  await saveChoices(user.id, { dinners, cleaning });
  return undefined;
}

/** Send a reminder to try it out. */
export async function sendTestPushAction(): Promise<Result> {
  const user = await requireUser();
  const config = pushConfig();
  if (!config) return { error: off };
  if (!(await allowAttempt(`push-test:${user.id}`, 10, 3600))) return { error: tooManyAttempts };
  const t = await getT();
  const home = await getHouseholdFor(user.id);
  const sent = await sendTest(config, user.id, home?.household.name ?? "Kubbe", t);
  if (sent === "none") return { error: "Reminders are not switched on anywhere. Switch them on first." };
  if (sent === "failed") return { error: "The reminder could not be sent. Try again in a moment." };
  return { saved: true, message: "Sent. It should show up within a few seconds." };
}
