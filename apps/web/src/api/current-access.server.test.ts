// What the root route learns about the signed-in person (`accessOf`), and that the keys loader asks for no keys
// on a project where that person is not an admin (`keysOf`).
import { describe, expect, test, vi } from "vitest";
import { createAdminApi, SessionEnded, type Fetch } from "./client.server";
import { keysOf } from "./operator.server";
import { accessOf } from "./result.server";
import { scope } from "#/test/fixtures";

// env.server.ts reads the Worker's env; accessOf here is given its connection instead.
vi.mock("cloudflare:workers", () => ({ env: {} }));

const oidc = { mode: "oidc" as const, token: "user-token", email: "ada@example.test" };

/** Answers every call with `status` and `body`, and keeps the path of each call. */
function answering(status: number, body: unknown = {}) {
  const seen: string[] = [];
  const doFetch: Fetch = (input) => {
    seen.push(new URL(input).pathname);
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  const api = createAdminApi(
    { url: "http://api.test", token: "user-token", session: true },
    doFetch,
  );
  return { connect: () => ({ ok: true as const, api }), seen };
}

describe("accessOf", () => {
  test("the operator password is admin on every project, with no call", async () => {
    const { connect, seen } = answering(500);
    expect(await accessOf({ mode: "password" }, connect)).toEqual({
      email: null,
      grants: "all",
      degraded: false,
    });
    expect(seen).toEqual([]);
  });

  test("a user's grants come from the current session", async () => {
    const { connect, seen } = answering(200, {
      email: "ada@example.test",
      grants: [
        { project: "shop", role: "editor" },
        { project: "docs", role: "admin" },
      ],
    });
    expect(await accessOf(oidc, connect)).toEqual({
      email: "ada@example.test",
      grants: { shop: "editor", docs: "admin" },
      degraded: false,
    });
    expect(seen).toEqual(["/api/v1/sessions/current"]);
  });

  test("a 5xx is viewer on every project, marked so the shell says it", async () => {
    expect(await accessOf(oidc, answering(503).connect)).toEqual({
      email: "ada@example.test",
      grants: {},
      degraded: true,
    });
  });

  test("a 401 ends the session", async () => {
    await expect(accessOf(oidc, answering(401).connect)).rejects.toBeInstanceOf(SessionEnded);
  });
});

describe("keysOf", () => {
  const keys = { keys: () => Promise.reject(new Error("asked for keys")) };

  test.each([
    ["a viewer or an editor", []],
    ["an admin elsewhere", ["docs"]],
  ])("asks for no keys for %s on the project", async (_who, adminOn: string[]) => {
    expect((await keysOf(keys, scope(), adminOn)).keys).toBeNull();
  });

  test("asks for the keys on a project the person administers", async () => {
    const { connect, seen } = answering(200, []);
    const { api } = connect();
    expect((await keysOf(api, scope(), ["shop"])).keys).toEqual([]);
    expect((await keysOf(api, scope(), null)).keys).toEqual([]);
    expect(seen).toEqual([
      "/api/v1/projects/shop/environments/production/keys",
      "/api/v1/projects/shop/environments/production/keys",
    ]);
  });
});
