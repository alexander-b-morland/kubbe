import { execFileSync } from "node:child_process";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { createHousehold } from "./setup";

// Shared by the polish specs. Accounts use the @kubbe.test pattern so they can be removed afterwards.
const run = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
let pair = 0;
export const password = "correct-horse-battery";
export const email = (who: string) => `e2e-${who}-pl${run}${pair}@kubbe.test`;
export const nextPair = () => {
  pair += 1;
};

export async function signUp(page: Page, name: string, who: string) {
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email").fill(email(who));
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
}

export async function signIn(page: Page, who: string, url = "/sign-in") {
  await page.goto(url);
  await page.getByLabel("Email").fill(email(who));
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

// Next.js keeps the previous screen in the page, hidden, so only look at what is visible.
export const seen = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });
export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
export const alert = (page: Page) => page.locator('p[role="alert"]').filter({ visible: true });
export const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true });

export async function readCode(page: Page) {
  return (await page.getByTestId("join-code").filter({ visible: true }).innerText()).replace(/\s/g, "");
}

/** Ida starts a household (admin) and Knut joins it. */
export async function twoRoommates(browser: Browser, options: { rooms?: boolean; household?: string } = {}) {
  pair += 1;
  const ida = await (await browser.newContext()).newPage();
  await ida.goto("/sign-up");
  await signUp(ida, "Ida", "ida");
  await createHousehold(ida, options.household ?? "Kollektivet", { rooms: options.rooms });
  await expect(ida).toHaveURL(/\/home$/);
  const code = await readCode(ida);
  const knut = await (await browser.newContext()).newPage();
  await knut.goto(`/join/${code}`);
  await knut.getByRole("link", { name: "Create account" }).click();
  await signUp(knut, "Knut", "knut");
  await expect(knut).toHaveURL(/\/home$/);
  return { ida, knut, code };
}

/**
 * Ask the database something, or change it behind the app's back, and get the rows as
 * text. Only ever about accounts and households these tests made. See query.mjs.
 */
export function query(sql: string): string {
  return execFileSync(process.execPath, ["e2e/query.mjs", sql], { encoding: "utf8" }).trim();
}

export function cleanUp() {
  test.afterAll(() => {
    query(`delete from household where created_by in (select id from "user" where email like 'e2e-%@kubbe.test')`);
    query(`delete from "user" where email like 'e2e-%@kubbe.test'`);
  });
}

export async function tomorrow(page: Page) {
  const link = page.getByRole("navigation", { name: "Day" }).filter({ visible: true }).getByRole("link").nth(1);
  await link.click();
  await expect(link).toHaveAttribute("aria-current", "date");
}

/** The household id of a test user, for scoping database checks. */
export const hid = (who: string) => query(`select m.household_id from membership m join "user" u on u.id = m.user_id where u.email = '${email(who)}'`);
export const uid = (who: string) => query(`select id from "user" where email = '${email(who)}'`);
