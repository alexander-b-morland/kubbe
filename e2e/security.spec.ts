import { neon } from "@neondatabase/serverless";
import { createHousehold } from "./setup";
import { expect, request, test, type Browser, type Page } from "@playwright/test";
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });

// What roommates may and may not do to each other's things, and how a session ends.
// From the simulated roommate test of December 2026 (findings S1, S4, S5, S6, S8).

// Accounts from this run use the @kubbe.test pattern, so they can be removed afterwards.
const run = Date.now().toString(36);
// Each test signs up its own pair, so each pair needs addresses of its own.
let pair = 0;
const email = (who: string) => `e2e-${who}-sec${run}${pair}@kubbe.test`;
const password = "correct-horse-battery";
const shot = (name: string) => ({ path: `test-shots/${name}.png`, fullPage: true, caret: "initial" as const, animations: "disabled" as const });

async function signUp(page: Page, name: string, who: string) {
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email").fill(email(who));
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
}

async function signIn(page: Page, who: string) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email(who));
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

/** Ida starts a household and is its admin. Knut joins it as a member. */
async function twoRoommates(browser: Browser) {
  pair += 1;
  const ida = await (await browser.newContext()).newPage();
  await ida.goto("/sign-up");
  await signUp(ida, "Ida", "ida");
  await createHousehold(ida, "Kollektivet");
  await expect(ida).toHaveURL(/\/home$/);
  const code = (await ida.getByTestId("join-code").filter({ visible: true }).innerText()).replace(/\s/g, "");

  const knut = await (await browser.newContext()).newPage();
  await knut.goto(`/join/${code}`);
  await knut.getByRole("link", { name: "Create account" }).click();
  await signUp(knut, "Knut", "knut");
  await expect(knut).toHaveURL(/\/home$/);
  return { ida, knut };
}

// Next.js keeps the previous screen in the page, hidden, so only look at what is visible.
const seen = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });
const headline = (page: Page) => seen(page, "headline");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
// Next.js has an empty alert of its own for announcing navigation: the ones meant here are paragraphs.
const alert = (page: Page) => page.locator('p[role="alert"]').filter({ visible: true });

// A network blip during clean-up must not leave test accounts behind, so it is retried.
test.afterAll(async () => {
  const sql = neon(process.env.DATABASE_URL!);
  for (let attempt = 1; ; attempt++) {
    try {
      await sql`delete from household where created_by in (select id from "user" where email like 'e2e-%@kubbe.test')`;
      await sql`delete from "user" where email like 'e2e-%@kubbe.test'`;
      return;
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
});

test("signing out ends the session on the very next request, and everywhere when asked", async ({ browser, baseURL }) => {
  pair += 1;
  const ida = await (await browser.newContext()).newPage();
  await ida.goto("/sign-up");
  await signUp(ida, "Ida", "ida");
  await createHousehold(ida, "Kollektivet");
  await expect(ida).toHaveURL(/\/home$/);

  // --- Someone copies the cookie while Ida is signed in ---
  const copied = await ida.context().cookies();
  const header = copied.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  const replay = async () => {
    const http = await request.newContext({ baseURL, extraHTTPHeaders: { Cookie: header } });
    const response = await http.get("/home", { maxRedirects: 0 });
    const body = await response.text();
    await http.dispose();
    return body;
  };
  expect(await replay(), "the copied cookie works while she is signed in").toContain("Hi Ida");

  // --- She signs out. The copy is worth nothing from the next request on ---
  await ida.goto("/profile");
  await button(ida, "Sign out").click();
  await expect(ida).toHaveURL(/\/$/);
  expect(await replay(), "the copied cookie is refused straight after sign-out").not.toContain("Hi Ida");
  const thief = await browser.newContext();
  await thief.addCookies(copied);
  const stolen = await thief.newPage();
  await stolen.goto("/home");
  await expect(stolen).toHaveURL(/\/sign-in(\?next=.*)?$/);
  await stolen.goto("/board");
  await expect(stolen).toHaveURL(/\/sign-in(\?next=.*)?$/);

  // --- Signed in on a phone and a laptop: "Sign out everywhere" ends both ---
  const phone = ida;
  await signIn(phone, "ida");
  const laptop = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await signIn(laptop, "ida");
  await phone.goto("/profile");
  await button(phone, "Sign out everywhere").click();
  // Nothing happens until the question is pressed, and there is a way out.
  await expect(button(phone, "Keep as it is")).toBeVisible();
  await phone.screenshot(shot("s1-sign-out-everywhere"));
  await button(phone, "Sign out on every phone and computer, this one too?").click();
  await expect(phone).toHaveURL(/\/$/);
  await laptop.goto("/home");
  await expect(laptop).toHaveURL(/\/sign-in(\?next=.*)?$/);
  await phone.goto("/home");
  await expect(phone).toHaveURL(/\/sign-in(\?next=.*)?$/);
});

test("what someone has claimed or bought on the shopping list is theirs to remove", async ({ browser }) => {
  const { ida, knut } = await twoRoommates(browser);
  const items = (page: Page) => seen(page, "item");

  await ida.goto("/shopping");
  for (const thing of ["Oat milk", "Bread", "Soap"]) {
    await ida.getByLabel("Add to the list").fill(thing);
    await button(ida, "Add").click();
    await expect(items(ida).filter({ hasText: thing })).toBeVisible();
  }

  // --- Nobody has taken anything: Knut may remove any of it ---
  await knut.goto("/shopping");
  await expect(button(knut, "Remove: Oat milk")).toBeVisible();
  await expect(button(knut, "Remove: Bread")).toBeVisible();

  // --- Ida says she will buy the milk. Knut's screen is a moment old: the server refuses ---
  await button(ida, "I'll buy it: Oat milk").click();
  await expect(items(ida).filter({ hasText: "Oat milk" })).toContainText("You'll buy it.");
  // Removing asks nothing first any more, so the refusal comes straight back.
  await button(knut, "Remove: Oat milk").click();
  await expect(alert(knut)).toContainText("Someone else is buying that, or has bought it. Ask them or an admin to take it off.");
  await ida.reload();
  await expect(items(ida).filter({ hasText: "Oat milk" })).toBeVisible();
  // Once his screen is fresh, the button is not offered for it, but still is for the rest.
  await knut.reload();
  await expect(items(knut).filter({ hasText: "Oat milk" })).toContainText("Ida will buy it.");
  await expect(button(knut, "Remove: Oat milk")).toHaveCount(0);
  await expect(button(knut, "Remove: Bread")).toBeVisible();
  await knut.screenshot(shot("s4-shopping-theirs"));

  // --- What is free he removes ---
  await button(knut, "Remove: Bread").click();
  await expect(items(knut).filter({ hasText: "Bread" })).toHaveCount(0);

  // --- Whoever claimed it removes it, and so does an admin for someone else's ---
  await button(knut, "I'll buy it: Soap").click();
  await expect(items(knut).filter({ hasText: "Soap" })).toContainText("You'll buy it.");
  await ida.reload();
  await button(ida, "Remove: Soap").click();
  await expect(items(ida).filter({ hasText: "Soap" })).toHaveCount(0);
  await button(ida, "Remove: Oat milk").click();
  await expect(headline(ida)).toHaveText("Nothing to buy");
});

test("a cleaning turn is marked done by whoever holds it, and undone by them or an admin", async ({ browser }) => {
  const { ida, knut } = await twoRoommates(browser);
  const turn = (page: Page, room: string) => seen(page, `turn-${room}`);

  await ida.goto("/cleaning");
  await button(ida, "Bathroom").click();
  await button(ida, "Add").click();
  await expect(turn(ida, "Bathroom")).toHaveAttribute("data-state", "mine");

  // --- It is Ida's turn. Knut is offered to take it, not to tick it ---
  await knut.goto("/cleaning");
  await expect(turn(knut, "Bathroom")).toHaveAttribute("data-state", "theirs");
  await expect(button(knut, "Done: Bathroom")).toHaveCount(0);
  await button(knut, "I'll take it: Bathroom").click();
  await expect(turn(knut, "Bathroom")).toHaveAttribute("data-state", "mine");
  await expect(turn(knut, "Bathroom")).toContainText("You took this over from Ida.");

  // --- Ida's screen still shows her Done button. The turn is Knut's now, so the server refuses ---
  await button(ida, "Done: Bathroom").click();
  await expect(alert(ida)).toContainText("That turn is someone else's.");
  await knut.reload();
  await expect(turn(knut, "Bathroom")).toHaveAttribute("data-state", "mine");

  // --- Knut does it, and gets the credit ---
  await button(knut, "Done: Bathroom").click();
  await expect(turn(knut, "Bathroom")).toHaveAttribute("data-state", "done");
  await expect(turn(knut, "Bathroom")).toContainText("Done by you");
  const tally = (page: Page) => seen(page, "tally").getByRole("listitem");
  await expect(tally(knut).filter({ hasText: "You" })).toContainText("1 turn, about");
  await expect(tally(knut).filter({ hasText: "Ida" })).toContainText("Nothing yet");

  // --- Ida is an admin: she can undo a wrong "done", and is asked first ---
  await ida.reload();
  await expect(turn(ida, "Bathroom")).toContainText("Done by Knut");
  await button(ida, "Undo: Bathroom").click();
  await ida.screenshot(shot("s5-admin-undo"));
  await button(ida, "Mark Bathroom as not done after all?").click();
  await expect(turn(ida, "Bathroom")).toHaveAttribute("data-state", "theirs");
  await expect(tally(ida).filter({ hasText: "Knut" })).toContainText("Nothing yet");

  // --- Ida takes it back and does it herself. Knut, neither holder nor admin, has no Undo ---
  await button(ida, "I'll take it: Bathroom").click();
  await expect(turn(ida, "Bathroom")).toHaveAttribute("data-state", "mine");
  await button(ida, "Done: Bathroom").click();
  await expect(turn(ida, "Bathroom")).toHaveAttribute("data-state", "done");
  await knut.reload();
  await expect(turn(knut, "Bathroom")).toContainText("Done by Ida");
  await expect(button(knut, "Undo: Bathroom")).toHaveCount(0);
  await expect(turn(knut, "Bathroom").getByRole("button")).toHaveCount(0);
});

test("a dinner is called off and decided by whoever planned it", async ({ browser }) => {
  test.slow();
  const { ida, knut } = await twoRoommates(browser);
  // Knut, a member, plans it. Ida is an admin and is used for the admin's part at the end.
  const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  const planDinner = async (page: Page) => {
    await page.goto("/dinner");
    const plan = seen(page, "plan");
    await plan.getByLabel("Day", { exact: true }).fill(day);
    await plan.getByLabel("Time", { exact: true }).fill("18:30");
    await button(page, "Plan dinner").click();
  };
  await planDinner(knut);
  await expect(knut).toHaveURL(/\/dinner\/[0-9a-f-]{36}$/);
  const address = new URL(knut.url()).pathname;
  const form = seen(knut, "dish-form");
  await form.getByLabel("Suggest a dish").fill("Tacos");
  await form.getByLabel("What it needs").fill("Tortillas");
  await button(knut, "Put it to the vote").click();
  await expect(seen(knut, "dish")).toHaveCount(1);
  await expect(button(knut, "Decide on this")).toHaveCount(0); // its spoken name is longer
  await expect(knut.getByRole("button", { name: "Decide on Tacos" })).toBeVisible();

  // --- A third roommate, an ordinary member, can vote but not decide or call off ---
  const code = (await (async () => {
    await ida.goto("/settings");
    return seen(ida, "join-code").first().innerText();
  })()).replace(/\s/g, "");
  const per = await (await browser.newContext()).newPage();
  await per.goto(`/join/${code}`);
  await per.getByRole("link", { name: "Create account" }).click();
  await signUp(per, "Per", "per");
  await expect(per).toHaveURL(/\/home$/);
  await per.goto(address);
  await per.getByRole("button", { name: "I'm in for this dinner" }).click();
  await expect(seen(per, "whos-in")).toHaveAttribute("data-me", "in");
  await expect(per.getByRole("button", { name: "Vote for Tacos" })).toBeVisible();
  await expect(per.getByRole("button", { name: "Decide on Tacos" })).toHaveCount(0);
  await expect(button(per, "Call off this dinner")).toHaveCount(0);
  await expect(seen(per, "who-decides")).toContainText("Knut planned this dinner. Knut or an admin decides the dish and can call it off.");
  await per.screenshot(shot("s6-dinner-not-yours"));

  // --- Knut decides. Per cannot open the vote again ---
  await knut.getByRole("button", { name: "Decide on Tacos" }).click();
  await expect(headline(knut)).toHaveText("Tacos");
  await per.reload();
  await expect(headline(per)).toHaveText("Tacos");
  await expect(button(per, "Open the vote again")).toHaveCount(0);
  await expect(button(knut, "Open the vote again")).toBeVisible();

  // --- Knut calls it off. Everyone sees who did, and only he or an admin can bring it back ---
  await button(knut, "Call off this dinner").click();
  await button(knut, "Call off this dinner? What is not bought yet leaves the shopping list.").click();
  await expect(headline(knut)).toHaveText("Called off");
  await expect(seen(knut, "called-off-by")).toHaveText("Called off by you.");
  await per.reload();
  await expect(seen(per, "called-off-by")).toHaveText("Called off by Knut.");
  await expect(button(per, "Bring it back")).toHaveCount(0);
  await expect(seen(per, "who-decides")).toHaveText("Knut or an admin can bring it back.");
  await per.screenshot(shot("s6-dinner-called-off"));
  // Planning a dinner on the same day would bring it back too, so that is refused as well.
  await planDinner(per);
  await expect(seen(per, "form-error")).toHaveText("The dinner that day was called off. Whoever planned it, or an admin, can bring it back.");
  await expect(seen(per, "dinner").filter({ hasText: "Called off by Knut." })).toBeVisible();
  await expect(per.getByRole("button", { name: /^Bring back dinner/ })).toHaveCount(0);

  // --- Ida, an admin, brings it back ---
  await ida.goto(address);
  await expect(seen(ida, "called-off-by")).toHaveText("Called off by Knut.");
  await button(ida, "Bring it back").click();
  await expect(headline(ida)).toHaveText("Tacos");
});

test("whoever's role changed is told on Home", async ({ browser }) => {
  const { ida, knut } = await twoRoommates(browser);
  const notices = (page: Page) => seen(page, "notices");

  // --- Ida makes Knut an admin. He is told, with who did it ---
  await ida.goto("/settings");
  await ida.getByRole("button", { name: "Make Knut admin" }).click();
  await button(ida, "Make Knut an admin? They can then change rules and remove people.").click();
  await expect(ida.getByRole("button", { name: "Remove Knut as admin" })).toBeVisible();
  // Ida did it herself, so she is told nothing about it: only that Knut moved in.
  await ida.goto("/home");
  await expect(seen(ida, "notice")).toHaveCount(1);
  await expect(seen(ida, "notice")).toHaveAttribute("data-kind", "member-joined");
  await knut.goto("/home");
  await expect(notices(knut).getByRole("heading")).toHaveText("Since you last looked");
  await expect(seen(knut, "notice")).toHaveCount(1);
  await expect(seen(knut, "notice")).toContainText("Ida made you an admin. You can now change the rules and who lives here.");
  await expect(seen(knut, "notice")).toContainText("just now");
  await knut.screenshot(shot("s8-notice-made-admin"));
  await button(knut, "Got it").click();
  await expect(notices(knut)).toHaveCount(0);

  // --- Any admin can demote any other, the founder too. She is not left to find out ---
  await knut.goto("/settings");
  await knut.getByRole("button", { name: "Remove Ida as admin" }).click();
  await button(knut, "Stop Ida being an admin?").click();
  await expect(knut.getByRole("button", { name: "Make Ida admin" })).toBeVisible();
  await ida.goto("/home");
  const demoted = seen(ida, "notice").and(ida.locator('[data-kind="made-member"]'));
  await expect(demoted).toContainText("Knut took away your admin role. You can no longer change the rules or who lives here.");
  // It stays until she says she has seen it (beside the one about Knut moving in).
  await ida.reload();
  await expect(demoted).toHaveCount(1);
  await expect(seen(ida, "notice")).toHaveCount(2);

  // --- In Norwegian too ---
  await ida.context().addCookies([{ name: "kubbe-locale", value: "nb", url: ida.url() }]);
  await ida.reload();
  await expect(notices(ida).getByRole("heading")).toHaveText("Siden sist");
  await expect(seen(ida, "notice").and(ida.locator('[data-kind="made-member"]'))).toContainText("Knut tok fra deg adminrollen.");
  await ida.screenshot(shot("s8-notice-norwegian"));
  await button(ida, "Skjønner").click();
  await expect(notices(ida)).toHaveCount(0);
  await ida.reload();
  await expect(notices(ida)).toHaveCount(0);
});
