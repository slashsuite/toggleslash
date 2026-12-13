/**
 * A fake OIDC issuer and a fake admin API behind one `fetch`, for the sign-in tests. It records every call
 * with its headers and body as plain values.
 */
import { gate, type AuthSecrets, type RequestContext } from "#/api/auth.server";
import { FLOW_COOKIE, type Fetch, type OidcSettings } from "#/api/oidc.server";

export const NOW = 1_800_000_000_000;
export const SECRET = "s".repeat(32);
export const ISSUER = "https://id.test";
export const ORIGIN = "https://dash.test";
export const API = "https://api.test";
export const TOKEN = "ts_session_secret_token_value";
export const CODE = "the-authorization-code";
export const CLIENT_SECRET = "client-secret-value";
export const EMAIL = "ada@example.test";
export const RETURN_TO = "/flags/new-checkout?project=shop";

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const segment = (value: unknown): string => btoa(JSON.stringify(value)).replaceAll("=", "");

/** An unsigned JWT with this nonce: the Worker reads only the payload. */
export const idToken = (nonce: string): string =>
  `${segment({ alg: "RS256" })}.${segment({ nonce, email: EMAIL })}.sig`;

export interface Call {
  url: string;
  headers: Headers;
  body: string;
  init: RequestInit;
}

export interface Fake {
  discovery?: () => Response;
  authMethods?: string[];
  token?: (nonce: string) => Response;
  sessions?: () => Response;
}

const discovery = (fake: Fake): Response =>
  fake.discovery?.() ??
  json({
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    token_endpoint_auth_methods_supported: fake.authMethods,
  });

const createdSession = (): Response =>
  json(
    {
      token: TOKEN,
      prefix: "ts_",
      expiresAt: new Date(NOW + 3_600_000).toISOString(),
      user: { email: EMAIL },
    },
    201,
  );

export interface World {
  calls: Call[];
  settings: OidcSettings;
  nonce: string;
  challenge: string | null;
  callTo: (url: string) => Call | undefined;
}

export function fakeWorld(fake: Fake = {}): World {
  const calls: Call[] = [];
  const routes: Record<string, () => Response> = {
    [`${ISSUER}/.well-known/openid-configuration`]: () => discovery(fake),
    [`${ISSUER}/token`]: () =>
      fake.token?.(world.nonce) ?? json({ id_token: idToken(world.nonce) }),
    [`${API}/api/v1/sessions`]: () => fake.sessions?.() ?? createdSession(),
  };
  const fetch: Fetch = async (url, init) => {
    calls.push({
      url,
      init,
      headers: new Headers(init.headers),
      body: typeof init.body === "string" ? init.body : "",
    });
    const route = routes[url];
    if (route === undefined) throw new Error(`unexpected fetch ${url}`);
    return route();
  };
  const world: World = {
    calls,
    nonce: "",
    challenge: null,
    callTo: (url) => calls.find((call) => call.url === url),
    settings: {
      issuer: ISSUER,
      clientId: "dash client",
      clientSecret: CLIENT_SECRET,
      apiUrl: API,
      access: undefined,
      fetch,
    },
  };
  return world;
}

export const secretsOf = (world: World): AuthSecrets => ({
  password: undefined,
  sessionSecret: SECRET,
  oidc: world.settings,
});

export const page = (): Response =>
  new Response("<html>sign-in</html>", { status: 200, headers: { "content-type": "text/html" } });

export function cookieValue(response: Response, name: string): string | undefined {
  const line = response.headers.getSetCookie().find((each) => each.startsWith(`${name}=`));
  return line?.slice(name.length + 1).split(";")[0];
}

export const cookieLine = (response: Response, name: string): string =>
  response.headers.getSetCookie().find((each) => each.startsWith(`${name}=`)) ?? "";

export const locationOf = (response: Response): URL =>
  new URL(response.headers.get("location") ?? "", ORIGIN);

export type Next = (context: RequestContext, rendered?: Request) => Response;

/** `GET /auth/start` through the gate. */
export function start(world: World, next: Next = page, returnTo = RETURN_TO): Promise<Response> {
  const url = `${ORIGIN}/auth/start?returnTo=${encodeURIComponent(returnTo)}`;
  return gate(new Request(url), secretsOf(world), NOW, next);
}

export interface Edit {
  state?: string;
  flow?: string | null;
  at?: number;
  extra?: string;
}

function callbackRequest(started: Response, edit: Edit): Request {
  const target = locationOf(started);
  const flow = edit.flow === null ? undefined : (edit.flow ?? cookieValue(started, FLOW_COOKIE));
  const state = edit.state ?? target.searchParams.get("state") ?? "";
  return new Request(`${ORIGIN}/auth/callback?code=${CODE}&state=${state}${edit.extra ?? ""}`, {
    headers: flow === undefined ? {} : { cookie: `${FLOW_COOKIE}=${flow}` },
  });
}

/** Start, then the callback the issuer sends back, changed by `edit`. */
export async function roundTrip(
  world: World,
  edit: Edit = {},
  returnTo = RETURN_TO,
): Promise<Response> {
  const started = await start(world, page, returnTo);
  const target = locationOf(started);
  world.nonce = target.searchParams.get("nonce") ?? "";
  world.challenge = target.searchParams.get("code_challenge");
  return gate(callbackRequest(started, edit), secretsOf(world), edit.at ?? NOW, page);
}

/** What the sign-in page is sent back with after a callback. */
export function errorOf(response: Response) {
  const location = locationOf(response);
  return {
    path: location.pathname,
    error: location.searchParams.get("error"),
    retry: location.searchParams.get("retry"),
    returnTo: location.searchParams.get("returnTo"),
  };
}

export async function s256(verifier: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  return btoa(String.fromCharCode(...digest))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
