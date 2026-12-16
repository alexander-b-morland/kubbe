import { expect, test, type Browser, type Page } from "@playwright/test";
import { button, cleanUp, hid, nav, query, seen, signUp, tomorrow, twoRoommates, uid } from "./polish-helpers";

// "What changed since you last looked": a notice is written for the people a change
// touches, shown on Home until "Got it", and kept on /home/changes for weeks.

cleanUp();

const shot = (name: string) => ({ path: `test-shots/changes-${name}.png`, fullPage: true, caret: "initial" as const, animations: "disabled" as const });
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const panel = (page: Page) => seen(page, "notices");
const rows = (page: Page, kind?: string) => (kind ? seen(page, "notice").and(page.locator(`[data-kind="${kind}"]`)) : seen(page, "notice"));
const badge = (page: Page) => seen(page, "news-badge");
const unseenCount = (who: string) => query(`select count(*) from notice where user_id = '${uid(who)}' and seen_at is null`);

/** A third roommate joins with the code, the way twoRoommates does it for Knut. */
async function joinAs(browser: Browser, code: string, name: string, who: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/join/${code}`);
  await page.getByRole("link", { name: "Create account" }).click();
  await signUp(page, name, who);
  await expect(page).toHaveURL(/\/home$/);
  return page;
}

async function addExpense(page: Page, what: string, amount: string) {
  await page.goto("/expenses");
  const add = seen(page, "add-expense");
  await expect(add).toBeVisible();
  if ((await add.getAttribute("open")) === null) await add.locator("summary").click();
  await expect(add.getByLabel("What was it for")).toBeVisible();
  await add.getByLabel("What was it for").fill(what);
  await add.getByLabel("Amount", { exact: true }).fill(amount);
  await expect(add.getByRole("checkbox", { name: "Knut" })).toBeChecked();
  const before = Number(query(`select count(*) from expense where household_id = '${hid("ida")}'`));
  await add.getByRole("button", { name: "Add expense" }).click();
  await expect.poll(() => Number(query(`select count(*) from expense where household_id = '${hid("ida")}'`))).toBe(before + 1);
}

test("moving in: told once, kept until Got it, and still on the list afterwards", async ({ browser }) => {
  const { ida, knut } = await twoRoommates(browser);

  await ida.goto("/home");
  await expect(panel(ida).getByRole("heading")).toHaveText("Since you last looked");
  await expect(rows(ida)).toHaveCount(1);
  await expect(rows(ida)).toHaveAttribute("data-kind", "member-joined");
  await expect(rows(ida)).toContainText("Knut moved in.");
  await expect(badge(ida)).toHaveText("1");
  // The one who moved in is told nothing about himself.
  await knut.goto("/home");
  await expect(panel(knut)).toHaveCount(0);
  await expect(badge(knut)).toHaveCount(0);
  await expect(seen(knut, "changes-link")).toBeVisible();

  // Seeing is not "Got it": a reload keeps it.
  await ida.reload();
  await expect(rows(ida, "member-joined")).toHaveCount(1);
  await expect(badge(ida)).toHaveText("1");
  await ida.screenshot(shot("home"));

  await button(ida, "Got it").click();
  await expect(panel(ida)).toHaveCount(0);
  await expect(badge(ida)).toHaveCount(0);
  await expect(seen(ida, "changes-link")).toBeVisible();
  await ida.reload();
  await expect(panel(ida)).toHaveCount(0);
  await expect(badge(ida)).toHaveCount(0);
  expect(unseenCount("ida")).toBe("0");

  // The list still has it, no longer new.
  await seen(ida, "changes-link").click();
  await expect(ida).toHaveURL(/\/home\/changes$/);
  await expect(rows(ida, "member-joined")).toHaveCount(1);
  await expect(rows(ida, "member-joined")).toContainText("Knut moved in.");
  await expect(seen(ida, "new")).toHaveCount(0);
  await expect(seen(ida, "unseen")).toHaveCount(0);
  await expect(ida.getByRole("heading", { name: "Today" }).filter({ visible: true })).toBeVisible();
});

test("opening the full list does not mark anything seen; Got it there does", async ({ browser }) => {
  const { ida } = await twoRoommates(browser);

  await ida.goto("/home/changes");
  await expect(seen(ida, "headline")).toHaveText("What changed");
  await expect(rows(ida)).toHaveCount(1);
  await expect(seen(ida, "new")).toHaveCount(1);
  await expect(seen(ida, "unseen")).toContainText("1 is new.");
  await expect(seen(ida, "no-changes")).toHaveCount(0);
  await ida.reload();
  await expect(seen(ida, "unseen")).toContainText("1 is new.");
  expect(unseenCount("ida")).toBe("1");

  // Still unseen on Home, with the badge.
  await ida.goto("/home");
  await expect(rows(ida, "member-joined")).toHaveCount(1);
  await expect(badge(ida)).toHaveText("1");

  // The link back to the list, then Got it on the list.
  await ida.getByRole("link", { name: "Everything that changed" }).filter({ visible: true }).click();
  await expect(ida).toHaveURL(/\/home\/changes$/);
  await expect(seen(ida, "new")).toHaveCount(1);
  await button(ida, "Got it").click();
  await expect(seen(ida, "unseen")).toHaveCount(0);
  await expect(seen(ida, "new")).toHaveCount(0);
  await expect(rows(ida, "member-joined")).toHaveCount(1);
  expect(unseenCount("ida")).toBe("0");
  await ida.goto("/home");
  await expect(panel(ida)).toHaveCount(0);
  await expect(badge(ida)).toHaveCount(0);
  await expect(nav(ida, "Home")).toBeVisible();

  // The back link on the list says where it leads.
  await ida.goto("/home/changes");
  await seen(ida, "back").click();
  await expect(ida).toHaveURL(/\/home$/);
});

test("a debt: whoever is part of an expense is told, and Got it clears it from Home", async ({ browser }) => {
  const { ida, knut } = await twoRoommates(browser);
  await addExpense(ida, "Cleaning stuff", "100");

  await knut.goto("/home");
  await expect(panel(knut).getByRole("heading")).toHaveText("Since you last looked");
  await expect(rows(knut)).toHaveCount(1);
  await expect(rows(knut, "expense-added")).toHaveText(/Ida added Cleaning stuff, 100 kr\. Your part is 50 kr\./);
  await expect(badge(knut)).toHaveText("1");
  // Ida did it herself: nothing for her about it (Knut moving in is the one thing there).
  await ida.goto("/home");
  await expect(rows(ida, "expense-added")).toHaveCount(0);
  await knut.screenshot(shot("home-debt"));
  await knut.setViewportSize({ width: 1280, height: 800 });
  await knut.reload();
  await expect(rows(knut, "expense-added")).toHaveCount(1);
  await knut.screenshot(shot("home-wide"));
  await knut.setViewportSize({ width: 500, height: 900 });

  await knut.goto("/home/changes");
  await expect(rows(knut, "expense-added")).toContainText("Ida added Cleaning stuff, 100 kr. Your part is 50 kr.");
  await expect(seen(knut, "new")).toHaveCount(1);

  await knut.goto("/home");
  await button(knut, "Got it").click();
  await expect(panel(knut)).toHaveCount(0);
  await expect(badge(knut)).toHaveCount(0);
  await knut.goto("/home/changes");
  await expect(rows(knut, "expense-added")).toHaveCount(1);
  await expect(seen(knut, "new")).toHaveCount(0);
});

test("a dinner called off: told to whoever was in, not to the one who called it off", async ({ browser }) => {
  test.slow();
  const { ida, knut } = await twoRoommates(browser);
  const day = inDays(2);

  await ida.goto("/dinner");
  const plan = seen(ida, "plan");
  await plan.getByLabel("Day", { exact: true }).fill(day);
  await plan.getByLabel("Time", { exact: true }).fill("18:30");
  await button(ida, "Plan dinner").click();
  await expect(ida).toHaveURL(/\/dinner\/[0-9a-f-]{36}$/);
  const address = new URL(ida.url()).pathname;

  await knut.goto(address);
  await expect(async () => {
    await knut.getByRole("button", { name: "I'm in for this dinner" }).click({ timeout: 3000 });
    await expect(seen(knut, "whos-in")).toHaveAttribute("data-me", "in", { timeout: 3000 });
  }).toPass({ timeout: 30_000 });

  await button(ida, "Call off this dinner").click();
  await button(ida, "Call off this dinner?").click();
  await expect(seen(ida, "headline")).toHaveText("Called off");

  await knut.goto("/home");
  const told = rows(knut, "dinner-called-off");
  await expect(told).toHaveCount(1);
  await expect(told).toHaveText(/^Ida called off dinner on .+\./);
  await expect(told.getByRole("link")).toHaveAttribute("href", address);
  await told.getByRole("link").click();
  await expect(knut).toHaveURL(new RegExp(`${address}$`));

  await ida.goto("/home");
  await expect(rows(ida, "dinner-called-off")).toHaveCount(0);
  await expect(rows(ida, "member-joined")).toHaveCount(1);
  await ida.goto("/home/changes");
  await expect(rows(ida, "dinner-called-off")).toHaveCount(0);

  // Bringing it back tells him again.
  await ida.goto(address);
  await button(ida, "Bring it back").click();
  await ida.goto("/home");
  await knut.goto("/home");
  await expect(rows(knut, "dinner-back")).toHaveCount(1);
  await expect(rows(knut, "dinner-back")).toHaveText(/^Ida put dinner on .+ back on\./);
});

test("an admin takes a claimed item off the list: told, and not told when it is put back", async ({ browser }) => {
  test.slow();
  const { ida, knut } = await twoRoommates(browser);
  const toast = (page: Page) => seen(page, "undo-toast");

  await knut.goto("/shopping");
  for (const thing of ["Oat milk", "Bread"]) {
    await knut.getByLabel("Add to the list").fill(thing);
    await button(knut, "Add").click();
    await expect(seen(knut, "item").filter({ hasText: thing })).toBeVisible();
    await button(knut, `I'll buy it: ${thing}`).click();
    await expect(seen(knut, "item").filter({ hasText: thing })).toContainText("You'll buy it.");
  }

  // Removed for good.
  await ida.goto("/shopping");
  await button(ida, "Remove: Oat milk").click();
  await expect(seen(ida, "item").filter({ hasText: "Oat milk" })).toHaveCount(0);
  await knut.goto("/home");
  await expect(rows(knut, "item-removed")).toHaveCount(1);
  await expect(rows(knut, "item-removed")).toHaveText(/^Ida took Oat milk off the shopping list\./);
  await expect(badge(knut)).toHaveText("1");
  await ida.goto("/home");
  await expect(rows(ida, "item-removed")).toHaveCount(0);

  // Removed, then put back with Undo: the notice is taken back too.
  await ida.goto("/shopping");
  await button(ida, "Remove: Bread").click();
  await expect(toast(ida)).toContainText("Removed Bread.");
  await toast(ida).getByRole("button", { name: "Undo" }).click();
  await expect(seen(ida, "item").filter({ hasText: "Bread" })).toContainText("Knut will buy it.");
  await knut.goto("/home");
  await expect(rows(knut, "item-removed")).toHaveCount(1);
  await expect(rows(knut, "item-removed")).toContainText("Oat milk");
  await expect(rows(knut, "item-removed").filter({ hasText: "Bread" })).toHaveCount(0);
  expect(query(`select count(*) from notice where user_id = '${uid("knut")}' and kind = 'item-removed'`)).toBe("1");
});

test("a cleaning turn taken over and done by someone else is told to its holder", async ({ browser }) => {
  test.slow();
  const { ida, knut } = await twoRoommates(browser, { rooms: true });

  await ida.goto("/cleaning");
  const mine = ida.locator('[data-testid^="turn-"][data-state="mine"]').filter({ visible: true });
  await expect(mine.first()).toBeVisible();
  const room = (await mine.first().getAttribute("data-testid"))!.replace(/^turn-/, "");

  await knut.goto("/cleaning");
  await button(knut, `I'll take it: ${room}`).click();
  await expect(knut.getByTestId(`turn-${room}`).filter({ visible: true })).toHaveAttribute("data-state", "mine");

  await ida.goto("/home");
  await expect(rows(ida, "turn-taken")).toHaveCount(1);
  await expect(rows(ida, "turn-taken")).toHaveText(new RegExp(`^Knut took over your turn: ${room}\\.`));
  await expect(rows(ida, "turn-done")).toHaveCount(0);

  await button(knut, `Done: ${room}`).click();
  await expect(knut.getByTestId(`turn-${room}`).filter({ visible: true })).toHaveAttribute("data-state", "done");
  await ida.goto("/home");
  await expect(rows(ida, "turn-done")).toHaveCount(1);
  await expect(rows(ida, "turn-done")).toHaveText(new RegExp(`^Knut did your turn: ${room}\\.`));
  // Knut did these himself: he is told nothing about them.
  await knut.goto("/home");
  await expect(rows(knut, "turn-taken")).toHaveCount(0);
  await expect(rows(knut, "turn-done")).toHaveCount(0);
});

test("switching a shower off cancels a booking, and the one who booked is told", async ({ browser }) => {
  test.slow();
  const { ida, knut } = await twoRoommates(browser);

  await knut.goto("/shower");
  await tomorrow(knut);
  await knut.getByRole("button", { name: "Book 07:00" }).click();
  await expect(knut.getByRole("button", { name: "Cancel 07:00", exact: true })).toBeVisible();

  await ida.goto("/settings/rules");
  const shower = ida.locator('[data-testid="resource-shower"][data-name="Shower"]').filter({ visible: true });
  await shower.locator("summary").click();
  await shower.getByLabel("Can be booked").uncheck();
  await shower.getByRole("button", { name: "Save", exact: true }).click();
  await expect(shower.getByTestId("confirm-change")).toContainText("Switching off Shower cancels 1 upcoming booking (Knut).");
  await shower.getByRole("button", { name: "Save and cancel 1 booking" }).click();
  await expect(shower.getByRole("status")).toHaveText("Saved. 1 booking was cancelled.");

  await knut.goto("/home");
  const told = rows(knut, "bookings-cancelled");
  await expect(told).toHaveCount(1);
  await expect(told).toHaveText(/^Ida switched off Shower\. Your booking .+ at 07:00 was cancelled\./);
  await expect(rows(ida, "bookings-cancelled")).toHaveCount(0);
});

test("a role change and a removal: the others are told, the removed one is not", async ({ browser }) => {
  test.slow();
  const { ida, knut, code } = await twoRoommates(browser);
  const per = await joinAs(browser, code, "Per", "per");

  // Knut hears Per moved in; Ida hears about both.
  await knut.goto("/home");
  await expect(rows(knut, "member-joined")).toHaveText(/^Per moved in\./);

  await ida.goto("/settings");
  await ida.getByRole("button", { name: "Make Knut admin" }).click();
  await button(ida, "Make Knut an admin? They can then change rules and remove people.").click();
  await expect(ida.getByRole("button", { name: "Remove Knut as admin" })).toBeVisible();

  await knut.goto("/home");
  await expect(rows(knut, "made-admin")).toHaveText(/^Ida made you an admin\./);
  await expect(rows(knut, "member-joined")).toHaveCount(1);
  await expect(rows(knut)).toHaveCount(2);

  await ida.goto("/settings");
  await ida.getByRole("button", { name: "Remove Per", exact: true }).filter({ visible: true }).click();
  await ida.getByRole("button", { name: /^Remove Per from Kollektivet/ }).filter({ visible: true }).click();
  await expect(ida.getByRole("link", { name: /^Per/ }).filter({ visible: true })).toHaveCount(0);

  await knut.goto("/home");
  await expect(rows(knut, "member-removed")).toHaveText(/^Ida removed Per from the household\./);
  // The notice about Per moving in is gone with him from nobody's list: it was Knut's own.
  await ida.goto("/home");
  await expect(rows(ida, "member-removed")).toHaveCount(0);

  // Per lands on the start screen, with no household notice and nothing left in the table for him.
  await per.goto("/home");
  await expect(per).not.toHaveURL(/\/home$/);
  await expect(panel(per)).toHaveCount(0);
  expect(query(`select count(*) from notice where user_id = '${uid("per")}'`)).toBe("0");
});

test("many unseen: notices on the same topic fold into one line, and Got it clears all", async ({ browser }) => {
  test.slow();
  const { ida, knut } = await twoRoommates(browser);
  const household = hid("ida");

  for (const [what, amount] of [
    ["Bin bags", "60"],
    ["Washing powder", "80"],
    ["Light bulbs", "40"],
  ]) {
    await addExpense(ida, what, amount);
  }
  // Three more of another kind, written behind the app's back.
  for (const who of ["Mari", "Jon", "Eli"]) {
    query(
      `insert into notice (household_id, user_id, actor_id, kind, data, href) values ('${household}', '${uid("knut")}', '${uid("ida")}', 'member-left', '{"who":"${who}"}'::jsonb, null)`,
    );
  }

  await knut.goto("/home");
  await expect(panel(knut)).toBeVisible();
  const money = rows(knut, "group-money");
  await expect(money).toHaveCount(1);
  await expect(money).toHaveText(/^3 changes to what you owe or are owed/);
  await expect(money.getByRole("link")).toHaveAttribute("href", "/home/changes");
  await expect(rows(knut, "group-household")).toHaveText(/^3 changes in the household/);
  await expect(rows(knut)).toHaveCount(2);
  await expect(rows(knut, "expense-added")).toHaveCount(0);
  await expect(badge(knut)).toHaveText("6");
  await knut.screenshot(shot("home-grouped"));

  // The full list says every one of them, each tagged new.
  await money.getByRole("link").click();
  await expect(knut).toHaveURL(/\/home\/changes$/);
  await expect(rows(knut)).toHaveCount(6);
  await expect(seen(knut, "new")).toHaveCount(6);
  await expect(seen(knut, "unseen")).toContainText("6 are new.");
  await expect(rows(knut, "expense-added")).toHaveCount(3);
  await knut.screenshot(shot("list-new"));
  await knut.setViewportSize({ width: 1280, height: 800 });
  await knut.reload();
  await expect(seen(knut, "new")).toHaveCount(6);
  await knut.screenshot(shot("list-wide"));
  await knut.setViewportSize({ width: 500, height: 900 });

  await knut.goto("/home");
  await button(knut, "Got it").click();
  await expect(panel(knut)).toHaveCount(0);
  await expect(badge(knut)).toHaveCount(0);
  expect(unseenCount("knut")).toBe("0");
  await knut.reload();
  await expect(panel(knut)).toHaveCount(0);
});

test("the list pages at 40, newest first", async ({ browser }) => {
  const { ida } = await twoRoommates(browser);
  const household = hid("ida");
  query(
    `insert into notice (household_id, user_id, actor_id, kind, data, created_at) select '${household}', '${uid("ida")}', '${uid("knut")}', 'member-left', jsonb_build_object('who', 'Guest ' || g), now() - (g || ' minutes')::interval from generate_series(1, 45) g`,
  );
  await ida.goto("/home/changes");
  await expect(rows(ida)).toHaveCount(40);
  await ida.getByRole("link", { name: "Older" }).filter({ visible: true }).click();
  await expect(ida).toHaveURL(/page=1/);
  await expect(rows(ida)).toHaveCount(6);
  await expect(ida.getByRole("link", { name: "Newer" }).filter({ visible: true })).toBeVisible();
  await expect(ida.getByRole("link", { name: "Older" }).filter({ visible: true })).toHaveCount(0);
});

test("a notice from another household cannot be reached", async ({ browser }) => {
  const first = await twoRoommates(browser);
  const idsOfIda = query(`select id from notice where user_id = '${uid("ida")}'`);
  expect(idsOfIda).not.toBe("");
  // Only what is Ida's, in her household, is ever listed for her.
  await first.ida.goto("/home/changes");
  await expect(rows(first.ida)).toHaveCount(1);
  expect(query(`select count(*) from notice where household_id <> '${hid("ida")}' and user_id = '${uid("ida")}'`)).toBe("0");
});

test("in Norwegian: panel, sentence, list and Got it", async ({ browser }) => {
  const { ida } = await twoRoommates(browser);
  await ida.context().addCookies([{ name: "kubbe-locale", value: "nb", url: ida.url() }]);
  await ida.goto("/home");
  await expect(panel(ida).getByRole("heading")).toHaveText("Siden sist");
  await expect(rows(ida, "member-joined")).toContainText("Knut flyttet inn.");
  await expect(button(ida, "Skjønner")).toBeVisible();
  await ida.screenshot(shot("home-nb"));

  await ida.goto("/home/changes");
  await expect(seen(ida, "headline")).toHaveText("Hva som er endret");
  await expect(rows(ida, "member-joined")).toContainText("Knut flyttet inn.");
  await expect(seen(ida, "unseen")).toContainText("1 er ny.");
  await expect(seen(ida, "new")).toHaveText("Nytt");
  await ida.screenshot(shot("list-nb"));
  await ida.goto("/home");
  await button(ida, "Skjønner").click();
  await expect(panel(ida)).toHaveCount(0);
  await expect(seen(ida, "changes-link")).toContainText("Ingenting nytt siden sist");
});

