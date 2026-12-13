import { describe, expect, it } from "vitest";
import { apiError, fakeServer, json } from "./fake-server.ts";
import { CONNECTED, cli } from "./harness.ts";

describe("users", () => {
  it("add sends no displayName without --name", async () => {
    const server = fakeServer({ "POST /api/v1/users": json(201, { email: "ada@example.test" }) });
    const result = await cli(["users", "add", "ada@example.test"], {
      fetch: server.fetch,
      env: CONNECTED,
    });
    expect(result.code).toBe(0);
    expect(server.seen[0]?.body).toEqual({ email: "ada@example.test" });
  });

  it("grant refuses a role the server does not know, before any request", async () => {
    const server = fakeServer({});
    const result = await cli(
      ["users", "grant", "ada@example.test", "--project", "shop", "--role", "owner"],
      { fetch: server.fetch, env: CONNECTED },
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('--role must be "viewer", "editor" or "admin".');
    expect(server.seen).toHaveLength(0);
  });

  it("keeps an email with + as one path segment", async () => {
    const server = fakeServer({
      "DELETE /api/v1/users/ada%2Btest%40example.test/grants/shop": new Response(null, {
        status: 204,
      }),
    });
    const result = await cli(["users", "ungrant", "ada+test@example.test", "--project", "shop"], {
      fetch: server.fetch,
      env: CONNECTED,
    });
    expect(result.code).toBe(0);
    expect(server.seen[0]?.path).toBe("/api/v1/users/ada%2Btest%40example.test/grants/shop");
  });

  it("shows the server's 404 for an unknown user", async () => {
    const server = fakeServer({
      "DELETE /api/v1/users/bob%40example.test": apiError(404, "not_found", "No such user."),
    });
    const result = await cli(["users", "remove", "bob@example.test"], {
      fetch: server.fetch,
      env: CONNECTED,
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("toggleslash: the server answered 404 not_found: No such user.\n");
  });

  it("shows the server's 409 for an email already added", async () => {
    const message = 'A user with email "ada@example.test" already exists.';
    const server = fakeServer({ "POST /api/v1/users": apiError(409, "conflict", message) });
    const result = await cli(["users", "add", "ada@example.test"], {
      fetch: server.fetch,
      env: CONNECTED,
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(`toggleslash: the server answered 409 conflict: ${message}\n`);
  });
});
