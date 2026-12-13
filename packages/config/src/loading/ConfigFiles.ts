import { readBoundedRegularFile } from "@cobun-oven/shared";
import { parse } from "yaml";
import {
  ConfigSchema,
  COBUN_CONFIG_SCHEMA_VERSION,
  PricingTableSchema,
  type CoBunConfig,
} from "../schema.js";
import { isRecord, mergeConfig } from "./ConfigMerge.js";
import { sanitizeUntrustedProjectConfig } from "./ProjectTrust.js";

const MAX_CONFIG_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PRICING_FILE_BYTES = 1024 * 1024;

function warnIgnoredConfiguration(filePath: string): void {
  // Parser errors can echo nearby YAML source, which may contain credentials.
  console.warn(`Warning: Invalid configuration at ${filePath}; file ignored.`);
}

function hasUnsupportedSchemaVersion(source: unknown): boolean {
  if (!isRecord(source) || source.schemaVersion === undefined) return false;
  return source.schemaVersion !== COBUN_CONFIG_SCHEMA_VERSION;
}

function warnUnsupportedConfiguration(filePath: string): void {
  console.warn(
    `Warning: Configuration at ${filePath} uses an unsupported schema version; CoBun supports version ${COBUN_CONFIG_SCHEMA_VERSION}. File ignored.`,
  );
}

/** A rejected optional document leaves the entire preceding layer intact. */
export function readConfigLayer(config: CoBunConfig, path: string, trusted: boolean): CoBunConfig {
  try {
    const raw = readBoundedRegularFile(path, MAX_CONFIG_FILE_BYTES, { allowSymbolicLink: true });
    if (raw === undefined) return config;
    const parsed: unknown = parse(raw);
    if (hasUnsupportedSchemaVersion(parsed)) {
      warnUnsupportedConfiguration(path);
      return config;
    }
    const admitted = trusted ? parsed : sanitizeUntrustedProjectConfig(parsed, config);
    const result = ConfigSchema.safeParse(mergeConfig(config, admitted));
    if (result.success) return result.data;
  } catch {
    // YAML and schema diagnostics can contain source values.
  }
  warnIgnoredConfiguration(path);
  return config;
}

/** Overlay optional local prices only after validating the complete file. */
export function applyPricing(config: CoBunConfig, pricingPath: string): void {
  try {
    const raw = readBoundedRegularFile(pricingPath, MAX_PRICING_FILE_BYTES, {
      allowSymbolicLink: true,
    });
    if (raw !== undefined) {
      const parsed = PricingTableSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        config.pricing = { ...config.pricing, ...parsed.data };
      } else {
        warnIgnoredConfiguration(pricingPath);
      }
    }
  } catch {
    warnIgnoredConfiguration(pricingPath);
  }
}
