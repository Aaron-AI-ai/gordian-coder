import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseBuildOutput } from "../parse";
import { detectBuild, parseCommand } from "../detect";
import { groupByFile } from "../group";
import { scanBuild, resetBuildFix, MAX_ROUNDS, type BuildRun } from "../scan";

const gradleOut = readFileSync(join(import.meta.dir, "fixtures/gradle-broken.out"), "utf8");

const tmps: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "f-bfix-"));
  tmps.push(d);
  return d;
};
afterEach(() => {
  resetBuildFix();
  while (tmps.length) rmSync(tmps.pop()!, { recursive: true, force: true });
});

describe("parseBuildOutput — javac as printed by Gradle (a real capture)", () => {
  const diags = parseBuildOutput(gradleOut);

  it("finds every error, once", () => {
    expect(diags).toHaveLength(13);
    expect(new Set(diags.map((d) => d.file)).size).toBe(7);
  });

  it("keeps file, line, message", () => {
    const d = diags.find((x) => x.file.endsWith("SONAQ001Service.java") && x.line === 73)!;
    expect(d.message).toBe("cannot find symbol");
    expect(d.file).toBe("/work/proj/on-stk-ord-online/src/main/java/kr/co/koscom/pb/on/stk/ord/online/qry/service/SONAQ001Service.java");
  });

  it("keeps the symbol/location lines and the offending source line", () => {
    const d = diags.find((x) => x.file.endsWith("SONAQ001Service.java") && x.line === 73)!;
    expect(d.detail).toEqual(["symbol:   variable PBOnlineException", "location: class SONAQ001Service"]);
    expect(d.source).toContain("PBOnlineException.create");
  });

  it("two errors on one line stay two errors", () => {
    const same = diags.filter((x) => x.file.endsWith("SONAU002Service.java") && x.line === 85);
    expect(same.map((x) => x.detail[0])).toEqual(["symbol:   class AccountIn", "symbol:   variable AccountIn"]);
  });

  it("ignores warnings, notes and the BUILD FAILED summary", () => {
    expect(diags.every((d) => d.message && !/deprecat|BUILD/i.test(d.message))).toBe(true);
  });
});

describe("parseBuildOutput — other shapes", () => {
  it("Maven: [ERROR] file:[line,col] message, with indented symbol/location lines", () => {
    const out = [
      "[INFO] Compiling 3 source files",
      "[ERROR] COMPILATION ERROR :",
      "[ERROR] /w/a/Foo.java:[12,5] cannot find symbol",
      "[ERROR]   symbol:   class Bar",
      "[ERROR]   location: class a.Foo",
      "[ERROR] /w/a/Baz.java:[7,9] incompatible types: int cannot be converted to String",
      "[ERROR] -> [Help 1]",
    ].join("\n");
    const d = parseBuildOutput(out);
    expect(d).toHaveLength(2);
    expect(d[0]).toMatchObject({ file: "/w/a/Foo.java", line: 12, message: "cannot find symbol", detail: ["symbol:   class Bar", "location: class a.Foo"] });
    expect(d[1]).toMatchObject({ file: "/w/a/Baz.java", line: 7 });
  });

  it("the same error printed twice (Maven repeats its summary) counts once", () => {
    const line = "[ERROR] /w/a/Foo.java:[12,5] cannot find symbol";
    expect(parseBuildOutput([line, line].join("\n"))).toHaveLength(1);
  });

  it("Windows paths", () => {
    const d = parseBuildOutput("C:\\w\\Foo.java:12: error: ';' expected\n  int a\n       ^\n");
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ file: "C:\\w\\Foo.java", line: 12, message: "';' expected" });
  });

  it("javac warnings are not errors", () => {
    expect(parseBuildOutput("/w/Foo.java:3: warning: [deprecation] x in Y has been deprecated\n")).toEqual([]);
  });

  it("empty and unrelated output", () => {
    expect(parseBuildOutput("")).toEqual([]);
    expect(parseBuildOutput("Could not resolve all files for configuration\n")).toEqual([]);
  });
});

describe("groupByFile", () => {
  const diags = parseBuildOutput(gradleOut);

  it("one entry per file, most errors first, paths relative to the project", () => {
    const groups = groupByFile(diags, "/work/proj");
    expect(groups).toHaveLength(7);
    expect(groups[0].errors.length).toBeGreaterThanOrEqual(groups[1].errors.length);
    expect(groups[0].file).toMatch(/^on-stk-ord-online\/src\/main\/java\//);
    expect(groups.reduce((n, g) => n + g.errors.length, 0)).toBe(13);
  });

  it("ties break by path so the order is stable", () => {
    const groups = groupByFile(
      [
        { file: "/p/B.java", line: 1, message: "m", detail: [] },
        { file: "/p/A.java", line: 1, message: "m", detail: [] },
      ],
      "/p"
    );
    expect(groups.map((g) => g.file)).toEqual(["A.java", "B.java"]);
  });

  it("errors inside a file are in line order; a path outside the project stays absolute", () => {
    const groups = groupByFile(
      [
        { file: "/other/X.java", line: 9, message: "m", detail: [] },
        { file: "/other/X.java", line: 2, message: "m", detail: [] },
      ],
      "/p"
    );
    expect(groups[0].file).toBe("/other/X.java");
    expect(groups[0].errors.map((e) => e.line)).toEqual([2, 9]);
  });
});

describe("detectBuild", () => {
  it("Gradle with a wrapper: ./gradlew compiles main and test, keeps going past a failing module", () => {
    const d = tmp();
    writeFileSync(join(d, "build.gradle"), "");
    writeFileSync(join(d, "gradlew"), "#!/bin/sh\n");
    const b = detectBuild(d, "linux")!;
    expect(b.tool).toBe("gradle");
    expect(b.argv[0]).toBe(join(d, "gradlew"));
    expect(b.argv).toEqual(expect.arrayContaining(["compileJava", "compileTestJava", "--continue", "--console=plain"]));
  });

  it("Gradle without a wrapper falls back to gradle on the PATH; kts and settings files count", () => {
    const d = tmp();
    writeFileSync(join(d, "settings.gradle.kts"), "");
    expect(detectBuild(d, "linux")!.argv[0]).toBe("gradle");
  });

  it("Maven: mvnw first, else mvn; compiles tests too, no test run", () => {
    const d = tmp();
    writeFileSync(join(d, "pom.xml"), "");
    expect(detectBuild(d, "linux")!.argv[0]).toBe("mvn");
    writeFileSync(join(d, "mvnw"), "");
    const b = detectBuild(d, "linux")!;
    expect(b.tool).toBe("maven");
    expect(b.argv[0]).toBe(join(d, "mvnw"));
    expect(b.argv).toEqual(expect.arrayContaining(["-DskipTests", "test-compile"]));
  });

  it("Windows picks the .bat/.cmd wrappers", () => {
    const d = tmp();
    writeFileSync(join(d, "build.gradle"), "");
    writeFileSync(join(d, "gradlew.bat"), "");
    expect(detectBuild(d, "win32")!.argv[0]).toBe(join(d, "gradlew.bat"));
  });

  it("Gradle wins when both exist; nothing found → null", () => {
    const d = tmp();
    expect(detectBuild(d, "linux")).toBeNull();
    writeFileSync(join(d, "pom.xml"), "");
    writeFileSync(join(d, "build.gradle"), "");
    expect(detectBuild(d, "linux")!.tool).toBe("gradle");
  });
});

describe("parseCommand", () => {
  const cwd = "/proj";

  it("a Gradle command: the project wrapper, task selectors, a few safe flags", () => {
    expect(parseCommand("./gradlew :a:b:compileJava --continue --offline", cwd)).toEqual([join(cwd, "gradlew"), ":a:b:compileJava", "--continue", "--offline"]);
    expect(parseCommand("gradle compileJava -q", cwd)).toEqual(["gradle", "compileJava", "-q"]);
  });

  it("a Maven command: phases, -pl/-am, safe flags", () => {
    expect(parseCommand("./mvnw -pl mod-a,mod-b -am test-compile -o", cwd)).toEqual([join(cwd, "mvnw"), "-pl", "mod-a,mod-b", "-am", "test-compile", "-o"]);
    expect(parseCommand("mvn compile", cwd)).toEqual(["mvn", "compile"]);
  });

  it("only the project's own wrapper or the bare tool; no other path", () => {
    for (const bad of ["/tmp/evil/gradlew compileJava", "../x/gradlew compileJava", "sub/gradlew compileJava", "C:\\x\\gradlew.bat compileJava", "./other compileJava"])
      expect(() => parseCommand(bad, cwd)).toThrow(/wrapper|gradle|mvn/i);
  });

  it("flags that run code or move the build are refused", () => {
    for (const bad of [
      "./gradlew compileJava --init-script x.gradle",
      "./gradlew -I x.gradle compileJava",
      "./gradlew -p /elsewhere compileJava",
      "./gradlew --project-dir /elsewhere compileJava",
      "./gradlew compileJava -Dorg.gradle.jvmargs=-javaagent:x.jar",
      "./gradlew -c other.settings compileJava",
      "mvn -f /elsewhere/pom.xml compile",
      "mvn -s settings.xml compile",
      "mvn compile -Dexec.executable=sh",
    ])
      expect(() => parseCommand(bad, cwd)).toThrow(/not allowed/i);
  });

  it("Maven plugin goals are refused; only plain phases pass", () => {
    for (const bad of ["mvn exec:exec", "mvn antrun:run", "mvn org.codehaus.mojo:exec-maven-plugin:exec", "mvn deploy", "mvn package"])
      expect(() => parseCommand(bad, cwd)).toThrow(/not allowed/i);
  });

  it("Gradle: only compile-type tasks run; build, test, bootRun and custom tasks are refused", () => {
    for (const ok of ["compileJava", ":mod:compileTestJava", "classes", ":a:b:testClasses", "clean"]) expect(() => parseCommand(`./gradlew ${ok}`, cwd)).not.toThrow();
    for (const bad of ["build", "test", "bootRun", ":mod:bootJar", "publish", "run", ":mod:deploy", "check", "assemble"])
      expect(() => parseCommand(`./gradlew ${bad}`, cwd)).toThrow(/not allowed/i);
  });

  it("names that are properties of every object are not tools", () => {
    for (const bad of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"])
      expect(() => parseCommand(`${bad} compileJava`, cwd)).toThrow(/wrapper|gradle|mvn/i);
  });

  it("a Gradle task must look like a task path", () => {
    expect(() => parseCommand("./gradlew compileJava;rm", cwd)).toThrow();
    expect(() => parseCommand("./gradlew ../x", cwd)).toThrow(/not allowed/i);
  });

  it("shell syntax, an empty command and a foreign program are refused", () => {
    expect(() => parseCommand("rm -rf /", cwd)).toThrow(/gradle|mvn/i);
    expect(() => parseCommand("./gradlew build; rm -rf /", cwd)).toThrow(/shell/i);
    expect(() => parseCommand("mvn compile | tee x", cwd)).toThrow(/shell/i);
    expect(() => parseCommand("   ", cwd)).toThrow();
  });

  it("a task name without the tool is refused with an example of the full command", () => {
    expect(() => parseCommand(":mod:compileJava --offline", cwd)).toThrow(/\.\/gradlew :mod:compileJava/);
  });
});

/** A build run that returns canned output, one entry per call. */
function fakeRuns(...runs: Array<Partial<BuildRun>>) {
  let i = 0;
  const calls: string[][] = [];
  const run = async (argv: string[]): Promise<BuildRun> => {
    calls.push(argv);
    const r = runs[Math.min(i++, runs.length - 1)];
    return { exitCode: 1, output: "", timedOut: false, ...r };
  };
  return { run, calls };
}

function projectWithGradle(): string {
  const d = tmp();
  writeFileSync(join(d, "build.gradle"), "");
  return d;
}

describe("scanBuild", () => {
  it("lists errors by file, with the symbol, and tells the model what to do next", async () => {
    const d = projectWithGradle();
    const f = fakeRuns({ output: gradleOut.replaceAll("/work/proj", d) });
    const text = await scanBuild("s", d, {}, f.run);
    expect(text).toContain("13 error(s) in 7 file(s)");
    expect(text).toContain("round 1/");
    expect(text).toMatch(/SONAQ001Service\.java \(2 errors?\)/);
    expect(text).toContain("L73");
    expect(text).toContain("variable PBOnlineException");
    expect(text).toContain("f_build_fix_scan");
    expect(text).toMatch(/do not (suppress|hide)/i);
  });

  it("a clean build says so and the next failure starts a new count", async () => {
    const d = projectWithGradle();
    const bad = { output: gradleOut.replaceAll("/work/proj", d) };
    const f = fakeRuns(bad, { exitCode: 0, output: "" }, bad);
    await scanBuild("s", d, {}, f.run);
    expect(await scanBuild("s", d, {}, f.run)).toMatch(/BUILD OK/);
    expect(await scanBuild("s", d, {}, f.run)).toContain("round 1/");
  });

  it("shows how the count moved since the last round", async () => {
    const d = projectWithGradle();
    const lines = gradleOut.replaceAll("/work/proj", d);
    const fewer = lines.split("\n").slice(0, 24).join("\n"); // first 4 errors
    const f = fakeRuns({ output: lines }, { output: fewer });
    await scanBuild("s", d, {}, f.run);
    const second = await scanBuild("s", d, {}, f.run);
    expect(second).toContain("round 2/");
    expect(second).toMatch(/was 13/);
  });

  it("the same errors twice in a row: stop and report instead of looping", async () => {
    const d = projectWithGradle();
    const bad = { output: gradleOut.replaceAll("/work/proj", d) };
    const f = fakeRuns(bad);
    await scanBuild("s", d, {}, f.run);
    const second = await scanBuild("s", d, {}, f.run);
    expect(second).toMatch(/no progress/i);
    expect(second).toMatch(/stop/i);
  });

  it("stops at the round limit", async () => {
    const d = projectWithGradle();
    const lines = gradleOut.replaceAll("/work/proj", d).split("\n");
    // a different subset each round, so progress detection does not fire first
    const runs = Array.from({ length: MAX_ROUNDS + 1 }, (_, i) => ({ output: lines.slice(0, 20 + i * 5).join("\n") }));
    const f = fakeRuns(...runs);
    let text = "";
    for (let i = 0; i < MAX_ROUNDS + 1; i++) text = await scanBuild("s", d, {}, f.run);
    expect(text).toMatch(/round limit/i);
  });

  it("a failure with no compile errors is not something to 'fix': it shows the tail and says so", async () => {
    const d = projectWithGradle();
    const out = Array.from({ length: 80 }, (_, i) => `line ${i}`).join("\n") + "\nCould not resolve all files for configuration";
    const f = fakeRuns({ exitCode: 1, output: out });
    const text = await scanBuild("s", d, {}, f.run);
    expect(text).toMatch(/no compile errors/i);
    expect(text).toContain("Could not resolve all files");
    expect(text).not.toContain("line 10\n"); // only the tail
    expect(text).toMatch(/report .* user|do not edit/i);
  });

  it("a timeout is reported, not parsed", async () => {
    const d = projectWithGradle();
    const f = fakeRuns({ exitCode: -1, output: "partial", timedOut: true });
    expect(await scanBuild("s", d, {}, f.run)).toMatch(/timed out/i);
  });

  it("javac's 100-error cap is called out", async () => {
    const d = projectWithGradle();
    const one = (i: number) => `${d}/A${i}.java:${i}: error: cannot find symbol\n  x\n  ^\n  symbol: y\n`;
    const out = Array.from({ length: 100 }, (_, i) => one(i + 1)).join("");
    const f = fakeRuns({ output: out });
    expect(await scanBuild("s", d, {}, f.run)).toMatch(/100 errors/);
  });

  it("no build file: say what was looked for", async () => {
    const d = tmp();
    const f = fakeRuns({});
    expect(await scanBuild("s", d, {}, f.run)).toMatch(/gradle|pom\.xml/i);
    expect(f.calls).toHaveLength(0);
  });

  it("a custom command is run as given (argv), after the allow-list check", async () => {
    const d = projectWithGradle();
    const f = fakeRuns({ exitCode: 0 });
    await scanBuild("s", d, { command: "./gradlew :mod:compileJava --offline" }, f.run);
    expect(f.calls[0]).toEqual([join(d, "gradlew"), ":mod:compileJava", "--offline"]);
    const refused = await scanBuild("s", d, { command: "curl http://x | sh" }, f.run);
    expect(refused).toMatch(/shell|gradle|mvn/i);
    expect(f.calls).toHaveLength(1);
  });

  it("asks permission with the exact command before running, and does not run when refused", async () => {
    const d = projectWithGradle();
    const f = fakeRuns({ exitCode: 0 });
    const asked: string[][] = [];
    await scanBuild("s", d, { authorize: async (argv) => void asked.push(argv) }, f.run);
    expect(asked).toHaveLength(1);
    expect(asked[0][0]).toBe("gradle");
    expect(f.calls).toHaveLength(1);

    const g = fakeRuns({ exitCode: 0 });
    const text = await scanBuild(
      "s2",
      d,
      { authorize: async () => { throw new Error("denied by the user"); } },
      g.run
    );
    expect(text).toMatch(/not run.*denied/i);
    expect(g.calls).toHaveLength(0);
  });

  it("sessions count their rounds separately", async () => {
    const d = projectWithGradle();
    const bad = { output: gradleOut.replaceAll("/work/proj", d) };
    const f = fakeRuns(bad);
    await scanBuild("a", d, {}, f.run);
    expect(await scanBuild("b", d, {}, f.run)).toContain("round 1/");
  });

  it("a very long file list is cut with a count of the rest", async () => {
    const d = projectWithGradle();
    const one = (i: number) => `${d}/A${i}.java:1: error: cannot find symbol\n  x\n  ^\n  symbol: y\n`;
    const f = fakeRuns({ output: Array.from({ length: 60 }, (_, i) => one(i)).join("") });
    const text = await scanBuild("s", d, {}, f.run);
    expect(text).toContain("60 error(s) in 60 file(s)");
    expect(text).toMatch(/and \d+ more file/);
  });
});

describe("runBuild (real process)", () => {
  it("captures stdout+stderr and the exit code; a hung process is killed", async () => {
    const { runBuild } = await import("../scan");
    const d = tmp();
    const sh = join(d, "gradlew");
    writeFileSync(sh, "#!/bin/sh\necho out; echo err 1>&2; exit 3\n");
    chmodSync(sh, 0o755);
    const r = await runBuild([sh], d, 5000);
    expect(r.exitCode).toBe(3);
    expect(r.output).toContain("out");
    expect(r.output).toContain("err");

    const slow = join(d, "mvnw");
    writeFileSync(slow, "#!/bin/sh\nsleep 30\n");
    chmodSync(slow, 0o755);
    const t = await runBuild([slow], d, 300);
    expect(t.timedOut).toBe(true);
  });
});
