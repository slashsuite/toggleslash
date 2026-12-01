import type { State } from "../src/app.ts";

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

/** The shape of a `/state` answer, checked as far as the tests read it. */
function isState(value: unknown): value is State {
  return (
    isObject(value) &&
    "user" in value &&
    isObject(value.user) &&
    "flags" in value &&
    Array.isArray(value.flags) &&
    value.flags.every((flag) => isObject(flag) && "key" in flag && typeof flag.key === "string") &&
    "status" in value &&
    isObject(value.status)
  );
}

/** A `/state` body, parsed; throws when it is not one. */
export function stateOf(text: string): State {
  const value: unknown = JSON.parse(text);
  if (!isState(value)) throw new Error(`not a /state answer: ${text}`);
  return value;
}
