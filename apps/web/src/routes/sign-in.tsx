import {
  Button,
  Callout,
  CenteredLayout,
  Field,
  Input,
  Stack,
  Text,
  TextLink,
} from "@hackcove/ui-react";
import { createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { getGlobalStartContext } from "@tanstack/react-start";
import { safeReturnPath } from "#/api/return-path";

/** Why an OIDC sign-in did not work, as `/auth/callback` and `/auth/start` report it. */
const ERRORS = [
  "issuer_unavailable",
  "no_access",
  "oidc_off",
  "admin_token_unset",
  "rate_limited",
  "failed",
] as const;
type SignInError = (typeof ERRORS)[number];

interface SignInSearch {
  returnTo: string;
  failed?: true | undefined;
  error?: SignInError | undefined;
  retry?: number | undefined;
}

const isSignInError = (value: unknown): value is SignInError =>
  ERRORS.some((error) => error === value);

/** The copy for each error. Nothing here comes from the issuer or the server: no token, code or secret. */
function errorText(error: SignInError, retry: number | undefined): ReactNode {
  switch (error) {
    case "issuer_unavailable":
      return "The issuer is unavailable, try again later.";
    case "no_access":
      return "Your account has no access to this dashboard. Ask an admin to add you.";
    case "oidc_off":
      return (
        <>
          Sign-in is off on the server. Set <code>TOGGLESLASH_OIDC_ISSUER</code> and{" "}
          <code>TOGGLESLASH_OIDC_AUDIENCE</code> on the server.
        </>
      );
    case "admin_token_unset":
      return (
        <>
          The server has no admin token, so it signs nobody in. Set{" "}
          <code>TOGGLESLASH_ADMIN_TOKEN</code> on the server.
        </>
      );
    case "rate_limited":
      return retry === undefined
        ? "Too many failed sign-ins. Try again later."
        : `Too many failed sign-ins. Try again in ${retry} seconds.`;
    default:
      return "Signing in did not work. Try again.";
  }
}

export const Route = createFileRoute("/sign-in")({
  validateSearch: (raw: Record<string, unknown>): SignInSearch => ({
    returnTo: safeReturnPath(raw["returnTo"]),
    failed: raw["failed"] === undefined ? undefined : true,
    error: isSignInError(raw["error"]) ? raw["error"] : undefined,
    retry:
      typeof raw["retry"] === "number" && Number.isInteger(raw["retry"]) && raw["retry"] >= 0
        ? raw["retry"]
        : undefined,
  }),
  // Whole-page loads reach this page, with the Worker's answer. A client-side navigation has none and
  // shows the form, which is no weaker: the POST is what checks, and it lands back here on a full load.
  loader: () => {
    const ctx = getGlobalStartContext();
    return {
      problems: ctx?.configProblems ?? [],
      insecure: ctx?.insecureOrigin ?? false,
      signInWith: ctx?.signInWith,
    };
  },
  component: SignIn,
});

function SignIn() {
  const { problems, insecure, signInWith } = Route.useLoaderData();
  const { returnTo, failed, error, retry } = Route.useSearch();
  if (signInWith !== undefined && problems.length > 0) return <OidcProblems problems={problems} />;
  if (problems.length > 0) {
    return (
      <CenteredLayout title="Sign-in is not configured">
        <Callout tone="warn" title="Nobody can sign in yet">
          <Stack gap="xs">
            <Text>
              Set these Worker secrets (in <code>apps/web/.dev.vars</code> when running locally):
            </Text>
            {problems.map((problem) => (
              <Text key={problem.variable}>
                <code>{problem.variable}</code>, at least{" "}
                {"minimumLength" in problem ? problem.minimumLength : 32} characters.
              </Text>
            ))}
          </Stack>
        </Callout>
      </CenteredLayout>
    );
  }
  if (insecure) {
    return (
      <CenteredLayout title="Sign-in needs a secure address">
        <Callout tone="warn" title="Signing in cannot work over plain http">
          <Stack gap="xs">
            <Text>
              This page was opened over plain http at an address other than localhost, so your
              browser would drop the session cookie and send you straight back here.
            </Text>
            <Text>
              Open the dashboard over <code>https</code>, or at <code>localhost</code> on the
              machine that runs it.
            </Text>
          </Stack>
        </Callout>
      </CenteredLayout>
    );
  }
  if (signInWith !== undefined) {
    return <OidcSignIn issuer={signInWith} returnTo={returnTo} error={error} retry={retry} />;
  }
  return (
    <CenteredLayout title="Sign in to ToggleSlash">
      {/* A plain form: the Worker answers the POST with the cookie and a redirect. */}
      <form method="post" action="/sign-in">
        <Stack gap="sm">
          {failed === true && (
            <Callout tone="danger" title="That did not work">
              <Text>Check the password and try again.</Text>
            </Callout>
          )}
          <input type="hidden" name="returnTo" value={returnTo} />
          <Field label="Password">
            <Input
              name="password"
              type="password"
              autoComplete="current-password"
              required
              autoFocus
            />
          </Field>
          <Button type="submit">Sign in</Button>
        </Stack>
      </form>
    </CenteredLayout>
  );
}

type Problem = { variable: string } & ({ requirement: string } | { minimumLength: number });

/** OIDC mode, misconfigured: each variable and what is wrong with it, never its value. */
function OidcProblems({ problems }: { problems: readonly Problem[] }) {
  return (
    <CenteredLayout title="Sign-in is not configured">
      <Callout tone="warn" title="Nobody can sign in yet">
        <Stack gap="xs">
          <Text>
            Fix these Worker variables (in <code>apps/web/.dev.vars</code> when running locally):
          </Text>
          {problems.map((problem) => (
            <Text key={problem.variable}>
              <code>{problem.variable}</code>{" "}
              {"requirement" in problem
                ? problem.requirement
                : `must be at least ${problem.minimumLength} characters`}
              .
            </Text>
          ))}
        </Stack>
      </Callout>
    </CenteredLayout>
  );
}

interface OidcSignInProps {
  issuer: string;
  returnTo: string;
  error: SignInError | undefined;
  retry: number | undefined;
}

/** OIDC mode: a link to the issuer, and why the last attempt failed. */
function OidcSignIn({ issuer, returnTo, error, retry }: OidcSignInProps) {
  return (
    <CenteredLayout title="Sign in to ToggleSlash">
      <Stack gap="sm">
        {error !== undefined && (
          <Callout tone="danger" title="That did not work">
            <Text>{errorText(error, retry)}</Text>
          </Callout>
        )}
        {/* A plain link: the Worker's /auth/start answers with the redirect to the issuer. */}
        <TextLink href={`/auth/start?returnTo=${encodeURIComponent(returnTo)}`}>
          Sign in with {issuer}
        </TextLink>
      </Stack>
    </CenteredLayout>
  );
}
