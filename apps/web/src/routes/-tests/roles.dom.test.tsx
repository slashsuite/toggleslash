import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  archiveFlag,
  createFlag,
  deleteFlag,
  loadDashboard,
  loadFlagDetail,
  restoreFlag,
  saveConfig,
  saveFlagMeta,
  toggleFlag,
} from "#/api/dashboard";
import {
  createEnvironment,
  createSigningKey,
  deleteEnvironment,
  renameEnvironment,
  setSecureMode,
} from "#/api/environments";
import { degradedAccess, type Role } from "#/api/grants";
import {
  createKey,
  createSegment,
  deleteSegment,
  loadAudit,
  loadEnvironments,
  loadKeys,
  loadRuleset,
  loadSegments,
  revokeKey,
  saveSegment,
} from "#/api/operator";
import { signOut } from "#/api/session";
import { apiKey, betaTesters, checkoutDetail, dashboard, row, scope, staff } from "#/test/fixtures";
import { render } from "#/test/render";
import { Route as Audit } from "../audit";
import { Route as Environments } from "../environments";
import { Route as FlagDetail } from "../flags.$flag";
import { Route as Flags } from "../index";
import { Route as Keys } from "../keys";
import { Route as Ruleset } from "../rulesets.$hash";
import { Route as Segments } from "../segments";

vi.mock("#/api/dashboard", () => ({
  loadDashboard: vi.fn<typeof loadDashboard>(),
  loadFlagDetail: vi.fn<typeof loadFlagDetail>(),
  toggleFlag: vi.fn<typeof toggleFlag>(),
  createFlag: vi.fn<typeof createFlag>(),
  archiveFlag: vi.fn<typeof archiveFlag>(),
  restoreFlag: vi.fn<typeof restoreFlag>(),
  deleteFlag: vi.fn<typeof deleteFlag>(),
  saveConfig: vi.fn<typeof saveConfig>(),
  saveFlagMeta: vi.fn<typeof saveFlagMeta>(),
}));
vi.mock("#/api/environments", () => ({
  createEnvironment: vi.fn<typeof createEnvironment>(),
  renameEnvironment: vi.fn<typeof renameEnvironment>(),
  deleteEnvironment: vi.fn<typeof deleteEnvironment>(),
  setSecureMode: vi.fn<typeof setSecureMode>(),
  createSigningKey: vi.fn<typeof createSigningKey>(),
}));
vi.mock("#/api/operator", () => ({
  loadAudit: vi.fn<typeof loadAudit>(),
  loadEnvironments: vi.fn<typeof loadEnvironments>(),
  loadKeys: vi.fn<typeof loadKeys>(),
  loadRuleset: vi.fn<typeof loadRuleset>(),
  loadSegments: vi.fn<typeof loadSegments>(),
  createKey: vi.fn<typeof createKey>(),
  revokeKey: vi.fn<typeof revokeKey>(),
  createSegment: vi.fn<typeof createSegment>(),
  saveSegment: vi.fn<typeof saveSegment>(),
  deleteSegment: vi.fn<typeof deleteSegment>(),
}));
vi.mock("#/api/session", () => ({ signOut: vi.fn<typeof signOut>() }));

const ROLES: Role[] = ["viewer", "editor", "admin"];
/** The projects the keys loader was told the person administers: null for every project. */
function adminOnOf(input: unknown): string[] | null {
  const data: unknown =
    typeof input === "object" && input !== null ? Reflect.get(input, "data") : null;
  const adminOn: unknown =
    typeof data === "object" && data !== null ? Reflect.get(data, "adminOn") : null;
  return Array.isArray(adminOn) ? adminOn.filter((p) => typeof p === "string") : null;
}
/** Whether the keys loader may list the shop's keys: with no list, it may for every project. */
function adminOnShop(input: unknown): boolean {
  return (adminOnOf(input) ?? ["shop"]).includes("shop");
}

/** What the keys loader answers: the shop's keys only when it was told the person administers the shop. */
function keysFor(input: unknown) {
  return Promise.resolve({
    ...scope(),
    keys: adminOnShop(input) ? [apiKey(1, "Backend")] : null,
  });
}

const button = (name: string | RegExp) => screen.queryByRole("button", { name });
const textbox = (name: string) => screen.queryByRole("textbox", { name });

beforeEach(() => {
  vi.resetAllMocks();
});

test("a viewer reads a flag's details and targeting as text, with no field to change", async () => {
  vi.mocked(loadFlagDetail).mockResolvedValue(checkoutDetail());
  await render(
    { route: FlagDetail, path: "/flags/$flag" },
    { url: "/flags/checkout-v2?project=shop&env=production", role: "viewer" },
  );
  expect(screen.getByRole("heading", { name: "Details" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Targeting in Production" })).toBeTruthy();
  expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  // The project and environment switchers are the page's only selects.
  expect(within(screen.getByRole("main")).queryAllByRole("combobox")).toHaveLength(0);
});

describe.each(ROLES)("as a project %s", (role) => {
  const edits = role !== "viewer";
  const admin = role === "admin";

  test("the flag list offers a toggle, a new flag and an archive only to a role that may write", async () => {
    vi.mocked(loadDashboard).mockResolvedValue(dashboard());
    await render({ route: Flags, path: "/" }, { role });
    expect(screen.getByText("Checkout v2")).toBeTruthy();
    expect(button("Checkout v2 in Production") !== null).toBe(edits);
    expect(button("New flag") !== null).toBe(edits);
    expect(screen.queryAllByRole("button", { name: /^Archive / }).length > 0).toBe(edits);
  });

  test("the archived view offers restore and delete only to a role that may write", async () => {
    vi.mocked(loadDashboard).mockResolvedValue(
      dashboard(
        [row("old-banner", "Old banner", { lifecycle: "archived", on: null, version: null })],
        true,
      ),
    );
    await render({ route: Flags, path: "/" }, { url: "/?archived=true", role });
    expect(screen.getByText("Old banner")).toBeTruthy();
    expect(button("Restore Old banner") !== null).toBe(edits);
    expect(button("Delete Old banner") !== null).toBe(edits);
  });

  test("the flag detail shows forms to a role that may write, and text to a viewer", async () => {
    vi.mocked(loadFlagDetail).mockResolvedValue(checkoutDetail());
    await render(
      { route: FlagDetail, path: "/flags/$flag" },
      { url: "/flags/checkout-v2?project=shop&env=production", role },
    );
    expect(textbox("Name") !== null).toBe(edits);
    expect(button("Save targeting") !== null).toBe(edits);
  });

  test("segments can be made, changed and deleted only by a role that may write", async () => {
    vi.mocked(loadSegments).mockResolvedValue({ ...scope(), segments: [betaTesters, staff] });
    await render(
      { route: Segments, path: "/segments" },
      { url: "/segments?project=shop&env=production", role },
    );
    expect(screen.getByText("beta-testers")).toBeTruthy();
    expect(button("New segment") !== null).toBe(edits);
    expect(button("Edit beta-testers") !== null).toBe(edits);
    expect(button("Delete beta-testers") !== null).toBe(edits);
    expect(
      screen.queryByText(
        "Only an editor or a project admin can create, change or delete a segment.",
      ) !== null,
    ).toBe(!edits);
  });

  test("environments can be managed only by a project admin", async () => {
    vi.mocked(loadEnvironments).mockResolvedValue(scope());
    await render(
      { route: Environments, path: "/environments" },
      { url: "/environments?project=shop", role },
    );
    expect(screen.getByRole("row", { name: /^Staging staging/ })).toBeTruthy();
    expect(button("New environment") !== null).toBe(admin);
    expect(button("Rename staging") !== null).toBe(admin);
    expect(button("Delete staging") !== null).toBe(admin);
    expect(button("Signing key for staging") !== null).toBe(admin);
    expect(screen.queryByRole("switch", { name: "Secure mode for staging" }) !== null).toBe(admin);
    expect(
      screen.queryByText(/^Only a project admin can create, rename or delete an environment/) !==
        null,
    ).toBe(!admin);
  });

  test("the keys page lists and manages keys only for a project admin, and asks for none otherwise", async () => {
    vi.mocked(loadKeys).mockImplementation(keysFor);
    await render(
      { route: Keys, path: "/keys" },
      { url: "/keys?project=shop&env=production", role },
    );
    expect(loadKeys).toHaveBeenCalledOnce();
    expect(adminOnShop(vi.mocked(loadKeys).mock.lastCall?.[0])).toBe(admin);
    expect(screen.queryByRole("row", { name: /^Backend/ }) !== null).toBe(admin);
    expect(button("New key") !== null).toBe(admin);
    expect(button("Revoke Backend") !== null).toBe(admin);
    expect(screen.queryByText("Only a project admin can see and manage SDK keys.") !== null).toBe(
      !admin,
    );
    const [sections] = screen.getAllByRole("navigation", { name: "Sections" });
    expect(within(sections!).queryByRole("link", { name: "SDK keys" }) !== null).toBe(admin);
  });
});

test("a viewer reads the audit trail, with only its filter buttons", async () => {
  vi.mocked(loadAudit).mockResolvedValue({
    ...scope(null),
    filters: { flag: "no-such-flag", environment: "", since: "" },
    cursor: null,
    page: { events: [], nextCursor: null },
  });
  await render(
    { route: Audit, path: "/audit" },
    { url: "/audit?project=shop&flag=no-such-flag", role: "viewer" },
  );
  expect(screen.getByText("No event matches these filters.")).toBeTruthy();
  expect(loadAudit).toHaveBeenCalledOnce();
  const buttons = within(screen.getByRole("main")).queryAllByRole("button");
  expect(buttons.map((b) => b.textContent)).toEqual(["Apply filters", "Clear"]);
});

test("a viewer reads a past ruleset, with no button at all", async () => {
  const hash = "0".repeat(64);
  vi.mocked(loadRuleset).mockResolvedValue({
    ok: true,
    project: "shop",
    env: "production",
    hash,
    flag: null,
    found: { ok: false, message: "The environment never served that hash." },
  });
  await render(
    { route: Ruleset, path: "/rulesets/$hash" },
    { url: `/rulesets/${hash}?project=shop&env=production`, role: "viewer" },
  );
  expect(screen.getByText("No ruleset found for that hash")).toBeTruthy();
  expect(loadRuleset).toHaveBeenCalledOnce();
  expect(within(screen.getByRole("main")).queryAllByRole("button")).toHaveLength(0);
});

test("when the access could not be read, the shell says so and the page has no write control", async () => {
  vi.mocked(loadDashboard).mockResolvedValue(dashboard());
  await render({ route: Flags, path: "/" }, { role: degradedAccess("ada@example.test") });
  const notes = screen.getAllByRole("status").map((status) => status.textContent);
  expect(notes).toContain("Could not read your access. The dashboard is read-only for now.");
  expect(screen.getByText("Checkout v2")).toBeTruthy();
  expect(button("Checkout v2 in Production")).toBeNull();
  expect(button("New flag")).toBeNull();
  expect(screen.queryAllByRole("button", { name: /^Archive / })).toHaveLength(0);
  const [sections] = screen.getAllByRole("navigation", { name: "Sections" });
  expect(within(sections!).queryByRole("link", { name: "SDK keys" })).toBeNull();
});

test("an admin signed in through OIDC sees the keys and the keys tab", async () => {
  vi.mocked(loadKeys).mockImplementation(keysFor);
  await render(
    { route: Keys, path: "/keys" },
    {
      url: "/keys?project=shop&env=production",
      role: { email: "ada@example.test", grants: { shop: "admin" }, degraded: false },
    },
  );
  expect(screen.getByRole("row", { name: /^Backend/ })).toBeTruthy();
  const [sections] = screen.getAllByRole("navigation", { name: "Sections" });
  expect(within(sections!).getByRole("link", { name: "SDK keys" })).toBeTruthy();
});
