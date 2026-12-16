import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ secret: null as string | null, keys: false, runs: 0, fail: false }));

vi.mock("@/lib/push/config", () => ({
  cronSecret: () => state.secret,
  pushConfig: () => (state.keys ? { publicKey: "p", privateKey: "s", subject: "mailto:a@b.c" } : null),
}));
vi.mock("@/lib/push/service", () => ({
  runReminders: async () => {
    state.runs++;
    if (state.fail) throw new Error("https://fcm.googleapis.com/fcm/send/secret-endpoint");
    return { households: 1, reminders: 2, people: 1, gone: 0, failed: 0, aheadSeconds: 90_720 };
  },
}));

import { GET } from "./route";

const SECRET = "a-long-enough-secret-for-cron";
const call = (authorization?: string) => GET(new Request("http://localhost/api/cron/reminders", { headers: authorization ? { authorization } : {} }));

beforeEach(() => Object.assign(state, { secret: null, keys: false, runs: 0, fail: false }));

describe("the scheduled call for reminders", () => {
  it("says it is off and does nothing when no secret is set, whatever is sent", async () => {
    state.keys = true;
    for (const header of [undefined, "Bearer ", `Bearer ${SECRET}`, "Bearer undefined", "Bearer null"]) {
      const response = await call(header);
      expect(response.status).toBe(200);
      expect((await response.json()).push).toBe("off");
    }
    expect(state.runs).toBe(0);
  });

  it("refuses a call without the secret, or with a wrong one", async () => {
    Object.assign(state, { secret: SECRET, keys: true });
    for (const header of [undefined, "", "Bearer", "Bearer wrong", SECRET, `bearer ${SECRET}`, `Bearer ${SECRET}x`, `Basic ${SECRET}`]) {
      const response = await call(header);
      expect(response.status, String(header)).toBe(401);
      expect(await response.json()).toEqual({ error: "Not allowed." });
    }
    expect(state.runs).toBe(0);
  });

  it("with the secret but no keys, says push is off and sends nothing", async () => {
    state.secret = SECRET;
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(200);
    expect((await response.json()).push).toBe("off");
    expect(state.runs).toBe(0);
  });

  it("with the secret and the keys, sends what is due and answers with counts only", async () => {
    Object.assign(state, { secret: SECRET, keys: true });
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ push: "on", households: 1, reminders: 2, people: 1, gone: 0, failed: 0, aheadSeconds: 90_720 });
    expect(state.runs).toBe(1);
  });

  it("does not repeat what went wrong to the caller", async () => {
    Object.assign(state, { secret: SECRET, keys: true, fail: true });
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("secret-endpoint");
  });
});
