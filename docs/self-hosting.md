# Self-hosting

The C# server (`apps/server`) ships as a container image you build yourself. Nothing is published:
there is no image on any registry, and no hosted server runs. The dashboard
(`apps/web`) is not containerised; it runs on Cloudflare Workers at a chosen hostname behind Cloudflare Access,
deployed by the maintainer as [`dashboard-hosting.md`](dashboard-hosting.md) describes. This page is about the server, plus
[what the dashboard needs before anyone can sign in](#dashboard-sign-in).

What you get: one container running one process, a SQLite file in a Docker volume, and the admin
API and SDK routes on port 8080. The image runs as a non-root user (the base image's `app`, UID
1654), has a `HEALTHCHECK` on `/health`, and holds no secret: the admin token is read from the
environment when the container starts.

## Run

You need Docker with the Compose plugin and this repository.

```bash
export TOGGLESLASH_ADMIN_TOKEN="$(openssl rand -hex 32)"   # keep it; the dashboard and CLI need the same value
docker compose up -d --build --wait
curl http://127.0.0.1:8080/health                            # {"status":"ok","version":"0.0.0"}
```

`compose.yaml` refuses to start without `TOGGLESLASH_ADMIN_TOKEN`. Instead of exporting it you can
put `TOGGLESLASH_ADMIN_TOKEN=...` in a `.env` file next to `compose.yaml`; `.env` is git-ignored.
The server never generates, stores or logs the token. Without it the whole admin API answers 503
`admin_token_unset`, and that includes scoped tokens that are otherwise live.

Terraform and CI should not hold that token. Give each one a scoped token instead: one project, `read` or `write`,
expiring in 1 to 365 days (`toggleslash tokens create`, which takes the root token; see
[the architecture](architecture.md#auth) for what each may reach). A `write` token can create and revoke its project's SDK
keys, and a `read` token can list them, so treat both as you would the admin token, within that project. The server stores
only a hash and a prefix; the plain token is shown once. There is no rotation: create a new one, then revoke the old.

People can sign in with your OIDC provider instead of sharing the admin token. Set `TOGGLESLASH_OIDC_ISSUER` to the
provider's issuer URL (HTTPS; the server reads `<issuer>/.well-known/openid-configuration` and the keys it names) and
`TOGGLESLASH_OIDC_AUDIENCE` to the client id the ID tokens are issued for. The server needs no client secret. Then add each
person by email and give them a role per project with the root token (`POST /api/v1/users`,
`PUT /api/v1/users/{email}/grants/{project}`); only a person you added, with a verified email and at least one grant, can
sign in. A session lasts 12 hours. Unset either setting to turn sign-in off: that also ends every session at once. The roles are in [the architecture](architecture.md#auth).

Compose publishes the port on `127.0.0.1` only, because the server speaks plain HTTP and the admin
token and SDK keys travel in headers. To expose it, put a TLS-terminating reverse proxy in front and
leave the published port on loopback.

Point the CLI at it:

```bash
bun run toggleslash config set-url http://127.0.0.1:8080
bun run toggleslash config set-token < token-file    # or TOGGLESLASH_URL / TOGGLESLASH_TOKEN
```

The image's build context is the repository root (`docker build -f apps/server/Dockerfile .`), and `.dockerignore` keeps `node_modules`, `bin`, `obj`,
every `*.db` file and the other apps out of it.

| Setting | Where | Meaning |
| --- | --- | --- |
| `TOGGLESLASH_ADMIN_TOKEN` | environment, required by `compose.yaml` | the root admin token for `/api/v1`; scoped tokens are created through the API and live in the database |
| `TOGGLESLASH_OIDC_ISSUER` | environment, optional | the OIDC issuer URL users sign in with; with it or the next one unset, sign-in is off (`POST /api/v1/sessions` answers 404) |
| `TOGGLESLASH_OIDC_AUDIENCE` | environment, optional | the OIDC client id an ID token must be issued for |
| `TOGGLESLASH_DB_PATH` | environment, `/data/toggleslash.db` in the image | the SQLite file; keep it on the `/data` volume |
| `TOGGLESLASH_RULESET_RETENTION_DAYS` | environment, optional, default `90` | how long a replaced ruleset is kept for lookup by its hash (`.../rulesets/{hash}`, `diagnose --etag`, the dashboard page), counted from when a newer one took its place; `0` keeps every one and the table grows without limit; anything but a whole number stops the server at startup |

To set anything else, such as the rate limits below, add a line under `environment:` in `compose.yaml`.

Stop it with `docker compose down`, which keeps the data. `docker compose down -v` also deletes the
volume, and with it every flag: do that only when you mean it.

## Backup

Everything the server knows is in one SQLite file, `/data/toggleslash.db`, in the `toggleslash-data`
volume. The server image has two commands beside the server itself, `backup` and `verify`. Each runs in
place of the server and exits; anything else as the first argument starts the server as usual.

**Online backup, the usual way.** `backup <out-file>` copies the database while the server runs and keeps
serving. It uses SQLite's `VACUUM INTO` on a connection of its own, which reads one consistent snapshot and
does not block the server's writes. It writes a new file only: it refuses an out file that already exists,
and creates the out file's directory when there is none. The copy is one file (no `-wal` or `-shm` beside
it), and it is verified (below) before it is kept; a copy that fails is removed and the command exits 1.
On success it prints the out path, its size in bytes and the latest migration it holds, and exits 0.

```bash
backup="toggleslash-$(date +%Y%m%d-%H%M%S).db"
docker compose exec server dotnet ToggleSlash.Server.dll backup "/data/backups/$backup"
docker compose cp "server:/data/backups/$backup" "./$backup"
docker compose exec server rm "/data/backups/$backup"
```

The copy is written into the volume first, because the command runs inside the container, then copied out
and removed, so the volume does not fill with old backups. A daily backup from the host's crontab, run from
the directory that holds `compose.yaml` (here `/srv/toggleslash`; `%` must be escaped in a crontab):

```cron
15 3 * * * mkdir -p /var/backups/toggleslash && cd /srv/toggleslash && b="toggleslash-$(date +\%Y\%m\%d).db" && docker compose exec -T server dotnet ToggleSlash.Server.dll backup "/data/backups/$b" && docker compose cp "server:/data/backups/$b" "/var/backups/toggleslash/$b" && docker compose exec -T server rm "/data/backups/$b"
```

A backup contains SDK key hashes, so treat it as sensitive.

**Cold backup, the fallback.** If the server will not start, or the online backup fails, stop the server and
copy the volume's contents:

```bash
backup="toggleslash-backup-$(date +%Y%m%d-%H%M%S)"
docker compose stop server
docker compose cp server:/data/. "./$backup"
docker compose start server
```

`$backup` holds `toggleslash.db` (and, only after an unclean stop, its `-wal` and `-shm` files, which belong
with it), and an empty `backups` directory once an online backup has run. Each cold backup gets its own directory,
so a later one never mixes files with an earlier one.

**Verify a file** with `verify <file>`. It checks a copy of the file (with its `-wal`, when there is one beside it)
in the container's temp directory, so it never writes beside the file and needs room for one more copy. It passes the
file (prints `ok <latest migration>`, exits 0) when SQLite's `integrity_check` finds it intact and every migration it
records is one this version of the server knows. Otherwise it prints `fail` and the reason and exits 1, a missing file included. A file from a
newer server fails here, because an older server is not promised to run on it (see Upgrade).

**Restore** into the stopped server's volume. First verify the online backup with the image you are about to
start, in a throwaway container that does not start the server:

```bash
backup="toggleslash-20261211.db"    # the file to restore, in the current directory
docker compose run --rm --no-deps -v "$PWD/$backup:/restore/toggleslash.db:ro" server \
  verify /restore/toggleslash.db
```

To verify a cold backup directory, mount the directory, so a `-wal` beside the file is checked with it:
`-v "$PWD/$backup:/restore:ro"`, then `verify /restore/toggleslash.db`.

Then copy it in. `docker compose cp` would write the file as root, and the server runs as UID 1654, so copy
and `chown` in one throwaway container instead. An online backup is one file, so it replaces
`toggleslash.db` and the old `-wal` and `-shm` files go:

```bash
docker compose stop server
docker compose run --rm --no-deps --user 0 --entrypoint bash \
  -v "$PWD/$backup:/backup/toggleslash.db:ro" server \
  -c 'rm -f /data/toggleslash.db* && cp /backup/toggleslash.db /data/ && chown -R 1654 /data'
docker compose start server
```

To restore a cold backup directory, mount the directory instead and copy all of it:
`-v "$PWD/$backup:/backup:ro"` and `-c 'rm -f /data/toggleslash.db* && cp -a /backup/. /data/ && chown -R 1654 /data'`.

There is no restore command and no backup or restore route in the API: a restore is always this cold copy
into a stopped server, and a full copy of the data is reachable only from a shell on the host.

`docker compose start server` returns before the server answers, so a request in the first second can get
`Connection reset by peer`. Retry `curl -fsS http://127.0.0.1:8080/health` until it answers, or wait until
`docker compose ps server` shows `healthy`, before you check the restored flags.

## Upgrade

Migrations apply when the server starts. All pending migrations run in a single transaction, so a
failed upgrade leaves the file as it was and the server does not start; read the container's logs
(`docker compose logs server`). Migrations are additive, and there is no downgrade: an older image
is not promised to run against a newer database.

```bash
# back up first (see Backup), then:
git pull
docker compose up -d --build --wait
curl http://127.0.0.1:8080/health
```

If an upgrade has to be undone, restore the backup (above) and start the previous version of the code.

## Dashboard sign-in

The dashboard has one operator and no user table. It keeps nothing about a session: sign-in needs two
Worker secrets, set by hand on the Worker. The other four secrets (the admin API's address and token, and
the Cloudflare Access service token) are in the table below; [`dashboard-hosting.md`](dashboard-hosting.md)
has the whole deploy. Set these after the Worker's first deploy, as that page says: before it, `secret put`
creates a placeholder Worker outside `cloudflare.config.ts`.

```bash
cd apps/web
password="$(openssl rand -base64 24)"
echo "$password"                                             # keep it; it is what you type at sign-in
printf '%s' "$password" | bun run secret TOGGLESLASH_OPERATOR_PASSWORD
openssl rand -hex 32 | bun run secret TOGGLESLASH_SESSION_SECRET
```

| Secret | Minimum length | Meaning |
| --- | --- | --- |
| `TOGGLESLASH_OPERATOR_PASSWORD` | 16 characters | the password on the sign-in page |
| `TOGGLESLASH_SESSION_SECRET` | 32 characters | signs the session cookie (HMAC-SHA256) |
| `TOGGLESLASH_API_URL` | none | the admin API's base URL |
| `TOGGLESLASH_ADMIN_TOKEN` | none | the admin token the server was started with |
| `TOGGLESLASH_ACCESS_CLIENT_ID` | none | the Cloudflare Access service token's client id, when the admin API is behind Access |
| `TOGGLESLASH_ACCESS_CLIENT_SECRET` | none | its client secret; set both Access values or neither |

**It fails closed.** With the password or the session secret unset or too short, nobody can sign in: the sign-in page names the
variable (never its value), every other page redirects to it, and every server function answers 401.

**A session lasts 12 hours**, then you sign in again. The cookie holds an expiry and a signature, is
`HttpOnly` and `SameSite=Lax`, and is `Secure` everywhere except a loopback host. Over plain http on any other
host a browser drops a `Secure` cookie, so there the sign-in page says to open the dashboard over https or on
localhost, and shows no form.

- **Signing out** clears the cookie in that browser. A copy of the cookie taken earlier stays valid until
  it expires, because the server keeps no list of sessions.
- **Rotating `TOGGLESLASH_SESSION_SECRET` ends every session at once.** That is the way to cut off a
  cookie you think has leaked. Changing the password alone does not end a session.

**Nothing counts failed attempts**, so sign-in itself does not slow down someone guessing. Two things
stand against that: the 16-character minimum (a long random password, as above, is out of reach of
guessing), and a rate limit you add yourself. When you route the dashboard publicly, add a
[Cloudflare rate limiting rule](https://developers.cloudflare.com/waf/rate-limiting-rules/) on `POST`
requests to the path `/sign-in`. It is an operator step, done in the Cloudflare dashboard.

### Sign in with OIDC instead

The dashboard can sign people in through your OIDC provider in place of the one operator password. Each
person then works as themselves, with the role the server gave them on each project. Set these three on
the Worker:

| Variable | Meaning |
| --- | --- |
| `TOGGLESLASH_OIDC_ISSUER` | the issuer URL, the same one the server has; https, or http on a loopback host only |
| `TOGGLESLASH_OIDC_CLIENT_ID` | the dashboard's client id at the provider |
| `TOGGLESLASH_OIDC_CLIENT_SECRET` | optional: the client secret, for a confidential client |

With the issuer and the client id both set, OIDC mode is on. With either unset, the password sign-in
above works as before.

- At the provider, make a client for the code flow with PKCE, with the redirect URI
  `<the dashboard's origin>/auth/callback`.
- On the server, `TOGGLESLASH_OIDC_AUDIENCE` must equal the Worker's client id, and the issuer must be the
  same. The server must still have `TOGGLESLASH_ADMIN_TOKEN`: without it, it answers sign-in with 503.
- Add each person with `toggleslash users add` and give them a role with `toggleslash users grant`. A
  person with no account gets "no access" after the provider signs them in.
- In OIDC mode the Worker no longer needs `TOGGLESLASH_OPERATOR_PASSWORD` or
  `TOGGLESLASH_ADMIN_TOKEN`, and never reads the admin token: each admin call carries the signed-in
  person's own session token. `TOGGLESLASH_SESSION_SECRET` is still required: it encrypts the session
  cookie, which holds that token and never shows it to the browser. The password form is gone and
  `POST /sign-in` answers 404.
- A session ends when the server ends it (12 hours, sign-out, or the user removed). The next page load
  then goes to sign-in, and the next call from an open page answers 401.
- The server's per-IP rate limit sees the Worker's address for every person, so everyone shares one
  limit for wrong credentials. When it trips, the page says how many seconds to wait.

## Limits

**Run exactly one server process on a database file.** The server is built for it, and the current
limits all follow from that:

- Do not scale the service (`docker compose up --scale server=2`) and do not start a second
  container on the same volume. SQLite's write lock keeps the file consistent, but the
  Server-Sent Events stream (`GET /sdk/v1/stream`) is held in memory by the process that took the
  write, so SDKs connected to another process would not hear of a change until they poll.
- There is no high availability. A restart is a short outage, during which SDKs keep serving from
  the last ruleset they fetched.
- The volume is local to one Docker host. Back it up as above.

**SQLite on one host is the store for this version.** A backup taken with the server running, a `verify`
check and a restore drill make that enough: the drill runs in the server's tests against a live writer in WAL
mode. What that means when things go wrong:

- **Losing the host loses the changes since the last backup**, and nothing else. Run the backup as often
  as you can afford to lose changes; the daily cron line above loses at most a day.
- **While the server is down, SDKs keep serving their last ruleset.** The server SDK, the browser SDK and
  the two OpenFeature providers keep the flags they last had during an outage and pick up changes once the
  server is back (`packages/e2e/test/outage.test.ts`). An outage stops flag changes, not flag answers.
- **Postgres and high availability are later options**, not part of this version.

## Headers, body size and timeouts

The server and the dashboard set these themselves; there is nothing to configure.

**Response headers.** Every answer from the server, errors and the event stream included, carries
`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and `X-Frame-Options: DENY`. Admin API answers
(`/api/...`) also carry `Cache-Control: no-store`. The ruleset keeps its `ETag` and its `304`. The dashboard sends the
same three on every answer, redirects and the sign-in page included, `Cache-Control: no-store` on everything but its
hashed static files, and a `Content-Security-Policy`: `default-src 'self'`, scripts and styles from the page itself
plus a nonce made fresh for each response, and `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`,
`object-src 'none'`. No inline script or style runs without that nonce.

**HSTS is yours to set.** Neither the server nor the dashboard sends `Strict-Transport-Security`, because neither
terminates TLS. Set it at the proxy or on the Cloudflare zone, once you are sure the host will serve HTTPS for good.

**Body size.** A request body over 1 MiB is refused with a `413` and the usual error body, before the route sees it.
`POST /sdk/v1/events` is held to 128 KiB. A chunked body is counted as it arrives, so it cannot get past the cap.

**Timeouts.**

| What | Limit | When it is hit |
| --- | --- | --- |
| a request, from routing to the end of its handler | 30 seconds | `504` with code `request_timeout` |
| reading the request headers | 30 seconds | `408`, and the connection is closed |
| an idle keep-alive connection | 2 minutes | the connection is closed |

`GET /sdk/v1/stream` and `GET /sdk/v1/changes` have **no** request timeout: they are open for hours and says nothing between changes except a
keep-alive comment every 25 seconds. The data-rate floor for a request body is ASP.NET's default (240 bytes a second
after a five second grace).

A request timeout is cooperative. It cancels the request's token, and a handler that does not look at it runs to
completion and answers as it would have: no `504` is sent. Every route that reads or writes the database passes the
token to its queries, so a slow query on any of them, an admin route included, is stopped at 30 seconds and answered
with the `504`. A write is one statement or one transaction, so a stopped write is never half done; but a write that
saves just before the limit can still answer `504`, so read the resource before you retry a write that timed out.
Those two streams are the only routes that are exempt.

## Rate limits

The limits are always on, and there is no setting that turns them off. A variable takes a positive integer; anything
else, an empty value included, stops the server at startup with an error naming the variable.

| Limit | Default | Variable | Counted per |
| --- | --- | --- | --- |
| `POST /sdk/v1/evaluate` | 6000 a minute | `TOGGLESLASH_RATE_LIMIT_EVALUATE_PER_MINUTE` | SDK key |
| `POST /sdk/v1/events` | 600 a minute | `TOGGLESLASH_RATE_LIMIT_EVENTS_PER_MINUTE` | SDK key |
| wrong credentials, on any route that takes one | 30 a minute | `TOGGLESLASH_RATE_LIMIT_AUTH_FAILURES_PER_MINUTE` | client IP |
| open `GET /sdk/v1/stream` connections | 100 at once | `TOGGLESLASH_RATE_LIMIT_STREAMS_PER_KEY` | SDK key |
| open `GET /sdk/v1/changes` connections | 10 at once | `TOGGLESLASH_RATE_LIMIT_CLIENT_STREAMS_PER_IP` | client IP |
| open `GET /sdk/v1/changes` connections | 10000 at once | `TOGGLESLASH_RATE_LIMIT_CLIENT_STREAMS_PER_KEY` | SDK key |

Over a limit the answer is a `429` with `Retry-After` in whole seconds and the usual error body, code `rate_limited`.
A client key is shared by everyone using your app, so raise the evaluate and events numbers if a busy app reaches them.
The change signal is counted per IP because a client key is shared by every visitor of your app: a per-key cap
low enough to protect the server would lock out the 101st browser. Each visitor is held to a few connections by their
address, and the per-key number is only the ceiling on one key. A connection counts against both, and is refused
with the same `429` when either is full; set `TOGGLESLASH_TRUSTED_PROXIES` when the server is behind a proxy, or every
visitor shares the proxy's address. The per-minute limits are token buckets: a quiet client can spend a whole minute's allowance at once, then gets it
back evenly.

Once an IP has used its failures, it gets the `429` before its credential is looked at, even a correct one, on the
admin routes too. A request with no `Authorization` header is not a failure, and neither is the `503` for an unset
admin token. `GET /health` is never limited. A service still sending a revoked key, or a revoked or expired scoped
token, counts as failing, so it can lock out everything else on its IP: replace the credential before it expires.

With OIDC enabled, an unknown session counts toward the IP lockout, including one whose user was removed.
A revoked or expired session still in the database returns the same `401` without counting. With sign-in off,
all session tokens count. Malformed ID tokens and failures of signature, issuer, audience or lifetime checks
count. A token that passes those checks but lacks a subject or verified email returns `401` without counting.

Counts live in the server's memory and a restart resets them. The server tracks up to 100,000 IPs and 10,000 keys per
limit and forgets the stalest first, so rotating addresses cannot grow its memory without limit, though an address
pushed out that way starts again from a full allowance.

### Behind a proxy

The client IP is the address of the connection. **Behind a proxy that is not listed, that is the proxy's address, so
every client shares one IP, and one attacker sending wrong credentials locks out all of them.** List your proxies:

```bash
TOGGLESLASH_TRUSTED_PROXIES=10.0.0.5,10.0.0.6
```

It is a comma-separated list of IP addresses, not ranges, empty by default, and a value that is not an address stops the server. `X-Forwarded-For` is
believed only from a listed address, read from the right, stopping at the first address that is not listed, so a client
cannot name an IP of its choice. Your proxy must append to the header rather than pass along a client's alone. IPv6
clients are grouped by /64. Leave `ASPNETCORE_FORWARDEDHEADERS_ENABLED` unset: it makes ASP.NET believe the header from
anyone.

Docker can do the same to you with no proxy in sight: depending on the host's network setup, a published port can show
every client as the bridge's gateway address. If the limits trip for everyone together, that is the first thing to check.

## How this is tested

The `container` job in `.github/workflows/ci.yml` builds the image, brings the stack up, checks `/health`, that
the container runs as a non-root user and enforces the admin token, and runs the Backup section as written: the online
backup, the cold backup, `verify` on each, and the restore of each, with a flag changed before every restore and the
flags read back after it equal to the flags when that backup was taken. It also checks that a project survives a restart
and a restore into an empty volume, then runs `docker compose down -v`. It pushes nothing and uses a throwaway
token, not a repository secret.
