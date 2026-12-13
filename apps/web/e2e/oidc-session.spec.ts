import { expect, test, type Page } from "@playwright/test";
import { OIDC_API_PORT, OIDC_PORT } from "./constants.ts";
import { E2E_USER_EMAIL } from "./fake-oidc.ts";

const ORIGIN = `http://localhost:${OIDC_PORT}`;
const API = `http://127.0.0.1:${OIDC_API_PORT}`;
const COOKIE = "toggleslash_session";

// One OIDC stack, so its tests take turns, each from a fresh API and no cookie.
test.describe.configure({ mode: "serial" });
test.use({ baseURL: ORIGIN, storageState: { cookies: [], origins: [] } });

test.beforeEach(async () => {
  expect((await fetch(`${API}/__reset`, { method: "POST" })).ok).toBe(true);
});

/** How many admin calls the fake API refused to the ended session: the Worker must stop at the first. */
async function refused(): Promise<unknown> {
  const answer: unknown = await (await fetch(`${API}/__refused`)).json();
  return answer;
}

async function signIn(page: import("@playwright/test").Page) {
  await page.goto("/audit");
  await expect(page).toHaveURL(/\/sign-in\?returnTo=%2Faudit$/);
  await page.getByRole("link", { name: `Sign in with 127.0.0.1:${OIDC_API_PORT}` }).click();
  await expect(page).toHaveURL(`${ORIGIN}/audit`);
  await expect(page.getByText(E2E_USER_EMAIL)).toBeVisible();
}

test("signs in through the issuer and back to the page asked for", async ({ page, context }) => {
  await signIn(page);
  const cookies = await context.cookies(ORIGIN);
  const session = cookies.find((cookie) => cookie.name === COOKIE);
  expect(session?.httpOnly).toBe(true);
  expect(session?.value).not.toContain("e2e-user-session-token");
});

test("a page load after the server ended the session goes to sign-in and clears the cookie", async ({
  page,
  context,
}) => {
  await signIn(page);
  expect((await fetch(`${API}/__end-sessions`, { method: "POST" })).ok).toBe(true);
  await page.goto("/keys");
  await expect(page).toHaveURL(/\/sign-in\?returnTo=%2Fkeys$/);
  const cookies = await context.cookies(ORIGIN);
  expect(cookies.map((cookie) => cookie.name)).not.toContain(COOKIE);
  expect(await refused()).toEqual({ refused: 1 });
});

test("a server function call after the server ended the session clears the cookie and goes to sign-in", async ({
  page,
  context,
}) => {
  await signIn(page);
  expect((await fetch(`${API}/__end-sessions`, { method: "POST" })).ok).toBe(true);
  // A client-side navigation: its loader calls a server function, not a page load.
  await page.getByRole("link", { name: "Keys" }).first().click();
  await expect(page).toHaveURL(/\/sign-in\?returnTo=/);
  const cookies = await context.cookies(ORIGIN);
  expect(cookies.map((cookie) => cookie.name)).not.toContain(COOKIE);
  expect(await refused()).toEqual({ refused: 1 });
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
}) => {
  await signInAs(page, "viewer", "/flags/checkout-v2?project=shop&env=production");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Details" })).toBeVisible();
  await expect(main.getByRole("heading", { name: /^Targeting in / })).toBeVisible();
  await expect(main.getByRole("textbox")).toHaveCount(0);
  await expect(main.getByRole("checkbox")).toHaveCount(0);
  await expect(main.getByRole("button", { name: /^Save/ })).toHaveCount(0);
});

test("an editor's keys page says who can see keys, and the nav has no keys entry", async ({
  page,
}) => {
  await signInAs(page, "editor", "/keys?project=shop&env=production");
  await expect(page.getByText("Only a project admin can see and manage SDK keys.")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New key" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "SDK keys" })).toHaveCount(0);
});
