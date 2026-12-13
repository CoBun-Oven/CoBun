import { it } from "node:test";
import { deepEqual, equal } from "node:assert/strict";
import { TaskOutput } from "./TaskOutput.js";
it("bounds mixed streams with a single budget and drops partial UTF-8 prefixes", () => {
  const output = new TaskOutput(5);
  const bytes = Buffer.from("甲乙");
  output.append("stdout", bytes.subarray(0, 4));
  output.append("stderr", "!");
  output.append("stdout", bytes.subarray(4));
  deepEqual(output.read(), { stdout: "乙", stderr: "!" });
  equal(output.dropped, 2);
  equal(output.size, 5);
  for (let i = 0; i < 2000; i++) output.append(i % 2 ? "stdout" : "stderr", String(i % 10));
  deepEqual(output.read(), { stdout: "579", stderr: "68" });
  equal(output.size, 5);
  equal(output.dropped, 2002);
});
