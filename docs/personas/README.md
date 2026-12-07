# Personas

The readers that judge ToggleSlash work: a page it shows (the dashboard, or the product's marketing page), the
output and flags of the `toggleslash` command, and the documentation. They are made-up people for the users the
[README](../../README.md) describes: teams that run the server, developers who put the SDKs in their code, and
people who host it themselves. They are not research participants, and a vote from one is a model's guess at what
that person would say, not what a real person said.

There are five, an odd number, so a vote of all five always has a winner. Every persona runs on `opus`: the
`page` focus is judged from screenshots, and a model that refuses image calls cannot read them.

## Who the users are

| Who uses it | Covered by | Gap |
| --- | --- | --- |
| Owner: runs the server and the dashboard for a team | The operator | Nobody who runs it for many teams at once. |
| Developer: puts flags in TypeScript code | The TypeScript developer | Nobody on a front end framework other than plain browser code. |
| Developer: puts flags in Go, Python, Java, C# or Ruby | The polyglot developer | Nobody on a language without an SDK yet. |
| Operations: hosts it on their own infrastructure | The self-hoster | Nobody under a formal compliance review. |
| Expert lens | The flag expert | Judges the flag model and craft only; says nothing about whether a team would pick it. |

The gaps are prompts, not personas: nothing here has been invented to fill them. Add one only when a vote would be
judged unfairly without that person.

## The personas

The table is generated from [`personas.json`](personas.json). Do not edit it by hand.

<!-- personas:start -->
| Persona | Group | Model | Who | Looks for (page) | Looks for (cli) | Looks for (docs) |
| --- | --- | --- | --- | --- | --- | --- |
| The operator | Owner | opus | Runs ToggleSlash for one product team: owns the server, signs in to the dashboard most days and flips flags during a release. Wants a change to be quick, safe and easy to undo, and reads the audit trail when something goes wrong. | whether the flag list shows what is on in which environment at a glance, whether a toggle or a targeting change says what it will do before it saves, and whether the audit trail answers who changed what and when. | whether `toggleslash` flips a flag or makes a key in one command, whether the output says what changed, and whether a failure exits 1 with a message that says whether the server or the token is at fault. | whether the docs say how to run the server, make the first project, environment and flag, and hand keys to developers, without reading the architecture first. |
| The TypeScript developer | Developer | opus | Builds a Node service and a browser app in TypeScript and wires flags into both with the server SDK, the browser SDK and OpenFeature. Wants typed calls that never throw at runtime and a clear answer when a flag returns the default. | whether the flag detail page shows the key, variations and the reason a context got its value, so a surprising result can be traced from the code back to a rule. | whether `diagnose` explains why a flag is on for one context, and whether the CLI can be used in a script with stable output and exit codes. | whether `docs/sdk.md` and `docs/sdk-browser.md` get a first flag evaluated in minutes, whether the types and the fallback behaviour are plain, and whether secure mode is explained before it is needed. |
| The polyglot developer | Developer | opus | Works on services in Go, Python, Java, C# and Ruby beside a TypeScript front end. Expects every SDK to behave the same and to feel native to its language, and checks that a flag gives the same answer in each one. | whether the dashboard says nothing that only holds for one language, and whether a rule written there reads the same whichever SDK evaluates it. | whether the CLI is the same tool for every team, needs no TypeScript knowledge to use, and documents its commands and exit codes in one place. | whether `docs/sdk-contract.md` and `sdks/README.md` say what every SDK must do, whether each SDK's README shows the idiomatic first call, and whether the evaluation spec is the single source of truth. |
| The self-hoster | Operations | opus | Runs services on their own infrastructure and decides whether ToggleSlash goes on it. Reads the container, the data it keeps and the security story before anything else, and wants nothing that phones home. | whether the dashboard sign-in, the secrets it needs and what it can reach are plain, and whether an error page says what to check on the server. | whether the CLI can be pointed at a self-hosted server with one setting, and whether a token with too few rights gets a message that says so. | whether `docs/self-hosting.md` gets the container up with health checks, says what the SQLite file holds and how to back it up, and lists every environment variable, limit and header. |
| The flag expert | Expert lens | opus | Has run feature flags at scale with other services and knows targeting, segments, prerequisites, percentage rollouts and flag lifecycles well. Judges whether ToggleSlash gets the model right, not whether a team needs flags. | whether targets, rules, rollouts and the fallthrough read in the order they are evaluated, whether lifecycle stages help clean up old flags, and whether the page looks made for this job rather than a template. | whether the commands use the same words as the dashboard and the docs, and whether anything an expert expects to script is missing. | whether `docs/evaluation.md` is precise enough to implement from, whether bucketing and context kinds are fully specified, and whether the glossary terms are used the same way everywhere. |
<!-- personas:end -->

## Edit, add or remove

Everything lives in `personas.json`. Edit the file, then run:

```bash
bun scripts/personas.ts          # rewrites the table above
bun scripts/personas.ts --check  # exits 1 if the file is invalid or the table is stale
```

`bun run lint` runs `--check`, so a stale table or a broken file fails the gate.

* **Edit:** change `profile`, `focus`, `group` or `model` in place. Keep the `id` if a past vote names that persona.
* **Add or remove:** the file must keep exactly five personas. To add one, remove another first, or change the count
  in `scripts/personas.ts` in the same change and say why.
* **Focus:** each persona has exactly three focus keys, `page`, `cli` and `docs`. A missing or extra key fails the check.
* **New group or model:** add it to `groups` or `models` first.
* No real names, and no em or en dash in either file.

## Running a vote with them

With five readers and one vote each, a majority always exists, so no tie rule is needed. Every reader must still vote
on every item, or the count is not five. Say which models ran; a persona that refuses an image call is not a vote on
that item.
