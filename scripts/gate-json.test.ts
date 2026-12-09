import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// gate.json at the root lists the steps a local gate runs. It must run what CI's checks job runs (the
// job the required gate job waits on), in the same order, so a change to one without the other fails
// here. Machine setup is not a gate step; in the checks job every setup step is a `uses:` step, which
// has no run line, so this set is empty.
const machineSetup = new Set<string>();

const root = join(import.meta.dirname, "..");
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function ciRuns(): string[] {
  const ci: unknown = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"));
  const jobs = isRecord(ci) ? ci.jobs : undefined;
  const checks = isRecord(jobs) ? jobs.checks : undefined;
  if (!isRecord(checks)) throw new Error("ci.yml has no checks job");
  const runs = list(checks.steps).filter(
    (s): s is Record<string, unknown> & { run: string } =>
      isRecord(s) && typeof s.run === "string" && !machineSetup.has(s.run.trim()),
  );
  // gate.json runs every step from the root, so a CI step with its own directory would not match.
  const elsewhere = runs.filter((s) => s["working-directory"] !== undefined).map((s) => s.run);
  expect(elsewhere).toEqual([]);
  return runs.map((s) => s.run.trim());
}

function gateRuns(): string[] {
  const gate: unknown = JSON.parse(readFileSync(join(root, "gate.json"), "utf8"));
  return list(isRecord(gate) ? gate.steps : undefined).map((s) =>
    isRecord(s) && typeof s.run === "string" ? s.run : "",
  );
}

test("gate.json runs what CI's checks job runs, in the same order", () => {
  const ci = ciRuns();
  expect(ci.length).toBeGreaterThan(0);
  expect(gateRuns()).toEqual(ci);
});
