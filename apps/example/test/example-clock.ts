import { systemClock } from "@slashsuite/toggleslash-sdk/shared";

// A distinct interval makes the poll wait identifiable among request and usage timers.
export function observePolling() {
  const pollIntervalMs = 27_123;
  const pending = new Set<AbortSignal>();
  const clock = {
    now: () => systemClock.now(),
    async sleep(ms: number, signal: AbortSignal) {
      if (ms === pollIntervalMs) pending.add(signal);
      await systemClock.sleep(ms, signal);
      pending.delete(signal);
    },
  };
  return { options: { clock, pollIntervalMs }, pending };
}
