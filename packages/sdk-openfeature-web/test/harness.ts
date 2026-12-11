import { ToggleSlashWebProvider, type ToggleSlashWebProviderOptions } from "../src/index.ts";
import { FakeClock } from "./fake-clock.ts";
import { type Answer, FakeServer } from "./fake-server.ts";

export const URL_BASE = "https://flags.example.com";

export interface Harness {
  clock: FakeClock;
  server: FakeServer;
  errors: unknown[];
  provider: ToggleSlashWebProvider;
}

/** A provider over the fake server and clock, through its own options. It makes no client until OpenFeature starts it. */
export function start(
  answer: Answer,
  options: Partial<ToggleSlashWebProviderOptions> = {},
): Harness {
  const clock = new FakeClock();
  const server = new FakeServer(() => clock.now(), answer);
  const errors: unknown[] = [];
  const provider = new ToggleSlashWebProvider({
    url: URL_BASE,
    clientKey: server.key,
    fetch: server.fetch,
    clock,
    onError: (error) => errors.push(error),
    ...options,
  });
  return { clock, server, errors, provider };
}
