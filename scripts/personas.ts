// Checks docs/personas/personas.json and keeps the table in docs/personas/README.md in step with it.
//
//   bun scripts/personas.ts          rewrite the table between the markers
//   bun scripts/personas.ts --check  fail if the file is invalid or the table is stale
//
// The JSON is the source of truth. It must hold exactly five personas, each with exactly the focus
// keys in SUBJECTS, and neither file may contain an em or en dash. Exits 1 on any failure.
import { join } from "node:path";

const DIR = join(import.meta.dir, "..", "docs", "personas");
const START = "<!-- personas:start -->";
const END = "<!-- personas:end -->";
const PERSONA_COUNT = 5;
const SUBJECTS = ["page", "cli", "docs"];
const DASH = /[\u2013\u2014]/;
const CELL_BREAK = /[|\r\n]/;

interface Persona {
  id: string;
  name: string;
  group: string;
  model: string;
  profile: string;
  focus: Record<string, string>;
}
interface PersonaFile {
  groups: Record<string, string>;
  models: string[];
  personas: Persona[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isStringRecord(v: unknown): v is Record<string, string> {
  return isRecord(v) && Object.values(v).every((x) => typeof x === "string");
}

function isStringList(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function isPersona(v: unknown): v is Persona {
  return (
    isRecord(v) &&
    ["id", "name", "group", "model", "profile"].every((k) => typeof v[k] === "string") &&
    isStringRecord(v.focus)
  );
}

/** Reads the JSON; a persona missing a field is named and left out, so the other checks still run. */
function parse(text: string): { file?: PersonaFile; errs: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { errs: [`personas.json: not valid JSON (${String(error)})`] };
  }
  if (
    !isRecord(raw) ||
    !isStringRecord(raw.groups) ||
    !isStringList(raw.models) ||
    !Array.isArray(raw.personas)
  ) {
    return {
      errs: ["personas.json: needs groups (strings), models (strings) and personas (a list)"],
    };
  }
  const personas: Persona[] = [];
  const errs: string[] = [];
  for (const [i, p] of raw.personas.entries()) {
    if (isPersona(p)) personas.push(p);
    else
      errs.push(
        `personas.json: persona #${i + 1} needs string id, name, group, model, profile and a focus of strings`,
      );
  }
  return { file: { groups: raw.groups, models: raw.models, personas }, errs };
}

function checkPersona(f: PersonaFile, p: Persona): string[] {
  const at = `persona ${p.id}`;
  const errs: string[] = [];
  if (!/^[a-z][a-z0-9-]*$/.test(p.id)) errs.push(`${at}: id must be lower-case kebab`);
  if (p.name.trim() === "" || p.profile.trim() === "") errs.push(`${at}: name or profile is empty`);
  if (!Object.hasOwn(f.groups, p.group)) errs.push(`${at}: group "${p.group}" is not in groups`);
  if (!f.models.includes(p.model)) errs.push(`${at}: model "${p.model}" is not in models`);
  const keys = Object.keys(p.focus);
  const missing = SUBJECTS.filter((s) => !keys.includes(s));
  const extra = keys.filter((k) => !SUBJECTS.includes(k));
  if (missing.length > 0) errs.push(`${at}: focus is missing ${missing.join(", ")}`);
  if (extra.length > 0) errs.push(`${at}: focus has an unknown key ${extra.join(", ")}`);
  if (Object.values(p.focus).some((t) => t.trim() === "")) errs.push(`${at}: a focus is empty`);
  if ([p.name, p.profile, ...Object.values(p.focus)].some((t) => CELL_BREAK.test(t)))
    errs.push(`${at}: name, profile and focus cannot contain | or a line break`);
  return errs;
}

/** Every problem with the text of personas.json; an empty list means it is valid. */
export function validate(text: string): string[] {
  const dash = DASH.test(text) ? ["personas.json: an em or en dash is not allowed"] : [];
  const { file, errs } = parse(text);
  if (!file) return [...errs, ...dash];
  const count =
    file.personas.length === PERSONA_COUNT
      ? []
      : [`personas.json: need exactly ${PERSONA_COUNT} personas, found ${file.personas.length}`];
  const ids = file.personas.map((p) => p.id);
  const dupes = ids
    .filter((id, i) => ids.indexOf(id) !== i)
    .map((id) => `persona ${id}: duplicate id`);
  return [
    ...errs,
    ...count,
    ...dupes,
    ...file.personas.flatMap((p) => checkPersona(file, p)),
    ...dash,
  ];
}

/** The Markdown table for a valid personas.json. */
export function table(text: string): string {
  const { file } = parse(text);
  if (!file) throw new Error("personas.json is not valid; run validate first");
  const head = `| Persona | Group | Model | Who | ${SUBJECTS.map((s) => `Looks for (${s})`).join(" | ")} |`;
  const rule = `| --- | --- | --- | --- | ${SUBJECTS.map(() => "---").join(" | ")} |`;
  const rows = file.personas.map(
    (p) =>
      `| ${p.name} | ${file.groups[p.group]} | ${p.model} | ${p.profile} | ${SUBJECTS.map((s) => p.focus[s]).join(" | ")} |`,
  );
  return [head, rule, ...rows].join("\n");
}

async function main(args: string[], json: string, readme: string): Promise<number> {
  const problems = validate(json);
  if (DASH.test(readme)) problems.push("README.md: an em or en dash is not allowed");
  const a = readme.indexOf(START);
  const b = readme.indexOf(END);
  if (a < 0 || b < a) problems.push(`README.md needs ${START} and ${END} markers`);
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    return 1;
  }
  const next = `${readme.slice(0, a + START.length)}\n${table(json)}\n${readme.slice(b)}`;
  if (args.includes("--check")) {
    if (next !== readme) {
      console.error("docs/personas/README.md is stale: run bun scripts/personas.ts");
      return 1;
    }
    console.log("ok: 5 personas");
    return 0;
  }
  await Bun.write(join(DIR, "README.md"), next);
  console.log("wrote the personas table");
  return 0;
}

if (import.meta.main) {
  const [json, readme] = await Promise.all([
    Bun.file(join(DIR, "personas.json")).text(),
    Bun.file(join(DIR, "README.md")).text(),
  ]);
  process.exit(await main(Bun.argv.slice(2), json, readme));
}
