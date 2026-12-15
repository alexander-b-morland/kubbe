import { lt, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { db } from "@/db";
import { rateLimit } from "@/db/schema";

// Counts attempts in the database, so the count is shared by every server instance
// and survives restarts. Used where guessing pays off: passwords and join codes.

/**
 * Count one attempt against `key`. Returns false once more than `max` attempts have
 * been made within the window. Limits apply in production only, so local work and
 * the browser tests are not slowed down.
 */
export async function allowAttempt(key: string, max: number, windowSeconds: number): Promise<boolean> {
  if (process.env.NODE_ENV !== "production") return true;

  const window = sql`now() + make_interval(secs => ${windowSeconds})`;
  const expired = sql`${rateLimit.resetsAt} <= now()`;
  const [row] = await db
    .insert(rateLimit)
    .values({ key, count: 1, resetsAt: window })
    .onConflictDoUpdate({
      target: rateLimit.key,
      set: {
        count: sql`case when ${expired} then 1 else ${rateLimit.count} + 1 end`,
        resetsAt: sql`case when ${expired} then ${window} else ${rateLimit.resetsAt} end`,
      },
    })
    .returning({ count: rateLimit.count });

  // Now and then, clear out rows nobody needs any more.
  if (Math.random() < 0.02) {
    await db.delete(rateLimit).where(lt(rateLimit.resetsAt, sql`now() - interval '1 day'`));
  }
  return row.count <= max;
}

/**
 * The address a request came from, out of its headers.
 *
 * On Vercel the platform sets these itself. Its documentation
 * (https://vercel.com/docs/headers/request-headers, read 2026-12-15) says of
 * `x-forwarded-for`: "we currently overwrite the X-Forwarded-For header and do not
 * forward external IPs. This restriction is in place to prevent IP spoofing." So a
 * client cannot choose its own address there. `x-vercel-forwarded-for` is "identical
 * to the x-forwarded-for header. However, x-forwarded-for could be overwritten if
 * you're using a proxy on top of Vercel", which makes it the one to prefer: it stays
 * right if a proxy is ever put in front. `x-real-ip` is documented as identical too.
 *
 * Anywhere else nothing vouches for the `x-vercel-` header, so it is not read: a client
 * could send it. There only `x-forwarded-for` is used, and it is only as good as
 * whatever sits in front of the server. (The limits are off outside production.)
 */
export function addressFrom(get: (name: string) => string | null, onVercel: boolean): string {
  const first = (value: string | null) => value?.split(",")[0]?.trim() || "";
  const names = onVercel ? ["x-vercel-forwarded-for", "x-real-ip", "x-forwarded-for"] : ["x-forwarded-for"];
  for (const name of names) {
    const address = first(get(name));
    if (address) return address.slice(0, 64);
  }
  return "unknown";
}

/** The address this request came from. See `addressFrom` for which header is believed. */
export async function clientAddress(): Promise<string> {
  const all = await headers();
  return addressFrom((name) => all.get(name), Boolean(process.env.VERCEL));
}

export type Limit = { key: string; max: number; windowSeconds: number };

/**
 * What a sign-in attempt is counted against. All three must have room.
 *
 * The tight one is the address together with the place it comes from. Counting the
 * address alone let anyone who knew it lock its owner out with eight wrong guesses;
 * now those guesses only lock out the place they came from. Two looser ones stand
 * behind it: one per email, against guesses spread over many places, set high enough
 * that it takes a real effort to reach and short enough to pass; and one per place,
 * against one place trying many accounts.
 */
export function signInLimits(email: string, address: string): Limit[] {
  return [
    { key: `sign-in:pair:${email}|${address}`, max: 8, windowSeconds: 900 },
    { key: `sign-in:email:${email}`, max: 100, windowSeconds: 3600 },
    { key: `sign-in:address:${address}`, max: 40, windowSeconds: 900 },
  ];
}

/** Count one attempt against each limit. False if any of them is used up. */
export async function allowAll(limits: readonly Limit[]): Promise<boolean> {
  const results = await Promise.all(limits.map((limit) => allowAttempt(limit.key, limit.max, limit.windowSeconds)));
  return results.every(Boolean);
}

export const tooManyAttempts = "Too many attempts. Wait a few minutes and try again.";
