import {
  OpenFeature as ServerFeature,
  type Client as ServerFeatureClient,
} from "@openfeature/server-sdk";
import { OpenFeature as WebFeature, type Client as WebFeatureClient } from "@openfeature/web-sdk";
import { createClient, type Client } from "@slashsuite/toggleslash-sdk";
import { createBrowserClient, type BrowserClient } from "@slashsuite/toggleslash-sdk-browser";
import { ToggleSlashProvider } from "@slashsuite/toggleslash-sdk-openfeature";
import { ToggleSlashWebProvider } from "@slashsuite/toggleslash-sdk-openfeature-web";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCli, type Cli } from "../src/cli.ts";
import { record, text } from "../src/data.ts";
import { skipReason } from "../src/dotnet.ts";
import { portOf, startProxy, type Proxy } from "../src/proxy.ts";
import { buildServer, startServer, type RunningServer } from "../src/server.ts";
import { until } from "../src/wait.ts";

/**
 * The SDKs' failure mode against the real server (`docs/sdk.md`, "Guarantees"): with the server gone or hung,
 * every SDK keeps serving the flags it held, at once, and picks up a change when a new server process comes
 * back on the same database. A loopback TCP proxy keeps one URL in front of both server processes and plays
 * the outage: `down` resets every connection, `stall` accepts and never answers.
 */
const skip = skipReason() !== null;

const ADMIN_TOKEN = "e2e-outage-throwaway-admin-token";
const PROJECT = "greenhouse";
const ENV = "production";
const FLAG = "misting-schedule";
const KEY = "gardener-7";
/** The SDKs' request timeout and poll interval in this test, so a restart is seen in about a second. */
const TIMEOUT_MS = 1_000;
const MARGIN_MS = 500;
/** An evaluation reads memory: anything near this means it waited on the network. */
const FAST_MS = 50;

const SDK_TIMING = { requestTimeoutMs: TIMEOUT_MS, pollIntervalMs: TIMEOUT_MS } as const;

/** What each SDK serves for the flag, as `value reason`: the SDKs' own reason, OpenFeature's for the providers. */
const ON = {
  server: "true FALLTHROUGH",
  openFeature: "true DEFAULT",
  browser: "true FALLTHROUGH",
  openFeatureWeb: "true DEFAULT",
};
const OFF = {
  server: "false OFF",
  openFeature: "false DISABLED",
  browser: "false OFF",
  openFeatureWeb: "false DISABLED",
};

/** Runs `work` and says how long it took, in milliseconds. */
async function timed<T>(work: () => T | Promise<T>): Promise<{ value: T; ms: number }> {
  const start = performance.now();
  const value = await work();
  return { value, ms: performance.now() - start };
}

describe.skipIf(skip)("the SDKs while the server is down", () => {
  let scratch = "";
  let assembly = "";
  let server: RunningServer | null = null;
  let proxy: Proxy | null = null;
  let cli: Cli;
  let serverKey = "";
  let clientKey = "";

  let sdk: Client;
  let openFeature: ServerFeatureClient;
  let browser: BrowserClient;
  let openFeatureWeb: WebFeatureClient;
  /** Browser clients a case makes beside the four above, closed at the end. */
  const extraBrowsers: BrowserClient[] = [];
  /** Server SDK clients a case makes outside OpenFeature, closed at the end. */
  const extraClients: Client[] = [];

  const errors: unknown[] = [];
  const onError = (error: unknown) => errors.push(error);
  /** The browser SDK's own failures, so a wait on them is about that client alone. */
  const browserErrors: unknown[] = [];
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => rejections.push(reason);

  const url = (): string => proxy?.url ?? "";
  const cliFor = (target: RunningServer) =>
    createCli({ url: target.url, token: ADMIN_TOKEN, home: join(scratch, "home") });

  /** Every SDK's answer for the flag, and the slowest evaluation. */
  async function served() {
    const reads = {
      server: await timed(() => sdk.variationDetail(FLAG, { key: KEY }, false)),
      openFeature: await timed(() =>
        openFeature.getBooleanDetails(FLAG, false, { targetingKey: KEY }),
      ),
      browser: await timed(() => browser.detail(FLAG, false)),
      openFeatureWeb: await timed(() => openFeatureWeb.getBooleanDetails(FLAG, false)),
    };
    return {
      answers: {
        server: `${reads.server.value.value} ${reads.server.value.reason.kind}`,
        openFeature: `${reads.openFeature.value.value} ${reads.openFeature.value.reason}`,
        browser: `${reads.browser.value.value} ${reads.browser.value.reason.kind}`,
        openFeatureWeb: `${reads.openFeatureWeb.value.value} ${reads.openFeatureWeb.value.reason}`,
      },
      slowestMs: Math.max(...Object.values(reads).map((read) => read.ms)),
    };
  }

  async function servesNow(expected: typeof ON): Promise<void> {
    const { answers, slowestMs } = await served();
    expect(answers).toEqual(expected);
    expect(slowestMs).toBeLessThan(FAST_MS);
  }

  /**
   * A process that starts now, against `url()`: the four SDKs with no bootstrap, and a browser client with one.
   * Each start-up wait is timed on its own.
   */
  async function coldStart(name: string) {
    const client = createClient({ url: url(), sdkKey: serverKey, ...SDK_TIMING, onError });
    extraClients.push(client);
    const plain = createBrowserClient({
      url: url(),
      clientKey,
      context: { key: KEY },
      ...SDK_TIMING,
      onError,
    });
    const bootstrapped = createBrowserClient({
      url: url(),
      clientKey,
      context: { key: KEY },
      bootstrap: { [FLAG]: true },
      ...SDK_TIMING,
      onError,
    });
    extraBrowsers.push(plain, bootstrapped);
    await WebFeature.setContext(`${name}-web`, { targetingKey: KEY });

    const [ready, provider, browserReady, bootstrapReady, webProvider] = await Promise.all([
      timed(() => client.ready()),
      timed(() =>
        ServerFeature.setProviderAndWait(
          name,
          new ToggleSlashProvider(
            createClient({ url: url(), sdkKey: serverKey, ...SDK_TIMING, onError }),
          ),
        ),
      ),
      timed(() => plain.ready()),
      timed(() => bootstrapped.ready()),
      timed(() =>
        WebFeature.setProviderAndWait(
          `${name}-web`,
          new ToggleSlashWebProvider({ url: url(), clientKey, ...SDK_TIMING, onError }),
        ),
      ),
    ]);
    // No start-up wait outlasts the request timeout.
    for (const wait of [ready, provider, browserReady, bootstrapReady, webProvider]) {
      expect(wait.ms).toBeLessThan(TIMEOUT_MS + MARGIN_MS);
    }
    expect(ready.value).toBe(false);

    const detail = client.variationDetail(FLAG, { key: KEY }, false);
    expect(detail).toEqual({
      value: false,
      variationIndex: null,
      reason: { kind: "ERROR", code: "NOT_READY" },
    });
    const viaOpenFeature = await ServerFeature.getClient(name).getBooleanDetails(FLAG, false, {
      targetingKey: KEY,
    });
    expect([viaOpenFeature.value, viaOpenFeature.errorCode]).toEqual([false, "PROVIDER_NOT_READY"]);
    expect(plain.detail(FLAG, false)).toEqual({
      value: false,
      variationIndex: null,
      reason: { kind: "ERROR", code: "NOT_READY" },
    });
    // The bootstrap value serves, as no answer from the server stands behind it.
    expect(bootstrapped.variation(FLAG, false)).toBe(true);
    const viaWeb = WebFeature.getClient(`${name}-web`).getBooleanDetails(FLAG, false);
    expect([viaWeb.value, viaWeb.errorCode]).toEqual([false, "PROVIDER_NOT_READY"]);
    return client;
  }

  beforeAll(async () => {
    process.on("unhandledRejection", onRejection);
    // TMPDIR is a scoped directory for the run (scripts/test-tmp-scope.ts); it is removed after it.
    scratch = mkdtempSync(join(tmpdir(), "toggleslash-outage-"));
    mkdirSync(join(scratch, "home"));
    assembly = await buildServer();
    server = await startServer(assembly, {
      dbPath: join(scratch, "toggleslash.db"),
      adminToken: ADMIN_TOKEN,
    });
    proxy = await startProxy(portOf(server.url));
    cli = cliFor(server);

    await cli.json(["projects", "create", PROJECT, "--name", "Greenhouse"]);
    await cli.json(["envs", "create", ENV, "--project", PROJECT]);
    await cli.json(["flags", "create", FLAG, "--project", PROJECT, "--client-visible"]);
    await cli.json(["flags", "on", FLAG, "--project", PROJECT, "--env", ENV]);
    const keys = await Promise.all(
      (["server", "client"] as const).map((kind) =>
        cli.json([
          "keys",
          "create",
          "--project",
          PROJECT,
          "--env",
          ENV,
          "--kind",
          kind,
          "--name",
          `outage-${kind}`,
        ]),
      ),
    );
    const [serverCreated, clientCreated] = keys;
    serverKey = text(record(serverCreated)["key"]);
    clientKey = text(record(clientCreated)["key"]);
  });

  afterAll(async () => {
    process.off("unhandledRejection", onRejection);
    try {
      await Promise.all([
        ServerFeature.close(),
        WebFeature.close(),
        sdk?.close(),
        browser?.close(),
        ...extraClients.map((client) => client.close()),
        ...extraBrowsers.map((client) => client.close()),
      ]);
    } finally {
      try {
        await proxy?.close();
        await server?.stop();
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
  });

  it("loads the flags through the proxy into all four SDKs", async () => {
    sdk = createClient({ url: url(), sdkKey: serverKey, ...SDK_TIMING, onError });
    browser = createBrowserClient({
      url: url(),
      clientKey,
      context: { key: KEY },
      ...SDK_TIMING,
      onError: (error) => browserErrors.push(error),
    });
    await WebFeature.setContext("outage-web", { targetingKey: KEY });
    const [ready] = await Promise.all([
      sdk.ready(),
      browser.ready(),
      ServerFeature.setProviderAndWait(
        "outage",
        new ToggleSlashProvider(
          createClient({ url: url(), sdkKey: serverKey, ...SDK_TIMING, onError }),
        ),
      ),
      WebFeature.setProviderAndWait(
        "outage-web",
        new ToggleSlashWebProvider({ url: url(), clientKey, ...SDK_TIMING, onError }),
      ),
    ]);
    expect(ready).toBe(true);
    openFeature = ServerFeature.getClient("outage");
    openFeatureWeb = WebFeature.getClient("outage-web");
    await servesNow(ON);
    await until("the server SDK's stream to connect", () => sdk.status().stream === "connected");
    expect(errors).toEqual([]);
    expect(browserErrors).toEqual([]);
  });

  it("keeps serving the last flags, at once, when the server stops", async () => {
    proxy?.down();
    await server?.stop();
    await until(
      "the server SDK to see the network error",
      () => sdk.status().lastError === "network",
    );
    // A few failed polls later, every SDK still holds what it had.
    await until("the browser SDK to fail three times", () => browserErrors.length >= 3);
    await servesNow(ON);
    expect(sdk.status()).toMatchObject({ lastError: "network", stream: "disconnected" });
    expect(sdk.status().etag).not.toBeNull();
    expect(rejections).toEqual([]);
  });

  it("serves fallbacks or bootstrap values when it starts with the server down", async () => {
    await coldStart("cold-down");
    await servesNow(ON);
    expect(rejections).toEqual([]);
  });

  it("keeps serving at once, and waits no longer than the request timeout, when the server hangs", async () => {
    proxy?.stall();
    await until("the server SDK to see a timeout", () => sdk.status().lastError === "timeout");
    await servesNow(ON);
    const cold = await coldStart("cold-stall");
    expect(cold.status().lastError).toBe("timeout");
    await servesNow(ON);
    expect(rejections).toEqual([]);
  });

  it("picks up a flip made while it was away once a new server process is back", async () => {
    // A new process on the same database, on a new port; the SDKs still see a hung server.
    server = await startServer(assembly, {
      dbPath: join(scratch, "toggleslash.db"),
      adminToken: ADMIN_TOKEN,
    });
    cli = cliFor(server);
    expect((await cli.run(["flags", "off", FLAG, "--project", PROJECT, "--env", ENV])).code).toBe(
      0,
    );
    await servesNow(ON);

    proxy?.forward(portOf(server.url));
    await until("every SDK to serve the flip made while it was down", async () => {
      const { answers } = await served();
      return JSON.stringify(answers) === JSON.stringify(OFF);
    });
    await servesNow(OFF);

    // And a change after it comes back arrives too, with no restart of any SDK.
    expect((await cli.run(["flags", "on", FLAG, "--project", PROJECT, "--env", ENV])).code).toBe(0);
    await until("every SDK to serve the flip made after it came back", async () => {
      const { answers } = await served();
      return JSON.stringify(answers) === JSON.stringify(ON);
    });
    await until(
      "the server SDK's stream to connect again",
      () => sdk.status().stream === "connected",
    );
    expect(sdk.status().lastError).toBeNull();
    expect(rejections).toEqual([]);
  });
});
