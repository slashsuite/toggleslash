/** `POST /api/v1/sessions`: the server turns an ID token into a session, or says why not. */
import type { OidcSession, OidcSettings, SignInError } from "./oidc.server.ts";
import { errorParts, retryAfterSeconds } from "./http.server.ts";
import { CALL_TIMEOUT_MS, isRecord, trimSlash } from "./sealed.server.ts";

export type Exchanged = { session: OidcSession } | { error: SignInError; retry?: number };

/** `POST /api/v1/sessions` with the ID token, the Access headers and no bearer. */
export async function createSession(settings: OidcSettings, idToken: string): Promise<Exchanged> {
  let response: Response;
  try {
    response = await settings.fetch(`${trimSlash(settings.apiUrl ?? "")}/api/v1/sessions`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...(settings.access === undefined || settings.access === "half"
          ? {}
          : {
              "cf-access-client-id": settings.access.clientId,
              "cf-access-client-secret": settings.access.clientSecret,
            }),
      },
      body: JSON.stringify({ idToken }),
      redirect: "manual",
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    return { error: "failed" };
  }
  return refusal(response, await response.text().catch(() => ""));
}

function created(text: string): Exchanged {
  try {
    const body: unknown = JSON.parse(text);
    if (!isRecord(body) || !isRecord(body["user"])) return { error: "failed" };
    const { token } = body;
    const email = body["user"]["email"];
    const expiresAt = Date.parse(String(body["expiresAt"]));
    if (typeof token === "string" && typeof email === "string" && Number.isFinite(expiresAt)) {
      return { session: { token, email, expiresAt } };
    }
  } catch {
    // Falls through to the generic failure.
  }
  return { error: "failed" };
}

function rateLimited(response: Response): Exchanged {
  const retry = retryAfterSeconds(response.headers.get("retry-after"));
  return retry === undefined ? { error: "rate_limited" } : { error: "rate_limited", retry };
}

const KNOWN: Record<number, SignInError> = {
  403: "no_access",
  404: "oidc_off",
  503: "admin_token_unset",
};

function refusal(response: Response, text: string): Exchanged {
  if (response.status === 201) return created(text);
  if (response.status === 429) return rateLimited(response);
  const code = errorParts(text)?.code;
  if (code !== undefined && KNOWN[response.status] === code) return { error: code };
  return { error: response.status === 503 ? "issuer_unavailable" : "failed" };
}
