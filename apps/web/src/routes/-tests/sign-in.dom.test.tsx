import { screen } from "@testing-library/react";
import { getGlobalStartContext } from "@tanstack/react-start";
import { beforeEach, expect, test, vi } from "vitest";
import { render } from "#/test/render";
import { Route } from "../sign-in";

vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  getGlobalStartContext: vi.fn<typeof getGlobalStartContext>(),
}));

const PAGE = { route: Route, path: "/sign-in" };
const URL = "/sign-in?returnTo=%2F";

type Context = NonNullable<ReturnType<typeof getGlobalStartContext>>;

function withContext(context: Omit<Context, "nonce"> | undefined) {
  vi.mocked(getGlobalStartContext).mockReturnValue(
    context === undefined ? undefined : { ...context, nonce: "test" },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

test("plain http on another host says why and shows no form", async () => {
  withContext({ configProblems: [], insecureOrigin: true });
  await render(PAGE, { url: URL });
  expect(screen.getByText("Signing in cannot work over plain http")).toBeTruthy();
  expect(screen.getByText("Sign-in needs a secure address")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  expect(screen.queryByLabelText("Password")).toBeNull();
});

test("a secure origin shows the form", async () => {
  withContext({ configProblems: [], insecureOrigin: false });
  await render(PAGE, { url: URL });
  expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  expect(screen.queryByText("Signing in cannot work over plain http")).toBeNull();
});

test("missing configuration is named first, even over plain http", async () => {
  withContext({
    configProblems: [{ variable: "TOGGLESLASH_SESSION_SECRET", minimumLength: 32 }],
    insecureOrigin: true,
  });
  await render(PAGE, { url: URL });
  expect(screen.getByText("Nobody can sign in yet")).toBeTruthy();
  expect(screen.queryByText("Signing in cannot work over plain http")).toBeNull();
});

test("a client-side navigation, with no request context, shows the form", async () => {
  withContext(undefined);
  await render(PAGE, { url: URL });
  expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  expect(screen.queryByText("Signing in cannot work over plain http")).toBeNull();
});

test("OIDC mode: a link to the issuer and no password form", async () => {
  withContext({ configProblems: [], insecureOrigin: false, signInWith: "id.example.test" });
  await render(PAGE, { url: "/sign-in?returnTo=%2Fkeys%3Fproject%3Dshop" });
  const link = screen.getByRole("link", { name: "Sign in with id.example.test" });
  expect(link.getAttribute("href")).toBe("/auth/start?returnTo=%2Fkeys%3Fproject%3Dshop");
  expect(screen.queryByLabelText("Password")).toBeNull();
});

test.each([
  ["issuer_unavailable", "", "The issuer is unavailable, try again later."],
  ["no_access", "", /ask an admin/i],
  ["oidc_off", "", /TOGGLESLASH_OIDC_AUDIENCE/],
  ["admin_token_unset", "", /TOGGLESLASH_ADMIN_TOKEN/],
  ["rate_limited", "&retry=42", "Too many failed sign-ins. Try again in 42 seconds."],
  ["rate_limited", "", "Too many failed sign-ins. Try again later."],
  ["failed", "", "Signing in did not work. Try again."],
])("OIDC mode: the %s error%s says why", async (error, retry, text) => {
  withContext({ configProblems: [], insecureOrigin: false, signInWith: "id.example.test" });
  await render(PAGE, { url: `/sign-in?error=${error}${retry}&returnTo=%2F` });
  expect(screen.getByText(text)).toBeTruthy();
});

test("OIDC mode: a problem names the variable and what is wrong with it", async () => {
  withContext({
    configProblems: [{ variable: "TOGGLESLASH_OIDC_ISSUER", requirement: "must be an https URL" }],
    insecureOrigin: false,
    signInWith: "id.example.test",
  });
  await render(PAGE, { url: URL });
  expect(screen.getByText("Nobody can sign in yet")).toBeTruthy();
  expect(screen.getByText("TOGGLESLASH_OIDC_ISSUER")).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Sign in with/ })).toBeNull();
});
