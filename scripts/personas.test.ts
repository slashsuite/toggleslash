import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { table, validate } from "./personas.ts";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const real = await Bun.file(
  join(import.meta.dir, "..", "docs", "personas", "personas.json"),
).text();
const parsed: unknown = JSON.parse(real);
const file = {
  ...(isRecord(parsed) ? parsed : {}),
  personas:
    isRecord(parsed) && Array.isArray(parsed.personas) ? parsed.personas.filter(isRecord) : [],
};
const persona = file.personas[0] ?? {};

function withPersonas(personas: unknown[]): string {
  return JSON.stringify({ ...file, personas });
}

describe("validate", () => {
  test("the checked-in file is valid", () => {
    expect(validate(real)).toEqual([]);
  });

  test("refuses four personas", () => {
    expect(validate(withPersonas(file.personas.slice(0, 4)))).toContain(
      "personas.json: need exactly 5 personas, found 4",
    );
  });

  test("refuses six personas", () => {
    const sixth = { ...persona, id: "sixth" };
    expect(validate(withPersonas([...file.personas, sixth]))).toContain(
      "personas.json: need exactly 5 personas, found 6",
    );
  });

  test("names a persona with a missing field", () => {
    const { profile: _, ...noProfile } = persona;
    const errs = validate(withPersonas([noProfile, ...file.personas.slice(1)]));
    expect(errs.some((e) => e.startsWith("personas.json: persona #1 needs"))).toBe(true);
  });

  test("refuses a missing or unknown focus key", () => {
    const focus = { page: "a", cli: "b", api: "c" };
    const errs = validate(withPersonas([{ ...persona, focus }, ...file.personas.slice(1)]));
    expect(errs).toContain(`persona ${String(persona.id)}: focus is missing docs`);
    expect(errs).toContain(`persona ${String(persona.id)}: focus has an unknown key api`);
  });

  test("refuses an em or an en dash", () => {
    for (const dash of ["\u2014", "\u2013"]) {
      const profile = `Runs it ${dash} daily`;
      const errs = validate(withPersonas([{ ...persona, profile }, ...file.personas.slice(1)]));
      expect(errs).toContain("personas.json: an em or en dash is not allowed");
    }
  });
});

describe("table", () => {
  test("has a header, a rule and one row per persona", () => {
    const lines = table(real).split("\n");
    expect(lines).toHaveLength(2 + file.personas.length);
    expect(lines[0]).toBe(
      "| Persona | Group | Model | Who | Looks for (page) | Looks for (cli) | Looks for (docs) |",
    );
  });
});
