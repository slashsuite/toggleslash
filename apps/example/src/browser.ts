/// <reference lib="dom" />
import { createBrowserClient } from "@slashsuite/toggleslash-sdk-browser";
import type { SingleContext } from "@slashsuite/toggleslash-sdk-browser";

/** What the page writes into its `#config` element (`src/page.ts`). */
interface PageConfig {
  serverUrl: string;
  /** A client key: the only key the page and this bundle ever hold. */
  clientKey: string;
  user: SingleContext;
  /** The user's context signed by the example's server, when its environment is in secure mode. */
  signature?: string;
}

const element = document.getElementById("config");
if (element === null) throw new Error("the page has no #config element");
const config = pageConfig(element.textContent ?? "");

/** The `#config` JSON, checked as far as this bundle relies on it; the SDK checks the context itself. */
function pageConfig(text: string): PageConfig {
  const value: unknown = JSON.parse(text);
  if (!isPageConfig(value)) throw new Error("the page's #config element is not a page config");
  return value;
}

function isPageConfig(value: unknown): value is PageConfig {
  if (typeof value !== "object" || value === null) return false;
  const user: unknown = Reflect.get(value, "user");
  const signature: unknown = Reflect.get(value, "signature");
  return (
    typeof Reflect.get(value, "serverUrl") === "string" &&
    typeof Reflect.get(value, "clientKey") === "string" &&
    typeof user === "object" &&
    user !== null &&
    typeof Reflect.get(user, "key") === "string" &&
    (signature === undefined || typeof signature === "string")
  );
}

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
