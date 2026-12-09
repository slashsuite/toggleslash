import { expect, test } from "./fixtures.ts";
import { gotoHydrated } from "./goto.ts";
import { section } from "./shell.ts";

// Run by the `phone` project: below `md`, the header keeps the brand and the Menu, and the pickers,
// Sign out and the sections sit in the Menu.

test("the phone menu switches the environment and stays on the page", async ({ page, menu }) => {
  await gotoHydrated(page, "/keys?project=shop&env=production");
  await menu.open();
  await page.getByLabel("Environment").selectOption("staging");
  await expect(page).toHaveURL(/\/keys\?.*env=staging/);
  await expect(page.getByLabel("Environment")).toHaveValue("staging");
});

test("a section link in the phone menu opens its page", async ({ page, menu }) => {
  await gotoHydrated(page, "/?project=shop&env=staging");
  await menu.open();
  await section(page, "Segments").click();
  await expect(page).toHaveURL(/\/segments/);
  // The URL changes before the Segments page has loaded; wait for its page before reading the nav.
  await expect(page.getByRole("button", { name: "New segment" })).toBeEnabled();
  // Choosing a link closes the Menu, so open it again to see which section is current.
  await menu.open();
  await expect(section(page, "Segments")).toHaveAttribute("aria-current", "page");
});
