import { describe, expect, it, vi } from "vitest";

// The module talks to the database and reads request headers; the rules tested here do neither.
vi.mock("@/db", () => ({ db: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { addressFrom, signInLimits } from "./rate-limit";

const from = (headers: Record<string, string>) => (name: string) => headers[name] ?? null;

describe("addressFrom", () => {
  it("prefers the header only Vercel sets, when on Vercel", () => {
    const get = from({ "x-vercel-forwarded-for": "203.0.113.7", "x-real-ip": "198.51.100.1", "x-forwarded-for": "10.0.0.1" });
    expect(addressFrom(get, true)).toBe("203.0.113.7");
  });

  it("falls back to x-real-ip, then x-forwarded-for, on Vercel", () => {
    expect(addressFrom(from({ "x-real-ip": "198.51.100.1", "x-forwarded-for": "10.0.0.1" }), true)).toBe("198.51.100.1");
    expect(addressFrom(from({ "x-forwarded-for": "10.0.0.1" }), true)).toBe("10.0.0.1");
  });

  it("does not believe the Vercel header anywhere else, where a client could send it", () => {
    const get = from({ "x-vercel-forwarded-for": "203.0.113.7", "x-real-ip": "198.51.100.1", "x-forwarded-for": "10.0.0.1" });
    expect(addressFrom(get, false)).toBe("10.0.0.1");
    expect(addressFrom(from({ "x-vercel-forwarded-for": "203.0.113.7" }), false)).toBe("unknown");
  });

  it("takes the first address of a list, trimmed, and keeps it short", () => {
    expect(addressFrom(from({ "x-forwarded-for": " 203.0.113.7 , 10.0.0.1" }), false)).toBe("203.0.113.7");
    expect(addressFrom(from({ "x-forwarded-for": "x".repeat(500) }), false)).toHaveLength(64);
  });

  it("says unknown when there is nothing", () => {
    expect(addressFrom(from({}), true)).toBe("unknown");
    expect(addressFrom(from({ "x-forwarded-for": " " }), false)).toBe("unknown");
  });
});

describe("signInLimits", () => {
  const key = (email: string, address: string, start: string) => signInLimits(email, address).find((limit) => limit.key.startsWith(start))!;

  it("keys the tight limit on the email and the address together", () => {
    const mine = key("kari@example.com", "203.0.113.7", "sign-in:pair:");
    const stranger = key("kari@example.com", "198.51.100.1", "sign-in:pair:");
    expect(mine.key).not.toBe(stranger.key);
    expect(mine.max).toBe(8);
  });

  it("so a stranger's wrong guesses do not use up the owner's tries", () => {
    const used = new Map<string, number>();
    const attempt = (email: string, address: string) =>
      signInLimits(email, address)
        .map((limit) => {
          used.set(limit.key, (used.get(limit.key) ?? 0) + 1);
          return used.get(limit.key)! <= limit.max;
        })
        .every(Boolean);
    const results = Array.from({ length: 20 }, () => attempt("kari@example.com", "198.51.100.1"));
    expect(results.slice(0, 8).every(Boolean)).toBe(true);
    expect(results.slice(8).some(Boolean)).toBe(false);
    expect(attempt("kari@example.com", "203.0.113.7")).toBe(true);
  });

  it("keeps a much looser ceiling per email, and one per address, behind it", () => {
    const perEmail = key("kari@example.com", "203.0.113.7", "sign-in:email:");
    const perAddress = key("kari@example.com", "203.0.113.7", "sign-in:address:");
    expect(perEmail.key).toBe("sign-in:email:kari@example.com");
    expect(perEmail.max).toBeGreaterThanOrEqual(10 * key("kari@example.com", "203.0.113.7", "sign-in:pair:").max);
    expect(perAddress.key).toBe("sign-in:address:203.0.113.7");
    expect(perAddress.max).toBe(40);
  });
});
