import { expect, type Page } from "@playwright/test";

/** A section link in the dashboard nav. The nav is also in a phone menu, hidden on desktop, so match by role. */
export const section = (page: Page, label: string) =>
  page
    .getByRole("navigation", { name: "Sections" })
    .getByRole("link", { name: label, exact: true });

/**
 * Shows the header's pickers, Sign out and Sections. On desktop they are in the header row; below `md`
 * they sit in the Menu, which this opens when it is shut. It reads the controls, not the device, and
 * Sign out is on every page of the shell. The Menu trigger from @hackcove/ui-react has no button role
 * yet (reported there), so it is matched by its exact text. It is a toggle, and choosing a link shuts it.
 */
export async function openMenu(page: Page): Promise<void> {
  const signOut = page.getByRole("button", { name: "Sign out" });
  if (await signOut.isVisible()) return;
  await page.getByText("Menu", { exact: true }).click();
  await expect(signOut).toBeVisible();
}
