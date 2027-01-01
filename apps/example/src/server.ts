import {
  createClient,
  signContext,
  type Client,
  type SingleContext,
} from "@slashsuite/toggleslash-sdk";
import { createApp } from "./app.ts";
import { buildBrowserBundle } from "./bundle.ts";

const DEFAULT_PORT = 4441;

class ConfigurationError extends Error {}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new ConfigurationError(`${name} is not set`);
  }
  return value;
}

/** An optional whole number of milliseconds; anything else is a mistake worth stopping for. */
function optionalMs(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new ConfigurationError(`${name} must be a whole number of milliseconds`);
  }
  return value;
}

/**
 * The signer for secure mode, from the optional `TOGGLESLASH_SIGNING_KEY` (an environment's PKCS#8 PEM). The key
 * stays in this closure: `createApp` gets the function, and the page gets only signatures. A key that cannot sign
 * stops startup here rather than at the first page.
 */
function signer(): ((user: SingleContext) => string) | undefined {
  const pem = process.env["TOGGLESLASH_SIGNING_KEY"];
  if (pem === undefined || pem === "") return undefined;
  const sign = (user: SingleContext) => signContext(pem, user);
  try {
    sign({ key: "startup-check" });
  } catch (error) {
    throw new ConfigurationError(`TOGGLESLASH_SIGNING_KEY cannot sign: ${String(error)}`);
  }
  return sign;
}

// Bun --hot re-evaluates this module in the same process. Keep one listener and
// serialize replacements, including the previous client's final usage flush.
interface Lifecycle {
  revision: number;
  pending: Promise<void>;
  stopping: boolean;
  active?: { server: Bun.Server<undefined>; client: Client; stop: () => void };
}

declare global {
  var toggleSlashExample: Lifecycle | undefined;
}
const lifecycle: Lifecycle = (globalThis.toggleSlashExample ??= {
  revision: 0,
  pending: Promise.resolve(),
  stopping: false,
});
const revision = ++lifecycle.revision;

async function start(): Promise<void> {
  const url = required("TOGGLESLASH_URL");
  const flushIntervalMs = optionalMs("TOGGLESLASH_FLUSH_INTERVAL_MS");
  const sdkKey = required("TOGGLESLASH_SDK_KEY");
  const clientKey = required("TOGGLESLASH_CLIENT_KEY");
  const sign = signer();
  const browserJs = await buildBrowserBundle();
  if (lifecycle.stopping || revision !== lifecycle.revision) return;

  const previous = lifecycle.active;
  const client = createClient({
    url,
    sdkKey,
    ...(flushIntervalMs === undefined ? {} : { flushIntervalMs }),
    onError: (error) => process.stderr.write(`example: sdk: ${String(error)}\n`),
  });
  let server: Bun.Server<undefined>;
  try {
    const fetch = createApp({ client, serverUrl: url, clientKey, browserJs, sign });
    if (previous) {
      server = previous.server;
      server.reload({ fetch });
    } else {
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: Number(process.env["PORT"] ?? DEFAULT_PORT),
        fetch,
      });
    }
  } catch (error) {
    await client.close();
    throw error;
  }
  if (previous) {
    process.off("SIGTERM", previous.stop);
    process.off("SIGINT", previous.stop);
  }
  const stop = () => {
    if (lifecycle.stopping) return;
    lifecycle.stopping = true;
    void shutdown(server, client);
  };
  lifecycle.active = { server, client, stop };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  process.stdout.write(`example: listening on http://127.0.0.1:${server.port}\n`);
  await previous?.client.close();
}

async function shutdown(server: Bun.Server<undefined>, client: Client) {
  await server.stop();
  await lifecycle.pending;
  await client.close();
  process.exit(0);
}

lifecycle.pending = lifecycle.pending.then(start).catch((error: unknown) => {
  const configError = error instanceof ConfigurationError;
  process.stderr.write(`example: ${configError ? error.message : Bun.inspect(error)}\n`);
  if (!lifecycle.active && revision === lifecycle.revision) process.exit(configError ? 2 : 1);
});
await lifecycle.pending;
