import { defineConfig, devices } from "@playwright/test";
import {
  API_PORT,
  E2E_ADMIN_TOKEN,
  E2E_OPERATOR_PASSWORD,
  E2E_SESSION_SECRET,
  PORT,
  SIGNED_IN_STATE,
  STACK_STEP,
  STACKS,
  OIDC_API_PORT,
  OIDC_PORT,
  UNCONFIGURED_PORT,
} from "./e2e/constants.ts";

const WORKER_ENV = {
  TOGGLESLASH_E2E: "1",
  CLOUDFLARE_ENV: "e2e",
  // The web server starts before `globalSetup` scopes TMPDIR, so it gets its own under
  // .wrangler/e2e, which the next run clears: miniflare and wrangler leave nothing in /tmp.
  TMPDIR: ".wrangler/e2e/tmp",
  // Lets the Worker read these from the process environment, as a deployed one reads its secrets.
  // It binds this process's whole environment into the preview Worker, which only the dashboard's
  // TOGGLESLASH_* reads touch; every value is a throwaway (e2e/constants.ts), never a real one.
  CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
  TOGGLESLASH_ADMIN_TOKEN: E2E_ADMIN_TOKEN,
  // The fake API is not behind Cloudflare Access: set empty, so a shell's own values never leak in.
  TOGGLESLASH_ACCESS_CLIENT_ID: "",
  TOGGLESLASH_ACCESS_CLIENT_SECRET: "",
};

// The smoke check against a live host (`e2e/smoke.spec.ts`), run after a deploy with SMOKE_BASE_URL set. It
// is the only project then, with no server started, and the local projects below never run it.
const SMOKE_BASE_URL = process.env["SMOKE_BASE_URL"];
const SMOKE_ACCESS_CLIENT_ID = process.env["SMOKE_ACCESS_CLIENT_ID"];
const SMOKE_ACCESS_CLIENT_SECRET = process.env["SMOKE_ACCESS_CLIENT_SECRET"];
// The live dashboard sits behind Cloudflare Access: a service token passes it, and without one the page is a 302.
const smokeAccessHeaders =
  SMOKE_ACCESS_CLIENT_ID && SMOKE_ACCESS_CLIENT_SECRET
    ? {
        "CF-Access-Client-Id": SMOKE_ACCESS_CLIENT_ID,
        "CF-Access-Client-Secret": SMOKE_ACCESS_CLIENT_SECRET,
      }
    : undefined;
const SIGNED_IN_ENV = {
  TOGGLESLASH_OPERATOR_PASSWORD: E2E_OPERATOR_PASSWORD,
  TOGGLESLASH_SESSION_SECRET: E2E_SESSION_SECRET,
};

/** Stacks 1 and up: a fake API and a preview of the same build, each pointed at its own API (e2e/fixtures.ts). */
const extraStacks = Array.from({ length: STACKS - 1 }, (_, n) => {
  const step = STACK_STEP * (n + 1);
  const apiPort = API_PORT + step;
  const port = PORT + step;
  return [
    {
      command: `bun e2e/fake-api.ts ${apiPort}`,
      url: `http://127.0.0.1:${apiPort}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // vite refuses a second preview of the same project; these are meant, so they skip that lock.
      command: `vite preview --port ${port} --strictPort --bypass-lock`,
      env: { ...WORKER_ENV, ...SIGNED_IN_ENV, TOGGLESLASH_API_URL: `http://127.0.0.1:${apiPort}` },
      url: `http://localhost:${port}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ];
}).flat();

// A local production build, with a fake admin API (`e2e/fake-api.ts`) standing in for the C# server,
// so the run needs no .NET SDK.
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "../../scripts/test-tmp-scope.ts",
  forbidOnly: !!process.env["CI"],
  // A test that fails is a finding, never retried past.
  retries: 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  fullyParallel: true,
  // One fake API and preview per worker; the Worker's API URL is fixed per preview.
  workers: STACKS,
  // localhost, not 127.0.0.1: the session cookie is Secure, and only localhost is a secure context over http.
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: SMOKE_BASE_URL
    ? [
        {
          name: "smoke",
          testMatch: /smoke\.spec\.ts/,
          use: { baseURL: SMOKE_BASE_URL, extraHTTPHeaders: smokeAccessHeaders },
        },
      ]
    : [
        // Signs in through the real form; every spec starts from the session it saves.
        {
          name: "setup",
          testMatch: /sign-in\.setup\.ts/,
          use: { ...devices["Desktop Chrome"] },
        },
        {
          name: "desktop",
          dependencies: ["setup"],
          use: { ...devices["Desktop Chrome"], storageState: SIGNED_IN_STATE },
          testIgnore: [/smoke\.spec\.ts/, /phone-.*\.spec\.ts/],
        },
        {
          name: "phone",
          dependencies: ["setup"],
          testIgnore: [/smoke\.spec\.ts/, /oidc-.*\.spec\.ts/],
          use: { ...devices["iPhone 15"], browserName: "chromium", storageState: SIGNED_IN_STATE },
        },
      ],
  webServer: SMOKE_BASE_URL
    ? []
    : [
        {
          command: "bun e2e/fake-api.ts",
          url: `http://127.0.0.1:${API_PORT}/health`,
          reuseExistingServer: false,
          timeout: 60_000,
        },
        {
          command: [
            "rm -rf .wrangler/e2e",
            "mkdir -p .wrangler/e2e/tmp",
            // Bound at preview, not at build. The build copies its variables to dist/server/.dev.vars (the
            // whole environment with this on, or a local apps/web/.dev.vars), and that file would beat what
            // each preview server sets below.
            "CLOUDFLARE_INCLUDE_PROCESS_ENV=false bun run build",
            "rm -f dist/server/.dev.vars",
            `vite preview --port ${PORT} --strictPort`,
          ].join(" && "),
          env: {
            ...WORKER_ENV,
            ...SIGNED_IN_ENV,
            TOGGLESLASH_API_URL: `http://127.0.0.1:${API_PORT}`,
          },
          url: `http://localhost:${PORT}`,
          reuseExistingServer: false,
          timeout: 300_000,
        },
        {
          // The same build with neither secret set, but with the API and its token: if anything fell open,
          // this is where it would show flags. Playwright starts servers in order, so the build is done.
          // vite 8.4 refuses a second preview of the same project; this one is meant, so it skips that lock.
          command: `vite preview --port ${UNCONFIGURED_PORT} --strictPort --bypass-lock`,
          env: {
            ...WORKER_ENV,
            TOGGLESLASH_API_URL: `http://127.0.0.1:${API_PORT}`,
            TOGGLESLASH_OPERATOR_PASSWORD: "",
            TOGGLESLASH_SESSION_SECRET: "",
          },
          url: `http://localhost:${UNCONFIGURED_PORT}`,
          reuseExistingServer: false,
          timeout: 60_000,
        },
        {
          command: `bun e2e/fake-api.ts ${OIDC_API_PORT} oidc`,
          url: `http://127.0.0.1:${OIDC_API_PORT}/health`,
          reuseExistingServer: false,
          timeout: 60_000,
        },
        {
          // The same build in OIDC mode: the fake API is its issuer too, and there is no password.
          command: `vite preview --port ${OIDC_PORT} --strictPort --bypass-lock`,
          env: {
            ...WORKER_ENV,
            TOGGLESLASH_OIDC_ISSUER: `http://127.0.0.1:${OIDC_API_PORT}`,
            TOGGLESLASH_OIDC_CLIENT_ID: "e2e-dashboard",
            TOGGLESLASH_OIDC_CLIENT_SECRET: "",
            TOGGLESLASH_SESSION_SECRET: E2E_SESSION_SECRET,
            TOGGLESLASH_OPERATOR_PASSWORD: "",
            TOGGLESLASH_API_URL: `http://127.0.0.1:${OIDC_API_PORT}`,
          },
          url: `http://localhost:${OIDC_PORT}`,
          reuseExistingServer: false,
          timeout: 60_000,
        },
        ...extraStacks,
      ],
});
