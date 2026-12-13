/**
 * One operator, no database: the password and the signing secret come from the Worker's environment,
 * and a session is a cookie holding its expiry and an HMAC of it. Nothing here reads the environment or
 * logs, so a value can only leave through the cookie's signature.
 */
import {
  clearedFlowCookie,
  finishSignIn,
  isSecureUrl,
  issuerHost,
  openSession,
  startSignIn,
  type OidcSettings,
} from "./oidc.server.ts";
import { signInPath } from "./return-path.ts";

export const SESSION_COOKIE = "toggleslash_session";
export const SESSION_SECONDS = 12 * 60 * 60;

const MIN_PASSWORD_LENGTH = 16;
const MIN_SECRET_LENGTH = 32;

export interface AuthSecrets {
  password: string | undefined;
  sessionSecret: string | undefined;
  /** Set when the Worker signs users in through an OIDC issuer instead of the operator password. */
  oidc?: OidcSettings | undefined;
}

/**
 * A variable the operator has to set: how long it must be (password mode), or what is wrong with it
 * (OIDC mode). Never carries a value.
 */
export type ConfigProblem =
  | { variable: string; minimumLength: number }
  | {
      variable: string;
      requirement:
        | "is not set"
        | "must be at least 32 characters"
        | "must be an https URL"
        | "must be set together with TOGGLESLASH_ACCESS_CLIENT_SECRET, or neither";
    };

function oidcProblems(secrets: AuthSecrets, oidc: OidcSettings): ConfigProblem[] {
  const problems: ConfigProblem[] = [];
  const secret = secrets.sessionSecret ?? "";
  if (secret === "") {
    problems.push({ variable: "TOGGLESLASH_SESSION_SECRET", requirement: "is not set" });
  } else if (secret.length < MIN_SECRET_LENGTH) {
    problems.push({
      variable: "TOGGLESLASH_SESSION_SECRET",
      requirement: "must be at least 32 characters",
    });
  }
  if (!isSecureUrl(oidc.issuer)) {
    problems.push({ variable: "TOGGLESLASH_OIDC_ISSUER", requirement: "must be an https URL" });
  }
  if ((oidc.apiUrl ?? "").trim() === "") {
    problems.push({ variable: "TOGGLESLASH_API_URL", requirement: "is not set" });
  }
  if (oidc.access === "half") {
    problems.push({
      variable: "TOGGLESLASH_ACCESS_CLIENT_ID",
      requirement: "must be set together with TOGGLESLASH_ACCESS_CLIENT_SECRET, or neither",
    });
  }
  return problems;
}

/** What stops anyone signing in. Empty means the dashboard can be used. */
export function configProblems(secrets: AuthSecrets): ConfigProblem[] {
  if (secrets.oidc !== undefined) return oidcProblems(secrets, secrets.oidc);
  const problems: ConfigProblem[] = [];
  if ((secrets.password ?? "").length < MIN_PASSWORD_LENGTH) {
    problems.push({
      variable: "TOGGLESLASH_OPERATOR_PASSWORD",
      minimumLength: MIN_PASSWORD_LENGTH,
    });
  }
  if ((secrets.sessionSecret ?? "").length < MIN_SECRET_LENGTH) {
    problems.push({ variable: "TOGGLESLASH_SESSION_SECRET", minimumLength: MIN_SECRET_LENGTH });
  }
  return problems;
}

const encoder = new TextEncoder();

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function hmac(key: CryptoKey, message: string): Promise<ArrayBuffer> {
  return crypto.subtle.sign("HMAC", key, encoder.encode(message));
}

/** `session:` and `password:` keep a MAC of one from ever standing in for the other. */
const sessionMessage = (expiry: string): string => `session:${expiry}`;
const passwordMessage = (password: string): string => `password:${password}`;

/** Hex has one spelling per byte string, so changing any character of a cookie changes its signature. */
function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The cookie's value: the expiry in epoch milliseconds, a dot, and the signature in hex. */
export async function signSession(secret: string, nowMs: number): Promise<string> {
  const expiry = String(nowMs + SESSION_SECONDS * 1000);
  return `${expiry}.${toHex(await hmac(await hmacKey(secret), sessionMessage(expiry)))}`;
}

const SESSION_SHAPE = /^(\d{1,16})\.([0-9a-f]{64})$/;

/** `crypto.subtle.verify` compares in constant time; a string compare of the signature would not. */
export async function verifySession(
  secret: string,
  value: string | undefined,
  nowMs: number,
): Promise<boolean> {
  const match = SESSION_SHAPE.exec(value ?? "");
  if (match === null) return false;
  const [, expiry = "", signature = ""] = match;
  const bytes = Uint8Array.from(signature.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
  const genuine = await crypto.subtle.verify(
    "HMAC",
    await hmacKey(secret),
    bytes,
    encoder.encode(sessionMessage(expiry)),
  );
  return genuine && Number(expiry) > nowMs;
}

/** Compares HMACs of both values, so the time taken says nothing about the password or its length. */
export async function passwordMatches(
  secrets: { password: string; sessionSecret: string },
  submitted: string,
): Promise<boolean> {
  const key = await hmacKey(secrets.sessionSecret);
  return crypto.subtle.verify(
    "HMAC",
    key,
    await hmac(key, passwordMessage(secrets.password)),
    encoder.encode(passwordMessage(submitted)),
  );
}

function cookieValue(request: Request): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [name, value] = part.trim().split("=", 2);
    if (name === SESSION_COOKIE) return value;
  }
  return undefined;
}

/**
 * The session a request carries, for the middleware: the operator's in password mode, the user's token and
 * email in OIDC mode. `null` when signed out; a misconfigured dashboard has none, whatever it sends.
 * The only place a session cookie is opened.
 */
export type Session = { mode: "password" } | { mode: "oidc"; token: string; email: string };

export async function readSession(
  request: Request,
  secrets: AuthSecrets,
  nowMs: number,
): Promise<Session | null> {
  if (configProblems(secrets).length > 0) return null;
  const secret = secrets.sessionSecret ?? "";
  if (secrets.oidc !== undefined) {
    const opened = await openSession(secret, cookieValue(request), nowMs);
    return opened === null ? null : { mode: "oidc", token: opened.token, email: opened.email };
  }
  return (await verifySession(secret, cookieValue(request), nowMs)) ? { mode: "password" } : null;
}

/** Whether this request carries a live session. A misconfigured dashboard has none, whatever it sends. */
export async function hasSession(
  request: Request,
  secrets: AuthSecrets,
  nowMs: number,
): Promise<boolean> {
  return (await readSession(request, secrets, nowMs)) !== null;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLoopback(url: URL): boolean {
  return LOOPBACK_HOSTS.has(url.hostname);
}

/** A browser drops a Secure cookie set over plain http, so signing in there could only loop. */
export function insecureOrigin(requestUrl: string): boolean {
  const url = new URL(requestUrl);
  return url.protocol === "http:" && !isLoopback(url);
}

function cookieAttributes(requestUrl: string, maxAge: number): string {
  const secure = isLoopback(new URL(requestUrl)) ? "" : "; Secure";
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function sessionCookie(requestUrl: string, value: string): string {
  return `${SESSION_COOKIE}=${value}; ${cookieAttributes(requestUrl, SESSION_SECONDS)}`;
}

/** OIDC mode: the cookie lives as long as the server's session. */
function oidcSessionCookie(requestUrl: string, value: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${value}; ${cookieAttributes(requestUrl, maxAge)}`;
}

export function clearedSessionCookie(requestUrl: string): string {
  return `${SESSION_COOKIE}=; ${cookieAttributes(requestUrl, 0)}`;
}

function redirect(location: string, cookie?: string): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  if (cookie !== undefined) headers.set("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

/** The sign-in form's POST. Every failure answers the same way, and the password goes no further. */
async function signIn(request: Request, secrets: AuthSecrets, nowMs: number): Promise<Response> {
  const form = await request.formData().catch(() => null);
  const returnTo = form?.get("returnTo");
  const submitted = form?.get("password");
  const { password, sessionSecret } = secrets;
  const target = typeof returnTo === "string" ? returnTo : null;
  // No cookie and no `failed`: the page this lands on says why, from its own request.
  if (insecureOrigin(request.url)) return redirect(signInPath.to(target));
  if (
    typeof submitted === "string" &&
    password !== undefined &&
    sessionSecret !== undefined &&
    configProblems(secrets).length === 0 &&
    (await passwordMatches({ password, sessionSecret }, submitted))
  ) {
    const value = await signSession(sessionSecret, nowMs);
    return redirect(signInPath.after(target), sessionCookie(request.url, value));
  }
  return redirect(signInPath.failed(target));
}

/** What the sign-in page is told by the request that renders it. */
export interface RequestContext {
  configProblems: ConfigProblem[];
  insecureOrigin: boolean;
  /** OIDC mode only: the issuer's host, which the sign-in link names. */
  signInWith?: string;
}

const notFound = (): Response =>
  new Response("Not found.", { status: 404, headers: { "content-type": "text/plain" } });

type OidcSecrets = AuthSecrets & { oidc: OidcSettings };
const hasOidc = (secrets: AuthSecrets): secrets is OidcSecrets => secrets.oidc !== undefined;

/** `/auth/start` and `/auth/callback`, which run signed out. Anything that stops sign-in shows on /sign-in. */
async function oidcRoute(
  request: Request,
  secrets: OidcSecrets,
  nowMs: number,
  next: (context: RequestContext, rendered?: Request) => Response | Promise<Response>,
): Promise<Response> {
  const { oidc } = secrets;
  const url = new URL(request.url);
  const returnTo = url.searchParams.get("returnTo");
  if (request.method !== "GET") return notFound();
  if (configProblems(secrets).length > 0 || insecureOrigin(request.url)) {
    // Sign-in cannot run now: drop any flow a start left, and say why on /sign-in.
    return redirect(signInPath.to(returnTo), clearedFlowCookie(request.url));
  }
  const secret = secrets.sessionSecret ?? "";
  if (url.pathname === "/auth/callback") {
    return finishSignIn(request, oidc, {
      sessionSecret: secret,
      nowMs,
      sessionCookie: (value, maxAge) => oidcSessionCookie(request.url, value, maxAge),
    });
  }
  const started = await startSignIn(request, oidc, secret, nowMs);
  if ("redirect" in started) return started.redirect;
  // The sign-in page, rendered here with the failure, so the status says the issuer failed.
  const page = new Request(new URL(started.render, url.origin), { headers: request.headers });
  const rendered = await next(
    { configProblems: [], insecureOrigin: false, signInWith: issuerHost(oidc.issuer) },
    page,
  );
  return new Response(rendered.body, { status: started.status, headers: rendered.headers });
}

const OIDC_PATHS = new Set(["/auth/start", "/auth/callback"]);

interface SignInRequest {
  request: Request;
  secrets: AuthSecrets;
  nowMs: number;
  signedIn: boolean;
}

/** `/sign-in`: the password form's POST (404 in OIDC mode), the page, or back where a signed-in user was going. */
function signInPage(
  { request, secrets, nowMs, signedIn }: SignInRequest,
  next: (context: RequestContext, rendered?: Request) => Response | Promise<Response>,
): Response | Promise<Response> {
  const { oidc } = secrets;
  if (request.method === "POST") {
    return oidc === undefined ? signIn(request, secrets, nowMs) : notFound();
  }
  if (signedIn)
    return redirect(signInPath.after(new URL(request.url).searchParams.get("returnTo")));
  return next({
    configProblems: configProblems(secrets),
    insecureOrigin: insecureOrigin(request.url),
    ...(oidc === undefined ? {} : { signInWith: issuerHost(oidc.issuer) }),
  });
}

/**
 * The Worker's front door, and only ever a redirect: the protection is `requireSession`, which runs on
 * every server function. A signed-out page request goes to /sign-in; server functions pass through so
 * that the middleware can refuse them with a status rather than a page.
 */
export async function gate(
  request: Request,
  secrets: AuthSecrets,
  nowMs: number,
  next: (context: RequestContext, rendered?: Request) => Response | Promise<Response>,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/_serverFn/")) {
    return next({ configProblems: [], insecureOrigin: false });
  }
  if (hasOidc(secrets) && OIDC_PATHS.has(url.pathname)) {
    return oidcRoute(request, secrets, nowMs, next);
  }
  const signedIn = await hasSession(request, secrets, nowMs);
  if (url.pathname === "/sign-in") return signInPage({ request, secrets, nowMs, signedIn }, next);
  if (!signedIn) return redirect(signInPath.to(`${url.pathname}${url.search}`));
  return next({ configProblems: [], insecureOrigin: false });
}
