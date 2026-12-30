# ToggleSlash: repo conventions

ToggleSlash is a source-available feature flag service. The engine evaluates flags, and the CLI
and dashboard manage them. See the [architecture](docs/architecture.md) for the system design.

**Evaluation is specified once and implemented per language.** [`docs/evaluation.md`](docs/evaluation.md)
is normative and `fixtures/evaluation/` is its executable form. A change to evaluation changes the spec,
the vectors and every implementation together, and nothing in it may depend on one language's runtime.

## The gate

CI uses GitHub-hosted `ubuntu-latest` runners and read-only tokens on fork pull requests.
The workflow check forbids self-hosted runners and permits only `push`, `pull_request`,
`schedule`, `workflow_dispatch` and `workflow_call` triggers.

Run from the worktree root. On a fresh worktree, install dependencies first.

```bash
bun install --frozen-lockfile
bun scripts/check-workflows.ts .github/workflows/*.yml
bun run typecheck
bun run lint
bun run format:check
bun run parity:check
bun run parity:check:commits
bun run test
```

Use `bun run format` to fix formatting. Lint rules are errors, so fix the code and keep the
rule enabled. Include an issue number with each TODO, for example `TODO(#123)`.

Run `bun run audit` manually to check locked dependencies for known advisories. The separate
`audit.yml` workflow runs daily at 05:37 UTC and on manual dispatch on `main`. Findings fail that
workflow without blocking pull requests.

[`gate.json`](gate.json) lists CI's `checks` commands in order.
`scripts/gate-json.test.ts` fails when the two differ.

`bun run parity:check` validates [`docs/feature-parity.json`](docs/feature-parity.json) against the
repository: every `yes` or `partial` has evidence, every evidence target exists, and every API route,
CLI command and dashboard route is claimed by a capability. `bun run parity` regenerates
[`docs/feature-parity.md`](docs/feature-parity.md); commit both. A `feat` commit must change the JSON,
and CI enforces that with `bun run parity:check:commits`. Competitor cells are a coarse, dated
reading of public pages, not a claim of vendor parity; refresh them when a release or comparison
matters.

Server changes require a working .NET SDK. Without it, the root scripts warn that they skipped
`apps/server` and a green local run covers only the TypeScript projects. CI fails when the SDK
is missing. Use the root scripts or `bun scripts/moon.ts run <target>` for .NET tasks.

For changes to `apps/web`, run these commands in order. Playwright replaces the Worker build
output, so run the dry run before either end-to-end browser suite.

```bash
bun run build                     # moon run :build  (every project's build task: web, cli, and the C# projects)
(cd apps/web && bunx cf deploy --prebuilt --dry-run)
bun run test:e2e                  # moon run :test-e2e  (Playwright: web; web builds with the e2e env; and the `e2e` project, which needs the .NET SDK)
```

Run `bun run test:e2e` for changes to the server, CLI, SDK or engine as well. Run
`bun run test:stack` for changes to the dashboard, example, SDK stream or a contract shared
by the dashboard and server. The container check runs in CI.

Read the relevant reference section for your task.

- Find a project, its tests or its dependency conventions in [Product and workspace](docs/contributor-reference.md#product-and-workspace).
- Check a server change, install the SDK or diagnose a skipped .NET task in [.NET setup and checks](docs/contributor-reference.md#net-setup-and-checks).
- Run a single target, change task inputs or diagnose a cache result in [Moon tasks and caching](docs/contributor-reference.md#moon-tasks-and-caching).
- Set up Playwright or run the cross-language or stack suite in [Browser and cross-language tests](docs/contributor-reference.md#browser-and-cross-language-tests).
- Check the container or update dependency pins in [Container checks and dependency updates](docs/contributor-reference.md#container-checks-and-dependency-updates).
- Add a generator or test project, or handle temporary files in [Generated files and test scratch space](docs/contributor-reference.md#generated-files-and-test-scratch-space).

## SDKs in `sdks/`

`sdks/<lang>` is where a server SDK per language goes (Python, Go, Java, C#, Ruby to start), each built from
[`docs/sdk-authoring/PROMPT.md`](docs/sdk-authoring/PROMPT.md); see [`sdks/README.md`](sdks/README.md).
They are **not** in the gate above: `.moon/workspace.yml` lists the projects explicitly, so nothing under
`sdks/` is a moon project. Each has its own workflow, `.github/workflows/sdk-<lang>.yml`,
which runs on a change to the fixtures, the contract, the test-service protocol or the harness too. So such a
change must keep every `sdks/*` green, and a pull request with one red is not merged.

For SDK conformance, use `bun run conformance -- --service "<command>"` or `--service-url`.
See the [test-service protocol and coverage table](docs/sdk-test-service.md).

## Cloudflare, domains and publishing are human steps

Pushing a container image to a registry is a human step too. The dashboard's one route is the custom domain
`flags.madangryscientist.com`, chosen by the maintainer, behind Cloudflare Access; `apps/web/cloudflare.config.ts` turns
off `workersDev` and `previewUrls` so nothing else reaches the Worker. The deploy and its six Worker secrets are in
[`docs/dashboard-hosting.md`](docs/dashboard-hosting.md); a real deploy (`cf deploy` without `--dry-run`,
`wrangler secret put`), any other route or domain, and the first npm publish each wait for the maintainer's yes.
The maintainer registers domains, configures the npm release environment and its secret, and creates
release tags. The maintainer approves first staged npm releases with 2FA and then configures trusted
publishing. Get maintainer approval before naming another product address in any file.

For a version bump, a tarball build or a release, read [npm packaging and releases](docs/contributor-reference.md#npm-packaging-and-releases).

## Landing

- Code changes land through pull requests; nobody pushes to `main`. Branch, gate, rebase on
  `origin/main`, push, open the PR.
- The maintainer squash-merges after the required `gate` check passes on the PR head and any
  applicable SDK workflows pass. The `gate` check waits on `checks`, `changes`, `apps`, `e2e`,
  `stack` and `container`. Skipped jobs are allowed by the workflow.
- Commit subjects are Conventional Commits: `<type>(<scope>): <subject>`, with type one of `feat fix
  docs chore refactor test perf build ci style revert`. The squash keeps the subject.
- Stage files by name or `git add -A`; never `git commit -am` (it drops new files).
- A change to what the product does, where it runs or its licence updates `FACTS.md` in the same pull request, and
  moves its "Checked against" line to the current `origin/main` sha and date. Sites cite its fact ids, so an id is never
  reused for a different fact: remove a line that stops being true, or move it to Planned.
- No `Co-Authored-By` trailer and no AI attribution line, in a commit or a pull request.

## Invariants

1. **Exit codes are a contract.** `toggleslash` exits 0 on success, 2 on a usage error.
2. **The CLI writes through `process.stdout` / `process.stderr`**, not `console` (the lint bans it
   outside `scripts/`).
3. **UI is composed from `@hackcove/ui-react`.** A custom style or component is a flag, not a fix; a
   reusable gap is filed against the hackcove repo. Keep the Catppuccin credit comment in each
   `styles.css`.
4. **A secret is read from the environment, never from the tree.** The server
   never generates, stores or logs the admin token, stores an SDK key or a scoped API token only as a hash and a prefix,
   and keeps an environment's signing key only as its public half (the private half is answered once, by
   `POST .../environments/{env}/signing-key`).
5. **Migrations are additive and generated; never hand-write one.** In
   `apps/server`, `dotnet ef` writes the migration, its designer file and the model snapshot in
   `ToggleSlash.Server/Data/Migrations`, from the worktree root:
   `dotnet tool restore`, then `dotnet ef migrations add <Name> --project apps/server/ToggleSlash.Server`.
   The tool is pinned in `.config/dotnet-tools.json`. The server applies them at startup in one
   transaction, so a change SQLite cannot make inside one (a table rebuild) fails there, which is one
   more reason to stay additive. A model change with no migration fails startup.
6. **`apps/server/openapi/v1.json` is generated, never hand-edited.** A test fails when it differs
   from what the server serves at `/openapi/v1.json`. After an API change, regenerate it with
   `TOGGLESLASH_UPDATE_OPENAPI=1 dotnet test apps/server/ToggleSlash.Server.Tests` and commit the
   result. The TypeScript clients generate from or check against this file.
7. **A client key never reads the ruleset, and `evaluate` never returns rule data.** `GET /sdk/v1/ruleset` is
   server-key only and carries rules, targets and salts; `GET /sdk/v1/stream` is server-key only and carries ETags; a client key may open `GET /sdk/v1/changes`, which carries no ETag and no flag data (every event's data is `{}`); `POST /sdk/v1/evaluate` (either key, with `POST /sdk/v1/events` and `GET /sdk/v1/changes`, the only routes with
   CORS) answers `value`, `variationIndex` and `reason` and nothing it was configured with, and with a client key it answers only
   flags marked visible to client keys (`clientVisible`, false for a new flag); a hidden `flagKey` is the same `404` as a missing one.
   In an environment with secure mode on, a client-key `evaluate` also needs a `signature` over the context's keys
   (`docs/sdk-browser.md`, "Secure mode"), or it is a `403`; a server key never needs one. `events` stores counts only
   (`flag_usage_daily`), never a context, a context key or any end-user data.
