import { expect, type Page } from "@playwright/test";

/** A section link in the dashboard nav. The nav is also in a phone menu, hidden on desktop, so match by role. */
export const section = (page: Page, label: string) =>
  page
    .getByRole("navigation", { name: "Sections" })
    .getByRole("link", { name: label, exact: true });

/**
 * Shows the header's pickers, Sign out and Sections. On desktop they are in the header row, and this
 * waits for them. Below `md` they sit in the Menu, which this opens when it is shut. The device decides,
 * not what is on screen: before the stylesheet loads, a desktop page shows the Menu and hides Sign out
 * just as a phone does. The Menu trigger from @hackcove/ui-react has no button role yet (reported
 * there), so it is matched by its exact text. It is a toggle, and choosing a link shuts it.
 */
export async function openMenu(page: Page, isMobile: boolean): Promise<void> {
  const signOut = page.getByRole("button", { name: "Sign out" });
  if (isMobile && !(await signOut.isVisible())) {
    await page.getByText("Menu", { exact: true }).click();
  }
  await expect(signOut).toBeVisible();
}
