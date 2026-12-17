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

/** The `#config` JSON, checked as far as this bundle relies on it; the SDK checks the context itself. */
export function pageConfig(text: string): PageConfig {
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
