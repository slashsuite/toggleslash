import type { Page } from "@playwright/test";
import { PAST_RULESET_HASH } from "./constants.ts";
import { expect, test } from "./fixtures.ts";
import { gotoHydrated } from "./goto.ts";

// The past-ruleset page on a phone (the `phone` project): a 64-character hash must not run off the screen.
const PAGE = `/rulesets/${PAST_RULESET_HASH}?project=shop&env=production`;

/** The page is no wider than the screen: nothing runs off the right edge. */
async function fitsTheScreen(page: Page) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
}

test("the hash wraps, whole, inside the screen", async ({ page }) => {
  await gotoHydrated(page, PAGE);
  await expect(page.getByText(PAST_RULESET_HASH)).toBeVisible();
  await fitsTheScreen(page);
});

test("a hash never served wraps, whole, inside the screen", async ({ page }) => {
  const unknown = "0".repeat(64);
  await gotoHydrated(page, `/rulesets/${unknown}?project=shop&env=production`);
  await expect(page.getByText("No ruleset found for that hash")).toBeVisible();
  await expect(page.getByText(unknown)).toBeVisible();
  await fitsTheScreen(page);
});
