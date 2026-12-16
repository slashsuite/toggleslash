# Releasing the npm packages

ToggleSlash is in alpha. Any release can break existing callers. The following
policy would take effect with a maintainer-approved 1.0.0 release.

## Proposed compatibility policy

All seven packages share one version. Choose the largest change required by
any package relative to the last stable release.

- **Major** for an incompatible change, such as removing an export, requiring
  a new option, dropping a supported runtime or peer version, or changing a documented
  fallback, exit code or JSON field in a way that breaks callers.
- **Minor** for compatible additions, such as a new command or an optional
  setting that preserves existing behavior when omitted. Deprecate here and
  wait for a major release to remove the old API.
- **Patch** for compatible corrections that restore documented behavior.
  A fix that requires callers to change still needs a major release.

The proposed contract covers exported values and TypeScript types at each
library entry point, plus the behavior below. Package names share the
`@slashsuite/` scope. Each dependency in the last column must match the
release version exactly in the archive.

| Package | Public surface | Internal dependency |
| --- | --- | --- |
| `toggleslash-engine` | Ruleset creation, context normalization, [evaluation](evaluation.md), results, reasons, errors and engine identity | None |
| `toggleslash-sdk` | [Server client](sdk.md), options, hooks, readiness, fallback and shutdown, Node signing via `signContext`, and the exported `./shared` helpers | `toggleslash-engine` |
| `toggleslash-sdk-browser` | [Browser client](sdk-browser.md), bootstrap, cached reads, identification, change notifications and shutdown | `toggleslash-sdk` |
| `toggleslash-sdk-openfeature-web` | `ToggleSlashWebProvider`, context changes, signing, resolution mapping and configuration events | `toggleslash-sdk-browser` |
| `toggleslash-sdk-otel` | `createTracingHooks`, [event and attribute names](tracing.md), meanings and opt-in defaults for context ID and value | `toggleslash-sdk` |
| `toggleslash-sdk-openfeature` | `ToggleSlashProvider`, context mapping, typed resolutions, reasons and errors | `toggleslash-sdk` |
| `toggleslash` | [CLI](../packages/cli/README.md) commands, arguments, options, configuration, JSON output and exit codes | None (bundled) |

Each library exports its root. Only the server SDK also exports a subpath.
Unexported files and the wording of human-readable CLI messages are outside
this contract. It applies only to these npm packages.

## Before a release

1. Have the maintainer confirm the public surface, including whether to
   support all `@slashsuite/toggleslash-sdk/shared` helpers and whether to
   keep the server HTTP API outside this npm compatibility policy.
   Resolve any open API or dependency decisions before tagging.
2. Run the repository checks and `bun run test`. With .NET and Chromium
   available, run `bun run test:e2e` and `bun run test:stack`. Check the
   [checkout example](../apps/example/README.md#swap-openfeature-providers-at-startup)
   with the in-memory and ToggleSlash providers. Only startup should change.
   The same server checkout awaits a flag for each shopper. The browser sets
   the shopper context before registration and reads synchronously. Verify
   the same expected decisions and that closing stops polling and streams.
3. Rehearse in a disposable copy with cached dependencies and the remote
   build cache disabled. Set the seven package versions and `ENGINE_VERSION`
   in `packages/engine/src/index.ts` to the candidate version and refresh
   `bun.lock`. Run `bun scripts/pack.ts --out <temporary-directory>` with
   a fresh output directory. Inspect each archive's manifest against the
   table. Reject any `workspace:` reference. Check the root `dist/index.js`,
   the SDK's `dist/shared.js`, matching declarations and the CLI bin at
   `dist/index.js`.
4. In a fresh consumer outside the workspace, use `npm install --offline`
   with an empty cache. Pass explicit local paths to all seven archives and
   every peer archive, including transitive peers. Supply compatible versions
   of `@openfeature/core`, `@openfeature/server-sdk`, `@openfeature/web-sdk`
   and `@opentelemetry/api`. Check
   `npm ls --all` and each resolved path and version. Import the engine,
   server SDK, shared helpers, server provider and tracing hooks. Run
   `node_modules/.bin/toggleslash --help` and `--version`. Bundle the
   installed browser SDK and web provider for Chromium. With network access
   disabled and a synthetic response, check a bootstrap read through both
   and the provider's `CACHED` reason. Stop if any proof is missing.

## Publishing with maintainer approval

Prepare the coordinated version, engine constant and lockfile change in a
separate reviewed pull request. Repeat the checks on the release commit.
Obtain explicit maintainer approval before pushing the matching `v<version>`
tag. The [release workflow](../.github/workflows/release.yml) can publish
immediately.

Existing packages use npm trusted publishing with provenance. First versions
(including packages with only a staging placeholder) and packages depending
on staged versions go through `npm stage publish` using the npm environment's
`NPM_TOKEN`. The maintainer checks the staged names, versions and contents
under Staged Packages on npmjs.com, then approves dependencies first with
2FA. Configure trusted publishing for each new package with this repository,
`release.yml` and the `npm` environment before the next release.

Check all seven exact versions and their provenance on npm. Repeat the
consumer checks with those published versions. If a run stopped partway,
check what is public and what awaits approval before rerunning the same tag.
The workflow skips versions already public or awaiting approval. Correct a
published defect with a new version.
