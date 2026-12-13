import { describe, expect, test, vi } from "vitest";
import { chooseAuthMethod, FLOW_COOKIE } from "./oidc.server.ts";
import { gate } from "./auth.server.ts";
import {
  CLIENT_SECRET,
  cookieLine,
  fakeWorld,
  ISSUER,
  json,
  locationOf,
  type Next,
  NOW,
  ORIGIN,
  page,
  RETURN_TO,
  roundTrip,
  s256,
  secretsOf,
  start,
} from "#/test/oidc-world";

const PARAMS = [
  "client_id",
  "code_challenge",
  "code_challenge_method",
  "nonce",
  "redirect_uri",
  "response_type",
  "scope",
  "state",
].toSorted();

const slashedDiscovery = (): Response =>
  json({
    issuer: `${ISSUER}/`,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
  });

describe("starting sign-in", () => {
  test("redirects to the issuer with the code flow, PKCE S256 and a callback on this origin", async () => {
    const response = await start(fakeWorld());
    expect(response.status).toBe(303);
    const target = locationOf(response);
    expect(`${target.origin}${target.pathname}`).toBe(`${ISSUER}/authorize`);
    const params = target.searchParams;
    expect([...params.keys()].toSorted()).toEqual(PARAMS);
    expect(params.get("response_type")).toBe("code");
    expect(params.get("scope")).toBe("openid email profile");
    expect(params.get("client_id")).toBe("dash client");
    expect(params.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
    expect(params.get("code_challenge_method")).toBe("S256");
    for (const name of ["state", "nonce", "code_challenge"]) {
      expect(params.get(name)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
    expect(target.searchParams.get("state")).not.toBe(target.searchParams.get("nonce"));
  });

  test("keeps the flow in an encrypted cookie on /auth for ten minutes", async () => {
    const response = await start(fakeWorld());
    const flow = cookieLine(response, FLOW_COOKIE);
    for (const part of ["HttpOnly", "SameSite=Lax", "Secure", "Path=/auth", "Max-Age=600"]) {
      expect(flow).toContain(part);
    }
    expect(flow).not.toContain(String(locationOf(response).searchParams.get("state")));
  });

  test("the challenge is the S256 of the verifier the callback sends", async () => {
    const world = fakeWorld();
    await roundTrip(world);
    const verifier = String(
      new URLSearchParams(world.callTo(`${ISSUER}/token`)?.body).get("code_verifier"),
    );
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(world.challenge).toBe(await s256(verifier));
  });

  test("discovery is fetched with no cache and gives up after 5 seconds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const world = fakeWorld();
    await start(world);
    expect(world.calls[0]?.init.cache).toBe("no-store");
    expect(timeout).toHaveBeenCalledWith(5000);
    expect(world.calls[0]?.init.signal).toBe(timeout.mock.results[0]?.value);
    timeout.mockRestore();
  });

  test.each([
    ["the issuer is down", () => new Response("down", { status: 500 })],
    [
      "discovery names another issuer",
      () =>
        json({
          issuer: "https://other.test",
          authorization_endpoint: `${ISSUER}/a`,
          token_endpoint: `${ISSUER}/t`,
        }),
    ],
    [
      "an endpoint is plain http",
      () =>
        json({
          issuer: ISSUER,
          authorization_endpoint: "http://id.test/a",
          token_endpoint: `${ISSUER}/t`,
        }),
    ],
    ["discovery is not JSON", () => new Response("<html>")],
    [
      "discovery has no authorization endpoint",
      () => json({ issuer: ISSUER, token_endpoint: `${ISSUER}/t` }),
    ],
    [
      "discovery has no token endpoint",
      () => json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/a` }),
    ],
    [
      "discovery takes longer than its timeout",
      (): Response => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
    ],
    [
      "the network fails",
      (): Response => {
        throw new TypeError("network");
      },
    ],
  ])("%s: the sign-in page with the issuer message and a 502", async (_name, discovery) => {
    const world = fakeWorld({ discovery });
    const next = vi.fn<Next>(page);
    const response = await start(world, next);
    expect(response.status).toBe(502);
    expect(response.headers.getSetCookie()).toEqual([]);
    const rendered = new URL(String(next.mock.calls[0]?.[1]?.url));
    expect(rendered.pathname).toBe("/sign-in");
    expect(rendered.searchParams.get("error")).toBe("issuer_unavailable");
    expect(rendered.searchParams.get("returnTo")).toBe(RETURN_TO);
  });

  test("a trailing slash on the issuer still matches", async () => {
    expect((await start(fakeWorld({ discovery: slashedDiscovery }))).status).toBe(303);
  });

  test("an insecure origin goes back to the sign-in page and never reaches the issuer", async () => {
    const world = fakeWorld();
    const response = await gate(
      new Request("http://dash.test/auth/start"),
      secretsOf(world),
      NOW,
      page,
    );
    expect(response.status).toBe(303);
    expect(locationOf(response).pathname).toBe("/sign-in");
    expect(world.calls).toEqual([]);
  });

  test("a callback on an insecure origin clears the flow cookie", async () => {
    const world = fakeWorld();
    const response = await gate(
      new Request("http://dash.test/auth/callback?code=c&state=s"),
      secretsOf(world),
      NOW,
      page,
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("set-cookie")).toMatch(/Max-Age=0/i);
    expect(world.calls).toEqual([]);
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
    const call = world.callTo(`${ISSUER}/token`);
    expect(call?.headers.get("authorization")).toBe(
      `Basic ${btoa(`dash+client:${CLIENT_SECRET}`)}`,
    );
    const body = new URLSearchParams(call?.body);
    expect(body.get("client_secret")).toBeNull();
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
  });

  test("post sends the secret in the body when discovery lists post only", async () => {
    const world = fakeWorld({ authMethods: ["client_secret_post"] });
    await roundTrip(world);
    const call = world.callTo(`${ISSUER}/token`);
    expect(call?.headers.get("authorization")).toBeNull();
    expect(new URLSearchParams(call?.body).get("client_secret")).toBe(CLIENT_SECRET);
  });
});
