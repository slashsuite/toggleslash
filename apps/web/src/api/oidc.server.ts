/**
 * Sign-in through an OpenID Connect issuer: the authorization code flow with PKCE (S256). The Worker keeps
 * no state: the flow's state, nonce and verifier ride in an encrypted cookie for ten minutes, and the
 * session is the server's token in another encrypted cookie. Nothing here reads the environment or logs,
 * and no page, message or redirect it makes carries a code, a token, a verifier or a secret.
 */
import { signInPath } from "./return-path.ts";

/** `fetch`, narrowed to what this file calls, so a test can pass a fake issuer and a fake server. */
export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export interface OidcSettings {
  issuer: string;
  clientId: string;
  clientSecret: string | undefined;
  /** The admin API's base URL, where `POST /api/v1/sessions` turns an ID token into a session. */
  apiUrl: string | undefined;
  access: { clientId: string; clientSecret: string } | undefined;
  fetch: Fetch;
}

/** The session as the cookie holds it. `token` is the server's session token and never leaves the Worker. */
export interface OidcSession {
  token: string;
  email: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

export const FLOW_COOKIE = "toggleslash_oidc_flow";
const FLOW_SECONDS = 10 * 60;
const DISCOVERY_TIMEOUT_MS = 5_000;
const CALL_TIMEOUT_MS = 10_000;
const SESSION_LABEL = "toggleslash session cookie v1";
const FLOW_LABEL = "toggleslash oidc flow cookie v1";

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );
}

const randomText = (bytes = 32): string => base64url(crypto.getRandomValues(new Uint8Array(bytes)));

/** HKDF from the session secret, with a label per cookie, so one cookie can never be read as the other. */
async function aesKey(secret: string, label: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode(label) },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function seal(secret: string, label: string, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await aesKey(secret, label),
    encoder.encode(JSON.stringify(value)),
  );
  const out = new Uint8Array(iv.length + sealed.byteLength);
  out.set(iv);
  out.set(new Uint8Array(sealed), iv.length);
  return base64url(out);
}

/** The value, or `null` for anything that does not decrypt: tampered, another secret, another label. Never throws. */
async function open(secret: string, label: string, value: string | undefined): Promise<unknown> {
  if (value === undefined || !/^[A-Za-z0-9_-]{20,4096}$/.test(value)) return null;
  try {
    const bytes = fromBase64url(value);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12) },
      await aesKey(secret, label),
      bytes.slice(12),
    );
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, value] = part.trim().split("=", 2);
    if (key === name) return value;
  }
  return undefined;
}

export function sealSession(secret: string, session: OidcSession): Promise<string> {
  return seal(secret, SESSION_LABEL, { t: session.token, m: session.email, e: session.expiresAt });
}

/** The live session in this cookie value, or `null`: signed out, expired, or a value that does not decrypt. */
export async function openSession(
  secret: string,
  value: string | undefined,
  nowMs: number,
): Promise<OidcSession | null> {
  const opened = await open(secret, SESSION_LABEL, value);
  if (!isRecord(opened)) return null;
  const { t, m, e } = opened;
  if (typeof t !== "string" || typeof m !== "string" || typeof e !== "number") return null;
  return e > nowMs ? { token: t, email: m, expiresAt: e } : null;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const isLoopback = (url: URL): boolean => LOOPBACK_HOSTS.has(url.hostname);

/** https, or http only to a loopback host. */
export function isSecureUrl(text: string): boolean {
  if (!URL.canParse(text)) return false;
  const url = new URL(text);
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url));
}

/** The host the sign-in link names. */
export function issuerHost(issuer: string): string {
  return URL.canParse(issuer) ? new URL(issuer).host : issuer;
}

function cookie(requestUrl: string, name: string, value: string, path: string, maxAge: number) {
  const secure = isLoopback(new URL(requestUrl)) ? "" : "; Secure";
  return `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

const flowCookie = (requestUrl: string, value: string): string =>
  cookie(requestUrl, FLOW_COOKIE, value, "/auth", FLOW_SECONDS);
const clearedFlowCookie = (requestUrl: string): string =>
  cookie(requestUrl, FLOW_COOKIE, "", "/auth", 0);

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const value of cookies) headers.append("set-cookie", value);
  return new Response(null, { status: 303, headers });
}

/** Why sign-in did not work, as the `error` the sign-in page turns into its copy. */
export type SignInError =
  | "issuer_unavailable"
  | "no_access"
  | "oidc_off"
  | "admin_token_unset"
  | "rate_limited"
  | "failed";

export function signInErrorPath(returnTo: unknown, error: SignInError, retry?: number): string {
  const retryPart = retry === undefined ? "" : `retry=${retry}&`;
  return signInPath.to(returnTo).replace("/sign-in?", `/sign-in?error=${error}&${retryPart}`);
}

type AuthMethod = "client_secret_basic" | "client_secret_post" | "none";

/** Basic with a secret, unless discovery lists post and not basic; a public client sends none. */
export function chooseAuthMethod(clientSecret: string | undefined, supported: unknown): AuthMethod {
  if (clientSecret === undefined || clientSecret === "") return "none";
  const listed = Array.isArray(supported) ? supported : [];
  return listed.includes("client_secret_post") && !listed.includes("client_secret_basic")
    ? "client_secret_post"
    : "client_secret_basic";
}

const trimSlash = (text: string): string => text.replace(/\/+$/, "");

interface Discovery {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  authMethods: unknown;
}

/** The issuer's metadata, or `null` for any failure: no answer in time, not JSON, another issuer, no endpoints. */
async function discover(settings: OidcSettings): Promise<Discovery | null> {
  try {
    const response = await settings.fetch(
      `${trimSlash(settings.issuer)}/.well-known/openid-configuration`,
      {
        method: "GET",
        headers: { accept: "application/json" },
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      },
    );
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (!isRecord(body)) return null;
    const { issuer, authorization_endpoint, token_endpoint } = body;
    if (typeof issuer !== "string" || trimSlash(issuer) !== trimSlash(settings.issuer)) return null;
    if (typeof authorization_endpoint !== "string" || !isSecureUrl(authorization_endpoint)) return null;
    if (typeof token_endpoint !== "string" || !isSecureUrl(token_endpoint)) return null;
    return {
      authorizationEndpoint: authorization_endpoint,
      tokenEndpoint: token_endpoint,
      authMethods: body["token_endpoint_auth_methods_supported"],
    };
  } catch {
    return null;
  }
}

interface Flow {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
  tokenEndpoint: string;
  authMethod: AuthMethod;
  expiresAt: number;
}

async function challengeOf(verifier: string): Promise<string> {
  return base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(verifier))),
  );
}

const callbackUrl = (requestUrl: string): string => `${new URL(requestUrl).origin}/auth/callback`;

/** What `GET /auth/start` answers: the redirect to the issuer, or the sign-in page to render with a status. */
export type StartResult = { redirect: Response } | { render: string; status: number };

/** `GET /auth/start?returnTo=`: discovery, a fresh state, nonce and verifier, and a 303 to the issuer. */
export async function startSignIn(
  request: Request,
  settings: OidcSettings,
  sessionSecret: string,
  nowMs: number,
): Promise<StartResult> {
  const returnTo = new URL(request.url).searchParams.get("returnTo");
  const found = await discover(settings);
  if (found === null) {
    return { render: signInErrorPath(returnTo, "issuer_unavailable"), status: 502 };
  }
  const flow: Flow = {
    state: randomText(),
    nonce: randomText(),
    verifier: randomText(48),
    returnTo: signInPath.after(returnTo),
    tokenEndpoint: found.tokenEndpoint,
    authMethod: chooseAuthMethod(settings.clientSecret, found.authMethods),
    expiresAt: nowMs + FLOW_SECONDS * 1000,
  };
  const target = new URL(found.authorizationEndpoint);
  const params = {
    response_type: "code",
    scope: "openid email profile",
    client_id: settings.clientId,
    redirect_uri: callbackUrl(request.url),
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: await challengeOf(flow.verifier),
    code_challenge_method: "S256",
  };
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  const sealed = await seal(sessionSecret, FLOW_LABEL, flow);
  return { redirect: redirect(target.toString(), [flowCookie(request.url, sealed)]) };
}

async function openFlow(secret: string, value: string | undefined, nowMs: number) {
  const opened = await open(secret, FLOW_LABEL, value);
  if (!isRecord(opened)) return null;
  const { state, nonce, verifier, returnTo, tokenEndpoint, authMethod, expiresAt } = opened;
  if (
    typeof state !== "string" ||
    typeof nonce !== "string" ||
    typeof verifier !== "string" ||
    typeof returnTo !== "string" ||
    typeof tokenEndpoint !== "string" ||
    typeof expiresAt !== "number" ||
    (authMethod !== "client_secret_basic" &&
      authMethod !== "client_secret_post" &&
      authMethod !== "none")
  ) {
    return null;
  }
  if (expiresAt <= nowMs) return null;
  return { state, nonce, verifier, returnTo, tokenEndpoint, authMethod, expiresAt } satisfies Flow;
}

/** Form encoding, as RFC 6749 asks for the client id and secret in a Basic header. */
const formEncode = (text: string): string => encodeURIComponent(text).replaceAll("%20", "+");

/** The ID token from the token endpoint, or `null` for any failure. */
async function exchange(
  request: Request,
  settings: OidcSettings,
  flow: Flow,
  code: string,
): Promise<string | null> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: callbackUrl(request.url),
    code_verifier: flow.verifier,
    client_id: settings.clientId,
  });
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/x-www-form-urlencoded",
  };
  const secret = settings.clientSecret ?? "";
  if (flow.authMethod === "client_secret_basic") {
    headers["authorization"] = `Basic ${btoa(`${formEncode(settings.clientId)}:${formEncode(secret)}`)}`;
  } else if (flow.authMethod === "client_secret_post") {
    body.set("client_secret", secret);
  }
  try {
    const response = await settings.fetch(flow.tokenEndpoint, {
      method: "POST",
      headers,
      body: body.toString(),
      redirect: "manual",
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const answer: unknown = await response.json();
    const idToken = isRecord(answer) ? answer["id_token"] : undefined;
    return typeof idToken === "string" ? idToken : null;
  } catch {
    return null;
  }
}

/** The ID token's `nonce` claim. Only the payload is decoded: the server checks the signature. */
export function nonceOf(idToken: string): string | null {
  const payload = idToken.split(".")[1];
  if (payload === undefined) return null;
  try {
    const claims: unknown = JSON.parse(new TextDecoder().decode(fromBase64url(payload)));
    return isRecord(claims) && typeof claims["nonce"] === "string" ? claims["nonce"] : null;
  } catch {
    return null;
  }
}

function errorCode(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    const error = isRecord(parsed) ? parsed["error"] : undefined;
    return isRecord(error) && typeof error["code"] === "string" ? error["code"] : undefined;
  } catch {
    return undefined;
  }
}

type Exchanged = { session: OidcSession } | { error: SignInError; retry?: number };

/** `POST /api/v1/sessions` with the ID token, the Access headers and no bearer. */
async function createSession(settings: OidcSettings, idToken: string): Promise<Exchanged> {
  let response: Response;
  try {
    response = await settings.fetch(`${trimSlash(settings.apiUrl ?? "")}/api/v1/sessions`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...(settings.access === undefined
          ? {}
          : {
              "cf-access-client-id": settings.access.clientId,
              "cf-access-client-secret": settings.access.clientSecret,
            }),
      },
      body: JSON.stringify({ idToken }),
      redirect: "manual",
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    return { error: "failed" };
  }
  const text = await response.text().catch(() => "");
  const code = errorCode(text);
  switch (response.status) {
    case 201: {
      try {
        const body: unknown = JSON.parse(text);
        const user = isRecord(body) ? body["user"] : undefined;
        const token = isRecord(body) ? body["token"] : undefined;
        const expiresAt = isRecord(body) ? Date.parse(String(body["expiresAt"])) : Number.NaN;
        const email = isRecord(user) ? user["email"] : undefined;
        if (typeof token === "string" && typeof email === "string" && Number.isFinite(expiresAt)) {
          return { session: { token, email, expiresAt } };
        }
      } catch {
        // Falls through to the generic failure.
      }
      return { error: "failed" };
    }
    case 403:
      return { error: code === "no_access" ? "no_access" : "failed" };
    case 404:
      return { error: code === "oidc_off" ? "oidc_off" : "failed" };
    case 429: {
      const retry = /^\d{1,6}$/.test(response.headers.get("retry-after") ?? "")
        ? Number(response.headers.get("retry-after"))
        : undefined;
      return retry === undefined ? { error: "rate_limited" } : { error: "rate_limited", retry };
    }
    case 503:
      return { error: code === "admin_token_unset" ? "admin_token_unset" : "issuer_unavailable" };
    default:
      return { error: "failed" };
  }
}

/**
 * `GET /auth/callback`: checks the state against the flow cookie, exchanges the code with the verifier,
 * checks the nonce, and asks the server for a session. The flow cookie is cleared on every outcome.
 */
export async function finishSignIn(
  request: Request,
  settings: OidcSettings,
  sessionSecret: string,
  nowMs: number,
  sessionCookie: (value: string, maxAgeSeconds: number) => string,
): Promise<Response> {
  const cleared = clearedFlowCookie(request.url);
  const flow = await openFlow(sessionSecret, readCookie(request, FLOW_COOKIE), nowMs);
  const fail = (error: SignInError, retry?: number): Response =>
    redirect(signInErrorPath(flow?.returnTo ?? "/", error, retry), [cleared]);
  if (flow === null) return fail("failed");
  const params = new URL(request.url).searchParams;
  const code = params.get("code");
  if (params.has("error") || params.get("state") !== flow.state || code === null || code === "") {
    return fail("failed");
  }
  const idToken = await exchange(request, settings, flow, code);
  if (idToken === null || nonceOf(idToken) !== flow.nonce) return fail("failed");
  const made = await createSession(settings, idToken);
  if ("error" in made) return fail(made.error, made.retry);
  const maxAge = Math.floor((made.session.expiresAt - nowMs) / 1000);
  if (maxAge <= 0) return fail("failed");
  const value = await sealSession(sessionSecret, made.session);
  return redirect(signInPath.after(flow.returnTo), [cleared, sessionCookie(value, maxAge)]);
}
