import { basename } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { macDistribution } from "./mac-distribution.mjs";

const env = {
  COBUN_MAC_IDENTITY: "Developer ID Application: Example (TEST)",
  COBUN_NOTARY_PROFILE: "profile",
};
test("distribution signs nested executables before the shell and validates both tickets", () => {
  const commands = [];
  const release = macDistribution(env, (tool, args) => commands.push([tool, ...args]));
  release.app("/build/CoBun.app", "/build");
  release.image("/build/CoBun.dmg");
  assert.deepEqual(
    commands.filter(cmd => cmd.includes("--sign")).map(cmd => basename(cmd.at(-1))),
    ["CoBun Browser.app", "cobun-updater", "node", "CoBun.app", "CoBun.dmg"],
  );
  assert.equal(commands.filter(cmd => cmd.includes("--entitlements")).length, 1);
  for (const target of ["/build/CoBun.app", "/build/CoBun.dmg"]) {
    const ticket = commands.filter(cmd => cmd[1] === "stapler" && cmd.at(-1) === target);
    assert.deepEqual(ticket.map(cmd => cmd[2]), ["staple", "validate"]);
  }
});
test("distribution fails closed on missing credentials or rejected upload", () => {
  assert.throws(() => macDistribution({}), /Developer ID/);
  assert.throws(() => macDistribution({ ...env, COBUN_MAC_IDENTITY: "-" }), /Developer ID/);
  const release = macDistribution(env, (_tool, args) => {
    if (args[0] === "notarytool") throw Error("Rejected");
    if (args[0] === "stapler") assert.fail("ticket should not be attached");
  });
  assert.throws(() => release.app("/build/CoBun.app", "/build"), /Rejected/);
});
