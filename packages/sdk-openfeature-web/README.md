# @slashsuite/toggleslash-sdk-openfeature-web

An [OpenFeature](https://openfeature.dev) web provider over the ToggleSlash browser SDK
(`@slashsuite/toggleslash-sdk-browser`). It is for `@openfeature/web-sdk`, the static-context paradigm
(`runsOn: "client"`). It evaluates nothing itself: the provider makes a browser client from OpenFeature's context, the
server evaluates, and every answer is `client.detail(...)` mapped to OpenFeature's `ResolutionDetails`. For the
server-side provider see `@slashsuite/toggleslash-sdk-openfeature`.

```sh
npm install @slashsuite/toggleslash-sdk-openfeature-web @slashsuite/toggleslash-sdk-browser @openfeature/web-sdk @openfeature/core
```

## Start-up

Code that already reads flags through OpenFeature does not change. Only the provider line does:

```ts
import { OpenFeature } from "@openfeature/web-sdk";
import { ToggleSlashWebProvider } from "@slashsuite/toggleslash-sdk-openfeature-web";

await OpenFeature.setContext({ targetingKey: "user-42", plan: "pro" });
// was: await OpenFeature.setProviderAndWait(new InMemoryProvider(flags));
await OpenFeature.setProviderAndWait(
  new ToggleSlashWebProvider({ url: "https://flags.example.com", clientKey: "tgl_client_..." }),
);

const enabled = OpenFeature.getClient().getBooleanValue("new-checkout", false);
```

The options are the browser SDK's `BrowserClientOptions` (`url`, `clientKey`, `fetch`, `clock`, `bootstrap`,
`pollIntervalMs`, `requestTimeoutMs`, `sendUsage`, `onError`; see [`docs/sdk-browser.md`](https://github.com/slashsuite/toggleslash/blob/main/docs/sdk-browser.md)),
without `context` and `signature`, which come from OpenFeature's context, plus `sign` (below).

## Lifecycle

- `initialize(context)` maps the context, signs it when `sign` is given, makes the browser client and waits for its
  first answer or failure. It never rejects: when the first evaluate failed, flags answer the default with
  `PROVIDER_NOT_READY` (or a bootstrap value, below) until an evaluate succeeds. Until `initialize` settles,
  OpenFeature itself answers `PROVIDER_NOT_READY` without asking the provider.
- `OpenFeature.setContext(...)` calls `onContextChange`, which maps and signs the new context and sends one evaluate
  for it (`client.identify`). OpenFeature shows `RECONCILING` meanwhile, and the old values keep serving until the new
  answer arrives.
- When the server says flags changed and the new answer differs, the provider emits `ConfigurationChanged` with
  `flagsChanged`: the sorted keys whose value, variation or reason changed.
- `OpenFeature.close()` closes the browser client: the change signal and the timers stop and pending usage counts are sent.

## Context

`targetingKey` becomes the context's `key`; every other entry becomes an attribute of the same name. A `Date` becomes
its ISO 8601 string. The context's kind is `user`. A missing or empty `targetingKey` makes no client and sends no
evaluate: every flag answers the default with reason `ERROR` and `TARGETING_KEY_MISSING` until a context with a key
arrives.

`variant` is the served variation's index as a string (`"0"`), and is left out when none was served.

## Reasons and errors

The same tables as the server provider's
([README](https://github.com/slashsuite/toggleslash/blob/main/packages/sdk-openfeature/README.md#reasons)), less
`OVERRIDE`, which the browser SDK never answers:

| SDK reason | OpenFeature reason |
| --- | --- |
| `OFF` | `DISABLED` |
| `TARGET_MATCH`, `RULE_MATCH` | `TARGETING_MATCH` |
| `FALLTHROUGH` | `DEFAULT` |
| `PREREQUISITE_FAILED` | `PREREQUISITE_FAILED` (the provider's own reason) |
| `ERROR` | `ERROR` |

On an `ERROR` reason the `errorMessage` is the SDK's own code.

| SDK code | OpenFeature `errorCode` |
| --- | --- |
| `NOT_READY` | `PROVIDER_NOT_READY` |
| `FLAG_NOT_FOUND` | `FLAG_NOT_FOUND` |
| `TYPE_MISMATCH` | `TYPE_MISMATCH` |
| `INVALID_CONTEXT` | `INVALID_CONTEXT` |
| `MALFORMED_FLAG`, `MALFORMED_SEGMENT` | `PARSE_ERROR` |
| `SEGMENT_NOT_FOUND`, `PREREQUISITE_CYCLE`, `PREREQUISITE_DEPTH_EXCEEDED`, `EVALUATION_FAILED` | `GENERAL` |

## Bootstrap values are `CACHED`

OpenFeature serves the default for any resolution that carries an error code, so a bootstrap value answered as
`NOT_READY` would never reach the caller. So, before the first answer, a flag that has a bootstrap value of the
requested type resolves to that value with reason `CACHED` and no error code. A flag with no bootstrap value answers
the default with `PROVIDER_NOT_READY`, and a bootstrap value of another type answers `TYPE_MISMATCH`. As above,
OpenFeature asks the provider only once `initialize` has settled, so a bootstrap value shows when the first evaluate
failed (or the server is slow to answer a later one for the first time).

## Secure mode: `sign`

In an environment with secure mode on, a client-key evaluate needs a signature over the context, made by the
application's server (`signContext` in the server SDK). Pass `sign`: the provider calls it with every OpenFeature
context that has a `targetingKey`, before each `initialize` and context change, and sends what it returns.

The server must sign the user its own session names, never a user the browser asks for: an endpoint that signs any
`targetingKey` it is sent lets anyone read any user's flags, and secure mode is then worth nothing.

```ts
new ToggleSlashWebProvider({
  url: "https://flags.example.com",
  clientKey: "tgl_client_...",
  // A same-origin route that signs the signed-in user's context, which the server reads from the session cookie.
  sign: async () => (await fetch("/flag-signature", { credentials: "same-origin" })).text(),
});
```

Without `sign` no signature is sent. A `sign` that throws is reported to `onError` and the context is sent unsigned
(so a secure-mode server refuses it).

## When the server is down

The provider keeps the browser SDK's behaviour: the last answer keeps serving, and a start with the server down
answers `PROVIDER_NOT_READY`, or a bootstrap value as `CACHED`, until an evaluate succeeds. See the guarantees in
[`docs/sdk.md`](https://github.com/slashsuite/toggleslash/blob/main/docs/sdk.md#guarantees).

## What it does not do

- No multi contexts: OpenFeature's context maps to one `user` context.
- No `track`, no `flagMetadata`, no hooks.
- No `ConfigurationChanged` for the first answer: OpenFeature announces that one as `READY`. A flag that changes after
  it, through the server or a new context, is announced.
- It does not run on the server: use `@slashsuite/toggleslash-sdk-openfeature` there.
