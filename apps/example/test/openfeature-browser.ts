/// <reference lib="dom" />
import { record, text } from "../../../packages/e2e/src/data.ts";
import { startWebFlags } from "../src/openfeature/start-web.ts";
import { newCheckout } from "../src/openfeature/web.ts";
import { observePolling } from "./example-clock.ts";

// Use the same signed shopper the shop normally hands to its browser bundle.
const config = record(JSON.parse(document.getElementById("config")?.textContent ?? ""));
const user = record(config.user);
const attributes = record(user.attributes);
const shopper = {
  targetingKey: text(user.key),
  plan: text(attributes.plan),
  country: text(attributes.country),
};
const { options, pending } = observePolling();
let stream: AbortSignal | null | undefined;
const local = {
  ...options,
  url: text(config.serverUrl),
  clientKey: text(config.clientKey),
  sign: () => text(config.signature),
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
