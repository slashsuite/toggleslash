import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function workflow(name: string) {
  const data = Bun.YAML.parse(readFileSync(join(root, ".github/workflows", name), "utf8"));
  if (!isRecord(data) || !isRecord(data.jobs)) throw new Error(`Missing jobs in ${name}`);
  return { on: data.on, jobs: data.jobs };
}

function readJob(job: unknown) {
  if (!isRecord(job) || !Array.isArray(job.steps)) throw new Error("Missing job steps");
  const steps: unknown[] = job.steps;
  const runs = steps.flatMap((step) => {
    if (!isRecord(step)) throw new Error("Invalid step");
    if (typeof step.uses === "string") return [];
    if (typeof step.run !== "string") throw new Error("Missing command");
    if (step["working-directory"] !== undefined) throw new Error("Expected a root command");
    return [{ command: step.run.trim(), optional: step["continue-on-error"] === true }];
  });
  return {
    condition: job.if,
    commands: runs.map((step) => step.command),
    passes(exits: Record<string, number>) {
      return (
        job["continue-on-error"] === true ||
        runs.every(({ command, optional }) => optional || (exits[command] ?? 0) === 0)
      );
    },
  };
}

const checks = readJob(workflow("ci.yml").jobs.checks);
const gate = readJob(JSON.parse(readFileSync(join(root, "gate.json"), "utf8")));
const reporting = workflow("audit.yml");
const audit = readJob(reporting.jobs.audit);

test("gate.json runs what CI's checks job runs, in the same order from the root", () => {
  expect(gate.commands).toEqual(checks.commands);
});

test("advisories leave both gates green and test failures block both", () => {
  for (const job of [checks, gate]) {
    for (const command of job.commands) expect(command).not.toMatch(/\bbun\s+(?:run\s+)?audit\b/);
    expect(job.passes({ "bun run audit": 1, "bun audit": 1 })).toBe(true);
    expect(job.passes({ "bun run test": 1 })).toBe(false);
  }
});

test("daily and manual audits on main fail visibly on advisories", () => {
  expect(reporting.on).toEqual({ schedule: [{ cron: "37 5 * * *" }], workflow_dispatch: null });
  expect(audit.condition).toBe("github.ref == 'refs/heads/main'");
  expect(audit.commands).toEqual(["bun install --frozen-lockfile", "bun run audit"]);
  expect(audit.passes({ "bun run audit": 1 })).toBe(false);
});

test("the command stub honors continue-on-error at both levels", () => {
  const step = { run: "bun run audit" };
  const failure = { "bun run audit": 1 };
  expect(readJob({ steps: [step] }).passes(failure)).toBe(false);
  expect(readJob({ steps: [{ ...step, "continue-on-error": true }] }).passes(failure)).toBe(true);
  expect(readJob({ steps: [step], "continue-on-error": true }).passes(failure)).toBe(true);
});
