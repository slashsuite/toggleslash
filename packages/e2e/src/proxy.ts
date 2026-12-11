import { connect, createServer, type Socket } from "node:net";

/**
 * What the proxy does with a connection:
 * - `forward`: pipes it to the current server port.
 * - `down`: resets it at once, so the caller sees a network error, as from a server that is gone.
 * - `stall`: accepts it and never answers, as a server that hangs.
 */
export type ProxyMode = "forward" | "down" | "stall";

export interface Proxy {
  /** `http://127.0.0.1:<port>`: the one URL the SDKs know, whatever server process is behind it. */
  url: string;
  mode(): ProxyMode;
  /** Forwards every new connection to `port` on loopback, and drops any a `stall` held. */
  forward(port: number): void;
  /** Drops every open connection and resets every new one. */
  down(): void;
  /**
   * Drops every open connection, so a long-lived stream does not wait for its idle watchdog, and then
   * accepts every new one and never answers it.
   */
  stall(): void;
  /** Drops every connection and stops listening. */
  close(): Promise<void>;
}

/** The port of a `http://127.0.0.1:<port>` URL. */
export function portOf(url: string): number {
  return Number(new URL(url).port);
}

/** A TCP proxy on a port the OS picks, on loopback only, in front of one server at a time. */
export async function startProxy(targetPort: number): Promise<Proxy> {
  let mode: ProxyMode = "forward";
  let target = targetPort;
  const open = new Set<Socket>();

  const track = (socket: Socket): void => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
    // A reset or a destroy is what this proxy is for; an error on either side only ends the pair.
    socket.on("error", () => undefined);
  };

  const server = createServer((client) => {
    track(client);
    if (mode === "down") {
      client.resetAndDestroy();
      return;
    }
    if (mode === "stall") return;
    const upstream = connect(target, "127.0.0.1");
    track(upstream);
    client.pipe(upstream);
    upstream.pipe(client);
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  });

  const dropAll = (): void => {
    for (const socket of open) socket.destroy();
    open.clear();
  };

  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the proxy has no port");

  return {
    url: `http://127.0.0.1:${address.port}`,
    mode: () => mode,
    forward(port) {
      target = port;
      // A connection held by `stall` would otherwise wait out its caller's timeout.
      if (mode !== "forward") dropAll();
      mode = "forward";
    },
    down() {
      mode = "down";
      dropAll();
    },
    stall() {
      mode = "stall";
      dropAll();
    },
    async close() {
      dropAll();
      const closed = Promise.withResolvers<void>();
      server.close(() => closed.resolve());
      await closed.promise;
    },
  };
}
