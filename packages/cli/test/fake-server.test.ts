import { expect, it } from "vitest";
import { fakeServer } from "./fake-server.ts";
import { URL_BASE } from "./harness.ts";

it("returns independent copies of a static response on repeated requests", async () => {
  const route = new Response("created", { status: 201, headers: { location: "/flags/new" } });
  const server = fakeServer({ "GET /flags": route });
  const first = await server.fetch(`${URL_BASE}/flags`, {});
  expect(first.headers).toBeInstanceOf(Headers);
  expect(first.headers.get("location")).toBe("/flags/new");
  first.headers.set("location", "/changed");
  expect(first.status).toBe(201);
  expect(await first.text()).toBe("created");

  const second = await server.fetch(`${URL_BASE}/flags`, {});
  expect(second).not.toBe(first);
  for (const response of [second, route]) {
    expect(response.headers.get("location")).toBe("/flags/new");
    expect(response.status).toBe(201);
  }
  expect(await second.text()).toBe("created");
  expect(await route.text()).toBe("created");
});

it("keeps a static 204 response body null", async () => {
  const server = fakeServer({ "DELETE /flags": new Response(null, { status: 204 }) });
  const response = await server.fetch(`${URL_BASE}/flags`, { method: "DELETE" });
  expect(response.status).toBe(204);
  expect(response.body).toBeNull();
});
