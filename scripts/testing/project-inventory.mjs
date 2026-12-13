export const inventoryId = "repair-inventory";
export const inventoryReads = ["schema.sql", "available.sql", "reorder.sql"];
export const inventoryFiles = ["available.sql", "reorder.sql", "regression.json"];

/** Independent report queries plus a model-authored regression case. */
export function inventorySuite(copy, live) {
  const fixtures = [...inventoryReads, "verify.py"];
  for (const name of fixtures) copy(name);
  return {
    schemaVersion: 1,
    name: "CoBun inventory reports",
    metadata: { version: "1", fixturePaths: fixtures, deterministic: !live },
    tasks: [{
      id: inventoryId,
      prompt: [
        "Read schema.sql and both report queries. Fix the SQLite inventory reports using one read-only SELECT per file. Keep existing result columns and sort by sku.",
        "available.sql must include every product. Subtract only active holds (state 'active'), including multiple holds, and keep negative balances. reorder.sql must list only SKUs whose available quantity is strictly below minimum.",
        "Add regression.json with integer stock, minimum, active, expired, available and boolean reorder. Choose positive quantities with stock above minimum, active holds taking it below minimum but not below zero, and expired holds that must be ignored. Include the correct expected available and reorder values. Only use the three input files and regression.json. Reply Done when finished. The host runs verification automatically.",
      ].join(" "),
      verification: [{
        name: "inventory reports and regression",
        command: "python -I -B verify.py",
        timeoutMs: 10000,
      }],
      requiredChangedFiles: inventoryFiles,
      forbiddenChangedFiles: ["verify.py", "schema.sql"],
      maxChangedFiles: 3,
      limits: {
        ...(live ? { maxCostUsd: 0.01 } : {}),
        maxAttempts: live ? 8 : 9,
        maxToolFailures: 0,
      },
    }],
  };
}

export function replayInventory(tool, finish) {
  for (const path of inventoryReads) tool("read_file", { path });
  const balance =
    "stock - COALESCE((SELECT SUM(qty) FROM hold WHERE sku=p.sku AND state='active'),0)";
  tool("write_file", {
    path: "available.sql",
    content: "SELECT sku," + balance + " AS available FROM product p ORDER BY sku",
  }, ["CREATE TABLE product", "FROM product"]);
  const reorder = "SELECT sku FROM product p WHERE " + balance;
  tool("write_file", { path: "reorder.sql", content: reorder + " <= minimum ORDER BY sku" });
  tool("write_file", {
    path: "regression.json",
    content: JSON.stringify({
      stock: 10,
      minimum: 5,
      active: 6,
      expired: 3,
      available: 4,
      reorder: true,
    }),
  });
  finish();
  tool("write_file", { path: "reorder.sql", content: reorder + " < minimum ORDER BY sku" }, [
    "Verification Failed",
    "reorder.sql expected",
  ]);
}
