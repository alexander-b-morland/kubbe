import { expect, test, type Locator, type Page } from "@playwright/test";
import { button, cleanUp, hid, query, seen, tomorrow, twoRoommates, uid } from "./polish-helpers";

// Polish round, roommates together: stale presses say so, an admin frees a slot for
// someone away.

cleanUp();

const planDinner = async (page: Page, day: string, time = "18:30") => {
  await page.goto("/dinner");
  const plan = seen(page, "plan");
  await plan.getByLabel("Day", { exact: true }).fill(day);
  await plan.getByLabel("Time", { exact: true }).fill(time);
  await page.getByRole("button", { name: "Plan dinner" }).click();
  await expect(page).toHaveURL(/\/dinner\/[0-9a-f-]{36}$/);
};
/**
 * A refused press says why: beside the button, or in the toast when the refreshed
 * screen no longer has the row the button was in.
 */
async function staleSays(row: Locator, message: string) {
  const page = row.page();
  await expect(page.locator('p[role="alert"], [data-testid="toast-said"]').filter({ visible: true, hasText: message })).toHaveCount(1);
}
export const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test("B7: a press on something that has changed says so", async ({ browser }) => {
  test.slow();
  const { ida, knut } = await twoRoommates(browser);
  const household = hid("ida");

  // --- Board: the note was taken down while the page was open ---
  await ida.goto("/board");
  await ida.getByLabel("Write on the board").fill("Landlord is coming");
  await button(ida, "Put it up").click();
  await expect(seen(ida, "note").filter({ hasText: "Landlord" })).toBeVisible();
  query(`delete from note where household_id = '${household}'`);
  await ida.getByRole("button", { name: /^Take down/ }).filter({ visible: true }).first().click();
  await button(ida, "Take down").click();
  // The refreshed board no longer has the note or its cross, so the toast says why nothing happened.
  await expect(seen(ida, "note")).toHaveCount(0);
  await staleSays(seen(ida, "note"), "That note has already been taken down.");

  // --- Shopping: someone else said they will buy it first ---
  await ida.goto("/shopping");
  await ida.getByLabel("Add to the list").fill("Bread");
  await button(ida, "Add").click();
  await expect(seen(ida, "item").filter({ hasText: "Bread" })).toBeVisible();
  await knut.goto("/shopping");
  await button(knut, "I'll buy it: Bread").click();
  await expect(seen(knut, "item").filter({ hasText: "Bread" })).toContainText("You'll buy it.");
  await button(ida, "I'll buy it: Bread").click();
  // The screen catches up at once: the button goes and the row names who is buying it.
  await expect(seen(ida, "item").filter({ hasText: "Bread" })).toContainText("Knut will buy it.");
  await staleSays(seen(ida, "item"), "Someone else already said they will buy that.");

  // --- Happenings: it was called off while the page was open ---
  await ida.goto("/happenings");
  const suggest = async (title: string) => {
    await ida.getByLabel("What's the plan").fill(title);
    await ida.getByLabel("Day", { exact: true }).fill(inDays(3));
    await button(ida, "Suggest it").click();
    await expect(seen(ida, "happening").filter({ hasText: title })).toBeVisible();
  };
  await suggest("Film night");
  query(`delete from happening where household_id = '${household}' and title = 'Film night'`);
  await button(ida, "I can't make Film night").click();
  await staleSays(seen(ida, "happening").filter({ hasText: "Film night" }), "That has been called off.");

  await suggest("Hike");
  query(`delete from happening where household_id = '${household}' and title = 'Hike'`);
  await seen(ida, "happening").filter({ hasText: "Hike" }).getByRole("button", { name: "Call off Hike", exact: true }).click();
  await seen(ida, "happening").filter({ hasText: "Hike" }).getByRole("button", { name: "Call off Hike?" }).click();
  await staleSays(seen(ida, "happening").filter({ hasText: "Hike" }), "That has already been called off.");

  // --- Dinner: the dish was removed while the page was open ---
  await planDinner(ida, inDays(3));
  const form = seen(ida, "dish-form");
  await form.getByLabel("Suggest a dish").fill("Pasta");
  await form.getByLabel("What it needs").fill("Pasta, Tomatoes");
  await form.getByRole("button", { name: "Put it to the vote", exact: true }).click();
  await expect(seen(ida, "dish")).toHaveCount(1);
  query(`delete from dish where title = 'Pasta' and dinner_id in (select id from dinner where household_id = '${household}')`);
  await ida.getByRole("button", { name: "Vote for Pasta" }).filter({ visible: true }).click();
  await staleSays(seen(ida, "dish"), "That dish is gone.");
});

test("B8: cancelling a booking that is already gone says so", async ({ browser }) => {
  const { ida } = await twoRoommates(browser);
  await ida.goto("/shower");
  await tomorrow(ida);
  await ida.getByRole("button", { name: "Book 07:00" }).click();
  await expect(ida.getByRole("button", { name: "Cancel 07:00", exact: true })).toBeVisible();
  query(`delete from booking where household_id = '${hid("ida")}'`);
  await ida.getByRole("button", { name: "Cancel 07:00", exact: true }).click();
  await ida.getByRole("button", { name: "Cancel 07:00?" }).click();
  await expect(seen(ida, "slot-error")).toContainText("That booking was already cancelled.");
});

test("an admin frees a slot for a roommate who is away, and the roommate is told", async ({ browser }) => {
  test.slow();
  const { ida, knut } = await twoRoommates(browser);
  await knut.goto("/shower");
  await tomorrow(knut);
  await knut.getByRole("button", { name: "Book 07:00" }).click();
  await expect(knut.getByRole("button", { name: "Cancel 07:00", exact: true })).toBeVisible();

  await ida.goto("/shower");
  await tomorrow(ida);
  const row = seen(ida, "slot-07:00");
  await expect(row).toHaveAttribute("data-state", "taken");
  // Ida books another slot herself: Knut gets no button on it.
  await ida.getByRole("button", { name: "Book 08:00" }).click();
  await expect(ida.getByRole("button", { name: "Cancel 08:00", exact: true })).toBeVisible();
  await knut.reload();
  await expect(seen(knut, "slot-08:00")).toHaveAttribute("data-state", "taken");
  await expect(seen(knut, "cancel-for")).toHaveCount(0);

  await ida.screenshot({ path: "test-shots/polish-cancel-for.png" });
  await row.getByTestId("cancel-for").click();
  await expect(row).toContainText("Cancel 07:00 for Knut? They will be told.");
  await expect(button(ida, "Keep it")).toBeVisible();
  await row.getByRole("button", { name: "Cancel 07:00 for Knut? They will be told." }).click();
  await expect(row).toHaveAttribute("data-state", "free");
  expect(query(`select count(*) from booking where household_id = '${hid("ida")}' and user_id = '${uid("knut")}'`)).toBe("0");

  await knut.goto("/home");
  await expect(knut.getByText("Since you last looked").filter({ visible: true }).first()).toBeVisible();
  await expect(knut.getByText(/Ida cancelled your booking of/).filter({ visible: true }).first()).toBeVisible();
});

test("B3, B10: what leaving or removal changes is said first, and done properly", async ({ browser }) => {
  test.setTimeout(600_000);
  const { ida, knut, code } = await twoRoommates(browser);
  const household = hid("ida");

  // --- Ida plans a dinner, suggests a dish with two ingredients and decides on it ---
  await planDinner(ida, inDays(1));
  const dinnerUrl = ida.url();
  const form = seen(ida, "dish-form");
  await form.getByLabel("Suggest a dish").fill("Burritos");
  await form.getByLabel("What it needs").fill("Tortillas, Beans");
  await form.getByRole("button", { name: "Put it to the vote", exact: true }).click();
  await expect(seen(ida, "dish")).toHaveCount(1);
  await ida.getByRole("button", { name: "Decide on Burritos" }).click();
  await expect(seen(ida, "ingredient")).toHaveCount(2);

  // --- Knut is in, cooks, and buys the tortillas ---
  await knut.goto(dinnerUrl);
  await expect(async () => {
    await knut.getByRole("button", { name: "I'm in for this dinner" }).click({ timeout: 3000 });
    await expect(seen(knut, "whos-in")).toHaveAttribute("data-me", "in", { timeout: 3000 });
  }).toPass({ timeout: 30_000 });
  await knut.getByRole("button", { name: "I'll cook: this dinner" }).click();
  await expect(seen(knut, "duty-cook")).toContainText("You");
  await knut.getByRole("button", { name: "I'll buy it: Tortillas" }).click();
  await expect(seen(knut, "ingredient").filter({ hasText: "Tortillas" })).toHaveAttribute("data-state", "claimed");

  // --- A to-do for Knut, a shower slot, and 100 kr paid by Ida for both ---
  await ida.goto("/board");
  await ida.getByLabel("Write on the board").fill("Buy bulbs");
  await ida.getByLabel("Something that needs doing").check();
  await ida.getByLabel("Who should do it").selectOption({ label: "Knut" });
  await button(ida, "Put it up").click();
  await expect(seen(ida, "note").filter({ hasText: "Buy bulbs" })).toContainText("For Knut");

  await knut.goto("/shower");
  await tomorrow(knut);
  await knut.getByRole("button", { name: "Book 07:00" }).click();
  await expect(knut.getByRole("button", { name: "Cancel 07:00", exact: true })).toBeVisible();

  await ida.goto("/expenses");
  await ida.getByLabel("What was it for").fill("Cleaning stuff");
  await ida.getByLabel("Amount", { exact: true }).fill("100");
  await expect(ida.getByRole("checkbox", { name: "Ida" })).toBeChecked();
  await expect(ida.getByRole("checkbox", { name: "Knut" })).toBeChecked();
  await button(ida, "Add expense").click();
  await expect.poll(() => query(`select count(*) from expense where household_id = '${household}'`)).toBe("1");

  // --- Knut sees what leaving would do, and keeps things as they are ---
  await knut.goto("/profile");
  await button(knut, "Leave Kollektivet").click();
  await expect(seen(knut, "consequences")).toContainText("When you leave:");
  await expect(seen(knut, "consequences")).toContainText("Owes 50");
  await button(knut, "Keep as it is").click();
  await expect(seen(knut, "consequences")).toHaveCount(0);

  // --- Ida is told what removing him does ---
  await ida.goto("/settings");
  await ida.getByRole("button", { name: "Remove Knut", exact: true }).filter({ visible: true }).click();
  const box = seen(ida, "consequences");
  await expect(box).toBeVisible();
  await ida.screenshot({ path: "test-shots/polish-removing.png", fullPage: true });
  await expect(box).toContainText("When Knut is removed:");
  await expect(box).toContainText("Owes 50 kr");
  await expect(box).toContainText("1 upcoming booking is cancelled.");
  await expect(box).toContainText("Cooking or cleaning up for 1 dinner is open again.");
  await expect(box).toContainText("1 thing to buy goes back to nobody.");
  await expect(box).toContainText("1 to-do becomes anyone's.");
  await ida.getByRole("button", { name: /^Remove Knut from Kollektivet/ }).filter({ visible: true }).click();
  await expect(ida.getByRole("link", { name: /^Knut/ }).filter({ visible: true })).toHaveCount(0);

  // --- What he held is open again ---
  await ida.goto(dinnerUrl);
  await expect(seen(ida, "stands")).toContainText("CookingNobody yet");
  await expect(seen(ida, "ingredient").filter({ hasText: "Tortillas" }).getByRole("button", { name: "I'll buy it: Tortillas" })).toBeVisible();
  await ida.goto("/shopping");
  await expect(seen(ida, "item").filter({ hasText: "Tortillas" })).toContainText("Nobody has said they'll buy it.");
  await ida.goto("/board");
  await expect(seen(ida, "note").filter({ hasText: "Buy bulbs" })).toContainText("For anyone");
  await ida.goto("/home");
  await expect(seen(ida, "notices")).toContainText('Knut moved out, so the to-do "Buy bulbs" is now for anyone.');
  expect(query(`select count(*) from booking where household_id = '${household}'`)).toBe("0");

  // --- Knut comes back with the new code, and is not in for the dinner until he says so ---
  const fresh = query(`select join_code from household where id = '${household}'`);
  expect(fresh.replace(/\s/g, "")).not.toBe(code);
  await knut.goto(`/join/${fresh}`);
  await knut.getByRole("button", { name: "Join Kollektivet" }).click();
  await expect(knut).toHaveURL(/\/home$/);
  await knut.goto(dinnerUrl);
  await expect(seen(knut, "whos-in")).toHaveAttribute("data-me", "unanswered");
});
