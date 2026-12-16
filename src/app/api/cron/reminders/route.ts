import { createHash, timingSafeEqual } from "node:crypto";
import { cronSecret, pushConfig } from "@/lib/push/config";
import { runReminders } from "@/lib/push/service";

// The one address in the app that is called by a machine and not by someone signed in:
// Vercel Cron calls it on the schedule in vercel.json, and it sends the reminders that
// are due. It takes nothing from the request but the secret in the Authorization header,
// and answers with counts only.
//
// Without CRON_SECRET nobody is let in, and without the VAPID keys there is nothing to
// send with: both answer "off" with a 200, so a deployment that has not set reminders up
// does not fill its log with failures once a day.

const same = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

const answer = (body: Record<string, unknown>, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  // Read first, on purpose. A GET handler that never looks at the request is run once
  // when the app is built and its answer kept: built without the secret, this route
  // would then answer "off" for good.
  const given = request.headers.get("authorization") ?? "";
  const secret = cronSecret();
  if (!secret) return answer({ push: "off", why: "CRON_SECRET is not set, or is shorter than 16 characters." });
  if (!same(given, `Bearer ${secret}`)) return answer({ error: "Not allowed." }, 401);
  const config = pushConfig();
  if (!config) return answer({ push: "off", why: "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are not all set and well formed." });
  try {
    return answer({ push: "on", ...(await runReminders(config)) });
  } catch {
    // The error could name a subscription. Say only that it failed; the next run picks up what was not sent.
    console.error("Working out the reminders failed.");
    return answer({ push: "on", error: "Failed." }, 500);
  }
}
