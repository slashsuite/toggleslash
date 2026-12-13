import { describe, expect, test, vi } from "vitest";
import {
  configProblems,
  gate,
  readSession,
  signSession,
  type RequestContext,
} from "./auth.server.ts";
import { FLOW_COOKIE, openSession, sealSession } from "./oidc.server.ts";
import {
  API,
  CODE,
  cookieLine,
  cookieValue,
  EMAIL,
  errorOf,
  fakeWorld,
  idToken,
  ISSUER,
  json,
  locationOf,
  NOW,
  ORIGIN,
  page,
  RETURN_TO,
  roundTrip,
  SECRET,
  secretsOf,
  TOKEN,
} from "#/test/oidc-world";

const sealed = () => sealSession(SECRET, { token: TOKEN, email: EMAIL, expiresAt: NOW + 1000 });
const withCookie = (value: string) =>
  new Request(`${ORIGIN}/keys`, { headers: { cookie: `toggleslash_session=${value}` } });
const flipAt = (value: string, i: number) =>
  `${value.slice(0, i)}${value[i] === "A" ? "B" : "A"}${value.slice(i + 1)}`;

interface Answer {
  body: unknown;
  headers?: Record<string, string>;
}

describe("the callback", () => {
  test("signs in: the flow cookie cleared, back to returnTo, and a session cookie that does not hold the token", async () => {
    const world = fakeWorld();
    const response = await roundTrip(world);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(RETURN_TO);
    const session = String(cookieValue(response, "toggleslash_session"));
    expect(session.length).toBeGreaterThan(40);
    expect(session).not.toContain(TOKEN);
    expect(cookieLine(response, "toggleslash_session")).toContain("HttpOnly");
    expect(cookieLine(response, "toggleslash_session")).toContain("Max-Age=3600");
    expect(cookieLine(response, FLOW_COOKIE)).toMatch(/^toggleslash_oidc_flow=;.*Max-Age=0/);
    expect(await openSession(SECRET, session, NOW)).toEqual({
      token: TOKEN,
      email: EMAIL,
      expiresAt: NOW + 3_600_000,
    });
  });

  test("asks for the session with the ID token and no bearer", async () => {
    const world = fakeWorld();
    await roundTrip(world);
    const call = world.callTo(`${API}/api/v1/sessions`);
    expect(call?.headers.get("authorization")).toBeNull();
    expect(call?.body).toBe(JSON.stringify({ idToken: idToken(world.nonce) }));
    expect(new URLSearchParams(world.callTo(`${ISSUER}/token`)?.body).get("code")).toBe(CODE);
  });

  test("sends the Access headers to the sessions route when they are set", async () => {
    const world = fakeWorld();
    world.settings.access = { clientId: "cid", clientSecret: "csecret" };
    await roundTrip(world);
    const call = world.callTo(`${API}/api/v1/sessions`);
    expect(call?.headers.get("cf-access-client-id")).toBe("cid");
    expect(call?.headers.get("cf-access-client-secret")).toBe("csecret");
  });

  test.each([
    [403, { body: { error: { code: "no_access", message: "m" } } }, "no_access", null],
    [403, { body: { error: { code: "other", message: "m" } } }, "failed", null],
    [404, { body: { error: { code: "oidc_off", message: "m" } } }, "oidc_off", null],
    [
      503,
      { body: { error: { code: "admin_token_unset", message: "m" } } },
      "admin_token_unset",
      null,
    ],
    [
      503,
      { body: { error: { code: "oidc_unavailable", message: "m" } } },
      "issuer_unavailable",
      null,
    ],
    [
      429,
      { body: { error: { code: "rate_limited", message: "m" } }, headers: { "retry-after": "42" } },
      "rate_limited",
      "42",
    ],
    [429, { body: { error: { code: "rate_limited", message: "m" } } }, "rate_limited", null],
    [401, { body: { error: { code: "invalid_token", message: "m" } } }, "failed", null],
    [500, { body: "boom" }, "failed", null],
  ])("the server answers %i %j: error %s", async (status, answer: Answer, error, retry) => {
    const world = fakeWorld({ sessions: () => json(answer.body, status, answer.headers) });
    const response = await roundTrip(world);
    expect(errorOf(response)).toEqual({ path: "/sign-in", error, retry, returnTo: RETURN_TO });
    expect(cookieValue(response, "toggleslash_session")).toBeUndefined();
    expect(cookieValue(response, FLOW_COOKIE)).toBe("");
    expect(String(response.headers.get("location"))).not.toContain(CODE);
  });

  test.each([
    ["a state that does not match", { state: "forged" }],
    ["no flow cookie", { flow: null }],
    ["a tampered flow cookie", { flow: "A".repeat(80) }],
    ["an expired flow", { at: NOW + 10 * 60 * 1000 }],
    ["the issuer reports an error", { extra: "&error=access_denied" }],
  ])("%s fails before the token endpoint", async (_name, edit) => {
    const world = fakeWorld();
    const response = await roundTrip(world, edit);
    expect(errorOf(response).error).toBe("failed");
    expect(cookieValue(response, FLOW_COOKIE)).toBe("");
    expect(world.callTo(`${ISSUER}/token`)).toBeUndefined();
  });

  test.each([
    ["the token endpoint refuses", () => json({ error: "invalid_grant" }, 400)],
    ["no ID token", () => json({ access_token: "at" })],
    ["another nonce", () => json({ id_token: idToken("not-the-nonce") })],
    ["a token that is not a JWT", () => json({ id_token: "opaque" })],
  ])("%s: failed, and no session is asked for", async (_name, token) => {
    const world = fakeWorld({ token });
    expect(errorOf(await roundTrip(world)).error).toBe("failed");
    expect(world.callTo(`${API}/api/v1/sessions`)).toBeUndefined();
  });

  test.each(["https://evil.test/", "//evil.test/x", "/\\evil.test"])(
    "a return path %s that leaves the origin comes back to the dashboard",
    async (returnTo) => {
      const response = await roundTrip(fakeWorld(), {}, returnTo);
      expect(response.headers.get("location")).toBe("/");
    },
  );
});

describe("the OIDC session cookie", () => {
  test("a live one is the user's session", async () => {
    expect(await readSession(withCookie(await sealed()), secretsOf(fakeWorld()), NOW)).toEqual({
      mode: "oidc",
      token: TOKEN,
      email: EMAIL,
    });
  });

  test("an expired one is signed out", async () => {
    expect(
      await readSession(withCookie(await sealed()), secretsOf(fakeWorld()), NOW + 1000),
    ).toBeNull();
  });

  test("a tampered one is signed out", async () => {
    const value = await sealed();
    // Not the last character: its low bits can be base64url padding that decodes to the same bytes.
    const verdicts = await Promise.all(
      [0, 5, 20, value.length - 2].map((i) =>
        readSession(withCookie(flipAt(value, i)), secretsOf(fakeWorld()), NOW),
      ),
    );
    expect(verdicts).toEqual([null, null, null, null]);
  });

  test("one sealed with another secret is signed out", async () => {
    const other = await sealSession("o".repeat(32), {
      token: TOKEN,
      email: EMAIL,
      expiresAt: NOW + 1000,
    });
    expect(await readSession(withCookie(other), secretsOf(fakeWorld()), NOW)).toBeNull();
  });

  test("a password-mode cookie is signed out", async () => {
    expect(
      await readSession(withCookie(await signSession(SECRET, NOW)), secretsOf(fakeWorld()), NOW),
    ).toBeNull();
  });

  test("a signed-out page request goes to sign-in", async () => {
    const response = await gate(new Request(`${ORIGIN}/keys`), secretsOf(fakeWorld()), NOW, page);
    expect(locationOf(response).pathname).toBe("/sign-in");
    expect(locationOf(response).searchParams.get("returnTo")).toBe("/keys");
  });
});

describe("OIDC mode", () => {
  test("POST /sign-in is 404 and sets no cookie", async () => {
    const body = new URLSearchParams({ password: "anything at all here" });
    const request = new Request(`${ORIGIN}/sign-in`, {
      method: "POST",
      body,
      headers: { origin: ORIGIN },
    });
    const response = await gate(request, secretsOf(fakeWorld()), NOW, page);
    expect(response.status).toBe(404);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  test("the sign-in page is told the issuer's host", async () => {
    const next = vi.fn<(context: RequestContext) => Response>(page);
    await gate(new Request(`${ORIGIN}/sign-in`), secretsOf(fakeWorld()), NOW, next);
    expect(next.mock.calls[0]?.[0]).toEqual({
      configProblems: [],
      insecureOrigin: false,
      signInWith: "id.test",
    });
  });

  test("config problems name the variable and never its value", () => {
    const settings = {
      ...fakeWorld().settings,
      issuer: "http://id.example.test",
      apiUrl: undefined,
      access: "half" as const,
    };
    const problems = configProblems({
      password: undefined,
      sessionSecret: "short-secret",
      oidc: settings,
    });
    expect(problems).toEqual([
      { variable: "TOGGLESLASH_SESSION_SECRET", requirement: "must be at least 32 characters" },
      { variable: "TOGGLESLASH_OIDC_ISSUER", requirement: "must be an https URL" },
      { variable: "TOGGLESLASH_API_URL", requirement: "is not set" },
      {
        variable: "TOGGLESLASH_ACCESS_CLIENT_ID",
        requirement: "must be set together with TOGGLESLASH_ACCESS_CLIENT_SECRET, or neither",
      },
    ]);
    expect(JSON.stringify(problems)).not.toContain("short-secret");
  });

  test("an http issuer on loopback is allowed, and an unset secret is named", () => {
    const settings = { ...fakeWorld().settings, issuer: "http://127.0.0.1:9" };
    expect(
      configProblems({ password: undefined, sessionSecret: undefined, oidc: settings }),
    ).toEqual([{ variable: "TOGGLESLASH_SESSION_SECRET", requirement: "is not set" }]);
  });
});
