# ToggleSlash

Feature flags you can run yourself. Source available under the Elastic License 2.0. The dashboard has a chosen
hostname behind Cloudflare Access and a documented deploy ([`docs/dashboard-hosting.md`](docs/dashboard-hosting.md)).

Every feature, with where it lives in the source: [FEATURES.md](FEATURES.md).

> **Status: alpha.** Changing fast. Expect breaking changes between versions. You can run ToggleSlash on your own machine or server:
> a C# server keeps flags in SQLite and serves an admin API and the SDK routes, a `toggleslash` command
> manages flags over that admin API, a dashboard manages them in a browser, a TypeScript server SDK evaluates flags in your process,
> and a browser SDK evaluates them in a web page through the server. Server SDKs for Python, Go, Java, C# and Ruby live under
> [`sdks/`](sdks/README.md). Every admin API write is recorded in an audit trail, and the server counts how often each flag variation is served per day
> (counts only, never an end user's context). Evaluation follows the spec in
> [`docs/evaluation.md`](docs/evaluation.md). The maintainer's own dashboard runs behind Cloudflare Access; there is no public hosted service. The CLI and five TypeScript libraries are published on npm at 0.2.0. The OpenFeature web provider awaits its first release. See the [proposed 1.0 compatibility policy](docs/releasing.md).
>
> The product page is [slashslash.build/toggleslash](https://slashslash.build/toggleslash).

- [Quickstart](docs/quickstart.md): start the server, create a flag with the CLI, read it from the SDK. About five minutes.
- [Feature parity](docs/feature-parity.md): what ToggleSlash and the main competing products offer, capability by capability.
- [API overview](docs/api.md): the routes and who may call them. The OpenAPI document is [`apps/server/openapi/v1.json`](apps/server/openapi/v1.json).
- [Getting started](docs/getting-started.md): the parts the quickstart leaves out, including the dashboard.
- [Self-hosting](docs/self-hosting.md): the server as a container, with backups and upgrades.
- [Glossary](GLOSSARY.md): the words the code, the docs and the tickets use.

## Layout

| Path | What it is |
| --- | --- |
| `packages/engine` | flag evaluation |
| `fixtures/evaluation` | the language-neutral test vectors every implementation must pass |
| `packages/cli` | the `toggleslash` command: manage projects, environments, flags and SDK keys over the admin API |
| `packages/sdk` | the TypeScript server SDK (`@slashsuite/toggleslash-sdk` on npm, published by `release.yml`) |
| `packages/sdk-browser` | the browser SDK: the server evaluates for one context, the SDK caches the answer and follows changes (`@slashsuite/toggleslash-sdk-browser` on npm) |
| `packages/sdk-openfeature` | an OpenFeature provider over the server SDK (`@slashsuite/toggleslash-sdk-openfeature` on npm) |
| `packages/sdk-openfeature-web` | an OpenFeature web provider over the browser SDK (`@slashsuite/toggleslash-sdk-openfeature-web`, packaged for npm) |
| `packages/sdk-otel` | puts the server SDK's evaluations and the ruleset hash on OpenTelemetry traces (`@slashsuite/toggleslash-sdk-otel` on npm) |
| `packages/sdk-conformance` | the SDK conformance harness: runs the shared scenarios and vectors against any server SDK's test service |
| `sdks/` | server SDKs for Go, Python, Java, C# and Ruby, each with its own CI workflow (see [`sdks/README.md`](sdks/README.md)) |
| `apps/web` | the dashboard: TanStack Start on Cloudflare Workers; flag list, toggle, create and archive, a flag detail page (metadata, targeting editor, history, usage), and pages for environments, SDK keys, segments and the audit trail, over the server's admin API |
| `apps/server` | the C# server (ASP.NET Core, .NET 10): owns flag data and the API |
| `apps/example` | a fictional shop checkout on the server and browser SDKs, used by `bun run stack` |
| `apps/server/ToggleSlash.Evaluation` | flag evaluation in C#, to the same spec and vectors as the engine; the server's `POST /sdk/v1/evaluate` uses it |
| `packages/e2e` | the cross-language end-to-end test: the real server, CLI and SDK on localhost (`bun scripts/moon.ts run e2e:test-e2e`; needs the .NET SDK) |

## Develop

```bash
bun install
bun run toggleslash --version
bun run typecheck && bun run lint && bun run format:check && bun run test
bun run stack
```

`bun run stack` starts the real server, a seeded shop, the dashboard and a small example app on your machine, on loopback, with throwaway secrets, and stays up until Ctrl-C. It needs the .NET SDK. See [`apps/example`](apps/example/README.md).

`apps/server` needs the .NET SDK (10.0.402, `global.json`); without one the root scripts skip it and say so.

See [`AGENTS.md`](AGENTS.md) for the full gate and [`CONTRIBUTING.md`](CONTRIBUTING.md) for how to
send a change. [`docs/`](docs) has the rest of the documentation, including the [architecture](docs/architecture.md).

## Licence

Elastic License 2.0, see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
