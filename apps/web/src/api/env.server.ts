import { env } from "cloudflare:workers";
import type { AuthSecrets, Session } from "./auth.server.ts";
import { createAdminApi, readConnection, type AdminApi } from "./client.server.ts";
import type { Failure } from "./types.ts";

const text = (name: string): string | undefined => {
  const value: unknown = Reflect.get(env, name);
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
};

/** The `fetch` the sign-in flow and the admin API use. A test replaces it, so nothing opens a socket. */
export const seams: { fetch: (input: string, init: RequestInit) => Promise<Response> } = {
  fetch: (input, init) => fetch(input, init),
};

/** The Access service token: both halves, neither, or only one (a configuration problem). */
function access(): { clientId: string; clientSecret: string } | "half" | undefined {
  const clientId = text("TOGGLESLASH_ACCESS_CLIENT_ID");
  const clientSecret = text("TOGGLESLASH_ACCESS_CLIENT_SECRET");
  if (clientId !== undefined && clientSecret !== undefined) return { clientId, clientSecret };
  return clientId === undefined && clientSecret === undefined ? undefined : "half";
}

/**
 * The sign-in secrets, for `auth.server.ts`. The only place they are read. OIDC mode is on when both the
 * issuer and the client id are set; then the operator password is not read at all.
 */
export function authSecrets(): AuthSecrets {
  const issuer = text("TOGGLESLASH_OIDC_ISSUER");
  const clientId = text("TOGGLESLASH_OIDC_CLIENT_ID");
  if (issuer !== undefined && clientId !== undefined) {
    return {
      password: undefined,
      sessionSecret: env.TOGGLESLASH_SESSION_SECRET,
      oidc: {
        issuer,
        clientId,
        clientSecret: text("TOGGLESLASH_OIDC_CLIENT_SECRET"),
        apiUrl: text("TOGGLESLASH_API_URL"),
        access: access(),
        fetch: seams.fetch,
      },
    };
  }
  return {
    password: env.TOGGLESLASH_OPERATOR_PASSWORD,
    sessionSecret: env.TOGGLESLASH_SESSION_SECRET,
  };
}

/**
 * The admin API client for this request, or why there is none. The only place the token and the Access
 * service token are read. In OIDC mode every call carries the user's session token, and the admin token is
 * never read, even when it is set: a call with no user session is refused here, before anything is sent.
 */
export function adminApi(
  session?: Session,
): { ok: true; api: AdminApi } | { ok: false; failure: Failure } {
  const oidc = authSecrets().oidc !== undefined;
  if (oidc && session?.mode !== "oidc") {
    return {
      ok: false,
      failure: {
        kind: "unconfigured",
        message: "No signed-in user made this call.",
        signIn: "oidc",
      },
    };
  }
  const read = readConnection({
    url: Reflect.get(env, "TOGGLESLASH_API_URL"),
    token: session?.mode === "oidc" ? session.token : Reflect.get(env, "TOGGLESLASH_ADMIN_TOKEN"),
    accessClientId: Reflect.get(env, "TOGGLESLASH_ACCESS_CLIENT_ID"),
    accessClientSecret: Reflect.get(env, "TOGGLESLASH_ACCESS_CLIENT_SECRET"),
  });
  if (!read.ok) {
    const failure: Failure = { kind: "unconfigured", message: read.message };
    return { ok: false, failure: oidc ? { ...failure, signIn: "oidc" } : failure };
  }
  const connection = oidc ? { ...read.connection, session: true } : read.connection;
  return { ok: true, api: createAdminApi(connection, seams.fetch) };
}
