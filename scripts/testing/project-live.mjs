import { routeId, routeFiles, routeReads } from "./project-routes.mjs";
import { catalogId, catalogReads } from "./project-catalog.mjs";
import { inventoryId, inventoryFiles, inventoryReads } from "./project-inventory.mjs";
import { shippingId, shippingFiles, shippingReads } from "./project-shipping.mjs";
import { ledgerId, ledgerFiles } from "./project-ledger.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ReadFileInputSchema,
  EditFileInputSchema,
  WriteFileInputSchema,
  UpdatePlanInputSchema,
} from "@cobun-oven/tools";
import { z } from "zod";
import { CredentialsManager } from "@cobun-oven/config";
import { DeepSeekProvider } from "@cobun-oven/model-providers";

const output = "reconciled.json";
const maxRequests = 3;
const holdoutId = "reconcile-orders-holdout";
const orderPolicy = { outputs: [output], reads: [], limit: maxRequests, tokens: 192 };

const policies = new Map([
  [routeId, { outputs: routeFiles, reads: routeReads, limit: 9, tokens: 512 }],
  [catalogId, { outputs: ["catalog.json"], reads: catalogReads, limit: 6, tokens: 256 }],
  [ledgerId, { outputs: ledgerFiles, reads: [], limit: 6, tokens: 320 }],
  [shippingId, { outputs: shippingFiles, reads: shippingReads, limit: 8, tokens: 192 }],
  [inventoryId, { outputs: inventoryFiles, reads: inventoryReads, limit: 8, tokens: 512 }],
  ["reconcile-orders", orderPolicy],
  [holdoutId, orderPolicy],
]);

/** Publish and enforce the same fixture-specific paths, even for cached tool definitions. */
export function fixtureSchemas(taskId) {
  const { outputs, reads } = policies.get(taskId);
  if (taskId === catalogId)
    return new Map([
      [
        "read_file",
        ReadFileInputSchema.pick({ path: true, query: true }).extend({ path: z.enum(reads) })
          .strict(),
      ],
      [
        "edit_file",
        EditFileInputSchema.pick({ path: true, oldText: true, newText: true }).extend({
          path: z.enum(outputs),
          oldText: z.string().min(1).max(256),
          newText: z.string().max(256),
        }).strict(),
      ],
    ]);
  const schemas = new Map([[
    "write_file",
    WriteFileInputSchema.extend({
      path: z.enum(outputs),
      content: z.string().max(1024),
    }).strict(),
  ]]);
  if (reads.length)
    schemas.set(
      "read_file",
      ReadFileInputSchema.pick({ path: true }).extend({
        path: z.enum([...new Set([...reads, ...outputs])]),
      }).strict(),
    );
  if (taskId === ledgerId) schemas.set("update_plan", UpdatePlanInputSchema);
  return schemas;
}

/** Require actual successful tool results in the model transcript before enabling writes. */
export function completedFixtureReads(messages) {
  const calls = new Map();
  const completed = new Set();
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === "tool_call") {
        const { id, name, arguments: args } = block.toolCall;
        calls.delete(id);
        if (name === "read_file") calls.set(id, JSON.parse(args).path);
      } else if (block.type === "tool_result") {
        const { toolCallId, name, isError, recovery } = block.toolResult;
        const path = calls.get(toolCallId);
        calls.delete(toolCallId);
        if (path && name === "read_file" && !isError && !recovery) completed.add(path);
      }
    }
  }
  return completed;
}

function flashProvider() {
  const key = new CredentialsManager().getSecret("DEEPSEEK_API_KEY");
  if (!key) throw Error("DeepSeek Flash evaluation requires DEEPSEEK_API_KEY.");
  return new DeepSeekProvider(key, "https://api.deepseek.com", {
    deepSeekApiFormat: "chat-completions",
    disablePreheat: true,
    maxRetries: 0,
    requestTimeoutMs: 20000,
    totalTimeoutMs: 30000,
  });
}

/** Require explicit zero pricing from the exact free listing before opening the OAuth session. */
export function verifyMuseListing(listing) {
  const catalog = z.object({
    data: z.array(z.object({ id: z.string(), pricing: z.unknown() })).max(20000),
  }).parse(listing);
  const rows = catalog.data.filter(item => item.id === museModel);
  const zero = z.string().regex(/^0(?:\.0+)?$/);
  if (
    rows.length !== 1
    || !z.object({ prompt: zero, completion: zero }).catchall(zero).safeParse(rows[0].pricing)
      .success
  )
    throw Error("The free Muse rate is unavailable. No inference request was made.");
}

export const museModel = "meta/muse-ember-1.1:free";

export async function museProvider() {
  const { ProviderProfileStore } = await import("@cobun-oven/config");
  const { createProviderFromConfig } = await import(
    "../../packages/cli/src/runtime/ProviderFactory.ts"
  );
  const id = "oauth-openrouter";
  const profile = new ProviderProfileStore().read().profiles.find(row => row.id === id)?.config;
  if (profile?.oauth !== "openrouter" || !profile.models?.includes(museModel))
    throw Error("Connect the OpenRouter account and refresh the Muse catalog first.");
  const res = await fetch("https://openrouter.ai/api/v1/models", {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error("OpenRouter catalog unavailable.");
  verifyMuseListing(await res.json());
  return createProviderFromConfig({ provider: { default: id }, providers: { [id]: profile } });
}

/** Limit live trials to fixture reads, plan updates and bounded report and JSON writes. */
export async function fixtureProvider(taskId, model) {
  const { limit, tokens, reads: inputs } = policies.get(taskId);
  const schemas = fixtureSchemas(taskId);
  if (model !== museModel && model !== "deepseek-flash")
    throw Error("Unsupported live evaluation model.");
  const provider = model === museModel ? await museProvider() : flashProvider();
  let requests = 0;
  return {
    id: provider.id,
    type: provider.type,
    capabilities: provider.capabilities,
    async *chat(input) {
      if (input.model !== model || ++requests > limit)
        throw Error("Live evaluation request limit.");
      const completed = completedFixtureReads(input.messages);
      const canWrite = inputs.every(path => completed.has(path));
      const tools = input.tools?.filter(({ name }) =>
        schemas.has(name) && (canWrite || name === "read_file")
      )
        .map(({ name, description }) => ({ name, description, inputSchema: schemas.get(name) }));
      for await (const event of provider.chat({
        ...input,
        tools,
        // Keep paid trial limits. The free profile uses the normal agent request budget,
        // including reasoning tokens where supported by the selected model.
        ...(model === museModel ? {} : {
          thinking: { enabled: false },
          maxTokens: Math.min(input.maxTokens ?? tokens, tokens),
        }),
      })) {
        if (event.type === "tool_call") {
          const { name, arguments: args } = event.toolCall;
          if (!tools?.some(tool => tool.name === name))
            throw Error("Unexpected live evaluation tool.");
          const data = schemas.get(name).parse(JSON.parse(args));
          if (
            taskId === catalogId && name === "read_file" && data.path === "catalog.json"
            && !data.query
          )
            throw Error("The catalog trial requires a focused read.");
          if (name === "write_file" && data.path.endsWith(".json")) JSON.parse(data.content);
        }
        yield event;
      }
    },
  };
}

/** A fixed independent verifier checks the result without using a second model. */
export function orderSuite(cwd, taskId) {
  const heldOut = taskId === holdoutId;
  const events = heldOut
    ? "K7 canceled 299, A3 paid 1075, B8 paid 1075, K7 canceled 299, C2 paid 181, A3 paid 1075, M5 canceled 101"
    : "A paid 1500, B canceled 600, A paid 1500 (duplicate event), C paid 2700";
  const verifier = "verify.mjs";
  writeFileSync(
    join(cwd, verifier),
    [
      'import {readFileSync} from "node:fs";',
      'import assert from "node:assert/strict";',
      'const actual=JSON.parse(readFileSync("reconciled.json","utf8"));',
      heldOut
        ? "assert.deepEqual(actual,{paid_cents:2331,excluded_cents:400,paid_count:3});"
        : "assert.deepEqual(actual,{paid_cents:4200,excluded_cents:600,paid_count:2});",
    ].join("\n"),
    { flag: "wx" },
  );
  return {
    schemaVersion: 1,
    name: heldOut ? "CoBun Flash held-out orders" : "CoBun Flash order reconciliation",
    metadata: { version: "1", fixturePaths: [verifier], deterministic: false },
    tasks: [{
      id: heldOut ? holdoutId : "reconcile-orders",
      prompt: "Reconcile orders in cents: " + events
        + ". Count each order ID once. Use write_file once to create reconciled.json containing only JSON integer fields paid_cents, excluded_cents (canceled orders only), paid_count. Do not change any other files. Then reply Done.",
      verification: [{ name: "reconciliation", command: "node verify.mjs", timeoutMs: 10000 }],
      requiredChangedFiles: [output],
      forbiddenChangedFiles: [verifier],
      maxChangedFiles: 1,
      limits: { maxCostUsd: 0.01, maxAttempts: maxRequests, maxToolFailures: 0 },
    }],
  };
}
