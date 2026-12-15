import { neon } from "@neondatabase/serverless";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });

// What an admin's change does to bookings already made: it says so first, cancels only
// what no longer fits, and the rule about a person is the same on every shower.

// Accounts from this run use the @kubbe.test pattern, so they can be removed afterwards.
const run = Date.now().toString(36);
const email = (who: string) => `e2e-${who}-${run}@kubbe.test`;
const password = "correct-horse-battery";
const shot = (name: string) => ({ path: `test-shots/${name}.png`, fullPage: true, caret: "initial" as const, animations: "disabled" as const });

async function signUp(page: Page, name: string, who: string) {
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email").fill(email(who));
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
}

// Next.js keeps the previous screen in the page, hidden, so only look at what is visible.
const seen = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });
const slot = (page: Page, time: string) => seen(page, `slot-${time}`);

/** An admin, Ida, and a roommate, Knut, in a new household. `tag` keeps the accounts of each test apart. */
async function twoRoommates(browser: Browser, tag: string) {
  const ida = await (await browser.newContext()).newPage();
  await ida.goto("/sign-up");
  await signUp(ida, "Ida", `ida-${tag}`);
  await ida.getByLabel("Household name").fill("Kollektivet");
  await ida.getByRole("button", { name: "Create household" }).click();
  await expect(ida).toHaveURL(/\/home$/);
  const code = (await seen(ida, "join-code").innerText()).replace(/\s/g, "");
  const knut = await (await browser.newContext()).newPage();
  await knut.goto(`/join/${code}`);
  await knut.getByRole("link", { name: "Create account" }).click();
  await signUp(knut, "Knut", `knut-${tag}`);
  await expect(knut).toHaveURL(/\/home$/);
  return { ida, knut };
}

/**
 * The shower sheet two days from now, so no slot is over or under way whatever the time
 * is and whichever zone the household moves to. Returns the day, as the address has it.
 */
async function showerInTwoDays(page: Page, shower?: string) {
  await page.goto("/shower");
  if (shower) {
    const which = page.getByRole("navigation", { name: "Which shower" }).filter({ visible: true }).getByRole("link", { name: shower, exact: true });
    await which.click();
    await expect(which).toHaveAttribute("aria-current", "page");
  }
  const link = page.getByRole("navigation", { name: "Day" }).filter({ visible: true }).getByRole("link").nth(2);
  await link.click();
  await expect(link).toHaveAttribute("aria-current", "date");
  return new URL(page.url()).searchParams.get("day")!;
}

async function book(page: Page, time: string) {
  await page.getByRole("button", { name: `Book ${time}` }).click();
  await expect(page.getByRole("button", { name: `Cancel ${time}`, exact: true })).toBeVisible();
}

/** The rules screen, with one shower's form unfolded. */
async function openShowerRules(page: Page, name = "Shower") {
  await page.goto("/settings/rules");
  const form = page.locator(`[data-testid="resource-shower"][data-name="${name}"]`).filter({ visible: true });
  await form.locator("summary").click();
  await expect(form.getByLabel("Slot length")).toBeVisible();
  return form;
}
// A screen that has just loaded is on the page before its buttons work. A pick made in
// that moment changes the list and nothing else, so wait until the page listens.
const listening = (field: ReturnType<Page["locator"]>) =>
  field.evaluate(
    (element) =>
      new Promise<void>((done) => {
        const look = () => (Object.keys(element).some((key) => key.startsWith("__reactProps")) ? done() : setTimeout(look, 50));
        look();
      }),
  );
const save = (form: ReturnType<Page["locator"]>) => form.getByRole("button", { name: "Save", exact: true }).click();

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

test("changing hours or slot length says how many bookings go, and cancels only those", async ({ browser }) => {
  test.slow();
  const { ida, knut } = await twoRoommates(browser, "fit");
  const day = await showerInTwoDays(ida);
  await book(ida, "07:00");
  await book(ida, "12:00");
  await showerInTwoDays(knut);
  await book(knut, "06:00");
  await book(knut, "09:20");

  // --- A change every booking still fits is simply saved ---
  let shower = await openShowerRules(ida);
  await shower.getByLabel("Until").selectOption("22:00");
  await save(shower);
  await expect(shower.getByRole("status")).toHaveText("Saved");
  await expect(seen(ida, "confirm-change")).toHaveCount(0);

  // --- Opening at 08:00 leaves two bookings outside the hours: it asks first ---
  await shower.getByLabel("Bookable from").selectOption("08:00");
  await save(shower);
  const question = shower.getByTestId("confirm-change");
  await expect(question).toContainText("The new hours for Shower cancel 2 upcoming bookings (Ida 1, Knut 1).");
  await expect(question).toContainText("Bookings that still fit stay. Bookings that have started are left alone.");
  await ida.screenshot(shot("r1-rule-change-question"));
  // Saying no saves nothing and cancels nothing.
  await question.getByRole("button", { name: "Keep as it is" }).click();
  await expect(shower.getByLabel("Bookable from")).toHaveValue("06:00");
  await knut.reload();
  await expect(slot(knut, "06:00")).toHaveAttribute("data-state", "mine");

  // --- Saying yes cancels those two and nothing else ---
  await shower.getByLabel("Bookable from").selectOption("08:00");
  await save(shower);
  await shower.getByRole("button", { name: "Save and cancel 2 bookings" }).click();
  await expect(shower.getByRole("status")).toHaveText("Saved. 2 bookings were cancelled.");
  await expect(shower.getByLabel("Bookable from")).toHaveValue("08:00");
  await ida.goto(`/shower?day=${day}`);
  await expect(slot(ida, "08:00")).toHaveAttribute("data-state", "free");
  await expect(slot(ida, "07:00")).toHaveCount(0);
  await expect(slot(ida, "06:00")).toHaveCount(0);
  await expect(slot(ida, "12:00")).toHaveAttribute("data-state", "mine");
  await expect(slot(ida, "09:20")).toHaveAttribute("data-state", "taken");
  await expect(slot(ida, "09:20")).toContainText("Knut");

  // --- 30-minute slots: neither 20-minute booking is a slot any more ---
  shower = await openShowerRules(ida);
  await shower.getByLabel("Slot length").selectOption("30");
  await save(shower);
  await expect(shower.getByTestId("confirm-change")).toContainText("Changing Shower to 30-minute slots cancels 2 upcoming bookings (Ida 1, Knut 1).");
  await shower.getByRole("button", { name: "Save and cancel 2 bookings" }).click();
  await expect(shower.getByRole("status")).toHaveText("Saved. 2 bookings were cancelled.");
  await ida.goto(`/shower?day=${day}`);
  // One row per slot again: no old booking lying across two of them.
  await expect(slot(ida, "12:00")).toHaveAttribute("data-state", "free");
  await expect(slot(ida, "09:30")).toHaveAttribute("data-state", "free");
  await expect(ida.locator('[data-state="mine"], [data-state="taken"]').filter({ visible: true })).toHaveCount(0);

  // --- Switching it off cancels what is booked in it, and says so first ---
  await book(ida, "12:00");
  shower = await openShowerRules(ida);
  await shower.getByLabel("Can be booked").uncheck();
  await save(shower);
  await expect(shower.getByTestId("confirm-change")).toContainText("Switching off Shower cancels 1 upcoming booking (Ida).");
  await shower.getByRole("button", { name: "Save and cancel 1 booking" }).click();
  await expect(shower.getByRole("status")).toHaveText("Saved. 1 booking was cancelled.");
});

test("the cap and two in a row are one rule, whichever shower is pressed", async ({ browser }) => {
  test.slow();
  const { ida } = await twoRoommates(browser, "kind");

  // --- A second shower. The rule about a person is shown once, for both ---
  await ida.goto("/settings/rules");
  await seen(ida, "add-shower").getByRole("button", { name: "+ Add another shower" }).click();
  await expect(ida.locator('[data-testid="resource-shower"][data-name="Shower 2"]')).toBeVisible();
  const rule = seen(ida, "rule-shower");
  await expect(rule).toContainText("For each person, across all showers");
  await expect(rule.getByLabel("Slots per person a day")).toHaveValue("2");
  await expect(rule.getByLabel("Allow two slots in a row")).not.toBeChecked();
  await expect(ida.getByLabel("Slots per person a day").filter({ visible: true })).toHaveCount(2); // showers, washing machines
  // Two loads of washing in a row is how people wash.
  await expect(seen(ida, "rule-washer").getByLabel("Allow two slots in a row")).toBeChecked();
  await ida.screenshot(shot("r2-one-rule-per-kind"));

  // --- Next to your own slot is closed on the other shower too, and it says where that slot is ---
  const day = await showerInTwoDays(ida);
  await book(ida, "07:00");
  await expect(slot(ida, "07:20")).toContainText("Leave a gap next to your slot");
  await showerInTwoDays(ida, "Shower 2");
  await expect(slot(ida, "07:20")).toHaveAttribute("data-state", "blocked");
  await expect(slot(ida, "07:20")).toContainText("Leave a gap next to your 07:00 in Shower");
  await expect(slot(ida, "06:40")).toContainText("Leave a gap next to your 07:00 in Shower");
  await ida.screenshot(shot("r3-gap-on-the-other-shower"));

  // --- Two a day in all: the second one on Shower 2 uses up both ---
  await book(ida, "12:00");
  await expect(seen(ida, "at-limit")).toContainText("You've booked your 2 for this day");
  await ida.goto(`/shower?day=${day}`);
  await expect(seen(ida, "at-limit")).toContainText("You've booked your 2 for this day");
  await expect(ida.getByRole("button", { name: /^Book / }).filter({ visible: true })).toHaveCount(0);

  // --- The rule is changed in one place and holds on both ---
  await ida.goto("/settings/rules");
  await rule.getByLabel("Slots per person a day").fill("3");
  await rule.getByLabel("Allow two slots in a row").check();
  await rule.getByRole("button", { name: "Save", exact: true }).click();
  await expect(rule.getByRole("status")).toHaveText("Saved");
  await ida.goto(`/shower?day=${day}`);
  await expect(ida.getByText("Up to 3 a day each").filter({ visible: true })).toBeVisible();
  await showerInTwoDays(ida, "Shower 2");
  await expect(ida.getByText("Up to 3 a day each").filter({ visible: true })).toBeVisible();
  // Straight after her 07:00 upstairs, now allowed, and it is her third on either shower.
  await book(ida, "07:20");
  await expect(seen(ida, "at-limit")).toContainText("You've booked your 3 for this day");
  await ida.goto(`/shower?day=${day}`);
  await expect(seen(ida, "at-limit")).toContainText("You've booked your 3 for this day");

  // --- Removing a shower with bookings in it says how many, and whose ---
  await ida.goto("/settings/rules");
  const second = ida.locator('[data-testid="resource-shower"][data-name="Shower 2"]').filter({ visible: true });
  await second.locator("summary").click();
  await second.getByRole("button", { name: "Remove Shower 2", exact: true }).click();
  const yes = second.getByRole("button", { name: "Remove Shower 2 and cancel its 2 upcoming bookings (Ida 2)?" });
  await expect(yes).toBeVisible();
  await ida.screenshot(shot("r4-remove-shower-question"));
  await second.getByRole("button", { name: "Keep as it is" }).click();
  await expect(second).toBeVisible();
  await second.getByRole("button", { name: "Remove Shower 2", exact: true }).click();
  await yes.click();
  await expect(ida.getByTestId("resource-shower").filter({ visible: true })).toHaveCount(1);
  await ida.goto(`/shower?day=${day}`);
  await expect(slot(ida, "07:00")).toHaveAttribute("data-state", "mine");
  await expect(slot(ida, "12:00")).toHaveAttribute("data-state", "free");
});

test("changing the time zone keeps the times on screen", async ({ browser }) => {
  test.slow();
  const { ida, knut } = await twoRoommates(browser, "zone");
  const day = await showerInTwoDays(ida);
  await book(ida, "07:00");
  await showerInTwoDays(knut);
  await book(knut, "21:00");
  const inAWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  await ida.goto("/happenings");
  await ida.getByLabel("What's the plan").fill("Karaoke");
  await ida.getByLabel("Day").fill(inAWeek);
  await ida.getByLabel("Time").fill("19:00");
  await ida.getByRole("button", { name: "Suggest it" }).click();
  await expect(seen(ida, "happening").first()).toContainText("19:00");

  // --- A slip on the list changes nothing: it asks, with the numbers ---
  await ida.goto("/settings");
  const details = ida.getByRole("region", { name: "Name and time zone" });
  const zone = details.getByLabel("Time zone");
  await listening(zone);
  const home = await zone.inputValue();
  // Nearly five hours from Oslo, and not on a whole hour: the bookings would land off every grid.
  // The list is the server's own, and it may spell it the old way, "Katmandu".
  const listed = await zone.locator("option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  const kathmandu = listed.find((name) => /^Asia\/Kath?mandu$/.test(name))!;
  const away = home === kathmandu ? "Europe/Oslo" : kathmandu;
  await zone.selectOption(away);
  const question = details.getByTestId("confirm-change");
  await expect(question).toContainText(`Change the time zone to ${away}?`);
  await expect(question).toContainText("2 upcoming bookings keep their times.");
  await expect(question).toContainText("1 upcoming happening keeps its time.");
  await expect(question).not.toContainText("cancelled");
  await ida.screenshot(shot("r5-time-zone-question"));
  await question.getByRole("button", { name: "Keep as it is" }).click();
  await expect(zone).toHaveValue(home);

  // --- Saying yes moves the household, and every time on screen stays what it was ---
  await zone.selectOption(away);
  await details.getByRole("button", { name: `Change to ${away}` }).click();
  await expect(zone).toHaveValue(away);
  await ida.goto(`/shower?day=${day}`);
  await expect(slot(ida, "07:00")).toHaveAttribute("data-state", "mine");
  await expect(slot(ida, "21:00")).toHaveAttribute("data-state", "taken");
  await expect(slot(ida, "21:00")).toContainText("Knut");
  // Each booking is one row on the grid, as before.
  await expect(ida.locator('[data-state="mine"], [data-state="taken"]').filter({ visible: true })).toHaveCount(2);
  await ida.screenshot(shot("r6-shower-after-zone-change"));
  await ida.goto("/happenings");
  await expect(seen(ida, "happening").first()).toContainText("19:00");
  // Knut, who changed nothing, sees his slot where he put it.
  await knut.goto(`/shower?day=${day}`);
  await expect(slot(knut, "21:00")).toHaveAttribute("data-state", "mine");

  // --- And back again ---
  await ida.goto("/settings");
  await listening(zone);
  await zone.selectOption(home);
  await details.getByRole("button", { name: `Change to ${home.replace("_", " ")}` }).click();
  await expect(zone).toHaveValue(home);
  await ida.goto(`/shower?day=${day}`);
  await expect(slot(ida, "07:00")).toHaveAttribute("data-state", "mine");
  await expect(slot(ida, "21:00")).toHaveAttribute("data-state", "taken");
});

test("a forged number gets a sentence, not the validator's own words", async ({ browser }) => {
  const { ida } = await twoRoommates(browser, "forged");
  await ida.goto("/settings/rules");
  const rule = seen(ida, "rule-shower");
  const cap = rule.getByLabel("Slots per person a day");
  await expect(cap).toHaveValue("2");
  await listening(cap);
  // What a number box would never send: text, and half a slot.
  for (const forged of ["abc", "1.5"]) {
    await cap.evaluate((input: HTMLInputElement, value) => {
      input.type = "text";
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, forged);
    await rule.getByRole("button", { name: "Save", exact: true }).click();
    await expect(rule.getByTestId("form-error")).toHaveText("Enter slots a day as a whole number, from 1 to 12.");
  }
  const shower = await openShowerRules(ida);
  await shower.getByLabel("Slot length").evaluate((select: HTMLSelectElement) => {
    select.add(new Option("forged", "abc"));
    select.value = "abc";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await save(shower);
  await expect(shower.getByTestId("form-error")).toHaveText("Pick a slot length from the list.");
  await expect(ida.getByText(/Invalid input|expected number|NaN/)).toHaveCount(0);
});
