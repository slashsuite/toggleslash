import { type Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { gotoHydrated } from "./goto.ts";

// Run by the `phone` project: below `md`, the header keeps the brand and the Menu, and the pickers,
// Sign out and the sections sit in the Menu.

/** A section link in the dashboard nav. The nav is also in a phone menu, hidden on desktop, so match by role. */
const section = (page: Page, label: string) =>
  page
    .getByRole("navigation", { name: "Sections" })
    .getByRole("link", { name: label, exact: true });

/**
 * The Menu in the phone header. Its panel opens when it is clicked. The trigger from @hackcove/ui-react
 * has no button role yet (reported there), so it is matched by its exact text.
 */
const openMenu = (page: Page) => page.getByText("Menu", { exact: true }).click();

test("the phone menu switches the environment and stays on the page", async ({ page }) => {
  await gotoHydrated(page, "/keys?project=shop&env=production");
  await openMenu(page);
  await page.getByLabel("Environment").selectOption("staging");
  await expect(page).toHaveURL(/\/keys\?.*env=staging/);
  await expect(page.getByLabel("Environment")).toHaveValue("staging");
});

test("a section link in the phone menu opens its page", async ({ page }) => {
  await gotoHydrated(page, "/?project=shop&env=staging");
  await openMenu(page);
  await section(page, "Segments").click();
  await expect(page).toHaveURL(/\/segments/);
  // The URL changes before the Segments page has loaded; wait for its page before reading the nav.
  await expect(page.getByRole("button", { name: "New segment" })).toBeEnabled();
  // Choosing a link closes the Menu, so open it again to see which section is current.
  await openMenu(page);
  await expect(section(page, "Segments")).toHaveAttribute("aria-current", "page");
});
