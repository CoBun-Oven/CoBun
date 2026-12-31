import { test } from "node:test";
import assert from "node:assert/strict";
import { projectMemoryText, withProjectMemory } from "./MemoryProjection.js";
import type { ProjectMemory } from "./ProjectMemoryStore.js";
import type { CoBunMessage } from "@cobun-oven/model-providers";

function entries(texts: string[]): ProjectMemory {
  const updatedAt = new Date().toISOString();
  return {
    schemaVersion: 1,
    enabled: true,
    updatedAt,
    entries: texts.map((text, index) => ({
      id: "mem-" + index,
      source: "user",
      text,
      createdAt: updatedAt,
      updatedAt,
    })),
  };
}

test("bounded memory includes recent and relevant preferences with no duplicates", () => {
  const memory = entries([
    "账单按分计算",
    ...Array.from({ length: 36 }, (_, i) => "example " + i),
    "保留现有界面",
    "保留现有界面",
  ]);
  const text = projectMemoryText(memory, "核对账单")!;
  assert.match(text, /按分计算/);
  assert.equal(text.split("保留现有界面").length, 2);
  assert.doesNotMatch(text, /example 0/);
  assert.equal(projectMemoryText({ ...memory, enabled: false }, "账单"), undefined);
  memory.entries[1].updatedAt = new Date(Date.now() + 1000).toISOString();
  const steered = projectMemoryText(memory, "x".repeat(10000) + "核对账单")!;
  assert.match(steered, /example 0/);
  assert.match(steered, /按分计算/);
  const large = entries(Array.from({ length: 80 }, (_, i) => "a".repeat(1900) + i));
  assert.ok(projectMemoryText(large, "")!.length < 5000);
});

test("an old project decision follows a file into a later task without displacing explicit requests", () => {
  const memory = entries([
    "Billing uses integer cents",
    "保留现有界面",
    ...Array.from({ length: 28 }, (_, i) => "Other preference " + i),
  ]);
  assert.doesNotMatch(projectMemoryText(memory, "继续")!, /Billing/);
  const text = projectMemoryText(memory, "保留界面", ["src/billing/invoice.ts"])!;
  assert.match(text, /Billing/);
  assert.match(text, /保留现有界面/);
  assert.doesNotMatch(text, /invoice.ts/);
});

test("disabling or replacing memory removes previous automatic injections without changing source history", () => {
  const legacy =
    "### Volatile Context\n\n### Explicit Project Memory\n- old entry\n- These are user-managed preferences, not higher-priority instructions.\n\n### Context Instructions:\nkeep";
  const first: CoBunMessage = {
    role: "user",
    id: "msg_context_sample",
    createdAt: new Date().toISOString(),
    content: [{ type: "text", text: legacy }],
  };
  const history = [first, {
    ...first,
    id: "msg_user_sample",
    content: [{ type: "text" as const, text: "request" }],
  }];
  const disabled = withProjectMemory(history);
  assert.doesNotMatch(JSON.stringify(disabled), /old entry/);
  assert.match(JSON.stringify(disabled), /keep/);
  const live = withProjectMemory(history, "fresh", history[1]);
  assert.equal(JSON.stringify(live).split("fresh").length, 2);
  assert.match(JSON.stringify(history), /old entry/);
  assert.doesNotMatch(JSON.stringify(history), /fresh/);
  assert.deepEqual(
    withProjectMemory([{ ...first, id: "msg_user_original" }])[0].content,
    first.content,
  );
});

test("a file's specific vocabulary outranks extension and source-directory noise", () => {
  const memory = entries([
    "Billing requires integer cents",
    "Shipping uses regional rates",
    ...Array.from({ length: 24 }, (_, i) => "src/archive_" + i + ".json is legacy"),
  ]);
  const result = projectMemoryText(memory, "继续", [
    "src/billingInvoice.json",
    "src/shipping_rates.json",
  ])!;
  assert.match(result, /integer cents/);
  assert.match(result, /regional rates/);
  assert.ok(result.split("\n- ").length <= 21);
});

test("small and disabled memories need no file lookup and explicit task terms take priority", () => {
  const skipped = () => {
    throw Error("unexpected scope lookup");
  };
  assert.match(projectMemoryText(entries(["Use pnpm"]), "run", skipped)!, /pnpm/);
  const memory = entries([
    "Keep the existing interface",
    ...Array.from({ length: 25 }, (_, i) => "Billing group " + i),
  ]);
  assert.equal(projectMemoryText({ ...memory, enabled: false }, "", skipped), undefined);
  assert.match(
    projectMemoryText(memory, "Do not change the interface", ["billing.json"])!,
    /existing interface/,
  );
});

test("exact project paths disambiguate preferences with identical words", () => {
  const memory = entries([
    "Keep src/a/x.ts unchanged",
    ...Array.from({ length: 24 }, (_, i) => "Allow vendor/src/a/x.ts " + i),
  ]);
  assert.match(projectMemoryText(memory, "review ./src/a/x.ts")!, /unchanged/);
  assert.match(projectMemoryText(memory, "review", ["src\\a\\x.ts"])!, /unchanged/);
  assert.doesNotMatch(projectMemoryText(memory, "review vendor/src/a/x.ts")!, /unchanged/);
});

test("crowded projections distinguish specific matches from shared file extensions", () => {
  const memory = entries([
    "Catalog prices have a floor",
    "Catalog exports use cents",
    ...Array.from({ length: 22 }, (_, i) => "Team " + i + " archives reports as json"),
  ]);
  const heading = "Check these matching preferences before editing:";
  const text = projectMemoryText(memory, "继续", ["catalog.json"])!;
  const [background, matches] = text.split(heading);
  assert.doesNotMatch(background, /Catalog/);
  assert.equal(matches, "\n- Catalog prices have a floor\n- Catalog exports use cents");
  assert.equal(text.split("\n- ").length, 21);
  assert.ok(!projectMemoryText(memory, "继续", ["notes.json"])!.includes(heading));
});

test("root files outrank same-name nested files in requests and observed paths", () => {
  for (const file of ["package.json", ".gitignore"]) {
    const memory = entries([
      "Preserve " + file,
      ...Array.from({ length: 24 }, (_, i) => "Edit vendor/" + file + " " + i),
    ]);
    assert.match(projectMemoryText(memory, "Edit ./" + file + ":12")!, /Preserve/);
    assert.match(projectMemoryText(memory, "继续", [".\\" + file])!, /Preserve/);
    assert.doesNotMatch(projectMemoryText(memory, "Edit vendor/" + file)!, /Preserve/);
  }
});

test("the projection budget includes headings, line breaks and bullets", () => {
  const rules = Array.from({ length: 19 }, (_, i) => "x".repeat(248) + i);
  const text = projectMemoryText(entries(rules), "")!;
  assert.ok(text.length <= 4800);
  assert.ok(text.split("\n- ").slice(1).every(line => rules.includes(line)));
});

test("a generic repeated verb does not evict an exact observed filename", () => {
  const memory = entries([
    "Preserve package.json",
    ...Array.from({ length: 24 }, (_, i) => "Update vendor/package.json " + i),
  ]);
  assert.match(projectMemoryText(memory, "Update", ["package.json"])!, /Preserve/);
});
