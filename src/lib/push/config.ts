import { env } from "@/lib/env";

// Whether reminders are switched on for this deployment. They are optional: with none of
// the variables set, nothing is offered and nothing is sent, and nothing fails.

export type PushConfig = { publicKey: string; privateKey: string; subject: string };

const bytes = (value: string) => (/^[A-Za-z0-9_-]+$/.test(value) ? Buffer.from(value, "base64url").length : 0);

/** Are these three a usable set of VAPID keys? The shape is checked, so a typo switches reminders off instead of failing every send. */
export function readPushConfig(values: { VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string }): PushConfig | null {
  const publicKey = values.VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = values.VAPID_PRIVATE_KEY?.trim() ?? "";
  const subject = values.VAPID_SUBJECT?.trim() ?? "";
  if (!publicKey || !privateKey || !subject) return null;
  // An uncompressed P-256 point and its 32-byte secret, as `web-push generate-vapid-keys` prints them.
  if (bytes(publicKey) !== 65 || bytes(privateKey) !== 32) return null;
  if (!/^mailto:.+@.+|^https:\/\/.+/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

let warned = false;

/** The keys reminders are sent with, or null when reminders are off. */
export function pushConfig(): PushConfig | null {
  const config = readPushConfig(env);
  if (!config && !warned && (env.VAPID_PUBLIC_KEY || env.VAPID_PRIVATE_KEY || env.VAPID_SUBJECT)) {
    warned = true;
    // Says which are there, never what they hold.
    console.error("Reminders are off: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT must all be set and well formed. See .env.example.");
  }
  return config;
}

/** The secret the scheduled call must carry, or null when none usable is set. */
export function cronSecret(): string | null {
  const secret = env.CRON_SECRET?.trim() ?? "";
  // Vercel asks for at least 16 characters. Anything shorter could be guessed.
  return secret.length >= 16 ? secret : null;
}

/**
 * The push services browsers use. A subscription's endpoint comes from the browser, which
 * means from whoever is asking: the server only ever posts to these, so nobody can make
 * it call an address of their choosing.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /\.push\.apple\.com$/];

export function isPushEndpoint(value: unknown, production = process.env.NODE_ENV === "production"): value is string {
  if (typeof value !== "string" || value.length > 1000) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  // Outside production, a stand-in push service on this machine, for the tests.
  if (!production && url.protocol === "http:" && url.hostname === "127.0.0.1") return true;
  return url.protocol === "https:" && (url.port === "" || url.port === "443") && PUSH_HOSTS.some((host) => host.test(url.hostname));
}
