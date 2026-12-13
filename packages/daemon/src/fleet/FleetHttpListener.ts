import { readFileSync } from "node:fs";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { Socket } from "node:net";

const SHUTDOWN_GRACE_MS = 2_000;
const STARTUP_TIMEOUT_MS = 10_000;
const HTTP_TIMEOUTS = {
  headersTimeout: 10_000,
  requestTimeout: 30_000,
  connectionsCheckingInterval: 1_000,
};

export interface FleetHttpServerAddress {
  protocol: "http" | "https";
  host: string;
  port: number;
}

interface FleetListenerOptions {
  host: string;
  port: number;
  tls?: { certFile: string; keyFile: string };
}

/** One listener generation, including sockets still reading or writing when shutdown begins. */
export class FleetHttpListener {
  private readonly connections = new Set<Socket>();
  private readonly startup = new AbortController();
  private readonly controller = new AbortController();
  private draining = false;
  private server?: HttpServer;
  private closing?: Promise<void>;

  constructor(private readonly options: FleetListenerOptions) {}

  public get accepting(): boolean {
    return !this.draining;
  }

  public get signal(): AbortSignal {
    return this.controller.signal;
  }

  public async bind(
    handle: (request: IncomingMessage, response: ServerResponse) => void,
  ): Promise<FleetHttpServerAddress> {
    const handler = (request: IncomingMessage, response: ServerResponse) => {
      response.once("finish", () => {
        if (this.draining) server.closeIdleConnections();
      });
      handle(request, response);
    };
    const { host, port, tls } = this.options;
    const server = tls
      ? createHttpsServer({
        ...HTTP_TIMEOUTS,
        cert: readFileSync(tls.certFile),
        key: readFileSync(tls.keyFile),
      }, handler)
      : createHttpServer(HTTP_TIMEOUTS, handler);
    server.on("connection", (socket: Socket) => {
      this.connections.add(socket);
      socket.once("close", () => this.connections.delete(socket));
    });
    this.server = server;
    const deadline = AbortSignal.timeout(STARTUP_TIMEOUT_MS);
    const signal = AbortSignal.any([deadline, this.startup.signal]);
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        server.off("listening", onListening);
        server.off("error", onError);
        signal.removeEventListener("abort", onAbort);
      };
      const onError = (error: unknown) => {
        cleanup();
        reject(error);
      };
      const onListening = () => {
        cleanup();
        resolve();
      };
      const onAbort = () => {
        // A failed bind may already have queued an error event. Keep its handler
        // until the socket closes even though the startup result is settled.
        server.off("listening", onListening);
        signal.removeEventListener("abort", onAbort);
        server.once("close", () => server.off("error", onError));
        reject(new Error(
          deadline.aborted
            ? "Fleet HTTP startup timed out."
            : "Fleet HTTP startup was interrupted by shutdown.",
        ));
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      server.once("listening", onListening);
      server.once("error", onError);
      try {
        server.listen(port, host);
      } catch (error) {
        onError(error);
      }
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Fleet HTTP server did not expose a TCP address.");
    }
    return { protocol: tls ? "https" : "http", host, port: address.port };
  }

  public beginDrain(): void {
    this.draining = true;
    this.startup.abort();
  }

  public close(): Promise<void> {
    this.beginDrain();
    this.closing ??= this.drainSockets();
    return this.closing;
  }

  private async drainSockets(): Promise<void> {
    const server = this.server;
    if (!server) {
      this.controller.abort();
      return;
    }
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeIdleConnections();
    let deadline: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        closed,
        new Promise<void>(resolve => {
          deadline = setTimeout(resolve, SHUTDOWN_GRACE_MS);
        }),
      ]);
    } finally {
      clearTimeout(deadline);
      this.controller.abort();
      for (const socket of this.connections) socket.destroy();
    }
    await closed;
  }
}
