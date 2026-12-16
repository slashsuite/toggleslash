import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Step = { run?: string; "working-directory"?: string; "continue-on-error"?: boolean };
type Job = { steps: Step[]; "continue-on-error"?: boolean; if?: string };

const root = join(import.meta.dirname, "..");
function workflow(name: string) {
  return Bun.YAML.parse(readFileSync(join(root, ".github/workflows", name), "utf8")) as {
    on: unknown;
    jobs: Record<string, Job>;
  };
}

const checks = workflow("ci.yml").jobs.checks;
const gate = JSON.parse(readFileSync(join(root, "gate.json"), "utf8")) as Job;
const reporting = workflow("audit.yml");
const audit = reporting.jobs.audit;
if (!checks || !audit) throw new Error("Missing checks or audit job");

// Setup actions have no run command. Stub only the shell steps, without contacting the registry.
function commands(job: Job) {
  return job.steps.flatMap((step) => (step.run === undefined ? [] : [step.run.trim()]));
}

function passes(job: Job, exits: Record<string, number>) {
  return (
    job["continue-on-error"] === true ||
    job.steps.every(
      (step) =>
        step.run === undefined ||
        (exits[step.run.trim()] ?? 0) === 0 ||
        step["continue-on-error"] === true,
    )
  );
}

test("gate.json runs what CI's checks job runs, in the same order from the root", () => {
  for (const step of checks.steps) {
    if (step.run !== undefined) expect(step["working-directory"]).toBeUndefined();
  }
  expect(commands(gate)).toEqual(commands(checks));
});

test("advisories leave both gates green and test failures block both", () => {
  for (const job of [checks, gate]) {
    expect(commands(job)).not.toContain("bun run audit");
    expect(passes(job, { "bun run audit": 1, "bun audit": 1 })).toBe(true);
    expect(passes(job, { "bun run test": 1 })).toBe(false);
  }
});

test("daily and manual audits on main fail visibly on advisories", () => {
  expect(reporting.on).toEqual({ schedule: [{ cron: "37 5 * * *" }], workflow_dispatch: null });
  expect(audit.if).toBe("github.ref == 'refs/heads/main'");
  expect(commands(audit)).toEqual(["bun install --frozen-lockfile", "bun run audit"]);
  expect(passes(audit, {})).toBe(true);
  expect(passes(audit, { "bun run audit": 1 })).toBe(false);
});
