/** Password sign-in is the Worker's POST /sign-in, and OIDC sign-in its /auth routes (`auth.server.ts`), because they run with no session to check. */
import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { clearedSessionCookie } from "./auth.server.ts";
import type { Access } from "./grants.ts";
import { accessOf, endSession, sessionOf } from "./result.server.ts";

/**
 * Ends this browser's session. In OIDC mode the server's session ends too; the cookie is cleared even when
 * that call fails. In password mode, rotating the signing secret is what ends all of them.
 */
export const signOut = createServerFn({ method: "POST" }).handler(async ({ context }) => {
  await endSession(context);
  setResponseHeader("set-cookie", clearedSessionCookie(getRequest().url));
});

/** The signed-in person's email and role per project (`accessOf`), read once per navigation by the root route. */
export const currentAccess = createServerFn({ method: "GET" }).handler(
  ({ context }): Promise<Access> => accessOf(sessionOf(context)),
);
