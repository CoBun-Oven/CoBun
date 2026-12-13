import type { CoBunExtensionManifest } from "./ExtensionManifest.js";
import { McpServerConfigSchema } from "../schema.js";

/** Enforce the same manifest permissions at install and runtime activation. */
export function validateContributionPermissions(
  manifest: CoBunExtensionManifest,
): void {
  if (manifest.contributes.hooks.length > 0 && !manifest.permissions.process) {
    throw new Error(
      "Lifecycle hooks require process permission so CoBun can enforce the extension sandbox.",
    );
  }
  if (manifest.contributes.tools.length > 0 && !manifest.permissions.process) {
    throw new Error(
      "Extension tools require process permission so CoBun can enforce the extension sandbox.",
    );
  }
  const networkTool = manifest.contributes.tools.find(
    (tool) => tool.risk === "network",
  );
  if (networkTool) {
    throw new Error(
      `Extension tool "${networkTool.name}" requests network risk, but extension process tools are network-denied. Use a governed MCP contribution for remote capabilities.`,
    );
  }
  const declaredCredentials = new Set(manifest.permissions.credentials);
  const declaredHosts = new Set(
    manifest.permissions.network.map((host) => host.toLowerCase()),
  );
  for (const [name, server] of Object.entries(
    manifest.contributes.mcpServers,
  )) {
    McpServerConfigSchema.parse(server);
    if (!name || (manifest.id + "." + name).length > 256)
      throw Error("Invalid extension MCP server name.");
    if (server.transport === "stdio" && !manifest.permissions.process) {
      throw new Error(`MCP server "${name}" requires process permission.`);
    }
    if (server.transport === "streamable-http") {
      const host = new URL(server.url || "").hostname.toLowerCase();
      if (!declaredHosts.has(host)) {
        throw new Error(
          `MCP server "${name}" requires network permission for ${host}.`,
        );
      }
      if (server.oauth) {
        const tokenHost = new URL(server.oauth.tokenUrl).hostname.toLowerCase();
        if (!declaredHosts.has(tokenHost)) {
          throw new Error(
            `MCP server "${name}" requires network permission for OAuth host ${tokenHost}.`,
          );
        }
        if (server.oauth.authorizationUrl) {
          const authorizationHost = new URL(
            server.oauth.authorizationUrl,
          ).hostname.toLowerCase();
          if (!declaredHosts.has(authorizationHost)) {
            throw new Error(
              `MCP server "${name}" requires network permission for OAuth host ${authorizationHost}.`,
            );
          }
        }
      }
    }
    const credentialNames = [
      ...server.inheritEnv,
      server.bearerTokenEnv,
      server.oauth?.clientIdEnv,
      server.oauth?.clientSecretEnv,
    ].filter((value): value is string => Boolean(value));
    for (const credential of credentialNames) {
      if (!declaredCredentials.has(credential)) {
        throw new Error(
          `MCP server "${name}" must declare credential ${credential}.`,
        );
      }
    }
    if (
      Object.keys(server.headers || {}).some((header) =>
        /^(authorization|proxy-authorization|x-api-key|api-key)$/i.test(header)
      )
    ) {
      throw new Error(
        `MCP server "${name}" cannot embed credential headers in its manifest.`,
      );
    }
  }
}
