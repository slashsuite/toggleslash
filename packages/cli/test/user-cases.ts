import type { Case } from "./case.ts";
import { json } from "./fake-server.ts";

const U = "/api/v1/users";
const user = {
  email: "ada@example.test",
  displayName: "Ada Lovelace",
  createdAt: "2026-12-01T08:00:00Z",
  lastSignInAt: "2026-12-02T09:00:00Z",
  grants: [
    { project: "billing", role: "viewer" },
    { project: "shop", role: "admin" },
  ],
};

export const userCases: Case[] = [
  {
    command: "users add",
    args: ["users", "add", "ada@example.test", "--name", "Ada Lovelace"],
    routes: { [`POST ${U}`]: json(201, { ...user, lastSignInAt: null, grants: [] }) },
    method: "POST",
    path: U,
    body: { email: "ada@example.test", displayName: "Ada Lovelace" },
    shows: ["ada@example.test", "Ada Lovelace"],
    reply: { ...user, lastSignInAt: null, grants: [] },
  },
  {
    command: "users list",
    args: ["users", "list"],
    routes: { [`GET ${U}`]: json(200, [user]) },
    method: "GET",
    path: U,
    shows: [
      "EMAIL",
      "LAST SIGN-IN",
      "ada@example.test",
      "2026-12-02T09:00:00Z",
      "billing:viewer,shop:admin",
    ],
    reply: [user],
  },
  {
    command: "users grant",
    args: ["users", "grant", "ada@example.test", "--project", "shop", "--role", "editor"],
    routes: {
      [`PUT ${U}/ada%40example.test/grants/shop`]: json(200, { project: "shop", role: "editor" }),
    },
    method: "PUT",
    path: `${U}/ada%40example.test/grants/shop`,
    body: { role: "editor" },
    shows: ["granted ada@example.test editor on shop"],
    reply: { project: "shop", role: "editor" },
  },
  {
    command: "users ungrant",
    args: ["users", "ungrant", "ada@example.test", "--project", "shop"],
    routes: { [`DELETE ${U}/ada%40example.test/grants/shop`]: new Response(null, { status: 204 }) },
    method: "DELETE",
    path: `${U}/ada%40example.test/grants/shop`,
    shows: ["removed ada@example.test from shop"],
    reply: { email: "ada@example.test", project: "shop", removed: true },
  },
  {
    command: "users remove",
    args: ["users", "remove", "ada@example.test"],
    routes: { [`DELETE ${U}/ada%40example.test`]: new Response(null, { status: 204 }) },
    method: "DELETE",
    path: `${U}/ada%40example.test`,
    shows: ["removed user ada@example.test"],
    reply: { email: "ada@example.test", removed: true },
  },
];
