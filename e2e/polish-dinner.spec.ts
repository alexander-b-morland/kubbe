import { expect, test, type Page } from "@playwright/test";
import { createHousehold } from "./setup";
import { alert, button, cleanUp, hid, nextPair, query, seen, signUp, twoRoommates, uid } from "./polish-helpers";

// Polish round, dinner and the rest: time already gone, the needs box, Norwegian words,
// the first rota, allergies.

cleanUp();

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

async function planDinner(page: Page, day: string, time = "18:30") {
  await page.goto("/dinner");
  const plan = seen(page, "plan");
  await plan.getByLabel("Day", { exact: true }).fill(day);
  await plan.getByLabel("Time", { exact: true }).fill(time);
  await page.getByRole("button", { name: "Plan dinner" }).click();
  await expect(page).toHaveURL(/\/dinner\/[0-9a-f-]{36}$/);
}

test("B11: a dinner time that has already passed today is said so, at once and when sent", async ({ browser }) => {
  nextPair();
  const ida = await (await browser.newContext()).newPage();
  await ida.goto("/sign-up");
  await signUp(ida, "Ida", "ida");
  await createHousehold(ida, "Kollektivet");
  const zone = query(`select time_zone from household where id = '${hid("ida")}'`);
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" }).format(new Date());
  test.skip(clock <= "00:02", "too early in the day for 00:01 to have passed");

  await ida.goto("/dinner");
  const plan = seen(ida, "plan");
  // Typed again if the page was not yet ready to hear it.
  await expect(async () => {
    await plan.getByLabel("Time", { exact: true }).fill("00:03");
    await plan.getByLabel("Time", { exact: true }).fill("00:01");
    await expect(seen(ida, "time-gone")).toContainText("That time has already passed today. Pick a later time, or another day.", { timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await ida.getByRole("button", { name: "Plan dinner" }).click();
  await expect(seen(ida, "form-error")).toContainText("That time has already passed today. Pick a later time, or another day.");
  // A later time on another day clears the hint.
  await plan.getByLabel("Day", { exact: true }).fill(inDays(2));
  await expect(seen(ida, "time-gone")).toHaveCount(0);
});

test("B5: what a dish needs is never written over while you type, and is offered instead", async ({ browser }) => {
  nextPair();
  const ida = await (await browser.newContext()).newPage();
  await ida.goto("/sign-up");
  await signUp(ida, "Ida", "ida");
  await createHousehold(ida, "Kollektivet");
  await planDinner(ida, inDays(2));

  const form = seen(ida, "dish-form");
  const needs = form.getByLabel("What it needs");
  await form.getByLabel("Suggest a dish").fill("Taco");
  await needs.click();
  await needs.pressSequentially("tortillas, ost");
  const offer = seen(ida, "needs-offer");
  await expect(offer).toBeVisible();
  await expect(needs).toHaveValue("tortillas, ost");
  await expect(offer).toContainText("Tortillas");
  await offer.getByRole("button", { name: "Add these to mine" }).click();
  const value = await needs.inputValue();
  expect(value.toLowerCase().startsWith("tortillas, ost")).toBe(true);
  const parts = value.split(/[\n,]+/).map((part) => part.trim().toLowerCase()).filter(Boolean);
  expect(parts.filter((part) => part === "tortillas")).toHaveLength(1);
  expect(parts.length).toBeGreaterThan(3);
  await expect(seen(ida, "needs-offer")).toHaveCount(0);

  // Naming the dish and pressing Enter fills the empty box, and the cursor stays in the name.
  await form.getByLabel("Suggest a dish").fill("");
  await needs.fill("");
  // (A name that was just looked up is not looked up again, so another form of it.)
  await form.getByLabel("Suggest a dish").fill("Tacos");
  await form.getByLabel("Suggest a dish").press("Enter");
  await expect(needs).toHaveValue(/Minced beef.*Tortillas|Tortillas.*Minced beef/);
  await expect(seen(ida, "needs-note")).toContainText("Filled in from Kubbe's cookbook");
  await expect(form.getByLabel("Suggest a dish")).toBeFocused();
});

test("U7: the booking rule and the cookbook speak Norwegian to a Norwegian reader", async ({ browser }) => {
  test.slow();
  nextPair();
  const ida = await (await browser.newContext()).newPage();
  await ida.goto("/sign-up");
  await signUp(ida, "Ida", "ida");
  await createHousehold(ida, "Kollektivet");
  await planDinner(ida, inDays(2));
  const dinnerUrl = ida.url();

  await ida.goto("/shower");
  await expect(seen(ida, "rule-line")).toContainText("20-minute slots");
  await ida.goto("/profile");
  // Pressed again if the page was not yet ready to hear the first press.
  await expect(async () => {
    await seen(ida, "language").getByRole("button", { name: "Norsk" }).click();
    await expect(ida.locator("html")).toHaveAttribute("lang", "nb", { timeout: 4000 });
  }).toPass({ timeout: 30_000 });

  await ida.goto("/shower");
  const rule = await seen(ida, "rule-line").innerText();
  for (const english of ["slots", "up to", "a day", "in a row"]) expect(rule).not.toContain(english);
  expect(rule.length).toBeGreaterThan(5);

  await ida.goto(dinnerUrl);
  await seen(ida, "get-ideas").click();
  await expect(seen(ida, "idea").first()).toBeVisible();
  await expect(seen(ida, "ideas-source")).toHaveAttribute("data-source", "cookbook");
  const ideas = await seen(ida, "idea").allInnerTexts();
  expect(ideas.length).toBeGreaterThan(0);
  for (const english of ["Grated cheese", "Minced beef", "Chopped tomatoes", "Onion"]) {
    for (const idea of ideas) expect(idea, english).not.toContain(english);
  }
});

test("U8: a new rota does not leave every turn with the founder", async ({ browser }) => {
  test.slow();
  const { ida } = await twoRoommates(browser, { rooms: true });
  await ida.goto("/cleaning");
  const turn = (room: string) => seen(ida, `turn-${room}`);
  await expect(turn("Bathroom")).toBeVisible();
  await expect(turn("Kitchen")).toBeVisible();
  await expect(turn("Living room")).toBeVisible();
  await ida.reload();
  await expect(turn("Bathroom")).toContainText("You");
  await expect(turn("Kitchen")).toContainText("Knut");
  await expect(turn("Living room")).toContainText("You");
  await expect(turn("Kitchen")).toHaveAttribute("data-state", "theirs");

  // The same name twice, in another case, is refused.
  await ida.getByLabel("Room or chore").fill("bathroom");
  await ida.getByRole("button", { name: "Add", exact: true }).click();
  await expect(alert(ida).or(seen(ida, "form-error"))).toContainText("There is already one called bathroom. Give this one another name.");
});

test("allergies are said to whoever cooks, but only for people who are in", async ({ browser }) => {
  test.slow();
  const { ida, knut } = await twoRoommates(browser);

  await knut.goto("/profile");
  await knut.getByLabel("Allergies").fill("Peanuts");
  await button(knut, "Save").click();
  await expect(knut.getByText("Saved").filter({ visible: true }).first()).toBeVisible();

  await planDinner(ida, inDays(2));
  const dinnerUrl = ida.url();
  await expect(seen(ida, "allergies")).toHaveCount(0);

  await knut.goto(dinnerUrl);
  await knut.getByRole("button", { name: "I'm in for this dinner" }).click();
  await expect(seen(knut, "whos-in")).toHaveAttribute("data-me", "in");

  await ida.reload();
  const panel = seen(ida, "allergies");
  await expect(panel).toBeVisible();
  await ida.screenshot({ path: "test-shots/polish-allergies.png", fullPage: true });
  await expect(panel).toContainText("Knut");
  await expect(panel).toContainText("Peanuts");
  // It comes before where the dinner stands.
  const above = await panel.boundingBox();
  const stands = await seen(ida, "stands").boundingBox();
  expect(above!.y).toBeLessThan(stands!.y);

  // On his profile, as seen by Ida.
  await ida.goto("/settings");
  await ida.getByRole("link", { name: /^Knut/ }).filter({ visible: true }).click();
  await expect(ida).toHaveURL(new RegExp(`/people/${uid("knut")}$`));
  await expect(ida.getByText("Allergic to: Peanuts").filter({ visible: true })).toBeVisible();
});
