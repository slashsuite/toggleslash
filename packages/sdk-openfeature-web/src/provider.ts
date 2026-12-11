import {
  type BrowserClient,
  type BrowserClientOptions,
  createBrowserClient,
  type ErrorCode as SdkErrorCode,
  type Reason,
} from "@slashsuite/toggleslash-sdk-browser";
import {
  ErrorCode,
  type EvaluationContext,
  type JsonValue,
  OpenFeatureEventEmitter,
  type Provider,
  ProviderEvents,
  type ResolutionDetails,
  StandardResolutionReasons,
} from "@openfeature/web-sdk";

/** The browser client's options, less the context and its signature, which come from OpenFeature's context. */
export type ToggleSlashWebProviderOptions = Omit<BrowserClientOptions, "context" | "signature"> & {
  /**
   * Signs a context for an environment with secure mode on: return the signature the application's server made
   * for it. Called with every context that has a `targetingKey`. Without it no signature is sent.
   */
  sign?: (context: EvaluationContext) => string | undefined | Promise<string | undefined>;
};

const REASONS: Record<Reason["kind"], string> = {
  OFF: StandardResolutionReasons.DISABLED,
  TARGET_MATCH: StandardResolutionReasons.TARGETING_MATCH,
  RULE_MATCH: StandardResolutionReasons.TARGETING_MATCH,
  FALLTHROUGH: StandardResolutionReasons.DEFAULT,
  PREREQUISITE_FAILED: "PREREQUISITE_FAILED",
  ERROR: StandardResolutionReasons.ERROR,
};

const ERROR_CODES: Record<SdkErrorCode, ErrorCode> = {
  NOT_READY: ErrorCode.PROVIDER_NOT_READY,
  FLAG_NOT_FOUND: ErrorCode.FLAG_NOT_FOUND,
  TYPE_MISMATCH: ErrorCode.TYPE_MISMATCH,
  INVALID_CONTEXT: ErrorCode.INVALID_CONTEXT,
  MALFORMED_FLAG: ErrorCode.PARSE_ERROR,
  MALFORMED_SEGMENT: ErrorCode.PARSE_ERROR,
  SEGMENT_NOT_FOUND: ErrorCode.GENERAL,
  PREREQUISITE_CYCLE: ErrorCode.GENERAL,
  PREREQUISITE_DEPTH_EXCEEDED: ErrorCode.GENERAL,
  EVALUATION_FAILED: ErrorCode.GENERAL,
};

/** The SDK context for an OpenFeature one: `targetingKey` is the key, the rest are attributes. */
function toSdkContext(
  context: EvaluationContext,
): { key: string; attributes: Record<string, unknown> } | null {
  const { targetingKey, ...rest } = context;
  if (typeof targetingKey !== "string" || targetingKey === "") return null;
  const attributes: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(rest)) {
    attributes[name] = value instanceof Date ? value.toISOString() : value;
  }
  return { key: targetingKey, attributes };
}

/**
 * An OpenFeature web provider over the ToggleSlash browser SDK. It makes the browser client from OpenFeature's
 * context and evaluates nothing itself: the server does, and the client caches the answer.
 */
export class ToggleSlashWebProvider implements Provider {
  readonly metadata = { name: "ToggleSlash" } as const;
  readonly runsOn = "client";
  readonly events = new OpenFeatureEventEmitter();

  private client: BrowserClient | null = null;
  private unsubscribe: () => void = () => undefined;
  /** False while OpenFeature's context has no `targetingKey`: every flag then answers `TARGETING_KEY_MISSING`. */
  private keyed = false;
  /** Bumped by every context and by close: a context whose signature arrives late is dropped. */
  private generation = 0;
  /** True from close until the next initialize: OpenFeature still calls onContextChange on a closed provider. */
  private closed = false;

  constructor(private readonly options: ToggleSlashWebProviderOptions) {}

  /** Makes the client for the context and waits for its first answer or failure. It never rejects. */
  async initialize(context: EvaluationContext = {}): Promise<void> {
    this.closed = false;
    await this.use(context);
  }

  /** Evaluates for the new context. The old values serve until the new answer arrives. It never rejects. */
  async onContextChange(_old: EvaluationContext, context: EvaluationContext): Promise<void> {
    if (this.closed) return;
    await this.use(context);
  }

  async onClose(): Promise<void> {
    this.closed = true;
    this.generation++;
    this.keyed = false;
    this.unsubscribe();
    this.unsubscribe = () => undefined;
    const client = this.client;
    this.client = null;
    await client?.close();
  }

  resolveBooleanEvaluation(flagKey: string, defaultValue: boolean) {
    return this.resolve(flagKey, defaultValue);
  }

  resolveStringEvaluation(flagKey: string, defaultValue: string) {
    return this.resolve(flagKey, defaultValue);
  }

  resolveNumberEvaluation(flagKey: string, defaultValue: number) {
    return this.resolve(flagKey, defaultValue);
  }

  resolveObjectEvaluation<T extends JsonValue>(flagKey: string, defaultValue: T) {
    return this.resolve(flagKey, defaultValue);
  }

  private async use(context: EvaluationContext): Promise<void> {
    const generation = ++this.generation;
    const sdkContext = toSdkContext(context);
    this.keyed = sdkContext !== null;
    if (sdkContext === null) return;
    const signature = await this.signed(context);
    if (generation !== this.generation) return;
    if (this.client !== null) {
      await this.client.identify(sdkContext, signature);
      return;
    }
    const { sign: _sign, ...options } = this.options;
    const client = createBrowserClient({
      ...options,
      context: sdkContext,
      ...(signature === undefined ? {} : { signature }),
    });
    this.client = client;
    await client.ready();
    // Subscribed after the first answer, which OpenFeature announces as READY, not as a configuration change.
    // A context change during the wait keeps this client; only close replaces it.
    if (this.client !== client) return;
    this.unsubscribe = client.on("change", (flags) => {
      this.events.emit(ProviderEvents.ConfigurationChanged, { flagsChanged: flags });
    });
  }

  /** The `sign` option's signature. A failure goes to `onError`, and the context is sent unsigned. */
  private async signed(context: EvaluationContext): Promise<string | undefined> {
    if (this.options.sign === undefined) return undefined;
    try {
      return await this.options.sign(context);
    } catch (error) {
      try {
        this.options.onError?.(error);
      } catch {
        // the caller's handler is not ours to fail on
      }
      return undefined;
    }
  }

  private resolve<T>(flagKey: string, defaultValue: T): ResolutionDetails<T> {
    if (!this.keyed) return failed(defaultValue, ErrorCode.TARGETING_KEY_MISSING);
    if (this.client === null) return failed(defaultValue, ErrorCode.PROVIDER_NOT_READY);
    const detail = this.client.detail(flagKey, defaultValue);
    const { reason } = detail;
    // OpenFeature serves the default for any resolution with an error code, so a bootstrap value goes out as CACHED.
    if (
      reason.kind === "ERROR" &&
      reason.code === "NOT_READY" &&
      Object.hasOwn(this.client.allFlags(), flagKey)
    ) {
      return { value: detail.value, reason: StandardResolutionReasons.CACHED };
    }
    const resolution: ResolutionDetails<T> = { value: detail.value, reason: REASONS[reason.kind] };
    if (detail.variationIndex !== null) resolution.variant = String(detail.variationIndex);
    if (reason.kind === "ERROR") {
      resolution.errorCode = ERROR_CODES[reason.code];
      resolution.errorMessage = reason.code;
    }
    return resolution;
  }
}

function failed<T>(value: T, errorCode: ErrorCode): ResolutionDetails<T> {
  return { value, reason: StandardResolutionReasons.ERROR, errorCode };
}
