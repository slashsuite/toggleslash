/**
 * The OIDC half of a fake API started with `oidc` as its second argument: a fake issuer (discovery,
 * authorize, token) on the same origin, and the server's session routes. A user's session token is
 * accepted until `POST /__end-sessions`, which stands in for the server ending every session; the root
 * token is refused, so a call that carries it fails the run.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { text as readText } from "node:stream/consumers";

/** Throwaway, like the other e2e values: it only means something to this fake API. */
const E2E_USER_TOKEN = "e2e-user-session-token-51d9";
export const E2E_USER_EMAIL = "ada@example.test";

type Role = "viewer" | "editor" | "admin";
const ROLES = new Set<string>(["viewer", "editor", "admin"]);

/** `role` is the signed-in user's role on every project; `POST /__role?role=` sets it, and a reset makes it admin. */
const state = {
  ended: false,
  refused: 0,
  nonces: new Map<string, string>(),
  role: "admin" as Role,
};

/** `GET /api/v1/sessions/current`, as the server answers it: the user and one grant per project, all at one role. */
export function currentSession(projects: string[]) {
  return {
    email: E2E_USER_EMAIL,
    displayName: null,
    grants: projects.map((project) => ({ project, role: state.role })),
    expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
  };
}

export function resetOidc(): void {
  state.role = "admin";
  state.ended = false;
  state.refused = 0;
  state.nonces.clear();
}

/**
 * Whether an admin call may go on: the user's token, while its session lasts. A user's token refused after
 * the session ended is counted, so a test can see the Worker stop after the first 401.
 */
export function userAuthorized(header: string | undefined): boolean {
  const user = header === `Bearer ${E2E_USER_TOKEN}`;
  if (user && state.ended) state.refused += 1;
  return user && !state.ended;
}

const base64url = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

function authorize(res: ServerResponse, url: URL) {
  const code = `code-${state.nonces.size + 1}`;
  state.nonces.set(code, url.searchParams.get("nonce") ?? "");
  const back = new URL(url.searchParams.get("redirect_uri") ?? "");
  back.searchParams.set("code", code);
  back.searchParams.set("state", url.searchParams.get("state") ?? "");
  res.writeHead(302, { location: back.toString() });
  res.end();
}

async function token(req: IncomingMessage, res: ServerResponse) {
  const code = new URLSearchParams(await readText(req)).get("code") ?? "";
  const nonce = state.nonces.get(code);
  if (nonce === undefined) return send(res, 400, { error: "invalid_grant" });
  const claims = { iss: "fake", sub: "ada", email: E2E_USER_EMAIL, nonce };
  return send(res, 200, { id_token: `${base64url({ alg: "none" })}.${base64url(claims)}.x` });
}

/** The fake issuer's own address, as the request reached it. */
function issuerOf(req: IncomingMessage): string {
  return `http://${req.headers.host ?? ""}`;
}

/** Sets the role the user has on every project, for the tests that follow. */
function setRole(res: ServerResponse, role: string) {
  if (!ROLES.has(role)) {
    send(res, 400, { error: "role is viewer, editor or admin" });
    return;
  }
  state.role = role === "viewer" || role === "editor" ? role : "admin";
  send(res, 200, { role: state.role });
}

/** Answers an OIDC or session route and says so, or answers nothing and returns false. */
export async function onOidc(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  const route = `${req.method ?? "GET"} ${url.pathname}`;
  const issuer = issuerOf(req);
  if (route === "GET /.well-known/openid-configuration") {
    send(res, 200, {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
    });
  } else if (route === "GET /authorize") {
    authorize(res, url);
  } else if (route === "POST /token") {
    await token(req, res);
  } else if (route === "POST /api/v1/sessions") {
    state.ended = false;
    const expiresAt = new Date(Date.now() + 12 * 3600 * 1000).toISOString();
    send(res, 201, {
      token: E2E_USER_TOKEN,
      prefix: "e2e",
      expiresAt,
      user: { email: E2E_USER_EMAIL },
    });
  } else if (route === "POST /__end-sessions") {
    state.ended = true;
    send(res, 200, { ok: true });
  } else if (route === "POST /__role") {
    setRole(res, url.searchParams.get("role") ?? "");
  } else if (route === "GET /__refused") {
    send(res, 200, { refused: state.refused });
  } else {
    return false;
  }
  return true;
}
