import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

const SRC = resolve(import.meta.dirname, "../src");

/** Every module specifier a file imports or re-exports from, including dynamic `import("...")`. */
function specifiers(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)) {
    if (match[1] !== undefined) found.push(match[1]);
  }
  return found;
}

test("the web provider reaches neither the server SDK, the engine nor the server provider", () => {
  const imported = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .flatMap((file) => specifiers(readFileSync(join(SRC, file), "utf8")))
    .filter((specifier) => !specifier.startsWith("."));
  const forbidden = imported.filter((specifier) =>
    /^@openfeature\/server-sdk|^@slashsuite\/toggleslash-(engine|sdk|sdk-openfeature)(\/|$)|sdk-openfeature\/src/.test(
      specifier,
    ),
  );
  expect(forbidden).toEqual([]);
  expect(new Set(imported)).toEqual(
    new Set(["@slashsuite/toggleslash-sdk-browser", "@openfeature/web-sdk"]),
  );
});
