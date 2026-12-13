/** Password sign-in is the Worker's POST /sign-in, and OIDC sign-in its /auth routes (`auth.server.ts`), because they run with no session to check. */
import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { clearedSessionCookie } from "./auth.server.ts";
import { adminApi } from "./env.server.ts";
import { SessionEnded } from "./client.server.ts";
import { degradedAccess, PASSWORD_ACCESS, type Access } from "./grants.ts";
import { endSession, sessionOf } from "./result.server.ts";

/**
 * Ends this browser's session. In OIDC mode the server's session ends too; the cookie is cleared even when
 * that call fails. In password mode, rotating the signing secret is what ends all of them.
 */
export const signOut = createServerFn({ method: "POST" }).handler(async ({ context }) => {
  await endSession(context);
  setResponseHeader("set-cookie", clearedSessionCookie(getRequest().url));
});

/**
 * The signed-in person's email and role per project. With the operator password it makes no call: admin on
 * every project. In OIDC mode it reads `GET /api/v1/sessions/current`; a 401 ends the session (requireSession
 * sends it to sign-in), and any other failure answers viewer everywhere, which the shell says.
 */
export const currentAccess = createServerFn({ method: "GET" }).handler(
  async ({ context }): Promise<Access> => {
    const session = sessionOf(context);
    if (session?.mode !== "oidc") return PASSWORD_ACCESS;
    const made = adminApi(session);
    if (!made.ok) return degradedAccess(session.email);
    try {
      const read = await made.api.currentSession();
      return { email: session.email, grants: read.grants, degraded: false };
    } catch (error) {
      if (error instanceof SessionEnded) throw error;
      return degradedAccess(session.email);
    }
  },
);
