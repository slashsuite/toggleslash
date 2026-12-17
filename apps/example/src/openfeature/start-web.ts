import { OpenFeature, TypedInMemoryProvider, type EvaluationContext } from "@openfeature/web-sdk";
import {
  ToggleSlashWebProvider,
  type ToggleSlashWebProviderOptions,
} from "@slashsuite/toggleslash-sdk-openfeature-web";
import { flags } from "./memory.ts";

export async function startWebFlags(
  shopper: EvaluationContext,
  options?: ToggleSlashWebProviderOptions,
) {
  await OpenFeature.setContext(shopper);
  const provider = options ? new ToggleSlashWebProvider(options) : new TypedInMemoryProvider(flags);
  await OpenFeature.setProviderAndWait(provider);
  return () => OpenFeature.close();
}
