/** Password sign-in is the Worker's POST /sign-in, and OIDC sign-in its /auth routes (`auth.server.ts`), because they run with no session to check. */
import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { clearedSessionCookie } from "./auth.server.ts";
import { endSession, sessionOf } from "./result.server.ts";

/**
 * Ends this browser's session. In OIDC mode the server's session ends too; the cookie is cleared even when
 * that call fails. In password mode, rotating the signing secret is what ends all of them.
 */
export const signOut = createServerFn({ method: "POST" }).handler(async ({ context }) => {
  await endSession(context);
  setResponseHeader("set-cookie", clearedSessionCookie(getRequest().url));
});

/** The signed-in user's email, from the session cookie, with no call to the server; `null` in password mode. */
export const currentUser = createServerFn({ method: "GET" }).handler(
  ({ context }): { email: string | null } => {
    const session = sessionOf(context);
    return { email: session?.mode === "oidc" ? session.email : null };
  },
);
