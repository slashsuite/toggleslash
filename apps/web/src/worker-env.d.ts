import type { InferEnv } from "cf/config";
import type config from "../cloudflare.config.ts";

type Secrets = NonNullable<ReturnType<typeof config>["worker"]["env"]>;

// Production secrets are set after deployment. Operator sign-in requires both
// TOGGLESLASH_OPERATOR_PASSWORD and TOGGLESLASH_SESSION_SECRET. The Access pair is both or neither.
declare global {
  namespace Cloudflare {
    interface Env extends Partial<InferEnv<{ env: Secrets }>> {}
  }
}
