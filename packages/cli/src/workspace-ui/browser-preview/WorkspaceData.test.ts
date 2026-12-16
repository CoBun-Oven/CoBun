import { it, expect } from "../../../../../scripts/testing/support.mjs";
import { workspaceData } from "./WorkspaceData.js";

it("preserves empty fields, quoted newlines and formulas as plain data", () => {
  expect(
    workspaceData("城市.CSV", '\uFEFF城市,记录,备注\r\n杭州,"逗号, ""引号""\r\n下一行",\r\n')?.rows,
  ).toEqual([["城市", "记录", "备注"], ["杭州", '逗号, "引号"\n下一行', ""]]);
  expect(workspaceData("a.tsv", "a\tb\n=2+3\t")?.rows).toEqual([["a", "b"], ["=2+3", ""]]);
  expect(workspaceData("a.csv", 'a,"open')).toBeUndefined();
  expect(workspaceData("a.csv", "a,b\n".repeat(510))?.limited).toBe(true);
});
it("formats JSON without changing large integers, duplicate keys or quoted punctuation", () => {
  const json = '{"id":9007199254740993,"id":"} ,: [","a":[0,1]}';
  const pretty = workspaceData("a.json", json)?.formatted;
  expect(pretty).toContain("9007199254740993");
  expect(pretty).toContain('"} ,: ["');
  expect(pretty?.match(/"id"/g)?.length).toBe(2);
  expect(workspaceData("a.jsonl", "1\n2")?.formatted).toBe("1\n2");
  expect(workspaceData("a.json", "{")).toBeUndefined();
  expect(workspaceData("a.json", "[".repeat(60) + "]".repeat(60))).toBeUndefined();
});
