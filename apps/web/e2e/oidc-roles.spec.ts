import { expect, test, type Page } from "@playwright/test";
import { OIDC_API_PORT, OIDC_PORT } from "./constants.ts";
import { E2E_USER_EMAIL } from "./fake-oidc.ts";

const ORIGIN = `http://localhost:${OIDC_PORT}`;
const API = `http://127.0.0.1:${OIDC_API_PORT}`;

// One OIDC stack, shared with oidc-session.spec.ts: its tests take turns, each from a fresh API and no cookie.
test.describe.configure({ mode: "serial" });
test.use({ baseURL: ORIGIN, storageState: { cookies: [], origins: [] } });

test.beforeEach(async () => {
  expect((await fetch(`${API}/__reset`, { method: "POST" })).ok).toBe(true);
});

/** Signs in as the fake issuer's user, whose role on every project is `role`, and lands on `path`. */
async function signInAs(page: Page, role: "viewer" | "editor", path: string) {
  expect((await fetch(`${API}/__role?role=${role}`, { method: "POST" })).ok).toBe(true);
  await page.goto(path);
  await expect(page).toHaveURL(/\/sign-in\?returnTo=/);
  await page.getByRole("link", { name: `Sign in with 127.0.0.1:${OIDC_API_PORT}` }).click();
  await expect(page.getByText(E2E_USER_EMAIL)).toBeVisible();
}

test("a viewer reads a flag's details and targeting as text, with nothing to change", async ({
  page,
}, testInfo) => {
  await signInAs(page, "viewer", "/flags/checkout-v2?project=shop&env=production");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Details" })).toBeVisible();
  await expect(main.getByRole("heading", { name: /^Targeting in / })).toBeVisible();
  await expect(main.getByRole("textbox")).toHaveCount(0);
  await expect(main.getByRole("checkbox")).toHaveCount(0);
  await expect(main.getByRole("button", { name: /^Save/ })).toHaveCount(0);
  await testInfo.attach("viewer-flag-detail", {
    body: await page.screenshot({
      fullPage: true,
      path: testInfo.outputPath("viewer-flag-detail.png"),
    }),
    contentType: "image/png",
  });
});

test("an editor's keys page says who can see keys, and the nav has no keys entry", async ({
  page,
}, testInfo) => {
  await signInAs(page, "editor", "/keys?project=shop&env=production");
  await expect(page.getByText("Only a project admin can see and manage SDK keys.")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New key" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "SDK keys" })).toHaveCount(0);
  await testInfo.attach("editor-keys", {
    body: await page.screenshot({ fullPage: true, path: testInfo.outputPath("editor-keys.png") }),
    contentType: "image/png",
  });
});
