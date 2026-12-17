import { OpenFeature } from "@openfeature/server-sdk";

export function newCheckout(targetingKey: string, plan: string) {
  return OpenFeature.getClient().getBooleanDetails("new-checkout", false, { targetingKey, plan });
}
