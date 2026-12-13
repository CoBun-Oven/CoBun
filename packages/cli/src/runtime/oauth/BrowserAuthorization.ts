import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import type { CoBunLanguage } from "@cobun-oven/config";
import { SignInError } from "./SignInError.js";
import type { SignInProvider } from "./SignInMarks.js";
import { startSignInPage } from "./SignInPage.js";
import { openBrowser } from "../SystemBrowser.js";

const random = () => randomBytes(32).toString("base64url");

/** Receive a single state-bound response on an ephemeral loopback port. */
export async function authorizeBrowser(
  provider: SignInProvider,
  client: string | undefined,
  signal: AbortSignal,
  open: (url: string) => Promise<void> = openBrowser,
  language: CoBunLanguage,
  buildUrl: (params: { redirect: URL; state: string; nonce: string; challenge: string }) => string,
) {
  signal.throwIfAborted();
  const state = random();
  const nonce = random();
  const verifier = random();
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 });
  server.maxConnections = 8;
  server.setTimeout(90_000);
  let accepted = false;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal });
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No loopback address");
    const redirect = new URL("http://127.0.0.1:" + address.port + "/auth/callback");
    const url = buildUrl({
      redirect,
      state,
      nonce,
      challenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    signal.throwIfAborted();
    const result = await new Promise<
      { code: string; clientId: string; finish: ReturnType<typeof startSignInPage> }
    >((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new SignInError(
        signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled",
      )), { once: true });
      server.once("error", reject);
      server.on("request", (req, res) => {
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Connection", "close");
        const [path, search] = (req.url ?? "").split("?", 2);
        const params = new URLSearchParams(search);
        if (
          accepted || req.method !== "GET" || req.headers.host !== redirect.host
          || path !== redirect.pathname
          || params.get("state") !== state || params.getAll("state").length !== 1
        ) {
          res.writeHead(400).end("Invalid callback.");
          return;
        }
        accepted = true;
        const code = params.get("code");
        const clientId = params.get("client_id") ?? client;
        if (
          params.has("error") || !code || params.getAll("code").length !== 1
          || params.getAll("client_id").length > 1 || !clientId
          || clientId === "dynamic_agent_client"
          || (client && clientId !== client)
          || (!client && !/^[a-zA-Z0-9._-]{1,256}$/.test(clientId))
        ) {
          const failure = new SignInError(
            params.get("error") === "access_denied" ? "cancelled" : "callback",
          );
          res.statusCode = 400;
          startSignInPage(res, language, provider)(failure);
          reject(failure);
          return;
        }
        resolve({ code, clientId, finish: startSignInPage(res, language, provider) });
      });
      void open(url).catch(reject);
    });
    return { ...result, nonce, verifier, redirectUri: redirect.href };
  } finally {
    server.close();
    if (!accepted) server.closeAllConnections();
  }
}
