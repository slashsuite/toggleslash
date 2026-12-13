import { screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { loadAudit } from "#/api/operator";
import { signOut } from "#/api/session";
import { scope } from "#/test/fixtures";
import { render } from "#/test/render";
import { Route } from "../audit";

vi.mock("#/api/operator", () => ({ loadAudit: vi.fn<typeof loadAudit>() }));
vi.mock("#/api/session", () => ({ signOut: vi.fn<typeof signOut>() }));

beforeEach(() => {
  vi.resetAllMocks();
});

test("says when nothing matches the filters", async () => {
  vi.mocked(loadAudit).mockResolvedValue({
    ...scope(null),
    filters: { flag: "no-such-flag", environment: "", since: "" },
    cursor: null,
    page: { events: [], nextCursor: null },
  });
  await render({ route: Route, path: "/audit" }, { url: "/audit?project=shop&flag=no-such-flag" });
  expect(screen.getByText("No event matches these filters.")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Audit trail" })).toBeNull();
  expect(vi.mocked(loadAudit).mock.lastCall?.[0]?.data).toMatchObject({
    project: "shop",
    flag: "no-such-flag",
  });
});

test("shows a signed-in user's actor as the server records it", async () => {
  vi.mocked(loadAudit).mockResolvedValue({
    ...scope(null),
    filters: { flag: "", environment: "", since: "" },
    cursor: null,
    page: {
      events: [
        {
          id: 9,
          at: "2026-11-04T10:00:00Z",
          actor: "user:ada@example.test",
          entityType: "flag",
          entityId: "checkout-v2",
          action: "flag.created",
          environment: null,
          flag: "checkout-v2",
        },
      ],
      nextCursor: null,
    },
  });
  await render({ route: Route, path: "/audit" }, { url: "/audit?project=shop" });
  const trail = screen.getByRole("list", { name: "Audit trail" });
  expect(trail.textContent).toContain("user:ada@example.test");
});
