import { describe, expect, it } from "vitest";
import { P, flag } from "./case.ts";
import { fakeServer, json } from "./fake-server.ts";
import { CONNECTED, cli } from "./harness.ts";

describe("flags variations", () => {
  it("names the variable as the SDKs do and writes each variation as compact JSON", async () => {
    const limits = {
      ...flag,
      key: "new-limits_2",
      variations: ["off", { max: 3, tier: "pro" }, 2.5],
    };
    const server = fakeServer({ [`GET ${P}/shop/flags/new-limits_2`]: json(200, limits) });
    const result = await cli(["flags", "variations", "new-limits_2", "-p", "shop", "--json"], {
      fetch: server.fetch,
      env: CONNECTED,
    });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([
      { index: 0, value: "off", env: 'TGL_FLAG_NEW_LIMITS_2="off"' },
      {
        index: 1,
        value: { max: 3, tier: "pro" },
        env: 'TGL_FLAG_NEW_LIMITS_2={"max":3,"tier":"pro"}',
      },
      { index: 2, value: 2.5, env: "TGL_FLAG_NEW_LIMITS_2=2.5" },
    ]);
  });

  it("fails when the server answers a flag with no list of variations", async () => {
    const server = fakeServer({ [`GET ${P}/shop/flags/bare`]: json(200, { key: "bare" }) });
    const result = await cli(["flags", "variations", "bare", "-p", "shop"], {
      fetch: server.fetch,
      env: CONNECTED,
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
  });
});
