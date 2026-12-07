import { describe, expect, test } from "vitest";
import type { Config } from "./model.ts";
import { isDirty, newId, toDraft } from "./draft.ts";

const config: Config = {
  on: true,
  offVariation: 1,
  targets: [
    { variation: 0, contextKeys: ["alice"] },
    { variation: 0, contextKeys: ["acme"], contextKind: "org" },
  ],
  prerequisites: [],
  rules: [
    {
      clauses: [
        { op: "in", attribute: "country", values: ["NL"], negate: false },
        { op: "in", attribute: "plan", values: ["pro"], negate: false },
      ],
      serve: { kind: "variation", variation: 0 },
    },
  ],
  fallthrough: { kind: "variation", variation: 1 },
  version: 3,
};

describe("row ids", () => {
  test("a loaded row's id is its load position, so two loads give the same draft", () => {
    const draft = toDraft(config, 2);
    expect(toDraft(config, 2)).toEqual(draft);
    expect(isDirty(toDraft(config, 2), draft)).toBe(false);
    expect(draft.targets.map((t) => t.id)).toEqual(draft.targets.map((_, i) => `target-${i}`));
    expect(draft.rules[0]?.id).toBe("rule-0");
    expect(draft.rules[0]?.clauses.map((c) => c.id)).toEqual(
      draft.rules[0]?.clauses.map((_, j) => `rule-0-clause-${j}`),
    );
  });

  test("a row removed and typed back in leaves the draft clean", () => {
    const draft = toDraft(config, 2);
    const retyped = {
      ...draft,
      targets: [...draft.targets.slice(1), { ...draft.targets[0]!, id: newId() }],
    };
    expect(
      isDirty({ ...retyped, targets: [retyped.targets[1]!, retyped.targets[0]!] }, draft),
    ).toBe(false);
    expect(isDirty(retyped, draft)).toBe(true);
  });

  test("a prerequisite's id is its load position too", () => {
    const draft = toDraft(
      {
        ...config,
        prerequisites: [
          { flagKey: "a", variation: 0 },
          { flagKey: "a", variation: 0 },
        ],
      },
      2,
    );
    expect(draft.prerequisites).toEqual([
      { id: "prerequisite-0", flagKey: "a", variation: 0 },
      { id: "prerequisite-1", flagKey: "a", variation: 0 },
    ]);
  });
});
