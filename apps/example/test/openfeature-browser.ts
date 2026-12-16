/// <reference lib="dom" />
import { pageConfig } from "../src/page-config.ts";
import { startWebFlags } from "../src/openfeature/start-web.ts";
import { newCheckout } from "../src/openfeature/web.ts";
import { observePolling } from "./example-clock.ts";

// Use the same signed shopper the shop normally hands to its browser bundle.
const config = pageConfig(document.getElementById("config")?.textContent ?? "");
const { plan, country } = config.user.attributes ?? {};
if (typeof plan !== "string" || typeof country !== "string")
  throw new Error("Missing shopper details");
const shopper = { targetingKey: config.user.key, plan, country };
const { options, pending } = observePolling();
let stream: AbortSignal | null | undefined;
const local = {
  ...options,
  url: config.serverUrl,
  clientKey: config.clientKey,
  sign: () => config.signature,
  fetch(input: string, init?: RequestInit) {
    if (input.endsWith("/sdk/v1/changes")) stream = init?.signal;
    return fetch(input, init);
  },
};

async function show(startup?: typeof local) {
  const close = await startWebFlags(shopper, startup);
  const output = document.createElement("output");
  try {
    const result = newCheckout();
    output.textContent = [
      startup ? "ToggleSlash" : "Memory",
      result.value,
      result.errorCode ?? result.reason,
    ].join(" ");
    if (startup && (pending.size !== 1 || !stream || stream.aborted))
      throw new Error("Expected active polling and change signal");
  } finally {
    await close();
  }
  if (pending.size || stream?.aborted === false) throw new Error("Browser client still active");
  document.body.append(output);
}

await show();
await show(local);
