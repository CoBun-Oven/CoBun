import { dataPath } from "@cobun-oven/shared";
import { homedir } from "os";
import { join } from "path";
import { z } from "zod";
import {
  ensurePrivateDirectory,
  withLocalFileWrite,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
} from "@cobun-oven/shared";
import { ProviderConfigSchema } from "../schema.js";

const ProviderProfileIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const MAX_PROVIDER_PROFILES_BYTES = 1024 * 1024;

/** Manual entries survive a catalog refresh, including duplicates returned by the API. */
export function configuredModelIds(profile: {
  models?: string[];
  modelSource?: "manual";
  manualModels?: string[];
  hiddenModels?: string[];
}): string[] {
  const hidden = new Set(profile.modelSource === "manual" ? [] : profile.hiddenModels);
  const ids = new Set<string>();
  for (const raw of profile.models ?? []) {
    const id = raw.trim();
    if (id && !hidden.has(id)) ids.add(id);
  }
  for (const raw of profile.manualModels ?? []) {
    const id = raw.trim();
    if (id) ids.add(id);
  }
  return [...ids];
}

export const ProviderProfileSchema = z.object({
  id: ProviderProfileIdSchema,
  name: z.string().trim().min(1).max(120),
  config: ProviderConfigSchema.omit({ apiKey: true }),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const ConversationModelSchema = z.object({
  provider: z.string().trim().min(1).max(256),
  model: z.string().trim().min(1).max(512),
  manual: z.literal(true).optional(),
}).strict();
export type ConversationModel = z.infer<typeof ConversationModelSchema>;

const ProviderProfilesFileSchema = z.object({
  version: z.literal(1).prefault(1),
  activeProvider: ProviderProfileIdSchema.optional(),
  recentConversationModel: ConversationModelSchema.optional().catch(undefined),
  imageModel: ConversationModelSchema.optional().catch(undefined),
  videoModel: ConversationModelSchema.optional().catch(undefined),
  profiles: z.array(ProviderProfileSchema).max(100),
});

export type ProviderProfile = z.infer<typeof ProviderProfileSchema>;
export type ProviderProfilesSnapshot = z.infer<
  typeof ProviderProfilesFileSchema
>;

export interface ProviderProfileStoreOptions {
  cobunDir?: string;
  platform?: NodeJS.Platform;
}

const EMPTY_SNAPSHOT: ProviderProfilesSnapshot = {
  version: 1,
  profiles: [],
};

/** Persist non-secret provider metadata separately from encrypted credentials. */
export class ProviderProfileStore {
  private readonly cobunDir: string;
  private readonly profilePath: string;
  private readonly isWindows: boolean;

  constructor(options: ProviderProfileStoreOptions = {}) {
    this.cobunDir = options.cobunDir ?? dataPath(homedir());
    this.profilePath = join(this.cobunDir, "providers.json");
    this.isWindows = (options.platform ?? process.platform) === "win32";
  }

  public read(): ProviderProfilesSnapshot {
    for (const candidate of [this.profilePath, `${this.profilePath}.bak`]) {
      try {
        const raw = readBoundedRegularFile(
          candidate,
          MAX_PROVIDER_PROFILES_BYTES,
        );
        if (raw === undefined) continue;
        const parsed = ProviderProfilesFileSchema.safeParse(JSON.parse(raw));
        if (parsed.success) return parsed.data;
      } catch {
        // Fall back to the last known-good provider profile snapshot.
      }
    }
    return structuredClone(EMPTY_SNAPSHOT);
  }

  public list(): ProviderProfile[] {
    return this.read().profiles;
  }

  public get(id: string): ProviderProfile | undefined {
    const parsedId = ProviderProfileIdSchema.safeParse(id);
    if (!parsedId.success) return undefined;
    return this.read().profiles.find((profile) => profile.id === parsedId.data);
  }

  public upsert(
    profile: Omit<ProviderProfile, "createdAt" | "updatedAt"> & {
      createdAt?: string;
      updatedAt?: string;
    },
    { activate = false } = {},
  ): ProviderProfile {
    return this.change(snapshot => {
      const existing = snapshot.profiles.find(
        (candidate) => candidate.id === profile.id,
      );
      const now = new Date().toISOString();
      const validated = ProviderProfileSchema.parse({
        ...profile,
        createdAt: profile.createdAt ?? existing?.createdAt ?? now,
        updatedAt: profile.updatedAt ?? now,
      });
      if (
        existing
        && (existing.config.baseUrl !== validated.config.baseUrl
          || existing.config.apiKeyEnv !== validated.config.apiKeyEnv)
      ) {
        if (snapshot.imageModel?.provider === validated.id) delete snapshot.imageModel;
        if (snapshot.videoModel?.provider === validated.id) delete snapshot.videoModel;
      }
      snapshot.profiles = [
        validated,
        ...snapshot.profiles.filter((candidate) => candidate.id !== validated.id),
      ];
      if (activate) snapshot.activeProvider = validated.id;
      this.write(snapshot);
      return validated;
    });
  }

  /** Commit just the discovered fields under the profile lock, never resurrect a removed account. */
  public updateCatalog(
    expected: ProviderProfile,
    catalog: Pick<ProviderProfile["config"], "models" | "modelCapabilities" | "hearthMedia">,
  ): boolean {
    return this.change(snapshot => {
      const saved = snapshot.profiles.find(profile => profile.id === expected.id);
      if (
        !saved || saved.config.modelSource === "manual"
        || JSON.stringify(saved) !== JSON.stringify(expected)
      ) return false;
      const next = ProviderProfileSchema.parse({
        ...saved,
        config: {
          ...saved.config,
          models: catalog.models,
          modelCapabilities: catalog.modelCapabilities,
          hearthMedia: catalog.hearthMedia,
        },
      });
      if (JSON.stringify(next.config) !== JSON.stringify(saved.config)) {
        saved.config = next.config;
        saved.updatedAt = new Date().toISOString();
        this.write(snapshot);
      }
      return true;
    });
  }

  public delete(id: string): ProviderProfile | undefined {
    return this.change(snapshot => {
      const profile = snapshot.profiles.find((candidate) => candidate.id === id);
      if (!profile) return undefined;
      snapshot.profiles = snapshot.profiles.filter(
        (candidate) => candidate.id !== id,
      );
      if (snapshot.imageModel?.provider === id) delete snapshot.imageModel;
      if (snapshot.videoModel?.provider === id) delete snapshot.videoModel;
      if (snapshot.activeProvider === id) delete snapshot.activeProvider;
      if (snapshot.recentConversationModel?.provider === id)
        delete snapshot.recentConversationModel;
      this.write(snapshot);
      return profile;
    });
  }

  /** Store the latest chat choice and each generation preference independently. */
  public setConversationModel(
    key: "recentConversationModel" | "imageModel" | "videoModel",
    choice: ConversationModel | null,
  ): void {
    return this.change(snapshot => {
      if (choice) snapshot[key] = ConversationModelSchema.parse(choice);
      else delete snapshot[key];
      this.write(snapshot);
    });
  }

  public setActive(id: string | undefined): void {
    return this.change(snapshot => {
      if (id !== undefined) {
        const validatedId = ProviderProfileIdSchema.parse(id);
        if (!snapshot.profiles.some((profile) => profile.id === validatedId)) {
          throw new Error(`Provider profile not found: ${validatedId}`);
        }
        snapshot.activeProvider = validatedId;
      } else {
        delete snapshot.activeProvider;
      }
      this.write(snapshot);
    });
  }

  private change<T>(mutate: (snapshot: ProviderProfilesSnapshot) => T): T {
    ensurePrivateDirectory(this.cobunDir, {
      platform: this.isWindows ? "win32" : "linux",
      windowsAcl: false,
    });
    return withLocalFileWrite(join(this.cobunDir, "providers.sqlite"), () => mutate(this.read()));
  }

  private write(snapshot: ProviderProfilesSnapshot): void {
    const validated = ProviderProfilesFileSchema.parse(snapshot);
    const serialized = `${JSON.stringify(validated, null, 2)}\n`;
    if (Buffer.byteLength(serialized) > MAX_PROVIDER_PROFILES_BYTES) {
      throw new Error("Provider profiles exceed the 1 MiB storage limit.");
    }
    const current = readBoundedRegularFile(
      this.profilePath,
      MAX_PROVIDER_PROFILES_BYTES,
    );
    if (current !== undefined) {
      let previous: ProviderProfilesSnapshot | undefined;
      try {
        const parsed = ProviderProfilesFileSchema.safeParse(
          JSON.parse(current),
        );
        if (parsed.success) previous = parsed.data;
      } catch {
        // Preserve an existing last-known-good backup if the primary is corrupt.
      }
      if (previous) {
        replacePrivateFileAtomically(
          `${this.profilePath}.bak`,
          `${JSON.stringify(previous, null, 2)}\n`,
        );
      }
    }
    replacePrivateFileAtomically(this.profilePath, serialized);
  }
}
