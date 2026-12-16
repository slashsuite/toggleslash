import { expect, it } from "vitest";
import { newCheckout } from "../src/openfeature/server.ts";
import { startServerFlags } from "../src/openfeature/start-server.ts";
import { startWebFlags } from "../src/openfeature/start-web.ts";
import { newCheckout as browserCheckout } from "../src/openfeature/web.ts";

it("reads the same checkout for each shopper in both in-memory providers", async () => {
  const stop = await startServerFlags();
  try {
    for (const [plan, value] of [
      ["free", false],
      ["pro", true],
    ] as const) {
      const targetingKey = plan + "-user";
      const close = await startWebFlags({ targetingKey, plan });
      try {
        for (const result of [await newCheckout(targetingKey, plan), browserCheckout()]) {
          expect(result.errorCode).toBeUndefined();
          expect(result.value).toBe(value);
        }
      } finally {
        await close();
      }
    }
  } finally {
    await stop();
  }
});
