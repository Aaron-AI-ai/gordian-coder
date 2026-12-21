import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { collectTargetsDetailed, collectTargets, generatedNote, isGeneratedPath } from "../context";
import { finalizeRun, planReview } from "../run";
import { startReview } from "../start";
import { resolveManifestPath } from "../../report/output";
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
