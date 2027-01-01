# Hosting the dashboard

The dashboard (`apps/web`) runs as a Cloudflare Worker at `flags.madangryscientist.com`, a hostname the
maintainer chose. The maintainer has deployed it there, for the maintainer only: this page is how, and the
deploy is the maintainer's step, never a contributor's or a CI job's.

## What is in front

Two hostnames, each behind its own [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/)
application:

| Hostname | What it serves | Who Access lets in |
| --- | --- | --- |
| `flags.madangryscientist.com` | this Worker, the dashboard | the maintainer's own account, signing in with a one-time PIN |
| `toggleslash-admin.madangryscientist.com` | the C# server's admin API | only a service token, the one this Worker holds |

The admin API hostname also has a reverse proxy behind Access that passes only `/api/v1/*` and `/health`,
and the server behind it still wants the admin token. So every call the dashboard makes carries three
things: `CF-Access-Client-Id` and `CF-Access-Client-Secret` (the service token, for Access) and
`Authorization: Bearer <admin token>` (for the server). Without the service token Access answers 403; with
it but without the bearer the server answers 401. The dashboard shows either as "The admin API refused the
dashboard", which names the variables to check.

The dashboard's own [operator sign-in](self-hosting.md#dashboard-sign-in) stays behind Access: a request
needs both the Access login and the operator session.

`cloudflare.config.ts` serves the Worker only at that hostname: `workersDev` and `previewUrls` are off,
because a `*.workers.dev` URL would reach the Worker without passing Access. The route is a Worker custom
domain, so the first deploy creates its DNS record.

The SDK routes are on a third hostname that this page does not change.

## The Worker's secrets

Six, all set on the Worker, none in the repository:

| Secret | What it is |
| --- | --- |
| `TOGGLESLASH_API_URL` | `https://toggleslash-admin.madangryscientist.com` |
| `TOGGLESLASH_ADMIN_TOKEN` | the admin token the server was started with |
| `TOGGLESLASH_OPERATOR_PASSWORD` | the password on the sign-in page (16 characters or more) |
| `TOGGLESLASH_SESSION_SECRET` | signs the session cookie (32 characters or more) |
| `TOGGLESLASH_ACCESS_CLIENT_ID` | the Access service token's client id |
| `TOGGLESLASH_ACCESS_CLIENT_SECRET` | the Access service token's client secret |

**With OIDC sign-in** ([how](self-hosting.md#sign-in-with-oidc-instead)), add `TOGGLESLASH_OIDC_ISSUER`,
`TOGGLESLASH_OIDC_CLIENT_ID` and, for a confidential client, `TOGGLESLASH_OIDC_CLIENT_SECRET`, and delete
`TOGGLESLASH_ADMIN_TOKEN` and `TOGGLESLASH_OPERATOR_PASSWORD`: the Worker then calls the admin API with each
person's own session token, and the server still keeps its own admin token. Register
the dashboard's origin followed by `/auth/callback` as the redirect URI, and set the server's
`TOGGLESLASH_OIDC_AUDIENCE` to the same client id. The server's per-IP rate limit then sees the Worker's
address for every person. An expired or revoked session the server still recognises and a valid ID token
without a subject or verified email both return `401` without using up that shared limit. Unknown sessions
and ID tokens that fail signature, issuer, audience or lifetime checks still count.

Each person then sees only what their role on the project allows. The Worker reads their roles from
`GET /api/v1/sessions/current` once per page change. A viewer reads flags, targeting and segments as text, with
no control that changes them. An editor changes flags, targeting and segments. Only a project admin sees the
SDK keys page and creates, renames or deletes environments, makes a signing key or turns secure mode on or off.
If the roles cannot be read (any failure but a 401, which ends the session), the dashboard is read-only on every
project and says so until the next page change reads them again. The server still checks every call against the
role, so a hidden control is for clarity, not the guard. With the operator password there are no roles: the
operator can do everything. Users and grants are managed with `toggleslash users`; the dashboard has no page for them.

The two Access values go together: with only one of them set, the dashboard refuses to call the admin API
and shows that it is not configured, naming both. With neither set it calls without Access headers, which
is how local runs, `bun run stack` and the tests work.

## Shipping it

For both cf and Wrangler, export
`CLOUDFLARE_API_TOKEN` (a token that can edit Workers and the zone's DNS) and `CLOUDFLARE_ACCOUNT_ID`
in the shell first.

Deploy first, with the `deploy` script, which builds and deploys. It is the one way the dashboard ships:

```bash
cd apps/web
bun run deploy
```

The first deploy creates the Worker from `cloudflare.config.ts` (so `workersDev` and `previewUrls` are off from
the start) and attaches `flags.madangryscientist.com`. Until its secrets are set it fails closed: nobody
can sign in.

Then set each secret from `apps/web`, giving the value on standard input, either typed at wrangler's
prompt or piped from wherever you keep it. Never put a value on the command line, and never print one.
Each `secret put` deploys a new version of the Worker with that secret:

```bash
cd apps/web
bun run secret TOGGLESLASH_API_URL
bun run secret TOGGLESLASH_ADMIN_TOKEN
bun run secret TOGGLESLASH_OPERATOR_PASSWORD
bun run secret TOGGLESLASH_SESSION_SECRET
bun run secret TOGGLESLASH_ACCESS_CLIENT_ID
bun run secret TOGGLESLASH_ACCESS_CLIENT_SECRET
```

Setting the secrets before the first deploy would make `secret put` create a placeholder Worker outside
this configuration, so deploy first. After the secrets are in, check that the hostname asks for the
Access login, and that after the operator sign-in the flag list loads. Later deploys keep the secrets.

To check a change without deploying anything, `bunx cf deploy --prebuilt --dry-run`
validates the output of the root `bun run build` without credentials. CI checks the same output. That build
goes through the moon cache and names a placeholder commit (40 zeros), so never deploy it. `bun run deploy`
makes its own build.

## Checking what is live

Every page's head carries `<meta name="build-commit" content="<sha>">`, the commit the Worker was built
from (`-dirty` when the tree had uncommitted changes). It is not shown on the page. To read the live commit:

```bash
curl -s https://flags.madangryscientist.com/ | grep -o '<meta name="build-commit"[^>]*>'
```

After each production deploy, from a clean checkout of the commit you deployed, run the smoke check. It
retries for up to two minutes while the edge catches up, and fails if the live page names another commit:

```bash
cd apps/web
SMOKE_BASE_URL=https://flags.madangryscientist.com SMOKE_EXPECT_COMMIT=$(git rev-parse HEAD) \
  bun run playwright test --project smoke
```

The live hostname is behind Cloudflare Access, so the smoke needs a service token in
`SMOKE_ACCESS_CLIENT_ID` and `SMOKE_ACCESS_CLIENT_SECRET` (read them from the secret store, never print them).
The token must be added to the dashboard's Access policy first; a request without it is answered with the
Access login, not the page. Without `SMOKE_EXPECT_COMMIT` the smoke only checks that the meta is present
and well formed.

Any other route or domain, and every real deploy, waits for the maintainer's yes.
