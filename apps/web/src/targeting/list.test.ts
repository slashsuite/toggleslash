import { describe, expect, test } from "vitest";
import { keysByContent, moveBy, removeAt } from "./list.ts";

const byK = (r: { k: string }) => r.k;

describe("keysByContent", () => {
  test("keys each row by its content, counting exact repeats", () => {
    expect(keysByContent(["a", "b", "a", "a"], (s) => s)).toEqual(["a", "b", "a#2", "a#3"]);
  });

  test("a key follows its row when the rows around it change", () => {
    const rows = [{ k: "x" }, { k: "y" }, { k: "z" }];
    const [, y] = keysByContent(rows, byK);
    expect(keysByContent(removeAt(rows, 0), byK)[0]).toBe(y);
    expect(keysByContent(moveBy(rows, 1, -1), byK)[0]).toBe(y);
  });

  test("no rows, no keys", () => {
    expect(keysByContent([], String)).toEqual([]);
  });
});
