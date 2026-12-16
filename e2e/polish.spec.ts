import { expect, test } from "@playwright/test";
import { createHousehold } from "./setup";
import { button, cleanUp, email, hid, nextPair, password, query, readCode, seen, signUp, twoRoommates } from "./polish-helpers";

// Polish round: links kept through sign-in, invitation help, drafts, refused saves,
// invisible text, undo on the shopping list.

cleanUp();

test("U1: the link you wanted is kept through sign-in, and nothing outside the app is followed", async ({ browser }) => {
  nextPair();
  const ida = await (await browser.newContext()).newPage();
  await ida.goto("/sign-up");
  await signUp(ida, "Ida", "ida");
  await createHousehold(ida, "Kollektivet");
  await expect(ida).toHaveURL(/\/home$/);

  const fresh = async () => (await browser.newContext()).newPage();

  // Signed out, an app screen sends you to sign in, with the way back kept.
  const board = await fresh();
  await board.goto("/board");
  await expect(board).toHaveURL(/\/sign-in\?next=%2Fboard$/);
  // Creating an account instead keeps it too.
  await expect(board.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/sign-up?next=%2Fboard");
  await board.getByLabel("Email").fill(email("ida"));
  await board.getByLabel("Password", { exact: true }).fill(password);
  await board.getByRole("button", { name: "Sign in" }).click();
  await expect(board).toHaveURL(/\/board$/);

  const week = await fresh();
  await week.goto("/calendar?view=week");
  await expect(week).toHaveURL(/\/sign-in\?next=%2Fcalendar%3Fview%3Dweek$/);
  await week.getByLabel("Email").fill(email("ida"));
  await week.getByLabel("Password", { exact: true }).fill(password);
  await week.getByRole("button", { name: "Sign in" }).click();
  await expect(week).toHaveURL(/\/calendar\?view=week$/);

  // Anything that is not an app path is dropped: you land on Home.
  for (const next of ["//evil.com", "https://evil.com", "/board%2F..%2F.."]) {
    const page = await fresh();
    await page.goto(`/sign-in?next=${next}`);
    await page.getByLabel("Email").fill(email("ida"));
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page, `next=${next}`).toHaveURL(/\/home$/);
    await expect(new URL(page.url()).origin).toBe(new URL(ida.url()).origin);
  }
});

test("U9: signing in to an invitation points a newcomer to creating an account", async ({ browser }) => {
  nextPair();
  const ida = await (await browser.newContext()).newPage();
  await ida.goto("/sign-up");
  await signUp(ida, "Ida", "ida");
  await createHousehold(ida, "Kollektivet");
  const code = await readCode(ida);

  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(`/join/${code}`);
  await stranger.getByRole("link", { name: "I already have an account" }).click();
  await expect(stranger).toHaveURL(new RegExp(`/sign-in\\?next=%2Fjoin%2F${code}$`));
  await stranger.getByLabel("Email").fill(`e2e-nobody-pl${Date.now()}@kubbe.test`);
  await stranger.getByLabel("Password", { exact: true }).fill("whatever-password");
  await stranger.getByRole("button", { name: "Sign in" }).click();
  await expect(seen(stranger, "form-error")).toContainText("No account yet? Create one with this invitation.");
  const instead = seen(stranger, "create-instead");
  await expect(instead).toHaveAttribute("href", `/sign-up?next=%2Fjoin%2F${code}`);
  await instead.click();
  await expect(stranger).toHaveURL(new RegExp(`/sign-up\\?next=%2Fjoin%2F${code}$`));

  // On the plain sign-in screen the error does not talk about invitations.
  const plain = await (await browser.newContext()).newPage();
  await plain.goto("/sign-in");
  await plain.getByLabel("Email").fill(`e2e-nobody-pl${Date.now()}@kubbe.test`);
  await plain.getByLabel("Password", { exact: true }).fill("whatever-password");
  await plain.getByRole("button", { name: "Sign in" }).click();
  await expect(seen(plain, "form-error")).toContainText("Wrong email or password");
  await expect(seen(plain, "form-error")).not.toContainText("No account yet");
  await expect(seen(plain, "create-instead")).toHaveCount(0);
});

test("U9: what you were typing survives a reload, on You and on the board", async ({ browser }) => {
  nextPair();
  const ida = await (await browser.newContext()).newPage();
  await ida.goto("/sign-up");
  await signUp(ida, "Ida", "ida");
  await createHousehold(ida, "Kollektivet");

  await ida.goto("/profile");
  const bio = ida.getByLabel("About you");
  // Typed again if the page was not yet ready to keep it.
  await expect(async () => {
    await bio.fill("");
    await bio.fill("Plays the trombone badly.");
    expect(await ida.evaluate(() => sessionStorage.getItem("kubbe:draft:profile"))).not.toBeNull();
  }).toPass({ timeout: 20_000 });
  await ida.reload();
  await expect(ida.getByLabel("About you")).toHaveValue("Plays the trombone badly.");
  await expect(button(ida, "Save")).toBeVisible();
  expect(await ida.evaluate(() => sessionStorage.getItem("kubbe:draft:profile"))).not.toBeNull();
  await button(ida, "Save").click();
  await expect(seen(ida, "saved").or(ida.getByText("Saved")).first()).toBeVisible();
  await ida.reload();
  await expect(ida.getByLabel("About you")).toHaveValue("Plays the trombone badly.");
  expect(await ida.evaluate(() => sessionStorage.getItem("kubbe:draft:profile"))).toBeNull();
  await expect(button(ida, "Save")).toHaveCount(0);

  await ida.goto("/board");
  await expect(async () => {
    await ida.getByLabel("Write on the board").fill("");
    await ida.getByLabel("Write on the board").fill("Half a note that is not up yet");
    expect(await ida.evaluate(() => sessionStorage.getItem("kubbe:draft:note"))).not.toBeNull();
  }).toPass({ timeout: 20_000 });
  await ida.reload();
  await expect(ida.getByLabel("Write on the board")).toHaveValue("Half a note that is not up yet");
});

test("B6: a refused profile save changes nothing", async ({ browser }) => {
  nextPair();
  const ida = await (await browser.newContext()).newPage();
  await ida.goto("/sign-up");
  await signUp(ida, "Ida", "ida");
  await createHousehold(ida, "Kollektivet");
  await ida.goto("/profile");
  await expect(ida.getByLabel("Your name")).toHaveValue("Ida");
  await ida.getByLabel("Your name").fill("Mallory");
  await ida.evaluate(() => {
    const radio = document.querySelector<HTMLInputElement>('input[name="colour"]:checked');
    if (!radio) throw new Error("no checked colour");
    radio.value = "#123456";
  });
  await button(ida, "Save").click();
  await expect(seen(ida, "form-error")).toContainText("Pick one of the colours shown.");
  await ida.reload();
  await expect(ida.getByLabel("Your name")).toHaveValue("Ida");
  expect(query(`select name from "user" where email = '${email("ida")}'`)).toBe("Ida");
});

test("B13: text with nothing visible in it is refused, and what is kept is cleaned", async ({ browser }) => {
  nextPair();
  const ida = await (await browser.newContext()).newPage();
  await ida.goto("/sign-up");
  await signUp(ida, "Ida", "ida");
  await createHousehold(ida, "Kollektivet");

  await ida.goto("/board");
  const box = ida.getByLabel("Write on the board");
  await box.fill("\u200B\u200B\u2060\uFEFF");
  await button(ida, "Put it up").click();
  await expect(seen(ida, "form-error")).toContainText("Write something first.");

  await box.fill("Hi \u202Eevil");
  await button(ida, "Put it up").click();
  await expect(seen(ida, "note").filter({ hasText: "evil" })).toBeVisible();
  expect(query(`select count(*) from note where household_id = '${hid("ida")}' and body like '%' || chr(8238) || '%'`)).toBe("0");
  expect(query(`select count(*) from note where household_id = '${hid("ida")}' and body = 'Hi evil'`)).toBe("1");

  await box.fill("👨\u200D👩\u200D👧 dinner");
  await button(ida, "Put it up").click();
  await expect(seen(ida, "note").filter({ hasText: "👨\u200D👩\u200D👧 dinner" })).toBeVisible();
  expect(query(`select count(*) from note where household_id = '${hid("ida")}' and body = '👨\u200D👩\u200D👧 dinner'`)).toBe("1");

  await ida.goto("/shopping");
  await ida.getByLabel("Add to the list").fill("\u200B");
  await button(ida, "Add").click();
  await expect(seen(ida, "form-error")).toContainText("Write what to buy.");
  await expect(seen(ida, "item")).toHaveCount(0);
});

test("U10: taking something off the shopping list is undone with one press", async ({ browser }) => {
  test.slow();
  const { ida, knut } = await twoRoommates(browser);
  const items = (page: typeof ida) => seen(page, "item");
  const toast = (page: typeof ida) => seen(page, "undo-toast");

  await ida.goto("/shopping");
  await ida.getByLabel("Add to the list").fill("Oat milk");
  await button(ida, "Add").click();
  await expect(items(ida).filter({ hasText: "Oat milk" })).toBeVisible();

  // Gone at once, no question, with a way back.
  await button(ida, "Remove: Oat milk").click();
  await expect(items(ida)).toHaveCount(0);
  await expect(toast(ida)).toContainText("Removed Oat milk.");
  await ida.screenshot({ path: "test-shots/polish-undo-toast.png" });
  await toast(ida).getByRole("button", { name: "Undo" }).click();
  await expect(items(ida).filter({ hasText: "Oat milk" })).toBeVisible();
  await expect(toast(ida)).toContainText("Put back.");

  // A claim comes back with it.
  await knut.goto("/shopping");
  await button(knut, "I'll buy it: Oat milk").click();
  await expect(items(knut).filter({ hasText: "Oat milk" })).toContainText("You'll buy it.");
  await button(knut, "Remove: Oat milk").click();
  await expect(items(knut)).toHaveCount(0);
  await toast(knut).getByRole("button", { name: "Undo" }).click();
  await expect(items(knut).filter({ hasText: "Oat milk" })).toContainText("You'll buy it.");

  // Not undone: the toast leaves by itself and the item stays removed.
  await button(knut, "Remove: Oat milk").click();
  await expect(toast(knut)).toContainText("Removed Oat milk.");
  await expect(toast(knut)).toHaveCount(0, { timeout: 15_000 });
  await expect(items(knut)).toHaveCount(0);
  await knut.reload();
  await expect(items(knut)).toHaveCount(0);
  expect(query(`select count(*) from shopping_item where household_id = '${hid("ida")}' and name = 'Oat milk'`)).toBe("0");
});

