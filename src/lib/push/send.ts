import { generateRequestDetails } from "web-push";
import { isPushEndpoint, type PushConfig } from "./config";
import type { PushMessage } from "./due";

// Hands one message to a browser's push service. The `web-push` package does the
// signing (VAPID) and the encryption (aes128gcm), which are easy to get subtly wrong;
// the request itself is an ordinary fetch.

export type PushTarget = { endpoint: string; p256dh: string; auth: string };

/** "gone": the browser no longer has this subscription, forget it. "failed": try another time. */
export type PushResult = "ok" | "gone" | "failed";

export async function sendPush(config: PushConfig, target: PushTarget, message: PushMessage, ttlSeconds: number): Promise<PushResult> {
  // Checked when it was saved, and again here: a row is never trusted with where the server calls.
  if (!isPushEndpoint(target.endpoint)) return "gone";
  try {
    // The package works out where to post, the signed headers and the encrypted body.
    const request = generateRequestDetails({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } }, JSON.stringify(message), {
      vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey },
      // How long the push service keeps it for a phone that is off. A reminder is not worth much late.
      TTL: Math.max(60, Math.min(Math.round(ttlSeconds), 86_400)),
      urgency: "normal",
    });
    const response = await fetch(request.endpoint, {
      method: "POST",
      headers: request.headers as Record<string, string>,
      body: new Uint8Array(request.body as Buffer),
      // A push service never sends the server anywhere else.
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return "ok";
    if (response.status === 404 || response.status === 410) return "gone";
    return failed(response.status);
  } catch {
    // Nothing of the error is repeated: it can hold the endpoint, which is never logged.
    return failed(0);
  }
}

function failed(status: number): PushResult {
  console.error(`A reminder could not be handed to the push service (status ${status || "none"}).`);
  return "failed";
}
