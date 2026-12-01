import { apiPath } from "../api.ts";
import { PROJECT, first, need, printJson, str, type Command } from "../command.ts";
import { FailureError } from "../errors.ts";
import { expectObject, table } from "../render.ts";

/**
 * The variable a server SDK reads to override a flag (`docs/sdk-contract.md`, "Environment overrides"):
 * `TGL_FLAG_` and the key with ASCII letters uppercased and anything else outside `[A-Z0-9]` as `_`.
 */
function overrideName(flagKey: string): string {
  return `TGL_FLAG_${flagKey.replace(/[a-z]/g, (c) => c.toUpperCase()).replace(/[^A-Z0-9]/g, "_")}`;
}

export const flagsVariations: Command = {
  name: "flags variations",
  usage: "<flag> --project <project>",
  summary: "list a flag's variations with the environment variable that overrides each in an SDK",
  options: { project: PROJECT },
  required: ["the flag key"],
  api: true,
  async run({ values, positionals }, ctx) {
    const project = need(values, "project");
    const flag = first(positionals, "the flag key");
    const api = ctx.api(str(values, "url"));
    const found = expectObject(await api.get(apiPath("projects", project, "flags", flag)));
    const variations = found["variations"];
    if (!Array.isArray(variations)) {
      throw new FailureError("the server answered a flag with no list of variations.");
    }
    const name = overrideName(flag);
    const rows = variations.map((value: unknown, index) => ({
      index,
      value,
      env: `${name}=${JSON.stringify(value)}`,
    }));
    if (printJson(values, ctx, rows)) return;
    ctx.out(
      table(
        ["INDEX", "VALUE", "ENV"],
        rows.map((row) => [String(row.index), JSON.stringify(row.value), row.env]),
      ),
    );
  },
};
