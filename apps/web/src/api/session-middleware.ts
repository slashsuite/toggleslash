/**
 * The dashboard's protection. `src/start.ts` registers this as global function middleware, so it runs
 * before the validator and the handler of every `createServerFn`, including any added later, on a call
 * from the browser and on one made while rendering a page. It opens the session cookie once and hands the
 * session to the handler through the middleware context; the token never goes back to the browser.
 */
import { createMiddleware } from "@tanstack/react-start";
import { redirect } from "@tanstack/react-router";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { clearedSessionCookie, readSession } from "./auth.server.ts";
import { SessionEnded } from "./client.server.ts";
import { authSecrets } from "./env.server.ts";
import { signInPath } from "./return-path.ts";

const signInFirst = (): Response =>
  new Response("Sign in first.", { status: 401, headers: { "content-type": "text/plain" } });

export const requireSession = createMiddleware({ type: "function" })
  .client(async ({ next }) => {
    try {
      return await next();
    } catch (error) {
      // The session ran out while the page was open: a whole-page load, which the Worker sends to sign-in.
      if (error instanceof Response && error.status === 401 && typeof window !== "undefined") {
        const { pathname, search } = window.location;
        window.location.assign(signInPath.to(`${pathname}${search}`));
      }
      throw error;
    }
  })
  .server(async ({ next }) => {
    const request = getRequest();
    const session = await readSession(request, authSecrets(), Date.now());
    if (session === null) throw signInFirst();
    try {
      return await next({ context: { session } });
    } catch (error) {
      if (!(error instanceof SessionEnded)) throw error;
      // The server refused the user's session token: it ended or was revoked. The cookie goes on this first
      // 401, because the server counts every 401 against this address.
      setResponseHeader("set-cookie", clearedSessionCookie(request.url));
      const url = new URL(request.url);
      if (url.pathname.startsWith("/_serverFn/")) throw signInFirst();
      // Rendering a page: the router answers this redirect as the page's 303, with the cleared cookie.
      throw redirect({ href: signInPath.to(`${url.pathname}${url.search}`), statusCode: 303 });
    }
  });
