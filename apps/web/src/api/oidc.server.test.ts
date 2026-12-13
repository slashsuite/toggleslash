import { describe, expect, test, vi } from "vitest";
import { configProblems, gate, readSession, type AuthSecrets, type RequestContext } from "./auth.server.ts";
import {
  chooseAuthMethod,
  FLOW_COOKIE,
  openSession,
  sealSession,
  type Fetch,
  type OidcSettings,
} from "./oidc.server.ts";

const NOW = 1_800_000_000_000;
const SECRET = "s".repeat(32);
const ISSUER = "https://id.test";
const ORIGIN = "https://dash.test";
const API = "https://api.test";
const TOKEN = "ts_session_secret_token_value";
const CODE = "the-authorization-code";
const CLIENT_SECRET = "client-secret-value";

interface Fake {
  discovery?: Response | (() => Response) | undefined;
  authMethods?: string[];
  token?: (nonce: string) => Response;
  sessions?: () => Response;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function idToken(nonce: string): string {
  const part = (value: unknown) => btoa(JSON.stringify(value)).replaceAll("=", "");
  return `${part({ alg: "RS256" })}.${part({ nonce, email: "ada@example.test" })}.sig`;
}

/** A fake issuer and a fake admin API behind one fetch, recording every call. */
function fakeWorld(fake: Fake = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  let nonce = "";
  const fetch = vi.fn<Fetch>(async (url, init) => {
    calls.push({ url, init });
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      const d = fake.discovery;
      if (d !== undefined) return typeof d === "function" ? d() : d;
      return json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        ...(fake.authMethods === undefined ? {} : { token_endpoint_auth_methods_supported: fake.authMethods }),
      });
    }
    if (url === `${ISSUER}/token`) {
      return fake.token?.(nonce) ?? json({ id_token: idToken(nonce), access_token: "at" });
    }
    if (url === `${API}/api/v1/sessions`) {
      return (
        fake.sessions?.() ??
        json(
          { token: TOKEN, prefix: "ts_", expiresAt: new Date(NOW + 3_600_000).toISOString(), user: { email: "ada@example.test" } },
          201,
        )
      );
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  const settings: OidcSettings = {
    issuer: ISSUER,
    clientId: "dash client",
    clientSecret: CLIENT_SECRET,
    apiUrl: API,
    access: undefined,
    fetch,
  };
  return {
    calls,
    fetch,
    settings,
    challenge: null as string | null,
    setNonce: (value: string) => (nonce = value),
  };
}

const page = () => new Response("<html>sign-in</html>", { status: 200, headers: { "content-type": "text/html" } });

function secretsOf(settings: OidcSettings): AuthSecrets {
  return { password: undefined, sessionSecret: SECRET, oidc: settings };
}

function cookiesOf(response: Response): string[] {
  return response.headers.getSetCookie();
}

function cookieValue(response: Response, name: string): string | undefined {
  const line = cookiesOf(response).find((each) => each.startsWith(`${name}=`));
  return line?.slice(name.length + 1).split(";")[0];
}

async function start(world: ReturnType<typeof fakeWorld>, returnTo = "/flags/new-checkout?project=shop") {
  const next = vi.fn<(context: RequestContext, rendered?: Request) => Response>(page);
  const response = await gate(
    new Request(`${ORIGIN}/auth/start?returnTo=${encodeURIComponent(returnTo)}`),
    secretsOf(world.settings),
    NOW,
    next,
  );
  return { response, next };
}

/** Runs start, then the callback the issuer would send back, with what `edit` changes. */
async function roundTrip(
  world: ReturnType<typeof fakeWorld>,
  edit: { state?: string; flow?: string | null; at?: number; extra?: string } = {},
) {
  const { response } = await start(world);
  const target = new URL(response.headers.get("location") ?? "");
  world.setNonce(target.searchParams.get("nonce") ?? "");
  world.challenge = target.searchParams.get("code_challenge");
  const flow = edit.flow === null ? undefined : (edit.flow ?? cookieValue(response, FLOW_COOKIE));
  const state = edit.state ?? target.searchParams.get("state");
  const callback = new Request(
    `${ORIGIN}/auth/callback?code=${CODE}&state=${state}${edit.extra ?? ""}`,
    { headers: flow === undefined ? {} : { cookie: `${FLOW_COOKIE}=${flow}` } },
  );
  return gate(callback, secretsOf(world.settings), edit.at ?? NOW, page);
}

describe("starting sign-in", () => {
  test("redirects to the issuer with the code flow, PKCE S256 and a callback on this origin", async () => {
    const world = fakeWorld();
    const { response } = await start(world);
    expect(response.status).toBe(303);
    const target = new URL(response.headers.get("location") ?? "");
    expect(`${target.origin}${target.pathname}`).toBe(`${ISSUER}/authorize`);
    const p = target.searchParams;
    expect(p.get("response_type")).toBe("code");
    expect(p.get("scope")).toBe("openid email profile");
    expect(p.get("client_id")).toBe("dash client");
    expect(p.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
    expect(p.get("code_challenge_method")).toBe("S256");
    expect(p.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.get("state")?.length).toBeGreaterThanOrEqual(43);
    expect(p.get("nonce")?.length).toBeGreaterThanOrEqual(43);
    expect(p.get("state")).not.toBe(p.get("nonce"));
    const flow = cookiesOf(response).find((each) => each.startsWith(`${FLOW_COOKIE}=`)) ?? "";
    expect(flow).toContain("HttpOnly");
    expect(flow).toContain("SameSite=Lax");
    expect(flow).toContain("Secure");
    expect(flow).toContain("Path=/auth");
    expect(flow).toContain("Max-Age=600");
    expect(flow).not.toContain(p.get("state") ?? "-");
  });

  test("the challenge is the S256 of the verifier the callback sends", async () => {
    const world = fakeWorld();
    await roundTrip(world);
    const exchange = world.calls.filter((c) => c.url === `${ISSUER}/token`).at(-1);
    const verifier = new URLSearchParams(String(exchange?.init.body)).get("code_verifier") ?? "";
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    const expected = btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(world.challenge).toBe(expected);
  });

  test("discovery is fetched with no cache and a timeout", async () => {
    const world = fakeWorld();
    await start(world);
    const init = world.calls[0]?.init;
    expect(init?.cache).toBe("no-store");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  test.each([
    ["the issuer is down", () => new Response("down", { status: 500 })],
    ["discovery names another issuer", () => json({ issuer: "https://other.test", authorization_endpoint: `${ISSUER}/a`, token_endpoint: `${ISSUER}/t` })],
    ["an endpoint is plain http", () => json({ issuer: ISSUER, authorization_endpoint: "http://id.test/a", token_endpoint: `${ISSUER}/t` })],
    ["discovery is not JSON", () => new Response("<html>")],
    ["the network fails", () => { throw new TypeError("network"); }],
  ])("%s: the sign-in page with the issuer message and a 502", async (_name, discovery) => {
    const world = fakeWorld({ discovery });
    const { response, next } = await start(world);
    expect(response.status).toBe(502);
    expect(cookiesOf(response)).toEqual([]);
    const rendered = next.mock.calls[0]?.[1];
    const url = new URL(rendered?.url ?? "");
    expect(url.pathname).toBe("/sign-in");
    expect(url.searchParams.get("error")).toBe("issuer_unavailable");
    expect(url.searchParams.get("returnTo")).toBe("/flags/new-checkout?project=shop");
  });

  test("a trailing slash on the issuer still matches", async () => {
    const world = fakeWorld({ discovery: () => json({ issuer: `${ISSUER}/`, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token` }) });
    const { response } = await start(world);
    expect(response.status).toBe(303);
  });

  test("an insecure origin goes back to the sign-in page and never reaches the issuer", async () => {
    const world = fakeWorld();
    const response = await gate(new Request("http://dash.test/auth/start"), secretsOf(world.settings), NOW, page);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toMatch(/^\/sign-in/);
    expect(world.fetch).not.toHaveBeenCalled();
  });
});

describe("the token endpoint's client authentication", () => {
  test.each([
    [undefined, ["client_secret_basic"], "none"],
    ["", undefined, "none"],
    ["x", undefined, "client_secret_basic"],
    ["x", ["client_secret_basic", "client_secret_post"], "client_secret_basic"],
    ["x", ["client_secret_post"], "client_secret_post"],
    ["x", "not a list", "client_secret_basic"],
  ])("secret %j, listed %j: %s", (secret, listed, method) => {
    expect(chooseAuthMethod(secret, listed)).toBe(method);
  });

  test("basic sends the form-encoded id and secret in the header and no secret in the body", async () => {
    const world = fakeWorld();
    await roundTrip(world);
    const call = world.calls.find((c) => c.url === `${ISSUER}/token`);
    const headers = call?.init.headers as Record<string, string>;
    expect(headers["authorization"]).toBe(`Basic ${btoa(`dash+client:${CLIENT_SECRET}`)}`);
    const body = new URLSearchParams(String(call?.init.body));
    expect(body.get("client_secret")).toBeNull();
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe(CODE);
    expect(body.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
  });

  test("post sends the secret in the body when discovery lists post only", async () => {
    const world = fakeWorld({ authMethods: ["client_secret_post"] });
    await roundTrip(world);
    const call = world.calls.find((c) => c.url === `${ISSUER}/token`);
    expect((call?.init.headers as Record<string, string>)["authorization"]).toBeUndefined();
    expect(new URLSearchParams(String(call?.init.body)).get("client_secret")).toBe(CLIENT_SECRET);
  });
});

describe("the callback", () => {
  test("signs in: a session cookie that does not hold the token, the flow cookie cleared, back to returnTo", async () => {
    const world = fakeWorld();
    const response = await roundTrip(world);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/flags/new-checkout?project=shop");
    const session = cookieValue(response, "toggleslash_session") ?? "";
    expect(session).not.toBe("");
    expect(session).not.toContain(TOKEN);
    expect(atob(session.replaceAll("-", "+").replaceAll("_", "/") + "==".slice(0, (4 - (session.length % 4)) % 4))).not.toContain(TOKEN);
    const line = cookiesOf(response).find((each) => each.startsWith("toggleslash_session=")) ?? "";
    expect(line).toContain("HttpOnly");
    expect(line).toContain("Max-Age=3600");
    expect(cookiesOf(response)).toContainEqual(expect.stringMatching(new RegExp(`^${FLOW_COOKIE}=;.*Max-Age=0`)));
    const opened = await openSession(SECRET, session, NOW);
    expect(opened).toEqual({ token: TOKEN, email: "ada@example.test", expiresAt: NOW + 3_600_000 });
    const sessions = world.calls.find((c) => c.url === `${API}/api/v1/sessions`);
    const headers = sessions?.init.headers as Record<string, string>;
    expect(headers["authorization"]).toBeUndefined();
    expect(JSON.parse(String(sessions?.init.body))).toEqual({ idToken: expect.any(String) });
  });

  test("sends the Access headers to the sessions route when they are set", async () => {
    const world = fakeWorld();
    world.settings.access = { clientId: "cid", clientSecret: "csecret" };
    await roundTrip(world);
    const headers = world.calls.find((c) => c.url === `${API}/api/v1/sessions`)?.init.headers as Record<string, string>;
    expect(headers["cf-access-client-id"]).toBe("cid");
    expect(headers["cf-access-client-secret"]).toBe("csecret");
  });

  const errorOf = (response: Response) => {
    const location = new URL(response.headers.get("location") ?? "", ORIGIN);
    return { path: location.pathname, error: location.searchParams.get("error"), retry: location.searchParams.get("retry"), returnTo: location.searchParams.get("returnTo") };
  };

  test.each([
    [403, { error: { code: "no_access", message: "m" } }, {}, "no_access", null],
    [403, { error: { code: "other", message: "m" } }, {}, "failed", null],
    [404, { error: { code: "oidc_off", message: "m" } }, {}, "oidc_off", null],
    [503, { error: { code: "admin_token_unset", message: "m" } }, {}, "admin_token_unset", null],
    [503, { error: { code: "jwks_unreachable", message: "m" } }, {}, "issuer_unavailable", null],
    [429, { error: { code: "rate_limited", message: "m" } }, { "retry-after": "42" }, "rate_limited", "42"],
    [429, { error: { code: "rate_limited", message: "m" } }, {}, "rate_limited", null],
    [401, { error: { code: "invalid_token", message: "m" } }, {}, "failed", null],
    [500, "boom", {}, "failed", null],
  ])("the server answers %i: error %s", async (status, body, headers, error, retry) => {
    const world = fakeWorld({ sessions: () => json(body, status, headers) });
    const response = await roundTrip(world);
    expect(errorOf(response)).toEqual({ path: "/sign-in", error, retry, returnTo: "/flags/new-checkout?project=shop" });
    expect(cookieValue(response, "toggleslash_session")).toBeUndefined();
    expect(cookieValue(response, FLOW_COOKIE)).toBe("");
    expect(response.headers.get("location")).not.toContain(CODE);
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
    expect(world.calls.some((c) => c.url === `${ISSUER}/token`)).toBe(false);
  });

  test.each([
    ["the token endpoint refuses", () => json({ error: "invalid_grant" }, 400)],
    ["no ID token", () => json({ access_token: "at" })],
    ["another nonce", () => json({ id_token: idToken("not-the-nonce") })],
    ["a token that is not a JWT", () => json({ id_token: "opaque" })],
  ])("%s: failed, and no session is asked for", async (_name, token) => {
    const world = fakeWorld({ token });
    const response = await roundTrip(world);
    expect(errorOf(response).error).toBe("failed");
    expect(world.calls.some((c) => c.url === `${API}/api/v1/sessions`)).toBe(false);
  });

  test("a return path that leaves the origin comes back to the dashboard", async () => {
    for (const returnTo of ["https://evil.test/", "//evil.test/x", "/\\evil.test"]) {
      const world = fakeWorld();
      const { response } = await start(world, returnTo);
      const target = new URL(response.headers.get("location") ?? "");
      world.setNonce(target.searchParams.get("nonce") ?? "");
      const callback = new Request(`${ORIGIN}/auth/callback?code=${CODE}&state=${target.searchParams.get("state")}`, {
        headers: { cookie: `${FLOW_COOKIE}=${cookieValue(response, FLOW_COOKIE)}` },
      });
      const done = await gate(callback, secretsOf(world.settings), NOW, page);
      expect(done.headers.get("location")).toBe("/");
    }
  });
});

describe("the OIDC session cookie", () => {
  const sealed = () => sealSession(SECRET, { token: TOKEN, email: "ada@example.test", expiresAt: NOW + 1000 });
  const request = (value: string) => new Request(`${ORIGIN}/keys`, { headers: { cookie: `toggleslash_session=${value}` } });

  test("a live one is the user's session", async () => {
    const world = fakeWorld();
    expect(await readSession(request(await sealed()), secretsOf(world.settings), NOW)).toEqual({ mode: "oidc", token: TOKEN, email: "ada@example.test" });
  });

  test("an expired one is signed out", async () => {
    const world = fakeWorld();
    expect(await readSession(request(await sealed()), secretsOf(world.settings), NOW + 1000)).toBeNull();
  });

  test("a tampered one is signed out", async () => {
    const world = fakeWorld();
    const value = await sealed();
    const flipped = `${value.slice(0, 20)}${value[20] === "A" ? "B" : "A"}${value.slice(21)}`;
    expect(await readSession(request(flipped), secretsOf(world.settings), NOW)).toBeNull();
  });

  test("one sealed with another secret is signed out", async () => {
    const world = fakeWorld();
    const other = await sealSession("o".repeat(32), { token: TOKEN, email: "e", expiresAt: NOW + 1000 });
    expect(await readSession(request(other), secretsOf(world.settings), NOW)).toBeNull();
  });

  test("a password-mode cookie is signed out", async () => {
    const { signSession } = await import("./auth.server.ts");
    const world = fakeWorld();
    expect(await readSession(request(await signSession(SECRET, NOW)), secretsOf(world.settings), NOW)).toBeNull();
  });

  test("a signed-out page request goes to sign-in", async () => {
    const world = fakeWorld();
    const response = await gate(new Request(`${ORIGIN}/keys`), secretsOf(world.settings), NOW, page);
    expect(response.headers.get("location")).toBe("/sign-in?returnTo=%2Fkeys");
  });
});

describe("OIDC mode", () => {
  test("POST /sign-in is 404 and sets no cookie", async () => {
    const world = fakeWorld();
    const body = new URLSearchParams({ password: "anything at all here" });
    const response = await gate(
      new Request(`${ORIGIN}/sign-in`, { method: "POST", body, headers: { origin: ORIGIN } }),
      secretsOf(world.settings),
      NOW,
      page,
    );
    expect(response.status).toBe(404);
    expect(cookiesOf(response)).toEqual([]);
  });

  test("the sign-in page is told the issuer's host", async () => {
    const world = fakeWorld();
    const next = vi.fn<(context: RequestContext) => Response>(page);
    await gate(new Request(`${ORIGIN}/sign-in`), secretsOf(world.settings), NOW, next);
    expect(next.mock.calls[0]?.[0]).toEqual({ configProblems: [], insecureOrigin: false, signInWith: "id.test" });
  });

  test("config problems name the variable and never its value", () => {
    const settings = { ...fakeWorld().settings, issuer: "http://id.example.test", apiUrl: undefined };
    const problems = configProblems({ password: undefined, sessionSecret: "short-secret", oidc: settings });
    expect(problems).toEqual([
      { variable: "TOGGLESLASH_SESSION_SECRET", requirement: "must be at least 32 characters" },
      { variable: "TOGGLESLASH_OIDC_ISSUER", requirement: "must be an https URL" },
      { variable: "TOGGLESLASH_API_URL", requirement: "is not set" },
    ]);
    expect(JSON.stringify(problems)).not.toContain("short-secret");
    expect(configProblems({ password: undefined, sessionSecret: undefined, oidc: { ...settings, issuer: "http://127.0.0.1:9" , apiUrl: API} })).toEqual([
      { variable: "TOGGLESLASH_SESSION_SECRET", requirement: "is not set" },
    ]);
  });
});
