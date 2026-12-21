import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { missingTopDirs } from "../plan-gate";

const CORE = path.join(import.meta.dir, "..");

/** Workflows that refuse writes outside the approved plan's files. */
const writeGated = fs
  .readdirSync(CORE, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== "__tests__")
  .map((d) => path.join(CORE, d.name, "workflow.ts"))
  .filter((f) => fs.existsSync(f) && fs.readFileSync(f, "utf-8").includes("is not in the approved plan"));

describe("plan file paths", () => {
  test("the write-gated workflows are found", () => {
    expect(writeGated.length).toBeGreaterThanOrEqual(5);
  });

  // A plan written from the git root (or any other base) names a folder the project lacks; execute would
  // create it. Every workflow that gates writes by plan must refuse such a plan at submit time.
  test.each(writeGated.map((f) => [path.relative(CORE, f)]))("%s checks plan files with missingTopDirs", (rel) => {
    expect(fs.readFileSync(path.join(CORE, rel), "utf-8")).toContain("missingTopDirs(");
  });

  test("missingTopDirs names only top-level directories that do not exist", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "plan-paths-"));
    fs.mkdirSync(path.join(cwd, "app"));
    fs.writeFileSync(path.join(cwd, "file"), "");
    expect(missingTopDirs(cwd, ["app/src/A.java", "A.java", "repo/app/src/A.java", "file/x.java"])).toEqual(["repo", "file"]);
    fs.rmSync(cwd, { recursive: true, force: true });
  });
});
