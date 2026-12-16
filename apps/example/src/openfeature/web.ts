import { OpenFeature } from "@openfeature/web-sdk";

export function newCheckout() {
  return OpenFeature.getClient().getBooleanDetails("new-checkout", false);
}
