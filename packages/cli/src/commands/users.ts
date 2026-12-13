import { apiPath } from "../api.ts";
import { PROJECT, first, need, printJson, str, type Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { cell, details, expectObject, expectObjects, isObject, table } from "../render.ts";

const ROLES: ReadonlySet<string> = new Set(["viewer", "editor", "admin"]);

/** A user's grants as `project:role`, comma-separated. */
function grantsCell(grants: unknown): string {
  if (!Array.isArray(grants)) return cell(grants);
  return grants
    .filter(isObject)
    .map((g) => `${cell(g["project"])}:${cell(g["role"])}`)
    .join(",");
}

const usersAdd: Command = {
  name: "users add",
  usage: "<email> [--name <display name>]",
  summary: "add a user who may sign in once granted a role on a project",
  options: { name: { type: "string" } },
  required: ["the email"],
  api: true,
  async run({ values, positionals }, ctx) {
    const email = first(positionals, "the email");
    const name = str(values, "name");
    const body = await ctx
      .api(str(values, "url"))
      .post(apiPath("users"), name === undefined ? { email } : { email, displayName: name });
    if (printJson(values, ctx, body)) return;
    const user = expectObject(body);
    ctx.out(
      details([
        ["email", cell(user["email"])],
        ["name", cell(user["displayName"])],
      ]),
    );
  },
};

const usersList: Command = {
  name: "users list",
  usage: "",
  summary: "list the users with their last sign-in and their project roles",
  options: {},
  required: [],
  api: true,
  async run({ values }, ctx) {
    const body = await ctx.api(str(values, "url")).get(apiPath("users"));
    if (printJson(values, ctx, body)) return;
    const rows = expectObjects(body).map((u) => [
      cell(u["email"]),
      cell(u["displayName"]),
      cell(u["lastSignInAt"]),
      grantsCell(u["grants"]),
    ]);
    ctx.out(table(["EMAIL", "NAME", "LAST SIGN-IN", "GRANTS"], rows));
  },
};

const usersGrant: Command = {
  name: "users grant",
  usage: "<email> --project <project> --role viewer|editor|admin",
  summary: "set a user's one role on a project, replacing any it had there",
  options: { project: PROJECT, role: { type: "string" } },
  required: ["the email"],
  api: true,
  async run({ values, positionals }, ctx) {
    const email = first(positionals, "the email");
    const project = need(values, "project");
    const role = need(values, "role");
    if (!ROLES.has(role)) throw new UsageError('--role must be "viewer", "editor" or "admin".');
    const body = await ctx
      .api(str(values, "url"))
      .put(apiPath("users", email, "grants", project), { role });
    if (printJson(values, ctx, body)) return;
    const grant = expectObject(body);
    ctx.out(`granted ${email} ${cell(grant["role"])} on ${cell(grant["project"])}\n`);
  },
};

const usersUngrant: Command = {
  name: "users ungrant",
  usage: "<email> --project <project>",
  summary: "remove a user's role on a project",
  options: { project: PROJECT },
  required: ["the email"],
  api: true,
  async run({ values, positionals }, ctx) {
    const email = first(positionals, "the email");
    const project = need(values, "project");
    await ctx.api(str(values, "url")).delete(apiPath("users", email, "grants", project));
    if (printJson(values, ctx, { email, project, removed: true })) return;
    ctx.out(`removed ${email} from ${project}\n`);
  },
};

const usersRemove: Command = {
  name: "users remove",
  usage: "<email>",
  summary: "remove a user, its roles and its sessions",
  options: {},
  required: ["the email"],
  api: true,
  async run({ values, positionals }, ctx) {
    const email = first(positionals, "the email");
    await ctx.api(str(values, "url")).delete(apiPath("users", email));
    if (printJson(values, ctx, { email, removed: true })) return;
    ctx.out(`removed user ${email}\n`);
  },
};

export const USERS: readonly Command[] = [
  usersAdd,
  usersList,
  usersGrant,
  usersUngrant,
  usersRemove,
];
