import { describe, expect, it } from "vitest";
import { jsonEqual, overrideName, parseOverride, readOverrides } from "../src/overrides.ts";
import { useHarness, user } from "./harness.ts";

describe("overrideName", () => {
  it("prefixes TGL_FLAG_ and uppercases the key", () => {
    expect(overrideName("checkout")).toBe("TGL_FLAG_CHECKOUT");
    expect(overrideName("checkout2")).toBe("TGL_FLAG_CHECKOUT2");
  });

  it("turns every character outside A-Z and 0-9 into an underscore", () => {
    expect(overrideName("new-checkout.v2")).toBe("TGL_FLAG_NEW_CHECKOUT_V2");
    expect(overrideName("a b/c")).toBe("TGL_FLAG_A_B_C");
    expect(overrideName("café")).toBe("TGL_FLAG_CAF_");
  });

  it("gives two keys that differ only in separators the same name", () => {
    expect(overrideName("new-checkout")).toBe(overrideName("new_checkout"));
  });
});

describe("parseOverride", () => {
  it("reads JSON", () => {
    expect(parseOverride("true")).toBe(true);
    expect(parseOverride("false")).toBe(false);
    expect(parseOverride("12.5")).toBe(12.5);
    expect(parseOverride('"on"')).toBe("on");
    expect(parseOverride("null")).toBeNull();
    expect(parseOverride(' { "max": 3 } ')).toEqual({ max: 3 });
    expect(parseOverride("[1,2]")).toEqual([1, 2]);
  });

  it("keeps anything that is not JSON as the string written, coercing nothing", () => {
    expect(parseOverride("on")).toBe("on");
    expect(parseOverride("True")).toBe("True");
    expect(parseOverride("yes")).toBe("yes");
    expect(parseOverride("")).toBe("");
    expect(parseOverride("{max:3}")).toBe("{max:3}");
  });
});

describe("readOverrides", () => {
  it("takes only TGL_FLAG_ variables with a name after the prefix", () => {
    const read = readOverrides({
      TGL_FLAG_CHECKOUT: "false",
      TGL_FLAG_: "true",
      tgl_flag_legacy: "true",
      PATH: "/usr/bin",
      TGL_FLAG_UNSET: undefined,
    });
    expect([...read]).toEqual([["TGL_FLAG_CHECKOUT", false]]);
  });
});

describe("jsonEqual", () => {
  it("compares objects by member, in any order, and arrays in order", () => {
    expect(jsonEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(jsonEqual([1, 2], [2, 1])).toBe(false);
    expect(jsonEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(jsonEqual([], {})).toBe(false);
    expect(jsonEqual(null, {})).toBe(false);
    expect(jsonEqual(1, 1.0)).toBe(true);
  });
});

describe("a client with overrides", () => {
  const harness = useHarness();

  it("names the variables once through onWarning, never their values", async () => {
    const warnings: string[] = [];
    const client = harness.start({
      env: { TGL_FLAG_LEGACY: '"secret-value"', TGL_FLAG_CHECKOUT: "false", HOME: "/x" },
      onWarning: (message) => warnings.push(message),
    });
    await client.ready();
    client.variation("checkout", user, true);

    expect(warnings).toEqual([
      "toggleslash: environment overrides set: TGL_FLAG_CHECKOUT, TGL_FLAG_LEGACY",
    ]);
    expect(warnings.join()).not.toContain("secret-value");
  });

  it("warns nothing when no variable is set, or when overrides are off", () => {
    const warnings: string[] = [];
    harness.start({ env: {}, onWarning: (message) => warnings.push(message) });
    harness.start({
      env: { TGL_FLAG_CHECKOUT: "false" },
      overrides: false,
      onWarning: (message) => warnings.push(message),
    });
    expect(warnings).toEqual([]);
  });

  it("answers the override before the ruleset loads and after", async () => {
    const client = harness.start({ env: { TGL_FLAG_CHECKOUT: "false" }, onWarning: () => {} });
    expect(client.variationDetail("checkout", user, true)).toEqual({
      value: false,
      variationIndex: null,
      reason: { kind: "OVERRIDE" },
    });
    await client.ready();
    expect(client.variationDetail("checkout", user, true)).toEqual({
      value: false,
      variationIndex: 0,
      reason: { kind: "OVERRIDE" },
    });
    expect(client.variationDetail("legacy", user, true).reason).toEqual({ kind: "FALLTHROUGH" });
  });

  it("survives an onWarning that throws", async () => {
    const client = harness.start({
      env: { TGL_FLAG_CHECKOUT: "false" },
      onWarning: () => {
        throw new Error("boom");
      },
    });
    await client.ready();
    expect(client.variation("checkout", user, true)).toBe(false);
  });
});
