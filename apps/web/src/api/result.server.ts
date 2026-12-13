/**
 * What a server function answers when a call to the admin API goes wrong: a failure as plain data, never a
 * throw. Runs only in the Worker (the `.server.ts` name keeps it out of the client bundle). The one throw
 * is {@link SessionEnded}, which `requireSession` turns into a trip to sign-in.
 */
import type { Session } from "./auth.server.ts";
import { ApiFailure, SessionEnded, type AdminApi } from "./client.server.ts";
import { adminApi } from "./env.server.ts";
import { degradedAccess, PASSWORD_ACCESS, type Access } from "./grants.ts";
import type { Failure, MutationResult, SaveResult } from "./types.ts";

/**
 * The signed-in person's email and role per project. With the operator password it makes no call: admin on
 * every project. In OIDC mode it reads `GET /api/v1/sessions/current`; a 401 ends the session (requireSession
 * sends it to sign-in), and any other failure answers viewer everywhere, which the shell says.
 */
export async function accessOf(
  session: Session | undefined,
  connect: typeof adminApi = adminApi,
): Promise<Access> {
  if (session?.mode !== "oidc") return PASSWORD_ACCESS;
  const made = connect(session);
  if (!made.ok) return degradedAccess(session.email);
  try {
    const read = await made.api.currentSession();
    return { email: session.email, grants: read.grants, degraded: false };
  } catch (error) {
    if (error instanceof SessionEnded) throw error;
    return degradedAccess(session.email);
  }
}

/**
 * The session `requireSession` put in a handler's context. TanStack Start does not type the context of
 * global middleware, so it is read back and checked here, once.
 */
export function sessionOf(context: unknown): Session | undefined {
  const session: unknown =
    typeof context === "object" && context !== null ? Reflect.get(context, "session") : undefined;
  if (typeof session !== "object" || session === null) return undefined;
  if (Reflect.get(session, "mode") === "password") return { mode: "password" };
  const token: unknown = Reflect.get(session, "token");
  const email: unknown = Reflect.get(session, "email");
  return Reflect.get(session, "mode") === "oidc" &&
    typeof token === "string" &&
    typeof email === "string"
    ? { mode: "oidc", token, email }
    : undefined;
}

export function failureOf(error: unknown): Failure {
  if (error instanceof SessionEnded) throw error;
  if (error instanceof ApiFailure) return { kind: error.kind, message: error.message };
  return { kind: "error", message: "The dashboard hit an unexpected error." };
}

/** Ends a user's session on the server (OIDC mode). Never throws: sign-out clears the cookie whatever this does. */
export async function endSession(context: unknown): Promise<void> {
  const session = sessionOf(context);
  if (session?.mode !== "oidc") return;
  const made = adminApi(session);
  if (made.ok) await made.api.endSession().catch(() => undefined);
}

export async function mutate(
  context: unknown,
  run: (api: AdminApi) => Promise<void>,
): Promise<MutationResult> {
  const made = adminApi(sessionOf(context));
  if (!made.ok) return { ok: false, failure: made.failure };
  try {
    await run(made.api);
    return { ok: true };
  } catch (error) {
    const failure = failureOf(error);
    const conflict = error instanceof ApiFailure && error.status === 409;
    return conflict ? { ok: false, failure, conflict } : { ok: false, failure };
  }
}

/** Runs a write and keeps what the server answered; a refusal carries the server's own message as `detail`. */
export async function save<T>(
  context: unknown,
  run: (api: AdminApi) => Promise<T>,
): Promise<SaveResult<T>> {
  const made = adminApi(sessionOf(context));
  if (!made.ok) return { ok: false, failure: made.failure };
  try {
    return { ok: true, saved: await run(made.api) };
  } catch (error) {
    const failure = failureOf(error);
    if (!(error instanceof ApiFailure)) return { ok: false, failure };
    return { ok: false, failure, detail: error.detail, conflict: error.status === 409 };
  }
}
