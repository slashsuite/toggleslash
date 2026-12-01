/**
 * Environment overrides (`docs/sdk-contract.md`, "Environment overrides"): a variable named for a flag
 * pins that flag's value in this process, whatever the ruleset says. The environment is read once, when the
 * client is made.
 */

const OVERRIDE_PREFIX = "TGL_FLAG_";

/**
 * The variable that overrides a flag: `TGL_FLAG_` and the key with ASCII letters uppercased and every
 * other character outside `[A-Z0-9]` replaced by `_`. Two keys can map to one name; both take its value.
 */
export function overrideName(flagKey: string): string {
  return (
    OVERRIDE_PREFIX + flagKey.replace(/[a-z]/g, (c) => c.toUpperCase()).replace(/[^A-Z0-9]/g, "_")
  );
}

/** A variable's value: its JSON when it parses, else the text as written. Nothing else is coerced. */
export function parseOverride(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return text;
  }
}

/** Every `TGL_FLAG_` variable in `env`, by name, with its parsed value. */
export function readOverrides(env: Record<string, string | undefined>): Map<string, unknown> {
  const overrides = new Map<string, unknown>();
  for (const [name, text] of Object.entries(env)) {
    if (
      name.startsWith(OVERRIDE_PREFIX) &&
      name.length > OVERRIDE_PREFIX.length &&
      typeof text === "string"
    ) {
      overrides.set(name, parseOverride(text));
    }
  }
  return overrides;
}

/** Equal as JSON values: same kind, numbers by value, arrays in order, object members by name in any order. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) return arraysEqual(a, b);
  return objectsEqual(a, b);
}

function arraysEqual(a: object, b: object): boolean {
  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((item, i) => jsonEqual(item, b[i]))
  );
}

function objectsEqual(a: object, b: object): boolean {
  const left = Object.entries(a);
  const right = new Map(Object.entries(b));
  return (
    left.length === right.size &&
    left.every(([name, value]) => right.has(name) && jsonEqual(value, right.get(name)))
  );
}
