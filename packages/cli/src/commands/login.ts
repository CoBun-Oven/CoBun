import {
  resolveCredentialSlot,
  saveProviderProfile,
} from "../runtime/providers/ProviderProfileWrite.js";
import readline from "readline";
import { StringDecoder } from "node:string_decoder";
import picocolors from "picocolors";
import {
  CredentialsManager,
  ProviderProfileSchema,
  ProviderProfileStore,
  type ProviderProfile,
} from "@cobun-oven/config";
import { redactSecrets } from "@cobun-oven/shared";
import { discoverProviderModels, normalizeProviderBaseUrl } from "../runtime/ModelDiscovery.js";

import {
  PROVIDER_TEMPLATES,
  profileEnvVar,
  slugifyProviderId,
  type ProviderTemplate,
} from "../runtime/providers/ProviderTemplates.js";

export interface LoginOptions {
  list?: boolean;
  deleteProvider?: string;
  provider?: string;
  baseUrl?: string;
  name?: string;
  activate?: boolean;
}

function askQuestion(query: string, defaultValue = ""): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    rl.once("close", () => resolve(""));
    rl.question(query, (answer) => {
      resolve(answer.trim() || defaultValue);
      rl.close();
    });
  });
}

function askSecret(query: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    if (
      !stdin.isTTY
      || !stdout.isTTY
      || typeof stdin.setRawMode !== "function"
    ) {
      reject(
        new Error(
          "Secure API-key input requires an interactive terminal. Run cobun login in your terminal.",
        ),
      );
      return;
    }

    stdout.write(query);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    let input = "";
    const decoder = new StringDecoder("utf8");

    const cleanup = () => {
      stdin.removeListener("data", onData);
      stdin.removeListener("end", onEnd);
      stdin.setRawMode(Boolean(wasRaw));
      if (!wasRaw) stdin.pause();
    };
    const onEnd = () => {
      cleanup();
      reject(new Error("Secure API-key input ended before a value was read."));
    };
    const onData = (chunk: Buffer) => {
      for (const char of decoder.write(chunk)) {
        switch (char) {
          case "\n":
          case "\r":
          case "\u0004":
            cleanup();
            stdout.write("\n");
            resolve(input.trim());
            return;
          case "\u0003":
            cleanup();
            stdout.write("\n");
            process.exitCode = 130;
            resolve("");
            return;
          case "\u0008":
          case "\x7f":
            if (input.length > 0) {
              input = input.slice(0, -(Array.from(input).at(-1)?.length ?? 1));
              stdout.write(`\r${query}${"*".repeat(input.length)} `);
              stdout.write(`\r${query}${"*".repeat(input.length)}`);
            }
            break;
          default:
            if (char.charCodeAt(0) >= 32 && input.length < 16_384) {
              input += char;
              stdout.write("*");
            }
        }
      }
    };

    stdin.on("data", onData);
    stdin.once("end", onEnd);
  });
}

function printProfiles(
  store: ProviderProfileStore,
  credentials: CredentialsManager,
): void {
  const snapshot = store.read();
  console.log(picocolors.bold("\nSaved provider logins\n"));
  if (snapshot.profiles.length === 0) {
    console.log(picocolors.gray("  No saved provider profiles."));
    return;
  }
  for (const profile of snapshot.profiles) {
    const active = snapshot.activeProvider === profile.id ? "●" : "○";
    const credential = profile.config.apiKeyEnv
      ? credentials.hasSecret(profile.config.apiKeyEnv)
      : false;
    const credentialStatus = profile.config.type === "ollama"
      ? picocolors.cyan("local · no credential")
      : credential
      ? picocolors.green("credential saved")
      : picocolors.yellow("credential missing");
    console.log(
      `  ${active} ${picocolors.bold(profile.name)} ${
        picocolors.gray(`(${profile.id})`)
      }  ${credentialStatus}`,
    );
    console.log(
      `    ${picocolors.gray(profile.config.baseUrl || "default endpoint")} · ${
        profile.config.models?.length || 0
      } models`,
    );
  }
}

async function configureProvider(
  template: ProviderTemplate,
  options: LoginOptions,
  store: ProviderProfileStore,
  credentials: CredentialsManager,
): Promise<void> {
  const existing = store.get(template.id);
  const requestedName = options.name
    || (await askQuestion(
      `Profile name [${existing?.name || template.name}]: `,
      existing?.name || template.name,
    ));
  const requestedBaseUrl = options.baseUrl
    || (await askQuestion(
      `API Base URL (include /v1 when required) [${
        existing?.config.baseUrl || template.baseUrl
      }]: `,
      existing?.config.baseUrl || template.baseUrl,
    ));
  const base = normalizeProviderBaseUrl(requestedBaseUrl);
  const baseUrl = base.toString().replace(/\/$/, "");
  const requiresApiKey = template.requiresApiKey !== false;
  const apiKey = requiresApiKey
    ? await askSecret("API key (input hidden): ")
    : undefined;
  if (requiresApiKey && !apiKey) {
    console.log(picocolors.yellow("⚠ Provider login cancelled."));
    return;
  }

  const sameEndpoint = existing?.config.baseUrl === baseUrl;
  let models = sameEndpoint ? existing?.config.models : undefined;
  let modelCapabilities = sameEndpoint ? existing?.config.modelCapabilities : undefined;
  if (template.discoverModels || template.type.includes("openai")) {
    console.log(picocolors.cyan("● Scanning the provider model catalog…"));
    const discovered = await discoverProviderModels({
      baseUrl,
      apiKey,
      ...(template.type === "ollama" ? { providerType: "ollama" } : {}),
    });
    models = discovered.models;
    modelCapabilities = discovered.modelCapabilities;
    console.log(
      picocolors.green(
        `✔ Found ${discovered.models.length} models at ${discovered.modelsEndpoint}`,
      ),
    );
  }

  const candidateKey = existing?.config.apiKeyEnv || template.envVar;
  const credentialKey = resolveCredentialSlot(store, template.id, candidateKey);
  const now = new Date().toISOString();
  const previousConfig = existing?.config.type === template.type ? existing.config : undefined;
  const profile = ProviderProfileSchema.parse({
    id: template.id,
    name: requestedName,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    config: {
      ...previousConfig,
      type: template.type,
      baseUrl,
      apiKeyEnv: requiresApiKey ? credentialKey : undefined,
      deepSeekApiFormat: template.deepSeekApiFormat ?? previousConfig?.deepSeekApiFormat,
      models,
      modelCapabilities,
    },
  });
  saveProviderProfile(store, credentials, profile, options.activate !== false, apiKey);
  console.log(
    picocolors.green(
      `✔ ${requestedName} ${requiresApiKey ? "saved securely" : "saved"}${
        options.activate === false ? "." : " and selected as the active provider."
      }`,
    ),
  );
}

async function configureCustomProvider(
  options: LoginOptions,
  store: ProviderProfileStore,
  credentials: CredentialsManager,
): Promise<void> {
  const name = options.name
    || (await askQuestion("Provider name (for example My Gateway): "));
  const id = slugifyProviderId(options.provider || name);
  if (!id) throw new Error("Provider name must contain letters or numbers.");
  const template: ProviderTemplate = {
    id,
    name: name || id,
    envVar: profileEnvVar(id),
    type: "openai-compatible",
    baseUrl: options.baseUrl
      || (await askQuestion(
        "OpenAI-compatible API Base URL (include /v1 when required): ",
      )),
    discoverModels: true,
  };
  await configureProvider(
    template,
    { ...options, name, baseUrl: template.baseUrl },
    store,
    credentials,
  );
}

function deleteProviderLogin(
  providerId: string,
  store: ProviderProfileStore,
  credentials: CredentialsManager,
): boolean {
  const profile = store.delete(providerId);
  const template = PROVIDER_TEMPLATES.find(
    (candidate) => candidate.id === providerId,
  );
  const envVar = profile?.config.apiKeyEnv || template?.envVar;
  const stillUsed = envVar
    && store.list().some((candidate) => candidate.config.apiKeyEnv === envVar);
  const secretDeleted = envVar && !stillUsed ? credentials.deleteSecret(envVar) : false;
  return Boolean(profile || secretDeleted);
}

async function chooseSavedProvider(
  profiles: ProviderProfile[],
  prompt: string,
): Promise<ProviderProfile | undefined> {
  if (profiles.length === 0) return undefined;
  profiles.forEach((profile, index) => {
    console.log(
      `  ${picocolors.cyan(String(index + 1))}) ${profile.name} (${profile.id})`,
    );
  });
  const selected = Number(await askQuestion(prompt));
  return Number.isInteger(selected) && selected > 0
    ? profiles[selected - 1]
    : undefined;
}

/** Manage secure provider logins and their non-secret connection profiles. */
export async function runLogin(options: LoginOptions = {}): Promise<void> {
  const credentials = new CredentialsManager();
  const store = new ProviderProfileStore();
  try {
    if (options.list) {
      printProfiles(store, credentials);
      return;
    }
    if (options.deleteProvider) {
      const deleted = deleteProviderLogin(
        options.deleteProvider,
        store,
        credentials,
      );
      console.log(
        deleted
          ? picocolors.green(
            `✔ Deleted provider login: ${options.deleteProvider}`,
          )
          : picocolors.yellow(
            `⚠ Provider login not found: ${options.deleteProvider}`,
          ),
      );
      return;
    }
    if (options.provider) {
      const template = PROVIDER_TEMPLATES.find(
        (candidate) => candidate.id === options.provider,
      );
      if (template) {
        await configureProvider(template, options, store, credentials);
      } else {
        await configureCustomProvider(options, store, credentials);
      }
      return;
    }

    console.log(picocolors.bold("\nCoBun provider logins"));
    printProfiles(store, credentials);
    console.log("\n  1) Scan or update local Ollama");
    console.log("  2) Add or update TokenDance");
    console.log("  3) Add a custom OpenAI-compatible provider");
    console.log("  4) Add or update another built-in provider");
    console.log("  5) Select the active provider");
    console.log("  6) Delete a saved provider login");
    console.log("  7) Exit\n");
    const action = await askQuestion("Choose an action (1-7): ");
    if (action === "1") {
      await configureProvider(
        PROVIDER_TEMPLATES.find((template) => template.id === "ollama")!,
        options,
        store,
        credentials,
      );
    } else if (action === "2") {
      await configureProvider(
        PROVIDER_TEMPLATES.find((template) => template.id === "tokendance")!,
        options,
        store,
        credentials,
      );
    } else if (action === "3") {
      await configureCustomProvider(options, store, credentials);
    } else if (action === "4") {
      const otherProviders = PROVIDER_TEMPLATES.filter(({ id }) =>
        id !== "ollama" && id !== "tokendance"
      );
      otherProviders.forEach((template, index) => {
        console.log(`  ${index + 1}) ${template.name}`);
      });
      const selected = Number(await askQuestion("Provider: "));
      const template = otherProviders[selected - 1];
      if (template)
        await configureProvider(template, options, store, credentials);
    } else if (action === "5") {
      const selected = await chooseSavedProvider(
        store.list(),
        "Active provider: ",
      );
      if (selected) {
        store.setActive(selected.id);
        console.log(picocolors.green(`✔ Active provider: ${selected.name}`));
      }
    } else if (action === "6") {
      const selected = await chooseSavedProvider(
        store.list(),
        "Delete provider login: ",
      );
      if (selected && deleteProviderLogin(selected.id, store, credentials)) {
        console.log(
          picocolors.green(`✔ Deleted provider login: ${selected.name}`),
        );
      }
    }
  } catch (error: unknown) {
    const message = redactSecrets(error instanceof Error ? error.message : String(error));
    console.error(picocolors.red(`\n✖ Provider login failed: ${message}`));
    process.exitCode = 1;
  }
}
