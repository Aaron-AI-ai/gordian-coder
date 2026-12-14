import { expect, test } from "bun:test";
import { parseHunks } from "../conflict-report";

test("parseHunks reads merge and diff3 style blocks with their line range", () => {
  const text = ["a", "<<<<<<< HEAD", "ours", "=======", "theirs", ">>>>>>> develop", "b", "<<<<<<< HEAD", "o2", "||||||| base", "old", "=======", ">>>>>>> develop"].join("\n");
  expect(parseHunks(text)).toEqual([
    { start: 2, end: 6, ours: ["ours"], theirs: ["theirs"] },
    { start: 8, end: 13, ours: ["o2"], theirs: [] },
  ]);
});
