# API overview

The server (`apps/server`) speaks JSON over HTTP. Its contract is the OpenAPI 3 document it serves at
`/openapi/v1.json`, and the copy committed at [`apps/server/openapi/v1.json`](../apps/server/openapi/v1.json).
Read that file for request and response shapes, error codes and every route; this page says what the
routes are for and who may call them. The committed copy is generated, and a test fails when it differs
from what the server serves (see `AGENTS.md`, invariant 6).

## Authentication

Each kind of credential is accepted only where its routes say so. Each goes in an
`Authorization: Bearer <credential>` header.

| Credential | Set by | Accepted on |
| --- | --- | --- |
| Admin token | the server's `TOGGLESLASH_ADMIN_TOKEN` | `/api/v1` (the admin API) |
| Server SDK key (`tgl_server_…`) | `toggleslash keys create --kind server`, or the admin API | `/sdk/v1/ruleset`, `/sdk/v1/stream`, `/sdk/v1/evaluate`, `/sdk/v1/events` |
| Client SDK key (`tgl_client_…`) | `toggleslash keys create --kind client`, or the admin API | `/sdk/v1/changes`, `/sdk/v1/evaluate`, `/sdk/v1/events` |
| Scoped API token (`tgl_admin_…`) | `toggleslash tokens create`, or the admin API | the admin routes of its one project |
| Session token (`tgl_session_…`) | `POST /api/v1/sessions` with an OIDC ID token, when the server has `TOGGLESLASH_OIDC_ISSUER` and `TOGGLESLASH_OIDC_AUDIENCE` | the admin routes of the user's granted projects, by role |

A key is bound to one environment of one project. The server stores only a hash and a prefix of each key,
so a lost key cannot be shown again; create a new one and revoke the old one. The server never generates, stores or logs the admin token. `GET /health` takes no credential.

A client key never reads the ruleset or the stream. It may open `GET /sdk/v1/changes`, which says only that something
changed and carries no ETag, no flag key and no count. `evaluate` returns only each flag's value, its
variation index and its reason, never the rules, targets or salts behind them.

In an environment with **secure mode** on, a client-key `evaluate` must also send `signature`, the application server's
signature over the context's keys ([`sdk-browser.md`](sdk-browser.md#secure-mode)): none is a `403` `signature_required`,
one that does not verify a `403` `bad_signature`. `POST /api/v1/projects/{project}/environments/{env}/signing-key` makes
the environment's signing key and answers its private half once; the server keeps only the public half.
`PATCH .../environments/{env}` takes `secureMode`, which needs a signing key to turn on.

Any route that takes a credential can answer `429` with `Retry-After` in whole seconds and the error code `rate_limited`: an
IP has sent too many wrong credentials, or a key or an IP has reached its limit on evaluate, events or open streams. The numbers
are in [`self-hosting.md`](self-hosting.md#rate-limits).

## SDK read API (`/sdk/v1`)

| Method and path | What it does |
| --- | --- |
| `GET /sdk/v1/ruleset` | the environment's ruleset, with an `ETag`; send `If-None-Match` to get a `304` when it has not changed |
| `GET /sdk/v1/stream` | Server-Sent Events: a `connected` event, then a `changed` event per change, each carrying the ETag |
| `GET /sdk/v1/changes` | client key only. Server-Sent Events: a `connected` event, then a `changed` event per change, each with `{}` as its data and nothing about the ruleset. A browser calls `evaluate` again on `changed`; it has CORS, like `evaluate` and `events` |
| `POST /sdk/v1/evaluate` | evaluates the environment's flags for a context and returns each result (value, variation index, reason) |
| `POST /sdk/v1/events` | adds a batch of usage counts for the key's environment; counts only, never a context or a user |

The TypeScript server SDK ([`sdk.md`](sdk.md); what every server SDK must do is [`sdk-contract.md`](sdk-contract.md)) uses the ruleset, the stream and the events route.

A context, in `evaluate` and in the admin diagnostic route, is one of the two shapes of
[`evaluation.md`](evaluation.md#context): a single context, `{ "kind"?, "key", "attributes"? }` (no `kind` is
`user`), or a multi-context, `{ "kind": "multi", "contexts": { "<kind>": { "key", "attributes"? } } }`, where a
kind matches `[A-Za-z0-9._-]+` and is not `kind` or `multi`. Any other context is a `400`.

## Admin API (`/api/v1`)

All of these take the admin token; a scoped token or a user's session reaches some of them ([what each may reach](architecture.md#auth)). They cover projects, environments, flags (including archive and
restore, per-environment targeting and toggling, history and usage), SDK keys, segments and the project's
audit trail. The `toggleslash` CLI ([`packages/cli/README.md`](../packages/cli/README.md)) calls the routes
for projects, environments, flags, SDK keys, scoped tokens and users; the dashboard (`apps/web`) calls them for the flag list and
detail page, environments, keys, segments and the audit trail. The OpenAPI document lists every route.

A flag's targets, attribute clauses and rollouts take an optional `contextKind`, and a segment rule an optional
`rolloutContextKind`. A segment has `included` and `excluded` (user keys) and `includedContexts` and
`excludedContexts`, each a list of `{ "contextKind", "values" }` for keys of any kind. Creating a segment
without the two lists leaves them empty; a `PUT` without them keeps what is stored, and a `PUT` with them
replaces them. The ruleset carries each list only when it is not empty.

Every write is recorded in the audit trail, newest first, with the actor, the entity, the action and the
`before` and `after` state.


## Guard a percentage rollout

Suppose the fictional shop wants to try a new checkout for 25% of shoppers in
`prod`. Its monitor measures checkout errors and decides when to call the alarm.
ToggleSlash does not collect that signal, choose a threshold or schedule increases.

Set `BASE` to the server URL and `WRITE_TOKEN` to an expiring project token with
write permission for `shop`. This permission covers other writes in that project too.
Start with a boolean flag whose variations are `[true, false]`.

```sh
config="$BASE/api/v1/projects/shop/flags/checkout/environments/prod"
auth="Authorization: Bearer $WRITE_TOKEN"
version=$(curl -fsS -H "$auth" "$config" | jq -er .version)
guardId=$(curl -fsS -H "$auth" -H "If-Match: $version" "$config/guards" --json '{
  "on":true,"offVariation":1,"targets":[],"prerequisites":[],"rules":[],
  "fallthrough":{"rollout":{"variations":[
    {"variation":0,"weight":25000},{"variation":1,"weight":75000}
  ]}}
}' | jq -er .guardId)
```

This POST accepts the same whole config and version (body or `If-Match`) as PUT.
It requires a rollout in a rule or the fallthrough. A missing rollout returns 400.
For version 1 the response looks like
`{"guardId":"d98a3421-57af-43aa-9448-42bcbef9e9d1","guardedVersion":2}`.
Give the monitor that rollout's specific URL using the returned ID. On breach
it sends an authenticated POST with an empty body.

```sh
curl -fsS -X POST -H "$auth" "$config/guards/$guardId/alarm"
```

A 204 means the server restored the entire prior targeting as version 3 or
already handled this alarm. Retries never repeat the write. A later edit,
a replacement guard, an unknown guard ID, a mismatched config or a now-invalid saved reference
returns 409 without changing targeting. A missing flag or environment returns
404. Each replacement guard protects only its own version and saves the
targeting immediately before it. Look for `guarded` and `restored` events
in the flag config audit trail.
