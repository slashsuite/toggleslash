import { beforeEach, describe, expect, test, vi } from "vitest";

const worker = vi.hoisted(() => ({ env: {} as Record<string, string> }));
const start = vi.hoisted(() => ({
  request: new Request("https://dash.test/"),
  headers: [] as [string, string][],
}));

vi.mock("cloudflare:workers", () => worker);
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => start.request,
  setResponseHeader: (name: string, value: string) => start.headers.push([name, value]),
}));

const { sealSession } = await import("./oidc.server.ts");
const { signSession } = await import("./auth.server.ts");
const { adminApi, seams } = await import("./env.server.ts");
const { SessionEnded } = await import("./client.server.ts");
const { mutate } = await import("./result.server.ts");
const { requireSession } = await import("./session-middleware.ts");

const SECRET = "s".repeat(32);
const ROOT = "root-admin-token-never-sent";
const USER_TOKEN = "user-session-token";

const OIDC_ENV = {
  TOGGLESLASH_OIDC_ISSUER: "https://id.test",
  TOGGLESLASH_OIDC_CLIENT_ID: "dash",
  TOGGLESLASH_SESSION_SECRET: SECRET,
  TOGGLESLASH_API_URL: "https://api.test",
  TOGGLESLASH_ADMIN_TOKEN: ROOT,
};

type Next = (options?: { context?: unknown }) => Promise<unknown>;
const serverHalf: unknown = requireSession.options.server;
type ServerHalf = (options: { next: Next }) => Promise<unknown>;
const isServerHalf = (value: unknown): value is ServerHalf => typeof value === "function";
function server(options: { next: Next }): Promise<unknown> {
  if (!isServerHalf(serverHalf)) throw new Error("requireSession has no server half");
  return serverHalf(options);
}

function apiOf(made: ReturnType<typeof adminApi>) {
  if (!made.ok) throw new Error("no api");
  return made.api;
}

async function oidcCookie(): Promise<string> {
  const value = await sealSession(SECRET, {
    token: USER_TOKEN,
    email: "ada@example.test",
    expiresAt: Date.now() + 60_000,
  });
  return `toggleslash_session=${value}`;
}

function at(path: string, cookie?: string) {
  start.request = new Request(`https://dash.test${path}`, {
    headers: cookie === undefined ? {} : { cookie },
  });
}

async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("did not throw");
}

beforeEach(() => {
  worker.env = { ...OIDC_ENV };
  start.headers = [];
});

describe("requireSession, server half", () => {
  test("signed out: a 401 and the handler never runs", async () => {
    at("/_serverFn/abc");
    const next = vi.fn<Next>();
    const error = await thrown(() => server({ next }));
    expect(error).toBeInstanceOf(Response);
    expect(error).toMatchObject({ status: 401 });
    expect(next).not.toHaveBeenCalled();
  });

  test("a password-mode cookie is signed out in OIDC mode", async () => {
    at("/_serverFn/abc", `toggleslash_session=${await signSession(SECRET, Date.now())}`);
    const error = await thrown(() => server({ next: vi.fn<Next>() }));
    expect(error).toMatchObject({ status: 401 });
  });

  test("signed in: the handler gets the user's session in its context", async () => {
    at("/_serverFn/abc", await oidcCookie());
    const next = vi.fn<Next>(async () => "done");
    expect(await server({ next })).toBe("done");
    expect(next).toHaveBeenCalledWith({
      context: { session: { mode: "oidc", token: USER_TOKEN, email: "ada@example.test" } },
    });
    expect(start.headers).toEqual([]);
  });

  test("a session the server ended, on a server function: the cookie cleared and a 401", async () => {
    at("/_serverFn/abc", await oidcCookie());
    const error = await thrown(() => server({ next: () => Promise.reject(new SessionEnded()) }));
    expect(error).toMatchObject({ status: 401 });
    expect(start.headers).toEqual([
      ["set-cookie", expect.stringMatching(/^toggleslash_session=;.*Max-Age=0/)],
    ]);
  });

  test("a session the server ended, while rendering a page: the cookie cleared and a 303 to sign-in", async () => {
    at("/flags/a?project=shop", await oidcCookie());
    const error = await thrown(() => server({ next: () => Promise.reject(new SessionEnded()) }));
    expect(error).toMatchObject({
      options: { href: "/sign-in?returnTo=%2Fflags%2Fa%3Fproject%3Dshop", statusCode: 303 },
    });
    expect(start.headers).toEqual([
      ["set-cookie", expect.stringMatching(/^toggleslash_session=;.*Max-Age=0/)],
    ]);
  });

  test("any other error goes through as it is, and the cookie stays", async () => {
    at("/_serverFn/abc", await oidcCookie());
    const boom = new Error("boom");
    expect(await thrown(() => server({ next: () => Promise.reject(boom) }))).toBe(boom);
    expect(start.headers).toEqual([]);
  });
});

describe("admin calls in OIDC mode", () => {
  test("with no user session, nothing is sent and the root token is never used", async () => {
    const seen: string[] = [];
    seams.fetch = async (url) => {
      seen.push(url);
      return new Response("[]", { status: 200 });
    };
    expect(adminApi()).toMatchObject({ ok: false, failure: { kind: "unconfigured" } });
    expect(seen).toEqual([]);
  });

  test("carry the user's token and never the root token, even when it is set", async () => {
    const seen: (string | null)[] = [];
    seams.fetch = async (_url, init) => {
      seen.push(new Headers(init.headers).get("authorization"));
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    };
    await apiOf(
      adminApi({ mode: "oidc", token: USER_TOKEN, email: "ada@example.test" }),
    ).projects();
    expect(seen).toEqual([`Bearer ${USER_TOKEN}`]);
    expect(seen.join()).not.toContain(ROOT);
  });

  test("a 401 to the user's token ends the session instead of answering a failure", async () => {
    seams.fetch = async () =>
      new Response(JSON.stringify({ error: { code: "unauthorized", message: "m" } }), {
        status: 401,
      });
    const context = { session: { mode: "oidc", token: USER_TOKEN, email: "ada@example.test" } };
    expect(
      await thrown(() =>
        mutate(context, async (api) => {
          await api.projects();
        }),
      ),
    ).toBeInstanceOf(SessionEnded);
  });

  test("a missing API URL is the OIDC unconfigured failure", () => {
    delete worker.env["TOGGLESLASH_API_URL"];
    const made = adminApi({ mode: "oidc", token: USER_TOKEN, email: "e" });
    expect(made).toMatchObject({ ok: false, failure: { kind: "unconfigured", signIn: "oidc" } });
  });
});
