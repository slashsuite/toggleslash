import { OpenFeature, TypedInMemoryProvider } from "@openfeature/server-sdk";
import { createClient, type ClientOptions } from "@slashsuite/toggleslash-sdk";
import { ToggleSlashProvider } from "@slashsuite/toggleslash-sdk-openfeature";
import { flags } from "./memory.ts";

export async function startServerFlags(options?: ClientOptions) {
  const provider = options
    ? new ToggleSlashProvider(createClient(options))
    : new TypedInMemoryProvider(flags);
  await OpenFeature.setProviderAndWait(provider);
  return () => OpenFeature.close();
}
