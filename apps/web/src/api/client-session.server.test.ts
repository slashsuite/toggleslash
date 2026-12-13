import { describe, expect, test } from "vitest";
import { createAdminApi } from "./client.server";

const session = { url: "http://api.test", token: "user-token", session: true };
const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  createAdminApi(session, async () => new Response(JSON.stringify(body), { status, headers }));

describe("a user's session connection", () => {
  test("a 403 with the server's message is not allowed, with that message", async () => {
    const api = answer(403, { error: { code: "forbidden", message: "You are a viewer in shop." } });
    await expect(api.projects()).rejects.toMatchObject({
      kind: "forbidden",
      message: "You are a viewer in shop.",
    });
  });

  test("a 429 says to try again after the server's wait", async () => {
    await expect(answer(429, {}, { "retry-after": "30" }).projects()).rejects.toMatchObject({
      message: "Too many failed sign-ins. Try again in 30 seconds.",
    });
    await expect(answer(429, {}).projects()).rejects.toMatchObject({
      message: "Too many failed sign-ins. Try again later.",
    });
  });
});
