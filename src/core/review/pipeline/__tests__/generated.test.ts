import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { collectTargetsDetailed, collectTargets, generatedNote, isGeneratedPath } from "../context";
import { finalizeRun, planReview } from "../run";
import { startReview } from "../start";
import { renderReport, resolveManifestPath, skippedList } from "../../report/output";
import { renderHtmlReport } from "../../report/html";
import { clearState } from "../state";
import { loadRun, RUNS_DIR } from "../artifact";

const tmps: string[] = [];
afterEach(() => {
  clearState("gen");
  while (tmps.length) rmSync(tmps.pop()!, { recursive: true, force: true });
});

/** A repo whose HEAD adds the given files (path → content). */
function repoWith(files: Record<string, string>, config?: object): string {
  const root = mkdtempSync(join(tmpdir(), "f-gen-"));
  tmps.push(root);
  const sh = (c: string[]) => Bun.spawnSync(c, { cwd: root });
  sh(["git", "init", "-q"]);
  sh(["git", "config", "user.email", "t@t"]);
  sh(["git", "config", "user.name", "t"]);
  writeFileSync(join(root, "seed.txt"), "seed\n");
  sh(["git", "add", "-A"]);
  sh(["git", "commit", "-qm", "seed"]);
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  if (config) writeFileSync(join(root, ".f-review.json"), JSON.stringify(config));
  sh(["git", "add", "-A"]);
  sh(["git", "commit", "-qm", "add"]);
  return root;
}

describe("isGeneratedPath", () => {
  it.each([
    "package-lock.json",
    "web/yarn.lock",
    "pnpm-lock.yaml",
    "bun.lock",
    "Cargo.lock",
    "go.sum",
    "gradle.lockfile",
    "static/app.min.js",
    "static/site.min.css",
    "dist/app.js.map",
    "node_modules/x/index.js",
    "vendor/lib/a.go",
    "build/generated/sources/A.java",
    "app/build/generated/B.java",
    "target/generated-sources/annotations/C.java",
    "src/__generated__/types.ts",
  ])("%s is generated", (p) => expect(isGeneratedPath(p)).toBe(true));

  it.each([
    "src/main/java/com/acme/vendor/VendorService.java", // a business package, not a vendored dir
    "src/main/java/com/acme/build/Builder.java", // a package named build
    "src/main/java/com/acme/Generated.java",
    "docs/lockdown.md",
    "src/minify.ts",
    "src/app.ts",
  ])("%s is hand-written", (p) => expect(isGeneratedPath(p)).toBe(false));
});

describe("collectTargets and generated files", () => {
  const files = {
    "src/A.java": "class A {}\n",
    "package-lock.json": "{}\n",
    "static/app.min.js": "x\n",
    "build/generated/G.java": "class G {}\n",
  };

  it("drops generated files from a diff review and lists what it dropped", async () => {
    const root = repoWith(files);
    const r = await collectTargetsDetailed({ commit: "HEAD" }, root);
    expect(r.targets).toEqual(["src/A.java"]);
    expect(r.generated.sort()).toEqual(["build/generated/G.java", "package-lock.json", "static/app.min.js"]);
    expect(await collectTargets({ commit: "HEAD" }, root)).toEqual(["src/A.java"]);
  });

  it("a file named explicitly is reviewed", async () => {
    const root = repoWith(files);
    const r = await collectTargetsDetailed({ commit: "HEAD", files: ["package-lock.json"] }, root);
    expect(r.targets).toContain("package-lock.json");
    expect(r.generated).not.toContain("package-lock.json");
  });

  it("a directory or glob does not drag generated files in", async () => {
    const root = repoWith(files);
    const r = await collectTargetsDetailed({ files: ["."] }, root);
    expect(r.targets).toContain("src/A.java");
    expect(r.targets).not.toContain("package-lock.json");
    expect(r.generated).toContain("package-lock.json");
  });

  it("includeGenerated in the config turns the rule off", async () => {
    const root = repoWith(files, { includeGenerated: true });
    const r = await collectTargetsDetailed({ commit: "HEAD" }, root);
    expect(r.targets).toContain("package-lock.json");
    expect(r.generated).toEqual([]);
  });

  it("dot paths stay excluded even when named explicitly", async () => {
    const root = repoWith({ ".github/ci.yml": "x\n", "src/A.java": "a\n" });
    const r = await collectTargetsDetailed({ commit: "HEAD", files: [".github/ci.yml"] }, root);
    expect(r.targets).not.toContain(".github/ci.yml");
  });

  it("does not count files the user's own exclude already removed", async () => {
    const root = repoWith(files);
    const r = await collectTargetsDetailed({ commit: "HEAD", exclude: ["package-lock.json"] }, root);
    expect(r.generated).not.toContain("package-lock.json");
  });
});

describe("saying it", () => {
  const files = { "src/A.java": "class A {}\n", "package-lock.json": "{}\n", "yarn.lock": "x\n" };

  it("generatedNote names a few files and how to get them reviewed", () => {
    const note = generatedNote(["a.lock", "b.lock", "c.lock", "d.lock", "e.lock", "f.lock", "g.lock"]);
    expect(note).toContain("7 generated file(s)");
    expect(note).toContain("a.lock");
    expect(note).not.toContain("g.lock");
    expect(note).toMatch(/includeGenerated|--files/);
    expect(generatedNote([])).toBe("");
  });

  it("plan message, run meta and report all carry the count", async () => {
    const root = repoWith(files);
    const plan = await planReview({ output: "r.md", judge: false }, root);
    expect(plan).toContain("2 generated file(s)");
    const runId = readdirSync(join(root, RUNS_DIR)).find((n) => !n.startsWith("."))!;
    expect(loadRun(runId, root)!.generatedSkipped).toBe(2);
    await finalizeRun(runId, root);
    expect(readFileSync(join(root, "r.md"), "utf8")).toContain("Skipped as generated: 2 file(s)");
  });

  it("the single-session path says it too", async () => {
    const root = repoWith(files);
    expect(await startReview({}, root, "gen")).toContain("2 generated file(s)");
  });

  it("an all-generated change says why nothing is left", async () => {
    const root = repoWith({ "package-lock.json": "{}\n" });
    const msg = await planReview({ output: "r.md", judge: false }, root);
    expect(msg).toContain("No files to review");
    expect(msg).toContain("1 generated file(s)");
  });
});

describe("single-session report", () => {
  it("the manifest lists the skipped count", async () => {
    const root = repoWith({ "src/A.java": "class A {}\n", "package-lock.json": "{}\n" });
    await startReview({ output: "m.md" }, root, "gen");
    const dir = join(root, dirname(resolveManifestPath("x")));
    const text = readdirSync(dir).map((n) => readFileSync(join(dir, n), "utf8")).join("\n");
    expect(text).toContain("Skipped as generated: 1 file(s)");
  });
});

describe("naming what the verdict does not cover", () => {
  const many: Record<string, string> = { "src/A.java": "class A {}\n" };
  for (let i = 1; i <= 7; i++) many[`vendor/lib${i}.js`] = "x\n";

  it("the report names every skipped file, not just five", async () => {
    const root = repoWith(many);
    await planReview({ output: "r.md", judge: false }, root);
    const runId = readdirSync(join(root, RUNS_DIR)).find((n) => !n.startsWith("."))!;
    expect(loadRun(runId, root)!.generatedFiles).toHaveLength(7);
    await finalizeRun(runId, root);
    const text = readFileSync(join(root, "r.md"), "utf8");
    for (let i = 1; i <= 7; i++) expect(text).toContain(`vendor/lib${i}.js`);
  });

  it("with failOn, the finalize answer warns next to the verdict", async () => {
    const root = repoWith(many);
    await planReview({ output: "r.md", judge: false, failOn: "major" }, root);
    const runId = readdirSync(join(root, RUNS_DIR)).find((n) => !n.startsWith("."))!;
    const msg = await finalizeRun(runId, root);
    expect(msg).toContain("Verdict:");
    expect(msg).toContain("7 file(s) were not reviewed (generated)");
  });

  it("without failOn there is no verdict to qualify, so no warning in the answer", async () => {
    const root = repoWith(many);
    await planReview({ output: "r.md", judge: false }, root);
    const runId = readdirSync(join(root, RUNS_DIR)).find((n) => !n.startsWith("."))!;
    expect(await finalizeRun(runId, root)).not.toContain("were not reviewed");
  });

  it("the report verdict is followed by the not-reviewed files, and stays PASS", () => {
    const md = renderReport({ "a.ts": [] }, "", "en", "major", undefined, ["vendor/x.js", "yarn.lock"]);
    const at = md.indexOf("Verdict: PASS");
    expect(at).toBeGreaterThan(-1);
    const after = md.slice(at);
    expect(after).toContain("2 file(s) were not reviewed (generated)");
    expect(after).toContain("- vendor/x.js");
    expect(after).toContain("- yarn.lock");
  });

  it("no warning when nothing was skipped or there is no gate", () => {
    expect(renderReport({ "a.ts": [] }, "", "en", "major")).not.toContain("not reviewed");
    expect(renderReport({ "a.ts": [] }, "", "en", undefined, undefined, ["x.lock"])).not.toContain("not reviewed");
  });

  it("the HTML report carries the same warning", () => {
    const ctx = {
      command: "",
      settings: [],
      startedAt: new Date(),
      finishedAt: new Date(),
      files: [{ path: "a.ts", status: "done" as const, units: 1 }],
      notReviewed: ["vendor/x.js"],
    };
    const html = renderHtmlReport({ "a.ts": [] }, "", "en", "major", undefined, new Date(), undefined, undefined, ctx);
    expect(html).toContain("1 file(s) were not reviewed (generated)");
    expect(html).toContain("vendor/x.js");
  });

  it("a huge list is cut with a count", () => {
    const files = Array.from({ length: 500 }, (_, i) => `node_modules/p${i}/i.js`);
    const out = skippedList(files);
    expect(out).toHaveLength(201);
    expect(out.at(-1)).toBe("… and 300 more");
  });

  it("the single-session manifest lists the names", async () => {
    const root = repoWith(many);
    await startReview({ output: "m.md" }, root, "gen");
    const dir = join(root, dirname(resolveManifestPath("x")));
    const text = readdirSync(dir).map((n) => readFileSync(join(dir, n), "utf8")).join("\n");
    expect(text).toContain("  - vendor/lib7.js");
  });
});
