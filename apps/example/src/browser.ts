/// <reference lib="dom" />
import { createBrowserClient } from "@slashsuite/toggleslash-sdk-browser";
import { pageConfig } from "./page-config.ts";

const element = document.getElementById("config");
if (element === null) throw new Error("the page has no #config element");
const config = pageConfig(element.textContent ?? "");

const client = createBrowserClient({
  url: config.serverUrl,
  clientKey: config.clientKey,
  context: config.user,
  ...(config.signature === undefined ? {} : { signature: config.signature }),
});

/** Writes the cache into every cell the page marked with a flag and a field. It only uses `textContent`. */
function paint(): void {
  for (const cell of document.querySelectorAll<HTMLElement>("[data-browser-flag]")) {
    const { value, reason } = client.detail(cell.dataset["browserFlag"] ?? "", null);
    cell.textContent =
      cell.dataset["field"] === "reason" ? reason.kind : (JSON.stringify(value) ?? "null");
  }
}

void client.ready().then(paint);
client.on("change", paint);
