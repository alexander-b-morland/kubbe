import { createECDH, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { config } from "dotenv";
import { button, cleanUp, hid, nextPair, query, seen, signUp, uid } from "./polish-helpers";
import { createHousehold } from "./setup";

// Reminders (web push). Two halves, because the feature is optional:
//
// - With no VAPID keys and no CRON_SECRET (how the app is deployed until the owner sets
//   them), the first half checks that nothing is offered and the scheduled route says off.
// - With them set for the dev server, the second half runs instead. Put the four values
//   in the untracked .env.development.local, restart the dev server and run this file.
//
// A headless browser has no push service to subscribe to, so the browser's own
// `pushManager.subscribe` is replaced by a stand-in that hands back a subscription
// pointing at a small server in this test. Everything after that is real: the server
// stores it, signs and encrypts with the real keys, and posts to the stand-in, which
// decrypts the message the way a browser would. What is NOT covered here is a real
// phone showing the notification: that is checked by hand (see the pull request).

config({ path: ".env.development.local", quiet: true });
const secret = process.env.CRON_SECRET ?? "";
const route = "/api/cron/reminders";

cleanUp();

const on = async (page: Page) => (await page.request.get(route)).status() === 401;

test.describe("reminders are off until the keys are set", () => {
  test("the scheduled route says off, and nothing is offered under You", async ({ page }) => {
    test.skip(await on(page), "This server has reminders set up.");
    const tries: Record<string, string>[] = [{}, { authorization: "Bearer anything-at-all-0123456789" }];
    for (const headers of tries) {
      const response = await page.request.get(route, { headers });
      expect(response.status()).toBe(200);
      expect((await response.json()).push).toBe("off");
    }
    // Only GET exists.
    expect((await page.request.post(route)).status()).toBe(405);

    nextPair();
    await page.goto("/sign-up");
    await signUp(page, "Ida", "ida");
    await createHousehold(page, "Kollektivet");
    await page.goto("/profile");
    await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Reminders" })).toHaveCount(0);
    await expect(page.getByTestId("reminders")).toHaveCount(0);
    // Signing out still works without a subscription to give up.
    await button(page, "Sign out").click();
    await expect(page).toHaveURL(/\/$/);
  });
});

// ---------------------------------------------------------------------------------

type Received = { path: string; authorization: string; encoding: string; ttl: string; message: { title: string; body: string; url: string; tag: string } };

/** A stand-in for a browser's push service and the browser behind it. */
async function standIn() {
  // The package web-push itself encrypts with: here it decrypts, as the browser would.
  const name = "http_ece";
  const loaded = (await import(name)) as { default?: unknown };
  const ece = (loaded.default ?? loaded) as { decrypt(body: Buffer, options: Record<string, unknown>): Buffer };
  const browserKey = createECDH("prime256v1");
  browserKey.generateKeys();
  const authSecret = randomBytes(16);
  const received: Received[] = [];
  const state = { gone: false };
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (state.gone) {
        response.writeHead(410).end();
        return;
      }
      const plain = ece.decrypt(Buffer.concat(chunks), { version: "aes128gcm", privateKey: browserKey, authSecret: authSecret.toString("base64url") });
      received.push({
        path: request.url ?? "",
        authorization: String(request.headers.authorization),
        encoding: String(request.headers["content-encoding"]),
        ttl: String(request.headers.ttl),
        message: JSON.parse(plain.toString("utf8")),
      });
      response.writeHead(201).end();
    });
  });
  return {
    received,
    state,
    listen: () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve())),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    subscription: () => ({
      endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/push/${randomBytes(8).toString("hex")}`,
      keys: { p256dh: browserKey.getPublicKey().toString("base64url"), auth: authSecret.toString("base64url") },
    }),
  };
}

/** Replace the browser's push subscription with one that points at the stand-in. */
async function fakeBrowserPush(context: BrowserContext, subscription: { endpoint: string; keys: { p256dh: string; auth: string } }) {
  await context.grantPermissions(["notifications"]);
  await context.addInitScript((given) => {
    const KEY = "e2e-push-subscribed";
    const make = () => ({ endpoint: given.endpoint, toJSON: () => given, unsubscribe: async () => (localStorage.removeItem(KEY), true) });
    PushManager.prototype.subscribe = async function () {
      localStorage.setItem(KEY, "1");
      return make() as unknown as PushSubscription;
    };
    PushManager.prototype.getSubscription = async function () {
      return localStorage.getItem(KEY) ? (make() as unknown as PushSubscription) : null;
    };
    Notification.requestPermission = async () => "granted";
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
  }, subscription);
}

const subscriptions = (who: string) => Number(query(`select count(*) from push_subscription where user_id = '${uid(who)}'`));
const callCron = (page: Page, token = secret) => page.request.get(route, { headers: { authorization: `Bearer ${token}` } });
/**
 * A run that looks a day ahead, like the one a day. How far a run looks follows from how
 * far apart the last runs were, and this test calls the route seconds apart: forgetting
 * the earlier runs, and what was sent, gives the morning run again.
 */
const morningRun = (page: Page, who: string) => {
  query("delete from reminder_run");
  query(`delete from reminder_sent where user_id = '${uid(who)}'`);
  return callCron(page);
};

test.describe("reminders, with the keys set", () => {
  test("switch on, try one, get what is due exactly once, choose, switch off", async ({ page, context }) => {
    test.skip(!(await on(page)), "This server has no reminders set up: add the keys to .env.development.local to run this half.");
    test.skip(secret.length < 16, "CRON_SECRET must be in .env.development.local for the test to call the route.");
    test.slow();
    const push = await standIn();
    await push.listen();
    try {
      await fakeBrowserPush(context, push.subscription());
      nextPair();
      await page.goto("/sign-up");
      await signUp(page, "Kari", "kari");
      // With the three rooms: alone, every first turn is hers.
      await createHousehold(page, "Kollektivet", { rooms: true });

      // The route: no secret and a wrong one are refused.
      expect((await page.request.get(route)).status()).toBe(401);
      expect((await callCron(page, "wrong-secret-0123456789")).status()).toBe(401);

      // Under You.
      await page.goto("/profile");
      const box = seen(page, "reminders");
      await expect(page.getByRole("heading", { name: "Reminders" })).toBeVisible();
      await expect(button(page, "Remind me on this phone")).toBeVisible();
      await page.screenshot({ path: "test-shots/push-off.png", fullPage: true });
      await button(page, "Remind me on this phone").click();
      await expect(box.getByText("Reminders are on for this phone.")).toBeVisible();
      expect(subscriptions("kari")).toBe(1);
      await expect(box.getByRole("checkbox", { name: "Dinners I am in for" })).toBeChecked();
      await expect(box.getByRole("checkbox", { name: "My cleaning turns" })).toBeChecked();
      await page.screenshot({ path: "test-shots/push-on.png", fullPage: true });

      // It is still on after a reload: the browser's subscription is hers.
      await page.reload();
      await expect(box.getByText("Reminders are on for this phone.")).toBeVisible();

      // One to try: signed with VAPID, encrypted, and readable by the browser's key.
      await button(page, "Send me one to try").click();
      await expect(box.getByText("Sent. It should show up within a few seconds.")).toBeVisible();
      expect(push.received).toHaveLength(1);
      expect(push.received[0].authorization).toMatch(/^vapid t=.+, k=.+/);
      expect(push.received[0].encoding).toBe("aes128gcm");
      expect(push.received[0].message).toEqual({ title: "Kollektivet", body: "This is what a reminder looks like.", url: "/profile", tag: "test" });

      // A dinner tonight that she cooks, put there directly: late, so it is still ahead
      // whenever this runs. And no memory of earlier runs, so the route looks a day ahead.
      const household = hid("kari");
      query(
        `insert into dinner (household_id, day, time, cook_id, planned_by) select id, to_char(now() at time zone time_zone, 'YYYY-MM-DD'), 1439, '${uid("kari")}', '${uid("kari")}' from household where id = '${household}'`,
      );
      query(`insert into dinner_reply (dinner_id, user_id, going) select id, '${uid("kari")}', true from dinner where household_id = '${household}'`);
      query("delete from reminder_run");

      const first = await callCron(page);
      expect(first.status()).toBe(200);
      const counts = await first.json();
      expect(counts.push).toBe("on");
      expect(counts.reminders).toBeGreaterThanOrEqual(4);
      expect(Object.keys(counts).sort()).toEqual(["aheadSeconds", "failed", "gone", "households", "people", "push", "reminders"]);
      // One message for all four: the dinner she cooks and the three rooms.
      expect(push.received).toHaveLength(2);
      const summary = push.received[1].message;
      expect(summary.title).toBe("Kollektivet");
      expect(summary.url).toBe("/home");
      expect(summary.body).toContain("You cook dinner today at 23:59.");
      for (const room of ["Bathroom", "Kitchen", "Living room"]) expect(summary.body).toContain(`${room} is your turn`);
      expect(Number(query(`select count(*) from reminder_sent where user_id = '${uid("kari")}'`))).toBe(4);
      expect(query(`select last_ok_at is not null from push_subscription where user_id = '${uid("kari")}'`)).toBe("true");

      // Exactly once: again straight away, and twice at the same moment.
      await callCron(page);
      await Promise.all([callCron(page), callCron(page)]);
      expect(push.received).toHaveLength(2);
      // And once more as a run that looks a whole day ahead again: still nothing new.
      query("delete from reminder_run");
      await Promise.all([callCron(page), callCron(page)]);
      expect(push.received).toHaveLength(2);

      // A turn that is done is not brought up; one she no longer wants is not either.
      await box.getByRole("checkbox", { name: "My cleaning turns" }).uncheck();
      await expect.poll(() => query(`select remind_cleaning from profile where user_id = '${uid("kari")}'`)).toBe("false");
      await morningRun(page, "kari");
      expect(push.received).toHaveLength(3);
      expect(push.received[2].message).toMatchObject({ body: "You cook dinner today at 23:59.", tag: expect.stringMatching(/^dinner:.+:cook$/) });
      expect(push.received[2].message.url).toMatch(/^\/dinner\/[0-9a-f-]{36}$/);

      // In Norwegian for a Norwegian reader.
      query(`update profile set locale = 'nb' where user_id = '${uid("kari")}'`);
      await morningRun(page, "kari");
      expect(push.received[3].message.body).toBe("Du lager middag i dag kl. 23:59.");
      query(`update profile set locale = 'en' where user_id = '${uid("kari")}'`);

      // Switch off: the server forgets this phone.
      await button(page, "Stop reminding me on this phone").click();
      await expect(button(page, "Remind me on this phone")).toBeVisible();
      expect(subscriptions("kari")).toBe(0);
      await morningRun(page, "kari");
      expect(push.received).toHaveLength(4);

      // On again, and then the browser drops the subscription (410): forgotten on the next send.
      await button(page, "Remind me on this phone").click();
      await expect(box.getByText("Reminders are on for this phone.")).toBeVisible();
      expect(subscriptions("kari")).toBe(1);
      push.state.gone = true;
      const afterGone = await (await morningRun(page, "kari")).json();
      expect(afterGone.gone).toBeGreaterThanOrEqual(1);
      expect(subscriptions("kari")).toBe(0);
      push.state.gone = false;

      // "Sign out everywhere" forgets every phone.
      await page.reload();
      await button(page, "Remind me on this phone").click();
      await expect(box.getByText("Reminders are on for this phone.")).toBeVisible();
      expect(subscriptions("kari")).toBe(1);
      await button(page, "Sign out everywhere").click();
      await button(page, "Sign out on every phone and computer, this one too?").click();
      await expect(page).toHaveURL(/\/$/);
      expect(subscriptions("kari")).toBe(0);
    } finally {
      await push.close();
    }
  });

  test("a subscription the server would have to call somewhere else is refused", async ({ page, context }) => {
    test.skip(!(await on(page)), "This server has no reminders set up.");
    await fakeBrowserPush(context, { endpoint: "http://10.0.0.5:8080/internal", keys: { p256dh: "A".repeat(87), auth: "A".repeat(22) } });
    nextPair();
    await page.goto("/sign-up");
    await signUp(page, "Mallory", "mallory");
    await createHousehold(page, "Elsewhere");
    await page.goto("/profile");
    await button(page, "Remind me on this phone").click();
    await expect(seen(page, "reminders").getByRole("alert")).toHaveText("This browser's reminders could not be switched on. Try again, or try another browser.");
    expect(subscriptions("mallory")).toBe(0);
  });
});
