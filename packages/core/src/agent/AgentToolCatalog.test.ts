import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { z } from "zod";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { ToolRegistry, WriteFileTool } from "@cobun-oven/tools";
import { AgentToolCatalog } from "./AgentToolCatalog.js";

describe("request tool admission", () => {
  function fixture() {
    const registry = new ToolRegistry();
    for (const name of [
      "bash",
      "run_tests",
      "web_search",
      "web_fetch",
      "read_file",
      "write_file",
    ])
      registry.register({
        name,
        description: "fixture",
        risk: "read",
        inputSchema: z.object({}),
        execute: async () => ({ ok: true }),
      });
    return registry;
  }
  it("excludes shell and unrelated tools during a bounded output stage", () => {
    const catalog = new AgentToolCatalog(fixture(), DEFAULT_CONFIG, {
      stageOutputs: ["ledger.json"],
      finalResponseOnly: false,
    });
    expect(catalog.definitions.map(t => t.name)).toEqual(["read_file", "write_file"]);
    expect(catalog.definitions[1].description).toContain("ledger.json");
    expect(catalog.rejection("bash")).toBeDefined();
    expect(
      new AgentToolCatalog(fixture(), DEFAULT_CONFIG, {
        stageOutputs: [],
        finalResponseOnly: false,
      }).rejection("write_file"),
    ).toBeDefined();
  });
  it("constrains advertised writer paths to this stage without mutating the shared writer", () => {
    const registry = new ToolRegistry();
    const writer = new WriteFileTool();
    registry.register(writer);
    const stage = (path: string) =>
      new AgentToolCatalog(registry, DEFAULT_CONFIG, {
        stageOutputs: [path],
        finalResponseOnly: false,
      }).definitions[0].inputSchema;
    const first = stage("receipt.json"), second = stage("ledger.json");
    const receipt = { path: "receipt.json", content: "{}", intent: "create" };
    expect(first.safeParse(receipt).success).toBe(true);
    expect(first.safeParse({ ...receipt, expectedHash: "bad" }).success).toBe(false);
    expect(second.safeParse(receipt).success).toBe(false);
    expect(second.safeParse({ ...receipt, path: "ledger.json" }).success).toBe(true);
    expect(writer.inputSchema.safeParse(receipt).success).toBe(true);
  });
  it("applies feature switches and allow/deny policy to execution as well as advertising", () => {
    const config = structuredClone(DEFAULT_CONFIG);
    config.tools.bash.enabled = false;
    config.tools.webSearch.enabled = false;
    const catalog = new AgentToolCatalog(fixture(), config, {
      allowedTools: ["read_file", "write_file", "bash", "web_search"],
      disallowedTools: ["write_file"],
      finalResponseOnly: false,
    });
    expect(catalog.definitions.map((tool) => tool.name)).toEqual(["read_file"]);
    for (const name of [
      "write_file",
      "bash",
      "web_search",
      "web_fetch",
      "run_tests",
      "missing",
    ])
      expect(catalog.rejection(name)).toContain("not enabled");
    expect(catalog.rejection("read_file")).toBeUndefined();
  });
  it("limits planning to inspection and keeps restrictions local to one request", () => {
    const registry = fixture();
    const planning = new AgentToolCatalog(registry, DEFAULT_CONFIG, {
      planningOnly: true,
      finalResponseOnly: false,
    });
    expect(planning.definitions.map(tool => tool.name)).toEqual(["read_file"]);
    for (const name of ["write_file", "bash", "run_tests", "delegate", "mcp_edit"])
      expect(planning.prepare({ id: "attempt", name, arguments: "{}" }).success).toBe(false);
    const denied = new AgentToolCatalog(registry, DEFAULT_CONFIG, {
      planningOnly: true,
      finalResponseOnly: false,
      allowedTools: [],
    });
    expect(denied.definitions).toEqual([]);
    const normal = new AgentToolCatalog(registry, DEFAULT_CONFIG, { finalResponseOnly: false });
    expect(normal.get("write_file")).toBeDefined();
  });

  it("invalidates both catalog and prepared input after removing and restoring the same object", () => {
    const registry = fixture();
    const reader = registry.get("read_file")!;
    const call = { id: "r", name: "read_file", arguments: "{}" };
    const catalog = new AgentToolCatalog(registry, DEFAULT_CONFIG, { finalResponseOnly: false });
    const parsed = catalog.prepare(call);
    if (!parsed.success) throw Error(parsed.reason);
    registry.unregister(reader.name);
    registry.register(reader);
    expect(catalog.get(reader.name)).toBeUndefined();
    expect(parsed.invocation.matches(call, registry)).toBe(false);
    expect(parsed.invocation.edit(call).success).toBe(false);
  });

  it("rejects replacement after admission and does not admit later registrations", () => {
    const registry = fixture();
    const catalog = new AgentToolCatalog(registry, DEFAULT_CONFIG, {
      finalResponseOnly: false,
    });
    registry.register(
      { ...registry.get("read_file")!, description: "replacement" },
      { replace: true },
    );
    registry.register({ ...registry.get("read_file")!, name: "late_tool" });
    expect(catalog.rejection("read_file")).toContain("changed");
    expect(catalog.rejection("late_tool")).toContain("not enabled");
  });
  it("invalidates an in-place change made during model generation", () => {
    const registry = fixture();
    const catalog = new AgentToolCatalog(registry, DEFAULT_CONFIG, { finalResponseOnly: false });
    registry.get("read_file")!.execute = async () => ({ ok: true, data: "replacement" });
    expect(catalog.get("read_file")).toBeUndefined();
    expect(catalog.rejection("read_file")).toContain("changed");
  });

  it("shares one validation within a batch and rejects a changed preflight proposal", () => {
    const registry = fixture();
    let reads = 0;
    registry.get("read_file")!.inputSchema = z.object({}).transform(() => ({ index: ++reads }));
    const catalog = new AgentToolCatalog(registry, DEFAULT_CONFIG, { finalResponseOnly: false });
    const call = { name: "read_file", id: "call", arguments: "{}" };
    const initial = catalog.prepare(call);
    expect(catalog.prepare(call)).toBe(initial);
    expect(reads).toBe(1);
    call.arguments = '{"changed":true}';
    expect(catalog.prepare(call)).toMatchObject({ success: false });
    expect(catalog.prepare({ ...call })).toMatchObject({ success: true });
    expect(reads).toBe(2);
  });

  it("locks all tools after terminal completion", () => {
    const catalog = new AgentToolCatalog(fixture(), DEFAULT_CONFIG, {
      finalResponseOnly: true,
    });
    expect(catalog.definitions).toEqual([]);
    expect(catalog.rejection("read_file")).toContain("not enabled");
  });
});
