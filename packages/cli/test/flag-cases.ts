import type { Case } from "./case.ts";
import { P, flag } from "./case.ts";
import { json } from "./fake-server.ts";

export const flagCases: Case[] = [
  {
    command: "flags list",
    args: ["flags", "list", "--project", "shop"],
    routes: { [`GET ${P}/shop/flags`]: json(200, [{ ...flag, lifecycle: "inactive" }]) },
    method: "GET",
    path: `${P}/shop/flags`,
    shows: ["new-checkout", "inactive", "CLIENT VISIBLE", "true"],
    reply: [{ ...flag, lifecycle: "inactive" }],
  },
  {
    command: "flags variations",
    args: ["flags", "variations", "new-checkout", "--project", "shop"],
    routes: { [`GET ${P}/shop/flags/new-checkout`]: json(200, flag) },
    method: "GET",
    path: `${P}/shop/flags/new-checkout`,
    shows: ["INDEX", "VALUE", "ENV", "TGL_FLAG_NEW_CHECKOUT=true", "TGL_FLAG_NEW_CHECKOUT=false"],
    reply: [
      { index: 0, value: true, env: "TGL_FLAG_NEW_CHECKOUT=true" },
      { index: 1, value: false, env: "TGL_FLAG_NEW_CHECKOUT=false" },
    ],
  },
  {
    command: "flags delete",
    args: ["flags", "delete", "new-checkout", "--project", "shop"],
    routes: { [`DELETE ${P}/shop/flags/new-checkout`]: new Response(null, { status: 204 }) },
    method: "DELETE",
    path: `${P}/shop/flags/new-checkout`,
    shows: ["deleted new-checkout"],
    reply: { key: "new-checkout", deleted: true },
  },
];
