import { neon } from "@neondatabase/serverless";
import { expect, test, type Page } from "@playwright/test";
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });

// The first-time setup: whoever starts a household is asked how it works, with every
// answer filled in already, and gets the invite link at the end.

// Accounts from this run use the @kubbe.test pattern, so they can be removed afterwards.
const run = Date.now().toString(36);
const email = (who: string) => `e2e-setup-${who}-${run}@kubbe.test`;
const password = "correct-horse-battery";
const shot = (name: string) => ({ path: `test-shots/setup-${name}.png`, fullPage: true, caret: "initial" as const, animations: "disabled" as const });

async function signUp(page: Page, name: string, who: string) {
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email").fill(email(who));
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
}

// Next.js keeps the previous screen in the page, hidden, so only look at what is visible.
const seen = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });
const next = (page: Page) => page.getByRole("button", { name: "Next" }).click();

const sql = () => neon(process.env.DATABASE_URL!);

test.afterAll(async () => {
  for (let attempt = 1; ; attempt++) {
    try {
      await sql()`delete from household where created_by in (select id from "user" where email like 'e2e-setup-%@kubbe.test')`;
      await sql()`delete from "user" where email like 'e2e-setup-%@kubbe.test'`;
      return;
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
});

test("clicking straight through: a name, Next four times, and the household works", async ({ browser }) => {
  const context = await browser.newContext({ timezoneId: "Europe/Oslo", permissions: ["clipboard-read", "clipboard-write"] });
  const ida = await context.newPage();
  await signUp(ida, "Ida", "ida");
  await ida.screenshot(shot("0-start"));

  const started = Date.now();
  await ida.getByRole("link", { name: "Set up a household" }).click();
  await expect(seen(ida, "setup-step")).toHaveText("Step 1 of 5");
  // The time zone is this device's.
  await expect(seen(ida, "setup-zone")).toHaveValue("Europe/Oslo");
  await ida.getByLabel("Household name").fill("Kollektivet");
  await ida.screenshot(shot("1-household"));
  await next(ida);

  await expect(seen(ida, "setup-step")).toHaveText("Step 2 of 5");
  await expect(ida.getByRole("heading", { level: 1 }).filter({ visible: true })).toHaveText("Shower");
  await expect(seen(ida, "setup-showers")).toHaveValue("1");
  await expect(ida.getByLabel("Slots per person a day")).toHaveValue("2");
  await expect(ida.getByLabel("Allow two slots in a row")).not.toBeChecked();
  await ida.screenshot(shot("2-shower"));
  await next(ida);

  await expect(seen(ida, "setup-step")).toHaveText("Step 3 of 5");
  await expect(seen(ida, "setup-washers")).toHaveValue("1");
  await expect(seen(ida, "setup-dryers")).toHaveValue("0");
  await expect(ida.getByLabel("Allow two loads in a row")).toBeChecked();
  await ida.screenshot(shot("3-laundry"));
  await next(ida);

  await expect(seen(ida, "setup-step")).toHaveText("Step 4 of 5");
  await expect(ida.getByLabel("Bathroom", { exact: true })).toBeChecked();
  await expect(ida.getByLabel("Hallway", { exact: true })).not.toBeChecked();
  await ida.screenshot(shot("4-cleaning"));
  await next(ida);

  await expect(seen(ida, "setup-step")).toHaveText("Step 5 of 5");
  await expect(ida.getByRole("checkbox", { name: /^Dinner/ })).toBeChecked();
  await expect(ida.getByRole("checkbox", { name: /^Expenses/ })).toBeChecked();
  await ida.screenshot(shot("5-more"));
  await ida.getByRole("button", { name: "Create household" }).click();

  // It ends with the invite link.
  await expect(ida).toHaveURL(/\/onboarding\/invite$/);
  await expect(ida.getByRole("heading", { level: 1 })).toHaveText("Kollektivet is ready");
  // The whole click-through is well under a minute, slow dev server included.
  expect(Date.now() - started).toBeLessThan(60_000);
  const code = (await seen(ida, "join-code").innerText()).replace(/\s/g, "");
  expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
  const origin = new URL(ida.url()).origin;
  await expect(seen(ida, "invite-link")).toHaveText(`${origin}/join/${code}`);
  await ida.getByRole("button", { name: "Share invite link" }).click();
  await expect(ida.getByRole("button", { name: "Link copied" })).toBeVisible();
  expect(await ida.evaluate(() => navigator.clipboard.readText())).toBe(`${origin}/join/${code}`);
  await ida.screenshot(shot("6-invite"));

  // What was created is what the steps showed.
  const [made] = await sql()`select h.id, h.time_zone, h.extras, h.currency, h.simplify_debts, m.role from household h join membership m on m.household_id = h.id where h.join_code = ${code}`;
  expect(made).toMatchObject({ time_zone: "Europe/Oslo", currency: "kr", simplify_debts: false, role: "admin" });
  expect(made.extras).toEqual(["shower", "laundry", "cleaning", "dinner", "shopping", "expenses", "happenings", "board"]);
  const resources = await sql()`select kind, name, enabled, slot_minutes, opens_at, closes_at, max_per_day, allow_back_to_back, book_ahead_days from resource where household_id = ${made.id} order by kind`;
  expect(resources).toEqual([
    { kind: "shower", name: "Shower", enabled: true, slot_minutes: 20, opens_at: 360, closes_at: 1380, max_per_day: 2, allow_back_to_back: false, book_ahead_days: 7 },
    { kind: "washer", name: "Washing machine", enabled: true, slot_minutes: 120, opens_at: 420, closes_at: 1380, max_per_day: 2, allow_back_to_back: true, book_ahead_days: 7 },
    { kind: "dryer", name: "Dryer", enabled: false, slot_minutes: 120, opens_at: 420, closes_at: 1380, max_per_day: 2, allow_back_to_back: true, book_ahead_days: 7 },
  ]);
  const areas = await sql()`select name, interval_days from cleaning_area where household_id = ${made.id} order by name`;
  expect(areas).toEqual([
    { name: "Bathroom", interval_days: 7 },
    { name: "Kitchen", interval_days: 7 },
    { name: "Living room", interval_days: 7 },
  ]);

  // And it is all there to use and to change.
  await ida.getByRole("link", { name: "Go to Home" }).click();
  await expect(ida).toHaveURL(/\/home$/);
  await expect(ida.getByRole("heading", { level: 1 }).filter({ visible: true })).toHaveText("Hi Ida");
  await ida.goto("/cleaning");
  await expect(ida.getByText("Bathroom", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await ida.goto("/settings/rules");
  await expect(seen(ida, "resource-shower")).toHaveCount(1);

  // Setup is only for a household that does not exist yet.
  await ida.goto("/onboarding/setup");
  await expect(ida).toHaveURL(/\/home$/);

  // A roommate who joins with the link is not asked any of it.
  const knut = await (await browser.newContext()).newPage();
  await knut.goto(`/join/${code}`);
  await knut.getByRole("link", { name: "Create account" }).click();
  await knut.getByLabel("Your name").fill("Knut");
  await knut.getByLabel("Email").fill(email("knut"));
  await knut.getByLabel("Password", { exact: true }).fill(password);
  await knut.getByRole("button", { name: "Create account" }).click();
  await expect(knut).toHaveURL(/\/home$/);
});

test("changing the answers: what is chosen is what the household gets, and a wrong answer is explained on its step", async ({ browser }) => {
  const context = await browser.newContext({ timezoneId: "America/New_York" });
  const page = await context.newPage();
  await signUp(page, "Mei", "mei");
  await page.getByRole("link", { name: "Set up a household" }).click();
  await expect(seen(page, "setup-step")).toHaveText("Step 1 of 5");
  await expect(seen(page, "setup-zone")).toHaveValue("America/New_York");

  // No name: told so, and kept on the step.
  await next(page);
  await expect(seen(page, "form-error")).toHaveText("Give your household a name.");
  await expect(seen(page, "setup-step")).toHaveText("Step 1 of 5");
  await page.getByLabel("Household name").fill("Loftet");
  await seen(page, "setup-zone").selectOption("Europe/Oslo");
  await next(page);

  // Two showers, half-hour slots, one a day. Hours that end before they start are refused here.
  await expect(seen(page, "setup-step")).toHaveText("Step 2 of 5");
  await seen(page, "setup-showers").selectOption("2");
  await page.getByLabel("Slot length").selectOption("30");
  await page.getByLabel("Slots per person a day").fill("1");
  await page.getByLabel("Allow two slots in a row").check();
  await page.getByLabel("Bookable from").selectOption("22:00");
  await page.getByLabel("Until").selectOption("06:00");
  await next(page);
  await expect(seen(page, "form-error")).toHaveText("Closing time must be after opening time.");
  await expect(seen(page, "setup-step")).toHaveText("Step 2 of 5");
  await page.getByLabel("Bookable from").selectOption("05:00");
  await page.getByLabel("Until").selectOption("22:00");
  await next(page);

  // A dryer, and shorter cycles.
  await expect(seen(page, "setup-step")).toHaveText("Step 3 of 5");
  await seen(page, "setup-dryers").selectOption("1");
  await page.getByLabel("How long one load takes").selectOption("90");
  await page.getByLabel("Allow two loads in a row").uncheck();
  await next(page);

  // Going back keeps what was chosen.
  await expect(seen(page, "setup-step")).toHaveText("Step 4 of 5");
  await page.getByRole("button", { name: "Back" }).click();
  await expect(seen(page, "setup-step")).toHaveText("Step 3 of 5");
  await expect(seen(page, "setup-dryers")).toHaveValue("1");
  await next(page);

  // Other rooms, one of our own, every two weeks.
  await expect(seen(page, "setup-step")).toHaveText("Step 4 of 5");
  await page.getByLabel("Living room", { exact: true }).uncheck();
  await page.getByLabel("Take out the trash", { exact: true }).check();
  await page.getByLabel("Something else").fill("Balcony");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByLabel("Balcony", { exact: true })).toBeChecked();
  await page.getByLabel("How often").selectOption("14");
  await page.screenshot(shot("7-cleaning-changed"));
  await next(page);

  // No dinners or expenses.
  await expect(seen(page, "setup-step")).toHaveText("Step 5 of 5");
  await page.getByRole("checkbox", { name: /^Dinner/ }).uncheck();
  await page.getByRole("checkbox", { name: /^Expenses/ }).uncheck();
  await page.getByRole("button", { name: "Create household" }).click();
  await expect(page).toHaveURL(/\/onboarding\/invite$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Loftet is ready");

  const code = (await seen(page, "join-code").innerText()).replace(/\s/g, "");
  const [made] = await sql()`select id, time_zone, extras from household where join_code = ${code}`;
  expect(made.time_zone).toBe("Europe/Oslo");
  expect(made.extras).toEqual(["shower", "laundry", "cleaning", "shopping", "happenings", "board"]);
  const resources = await sql()`select kind, name, enabled, slot_minutes, opens_at, closes_at, max_per_day, allow_back_to_back from resource where household_id = ${made.id} order by kind, name`;
  expect(resources).toEqual([
    { kind: "shower", name: "Shower", enabled: true, slot_minutes: 30, opens_at: 300, closes_at: 1320, max_per_day: 1, allow_back_to_back: true },
    { kind: "shower", name: "Shower 2", enabled: true, slot_minutes: 30, opens_at: 300, closes_at: 1320, max_per_day: 1, allow_back_to_back: true },
    { kind: "washer", name: "Washing machine", enabled: true, slot_minutes: 90, opens_at: 420, closes_at: 1380, max_per_day: 2, allow_back_to_back: false },
    { kind: "dryer", name: "Dryer", enabled: true, slot_minutes: 90, opens_at: 420, closes_at: 1380, max_per_day: 2, allow_back_to_back: false },
  ]);
  const areas = await sql()`select name, interval_days, estimate_minutes from cleaning_area where household_id = ${made.id} order by name`;
  expect(areas).toEqual([
    { name: "Balcony", interval_days: 14, estimate_minutes: 30 },
    { name: "Bathroom", interval_days: 14, estimate_minutes: 30 },
    { name: "Kitchen", interval_days: 14, estimate_minutes: 30 },
    { name: "Take out the trash", interval_days: 14, estimate_minutes: 5 },
  ]);

  // Home leaves out what was switched off.
  await page.getByRole("link", { name: "Go to Home" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("/dinner");
  await expect(page).not.toHaveURL(/\/dinner$/);
});
