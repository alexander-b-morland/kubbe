import { expect, type Page } from "@playwright/test";

// Starting a household goes through the first-time setup. Most tests only need a
// household to exist, so this presses through it.

/**
 * From the start screen: open the setup, name the household, press Next through every
 * step and land on Home. The rooms the setup ticks are unticked unless `rooms` is set,
 * so a test that is not about cleaning starts with an empty rota.
 */
export async function createHousehold(page: Page, name: string, options: { rooms?: boolean } = {}) {
  // Next.js keeps the previous screen in the page, hidden, so only look at what is visible.
  const step = page.getByTestId("setup-step").filter({ visible: true });
  await page.getByRole("link", { name: "Set up a household" }).click();
  await expect(step).toHaveText("Step 1 of 5");
  await page.getByLabel("Household name").fill(name);
  for (const number of [2, 3, 4, 5]) {
    await page.getByRole("button", { name: "Next" }).click();
    await expect(step).toHaveText(`Step ${number} of 5`);
    if (number === 4 && !options.rooms) {
      for (const room of ["Bathroom", "Kitchen", "Living room"]) await page.getByLabel(room, { exact: true }).uncheck();
    }
  }
  await page.getByRole("button", { name: "Create household" }).click();
  await expect(page).toHaveURL(/\/onboarding\/invite$/);
  await page.getByRole("link", { name: "Go to Home" }).click();
  await expect(page).toHaveURL(/\/home$/);
}
