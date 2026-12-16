import { expect, it } from "vitest";
import { newCheckout } from "../src/openfeature/server.ts";
import { startServerFlags } from "../src/openfeature/start-server.ts";
import { startWebFlags } from "../src/openfeature/start-web.ts";
import { newCheckout as browserCheckout } from "../src/openfeature/web.ts";

it.each([
  ["free", false],
  ["pro", true],
] as const)("reads the %s checkout in both in-memory providers", async (plan, value) => {
  const targetingKey = plan + "-user";
  const stop = await startServerFlags();
  try {
    const close = await startWebFlags({ targetingKey, plan });
    try {
      for (const result of [await newCheckout(targetingKey, plan), browserCheckout()]) {
        expect(result.errorCode).toBeUndefined();
        expect(result.value).toBe(value);
      }
    } finally {
      await close();
    }
  } finally {
    await stop();
  }
});
