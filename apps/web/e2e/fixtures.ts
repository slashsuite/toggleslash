import { test as base } from "@playwright/test";
import { API_PORT, PORT, STACK_STEP, STACKS } from "./constants.ts";
import { openMenu } from "./shell.ts";

/** The stack a test runs on: the preview it browses and the fake API behind it. */
export interface Stack {
  origin: string;
  api: string;
  port: number;
}

/** The header's controls: `open()` shows the pickers, Sign out and Sections on any device. */
interface Menu {
  open: () => Promise<void>;
}

/**
 * Every spec's `test`: it runs on its worker's own stack (one per parallel index, so no other test
 * uses it at the same time) and starts from fresh fixture data there.
 */
export const test = base.extend<{ stack: Stack; menu: Menu }>({
  stack: [
    // Playwright requires a pattern first; browserName only names the run in a failed reset.
    async ({ browserName }, use, testInfo) => {
      if (testInfo.parallelIndex >= STACKS) {
        throw new Error(
          `worker ${testInfo.parallelIndex} has no stack: run at most ${STACKS} workers`,
        );
      }
      const step = STACK_STEP * testInfo.parallelIndex;
      const port = PORT + step;
      const api = `http://127.0.0.1:${API_PORT + step}`;
      // A bare fetch, not the request fixture: that one reads baseURL, which reads this.
      const reset = await fetch(`${api}/__reset`, { method: "POST" });
      if (!reset.ok) throw new Error(`${browserName}: reset of ${api} answered ${reset.status}`);
      // localhost, not 127.0.0.1: the session cookie is Secure, and only localhost is a secure context over http.
      await use({ origin: `http://localhost:${port}`, api, port });
    },
    { auto: true },
  ],
  baseURL: async ({ stack }, use) => {
    await use(stack.origin);
  },
  menu: async ({ page, isMobile }, use) => {
    await use({ open: () => openMenu(page, isMobile) });
  },
});

export { expect } from "@playwright/test";
