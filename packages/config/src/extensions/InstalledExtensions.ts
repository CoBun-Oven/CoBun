import { dataPath } from "@cobun-oven/shared";
import { existsSync, lstatSync } from "fs";
import { relative, resolve } from "path";
import { z } from "zod";
import { readBoundedRegularFile } from "@cobun-oven/shared";
import type { CoBunConfig } from "../schema.js";
import type { LifecycleHookEvent } from "../LifecycleHooks.js";
import {
  loadCoBunExtensionManifest,
  verifyCoBunExtensionSignature,
  type CoBunExtensionManifest,
} from "./ExtensionManifest.js";
import {
  createExtensionToolRuntimeName,
  loadExtensionToolDefinition,
  type ExtensionToolDefinition,
} from "./ExtensionTool.js";

export * from "./ExtensionIntegrity.js";
import {
  ExtensionDigestAlgorithmSchema,
  MAX_EXTENSION_REGISTRY_BYTES,
  assertExtensionIntegrity,
  hashExtensionSigningTree,
  type ExtensionIntegrity,
} from "./ExtensionIntegrity.js";
import { validateContributionPermissions } from "./ExtensionPermissions.js";
export const InstalledExtensionIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{1,127}$/);

const InstalledExtensionSchema = z.object({
  id: InstalledExtensionIdSchema,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  digestAlgorithm: ExtensionDigestAlgorithmSchema.prefault("sha256-v1"),
  trusted: z.boolean(),
  path: z.string(),
  manifestFile: z.string().min(1).max(4096).prefault("extension.yaml"),
});
const ExtensionRegistrySchema = z.object({
  schemaVersion: z.literal(1),
  extensions: z.array(InstalledExtensionSchema).max(500).prefault([]),
});

export interface InstalledExtensionToolContribution {
  extensionId: string;
  integrity?: ExtensionIntegrity;
  extensionRoot: string;
  contributionName: string;
  runtimeName: string;
  risk: "read" | "write" | "execute" | "dangerous";
  definition: ExtensionToolDefinition;
  filesystem: Array<{
    mode: "read" | "write";
    scope: string;
  }>;
}

const installedExtensionTools = new WeakMap<
  CoBunConfig,
  readonly InstalledExtensionToolContribution[]
>();

/** Read runtime-only tool provenance that cannot be injected by config files. */
export function getInstalledExtensionToolContributions(
  config: CoBunConfig,
): readonly InstalledExtensionToolContribution[] {
  return (installedExtensionTools.get(config) ?? []).map(item => structuredClone(item));
}

/** Preserve verified runtime provenance across final policy/schema cloning. */
export function setInstalledExtensionToolContributions(
  config: CoBunConfig,
  contributions: readonly InstalledExtensionToolContribution[],
): void {
  installedExtensionTools.set(
    config,
    Object.freeze(contributions.map((entry) => structuredClone(entry))),
  );
}

/** Merge integrity-checked, explicitly trusted MCP contributions. */
export function applyInstalledExtensionContributions(
  source: CoBunConfig,
  homeDirectory: string,
): CoBunConfig {
  const registryPath = dataPath(homeDirectory, "extensions.json");
  if (!existsSync(registryPath)) return source;
  let registry: unknown;
  try {
    const raw = readBoundedRegularFile(
      registryPath,
      MAX_EXTENSION_REGISTRY_BYTES,
    );
    if (raw === undefined) return source;
    registry = JSON.parse(raw);
  } catch {
    return source;
  }
  const parsed = ExtensionRegistrySchema.safeParse(registry);
  if (!parsed.success) return source;

  const config = structuredClone(source);
  const runtimeTools: InstalledExtensionToolContribution[] = [];
  const runtimeToolNames = new Set<string>();
  const extensionsRoot = dataPath(homeDirectory, "extensions");
  let addedServers = false;
  const activated = new Set<string>();
  const allowedExtensions = source.managedPolicy?.allowedExtensions;
  for (const extension of parsed.data.extensions) {
    if (!extension.trusted || activated.has(extension.id)) continue;
    if (allowedExtensions && !allowedExtensions.includes(extension.id)) {
      continue;
    }
    const root = resolve(extension.path);
    if (root !== resolve(extensionsRoot, extension.id)) continue;
    try {
      const { digest, digestAlgorithm } = extension;
      const integrity = { digest, digestAlgorithm };
      assertExtensionIntegrity(root, integrity);
      const manifest = loadCoBunExtensionManifest(root, extension.manifestFile);
      if (manifest.id !== extension.id) continue;
      const trustRoots = source.security.extensionTrustRoots;
      if (
        Object.keys(trustRoots).length > 0
        && (!manifest.signature
          || !verifyCoBunExtensionSignature(
            manifest,
            hashExtensionSigningTree(root, extension.manifestFile),
            trustRoots,
          ))
      ) continue;
      validateContributionPermissions(manifest);

      // Stage all contributions. A malformed tool must not leave an executable hook behind.
      const tools: InstalledExtensionToolContribution[] = [];
      const names = new Set(runtimeToolNames);
      applyTrustedExtensionTools(config, manifest, root, tools, names);
      const hooks = structuredClone(config.hooks);
      applyTrustedExtensionHooks({ ...config, hooks }, manifest, root, integrity);
      const servers = config.managedPolicy?.disableMcp
        ? []
        : Object.entries(manifest.contributes.mcpServers)
          .map(([name, server]) => [`${extension.id}.${name}`, server] as const)
          .filter(([key]) => !Object.hasOwn(config.mcpServers, key));
      if (Object.keys(config.mcpServers).length + servers.length > 100) continue;
      for (const [name, server] of servers) config.mcpServers[name] = server;
      if (servers.length) addedServers = true;
      config.hooks = hooks;
      for (const tool of tools) {
        runtimeTools.push({ ...tool, integrity });
        runtimeToolNames.add(tool.runtimeName);
      }
      activated.add(extension.id);
    } catch {
      continue;
    }
  }
  if (
    addedServers
    && !config.managedPolicy?.disableMcp
  )
    config.tools.mcp.enabled = true;
  setInstalledExtensionToolContributions(config, runtimeTools);
  return config;
}

function applyTrustedExtensionTools(
  config: CoBunConfig,
  manifest: CoBunExtensionManifest,
  extensionRoot: string,
  target: InstalledExtensionToolContribution[],
  names: Set<string>,
): void {
  if (
    manifest.contributes.tools.length === 0
    || !manifest.permissions.process
    || config.managedPolicy?.disableExtensionTools
  ) {
    return;
  }
  for (const contribution of manifest.contributes.tools) {
    // A native sandbox can enforce all-or-nothing network isolation, not an
    // exact hostname allow-list. Network tools therefore remain fail-closed;
    // extensions should expose remote capabilities through governed MCP.
    if (contribution.risk === "network") continue;
    const definition = loadExtensionToolDefinition(
      extensionRoot,
      contribution.path,
    );
    const entrypoint = resolve(extensionRoot, definition.entrypoint);
    const relation = relative(extensionRoot, entrypoint);
    if (
      !relation
      || relation.startsWith("..")
      || !existsSync(entrypoint)
      || lstatSync(entrypoint).isSymbolicLink()
      || !lstatSync(entrypoint).isFile()
    ) {
      throw new Error(
        `Extension tool entrypoint is missing or unsafe: ${definition.entrypoint}`,
      );
    }
    const runtimeName = createExtensionToolRuntimeName(
      manifest.id,
      contribution.name,
    );
    if (names.has(runtimeName)) {
      throw new Error(`Duplicate extension tool runtime name: ${runtimeName}`);
    }
    names.add(runtimeName);
    target.push({
      extensionId: manifest.id,
      extensionRoot,
      contributionName: contribution.name,
      runtimeName,
      risk: contribution.risk,
      definition,
      filesystem: structuredClone(manifest.permissions.filesystem),
    });
  }
}

/**
 * Materialize only trusted, integrity-checked extension hooks.
 *
 * The runtime receives provenance metadata and will force these hooks through
 * a required process sandbox with a read-only extension working directory.
 * Keeping this conversion here makes it impossible for a loose manifest file
 * to become an executable lifecycle hook merely by being discoverable.
 */
function applyTrustedExtensionHooks(
  config: CoBunConfig,
  manifest: CoBunExtensionManifest,
  extensionRoot: string,
  integrity: ExtensionIntegrity,
): void {
  if (
    manifest.contributes.hooks.length === 0
    || !manifest.permissions.process
    || config.managedPolicy?.disableExtensionHooks
  ) {
    return;
  }
  const lifecycle = (config.hooks.lifecycle ??= {});
  for (const hook of manifest.contributes.hooks) {
    const event = extensionHookEvent(hook.event);
    if (!event) continue;
    const list = lifecycle[event] ?? [];
    if (list.length >= 16) throw Error("Extension lifecycle hook limit exceeded.");
    list.push({
      command: hook.command,
      ...(hook.matcher ? { matcher: hook.matcher } : {}),
      timeoutMs: hook.timeoutMs,
      onFailure: hook.onFailure,
      extension: { id: manifest.id, root: extensionRoot, integrity },
    });
    lifecycle[event] = list;
  }
}

function extensionHookEvent(value: string): LifecycleHookEvent | undefined {
  const events: Record<string, LifecycleHookEvent> = {
    session_start: "sessionStart",
    prompt_submit: "promptSubmit",
    permission_request: "permissionRequest",
    pre_tool: "preToolUse",
    post_tool: "postToolUse",
    post_tool_failure: "postToolFailure",
    pre_compact: "preCompact",
    post_compact: "postCompact",
    verification_start: "verificationStart",
    verification_end: "verificationEnd",
    agent_start: "subagentStart",
    agent_end: "subagentStop",
    subagent_stop: "subagentStop",
    session_stop: "stop",
  };
  return events[value];
}
