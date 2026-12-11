import {
  type Client,
  ErrorCode,
  type EvaluationDetails,
  type FlagValue,
  InMemoryProvider,
  OpenFeature,
  ProviderEvents,
  StandardResolutionReasons,
} from "@openfeature/web-sdk";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { settle } from "./fake-clock.ts";
import { type Answer, served } from "./fake-server.ts";
import { start } from "./harness.ts";

const ANSWER: Answer = {
  "new-checkout": served(true, 0),
  "banner-text": served("Free shipping today", 1),
  "max-items": served(12, 2),
  theme: served({ accent: "teal", dense: false }, 0),
};

/** The same flags for the in-memory provider: each serves the value the evaluate answer above carries. */
const IN_MEMORY = {
  "new-checkout": { variants: { on: true, off: false }, defaultVariant: "on", disabled: false },
  "banner-text": {
    variants: { none: "", free: "Free shipping today" },
    defaultVariant: "free",
    disabled: false,
  },
  "max-items": { variants: { few: 3, many: 12 }, defaultVariant: "many", disabled: false },
  theme: {
    variants: { teal: { accent: "teal", dense: false } },
    defaultVariant: "teal",
    disabled: false,
  },
};

/** Application code that knows only OpenFeature: what a team's components read. */
function readFlags(client: Client) {
  const details = client.getBooleanDetails("new-checkout", false);
  return {
    checkout: client.getBooleanValue("new-checkout", false),
    banner: client.getStringValue("banner-text", ""),
    maxItems: client.getNumberValue("max-items", 1),
    theme: client.getObjectValue("theme", {}),
    details: { value: details.value, errorCode: details.errorCode },
  };
}

function plain<T extends FlagValue>(details: EvaluationDetails<T>) {
  const { value, reason, errorCode, variant } = details;
  return { value, reason, errorCode, variant };
}

beforeEach(async () => {
  await OpenFeature.setContext({ targetingKey: "u1", plan: "pro" });
});

afterEach(async () => {
  await OpenFeature.close();
  await OpenFeature.clearProviders();
  await OpenFeature.setContext({});
  OpenFeature.clearHandlers();
});

describe("ToggleSlashWebProvider", () => {
  test("swaps in for the in-memory provider with one line: the same code reads the same values", async () => {
    await OpenFeature.setProviderAndWait(new InMemoryProvider(IN_MEMORY));
    const inMemory = readFlags(OpenFeature.getClient());
    await OpenFeature.close();

    const { provider, server } = start(ANSWER);
    await OpenFeature.setProviderAndWait(provider);
    const toggleSlash = readFlags(OpenFeature.getClient());

    expect(toggleSlash).toEqual(inMemory);
    expect(toggleSlash.checkout).toBe(true);
    expect(toggleSlash.details).toEqual({ value: true, errorCode: undefined });
    expect(server.requestsTo("/sdk/v1/evaluate")[0]?.body).toEqual({
      context: { key: "u1", attributes: { plan: "pro" } },
    });
  });

  test("maps the browser SDK's detail: reason, variant and error code", async () => {
    const { provider } = start(ANSWER);
    await OpenFeature.setProviderAndWait(provider);
    const client = OpenFeature.getClient();

    expect(plain(client.getNumberDetails("max-items", 1))).toEqual({
      value: 12,
      reason: StandardResolutionReasons.DEFAULT,
      errorCode: undefined,
      variant: "2",
    });
    expect(plain(client.getBooleanDetails("missing-flag", false))).toMatchObject({
      value: false,
      reason: StandardResolutionReasons.ERROR,
      errorCode: ErrorCode.FLAG_NOT_FOUND,
    });
    expect(plain(client.getStringDetails("new-checkout", "x"))).toMatchObject({
      value: "x",
      errorCode: ErrorCode.TYPE_MISMATCH,
    });
  });

  test("a change signal and a new answer emit ConfigurationChanged with the changed keys", async () => {
    const { provider, server } = start(ANSWER);
    const client = OpenFeature.getClient();
    const changed: (string[] | undefined)[] = [];
    client.addHandler(ProviderEvents.ConfigurationChanged, (details) => {
      changed.push(details?.flagsChanged);
    });
    await OpenFeature.setProviderAndWait(provider);
    await settle();
    // The first answer is announced as READY, not as a change.
    expect(changed).toEqual([]);
    expect(client.getBooleanValue("new-checkout", true)).toBe(true);

    server.fallback = { ...ANSWER, "new-checkout": served(false, 1) };
    server.publish();
    await settle();

    expect(changed).toEqual([["new-checkout"]]);
    expect(client.getBooleanValue("new-checkout", true)).toBe(false);
  });

  test("a second context before the first answer keeps the change signal", async () => {
    await OpenFeature.setContext({ plan: "pro" });
    const { provider, server } = start(ANSWER);
    const changed: (string[] | undefined)[] = [];
    OpenFeature.getClient().addHandler(ProviderEvents.ConfigurationChanged, (details) => {
      changed.push(details?.flagsChanged);
    });
    await OpenFeature.setProviderAndWait(provider);

    const release = server.hold();
    const first = OpenFeature.setContext({ targetingKey: "u1" });
    await settle();
    const second = OpenFeature.setContext({ targetingKey: "u2" });
    release();
    await Promise.all([first, second]);
    await settle();

    server.fallback = { ...ANSWER, "new-checkout": served(false, 1) };
    server.publish();
    await settle();
    expect(changed).toEqual([["new-checkout"]]);
  });

  test("a new context sends one evaluate with the new key and its signature, and the values follow it", async () => {
    const { provider, server } = start(ANSWER, {
      sign: (context) => `sig-${String(context.targetingKey)}`,
    });
    server.signatures = new Map([
      ["u1", "sig-u1"],
      ["u2", "sig-u2"],
    ]);
    server.answers.set("u2", { ...ANSWER, "banner-text": served("Welcome back", 0) });
    await OpenFeature.setProviderAndWait(provider);
    await settle();
    const client = OpenFeature.getClient();
    expect(client.getStringValue("banner-text", "")).toBe("Free shipping today");
    const before = server.requestsTo("/sdk/v1/evaluate").length;

    await OpenFeature.setContext({ targetingKey: "u2" });

    const sent = server.requestsTo("/sdk/v1/evaluate").slice(before);
    expect(sent.map((seen) => seen.body)).toEqual([
      { context: { key: "u2", attributes: {} }, signature: "sig-u2" },
    ]);
    expect(client.getStringValue("banner-text", "")).toBe("Welcome back");
  });

  test("before the first answer a bootstrap value is served as CACHED; another key gets PROVIDER_NOT_READY", async () => {
    const { provider, server } = start(ANSWER, { bootstrap: { "new-checkout": true } });
    server.statuses.set("/sdk/v1/evaluate", { status: 503 });
    // OpenFeature answers PROVIDER_NOT_READY itself until initialize settles; it settles here on the failed evaluate.
    await OpenFeature.setProviderAndWait(provider);
    const client = OpenFeature.getClient();

    expect(plain(client.getBooleanDetails("new-checkout", false))).toEqual({
      value: true,
      reason: StandardResolutionReasons.CACHED,
      errorCode: undefined,
      variant: undefined,
    });
    expect(plain(client.getStringDetails("banner-text", "none"))).toMatchObject({
      value: "none",
      reason: StandardResolutionReasons.ERROR,
      errorCode: ErrorCode.PROVIDER_NOT_READY,
    });
    // A bootstrap value of the wrong type is a type mismatch, not CACHED.
    expect(plain(client.getStringDetails("new-checkout", "no"))).toMatchObject({
      value: "no",
      errorCode: ErrorCode.TYPE_MISMATCH,
    });
  });

  test("with the server failing, setProviderAndWait resolves, flags answer the default, then follow one good answer", async () => {
    const { provider, server, clock, errors } = start(ANSWER);
    server.down = true;
    await OpenFeature.setProviderAndWait(provider);
    const client = OpenFeature.getClient();

    expect(plain(client.getBooleanDetails("new-checkout", false))).toMatchObject({
      value: false,
      errorCode: ErrorCode.PROVIDER_NOT_READY,
    });
    expect(errors.length).toBeGreaterThan(0);

    server.down = false;
    await clock.advance(60_000);

    expect(plain(client.getBooleanDetails("new-checkout", false))).toMatchObject({
      value: true,
      errorCode: undefined,
    });
  });

  test("a context with no targetingKey answers TARGETING_KEY_MISSING and sends no evaluate", async () => {
    await OpenFeature.setContext({ plan: "pro" });
    const { provider, server } = start(ANSWER);
    await OpenFeature.setProviderAndWait(provider);
    const client = OpenFeature.getClient();

    expect(plain(client.getBooleanDetails("new-checkout", false))).toMatchObject({
      value: false,
      reason: StandardResolutionReasons.ERROR,
      errorCode: ErrorCode.TARGETING_KEY_MISSING,
    });
    expect(server.seen).toEqual([]);

    await OpenFeature.setContext({ targetingKey: "u1" });
    await settle();
    expect(client.getBooleanValue("new-checkout", false)).toBe(true);
    const evaluates = server.requestsTo("/sdk/v1/evaluate").length;
    expect(evaluates).toBeGreaterThan(0);

    await OpenFeature.setContext({ targetingKey: "" });
    await settle();
    expect(client.getBooleanDetails("new-checkout", false).errorCode).toBe(
      ErrorCode.TARGETING_KEY_MISSING,
    );
    expect(server.requestsTo("/sdk/v1/evaluate")).toHaveLength(evaluates);
  });

  test("maps a Date attribute to its ISO string", async () => {
    await OpenFeature.setContext({ targetingKey: "u1", since: new Date(Date.UTC(2026, 0, 2)) });
    const { provider, server } = start(ANSWER);
    await OpenFeature.setProviderAndWait(provider);

    expect(server.requestsTo("/sdk/v1/evaluate")[0]?.body).toEqual({
      context: { key: "u1", attributes: { since: "2026-01-02T00:00:00.000Z" } },
    });
  });

  test("close stops the client: no more requests and no more events, even on a new context", async () => {
    const { provider, server } = start(ANSWER);
    await OpenFeature.setProviderAndWait(provider);
    await settle();
    expect(server.openStreams).toBe(1);
    const changed: unknown[] = [];
    provider.events.addHandler(ProviderEvents.ConfigurationChanged, (details) => {
      changed.push(details);
    });

    await OpenFeature.close();
    await settle();

    expect(server.openStreams).toBe(0);
    const count = server.seen.length;
    server.publish();
    await OpenFeature.setContext({ targetingKey: "u3" });
    await settle();
    expect(server.seen).toHaveLength(count);
    expect(changed).toEqual([]);
  });
});
