import { existsSync } from "node:fs";
import { join } from "node:path";

export interface BuildCommand {
  tool: "gradle" | "maven";
  argv: string[];
}

/** Gradle wins over Maven when both exist. Compiles main and test sources and
 * keeps going past a failing module so one run reports everything it can. */
export function detectBuild(cwd: string, platform: string = process.platform): BuildCommand | null {
  const win = platform === "win32";
  const wrapper = (name: string, winName: string, bare: string) => {
    const p = join(cwd, win ? winName : name);
    return existsSync(p) ? p : bare;
  };
  const has = (...names: string[]) => names.some((n) => existsSync(join(cwd, n)));
  if (has("build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts")) {
    return {
      tool: "gradle",
      argv: [wrapper("gradlew", "gradlew.bat", "gradle"), "compileJava", "compileTestJava", "--continue", "--console=plain", "-q"],
    };
  }
  if (has("pom.xml")) {
    return {
      tool: "maven",
      argv: [wrapper("mvnw", "mvnw.cmd", "mvn"), "-B", "-q", "-fae", "-DskipTests", "test-compile"],
    };
  }
  return null;
}

// A Map, not an object: "constructor" or "toString" must not look like a tool.
const WRAPPERS = new Map<string, "gradle" | "maven">([
  ["gradlew", "gradle"], ["gradlew.bat", "gradle"], ["gradle", "gradle"],
  ["mvnw", "maven"], ["mvnw.cmd", "maven"], ["mvn", "maven"],
]);
// Flags with no value that only change how the build reports or which modules it walks.
const GRADLE_FLAGS = new Set(["--offline", "--continue", "-q", "--quiet", "--console=plain", "--no-daemon"]);
const MAVEN_FLAGS = new Set(["-o", "--offline", "-q", "-B", "-fae", "-am", "-DskipTests"]);
// A task path (":mod:compileJava") whose last segment compiles or cleans. build, test,
// bootRun, publish and tasks a project defines run code that is not a compile.
const GRADLE_TASKS = new Set(["compileJava", "compileTestJava", "classes", "testClasses", "clean"]);
const GRADLE_TASK_PATH = /^:?([A-Za-z][A-Za-z0-9_-]*:)*[A-Za-z][A-Za-z0-9_-]*$/;
const gradleTask = (a: string) => !a.startsWith("-") && GRADLE_TASK_PATH.test(a) && GRADLE_TASKS.has(a.slice(a.lastIndexOf(":") + 1));
// Plain lifecycle phases. A "plugin:goal" (exec:exec, antrun:run) is not one.
const MAVEN_PHASES = new Set(["validate", "compile", "test-compile", "process-classes", "process-test-classes", "clean"]);
const MAVEN_MODULES = /^[A-Za-z0-9_.:/-]+(,[A-Za-z0-9_.:/-]+)*$/;

const refuse = (what: string): never => {
  throw new Error(`${what} is not allowed here. The command may name a compile task or module and a few safe flags.`);
};

/** A user-given command, as argv. Never a shell, and not free-form: the model
 * can pick modules, tasks and a few reporting flags, but cannot run another
 * program, point at another project, or load init scripts and plugin goals —
 * this tool runs without the permission prompt a bash call would raise. */
export function parseCommand(command: string, cwd: string): string[] {
  if (/[;&|<>`$\n]/.test(command)) throw new Error("A shell operator is not allowed: pass one gradle or maven command.");
  const argv = [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  if (!argv.length) throw new Error("The command is empty.");

  // The program: the project's own wrapper ("./gradlew") or the bare tool on the PATH. Nothing else.
  const name = argv[0].replace(/^\.[\\/]/, "");
  const tool = WRAPPERS.get(name);
  if (!tool || /[\\/]/.test(name)) {
    throw new Error(
      `Only the project's wrapper or gradle/mvn can run here (./gradlew, ./mvnw, gradle, mvn), not "${argv[0]}". Start the command with the tool, e.g. "./gradlew :mod:compileJava".`
    );
  }
  const program = argv[0] === name ? name : join(cwd, name); // "./gradlew" → the wrapper in this project
  const rest = argv.slice(1);

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (tool === "gradle") {
      if (GRADLE_FLAGS.has(a) || gradleTask(a)) continue;
    } else if (MAVEN_FLAGS.has(a) || MAVEN_PHASES.has(a)) {
      continue;
    } else if (a === "-pl" && MAVEN_MODULES.test(rest[i + 1] ?? "")) {
      i++;
      continue;
    }
    refuse(`"${a}"`);
  }
  return [program, ...rest];
}
