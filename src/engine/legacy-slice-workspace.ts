// Implements legacy slice workspace.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { copyFile, lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { executionPolicy } from "../config/env.ts";
import { git } from "./fsutil.ts";
import { settleFiles } from "./settled-commit.ts";
export { copyTreeSettled, settledHead, settledStage } from "./settled-commit.ts";

const roots = ["backend", "web"];
const javaRoot = "backend/src/main/java/";
const csharpRoot = "backend/src/";
const ignored = new Set([".git", "node_modules", "target", "dist", "bin", "obj"]);
/** Defines static web asset: binary files a generated web slice may legitimately contribute. */
export const staticWebAsset = /^web\/(?:public|src)\/(?:[^/]+\/)*[^/]+\.(?:png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|eot|otf)$/i;
/** Defines source File. */
export const sourceFile = /^(?:backend|web)\/src\/.*\.(?:java|cs|sql|[cm]?[jt]sx?|css|html)$/i;
const shared = /^(?:backend\/(?:pom\.xml|Backend\.csproj|packages\.lock\.json|appsettings[^/]*\.json|src\/Program\.cs|src\/main\/(?:resources\/application[^/]*\.(?:ya?ml|properties)|java\/(?:[^/]+\/)*(?:[^/]*Application|[^/]*Config)\.java))|web\/(?:package(?:-lock)?\.json|index\.html|(?:tsconfig|vite\.config)[^/]*|src\/(?:main|App)\.[jt]sx?))$/;

export const trackedSlicePaths = (target: string) =>
  git(target, ["ls-files", "-z", "--", ...roots]).split("\0").filter(Boolean);

/** Defines slice Commit Paths. */
export const sliceCommitPaths = (target: string, commit: string) =>
  git(target, ["diff-tree", "--no-commit-id", "--diff-filter=AM", "--name-only", "-z", "-r", commit, "--", ...roots])
    .split("\0").filter(Boolean);

/** Inspect Draft. */
export async function inspectDraft(root: string, relative = "", depth = 0, sources: string[] = [],
  fileBytes = Math.min(4_000_000, executionPolicy().limits.fileBytes)): Promise<string[]> {
  if (depth > 24 || await realpath(root) !== root) throw new Error("Unsafe draft directory.");
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const next = path.join(relative, entry.name);
    if (!/^[a-zA-Z0-9_.-]+$/.test(entry.name) || entry.name.startsWith(".") || ignored.has(entry.name) ||
        !/^(?:backend|web)(?:\/|$)/.test(next)) throw new Error("File outside the enterprise draft layout.");
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) await inspectDraft(full, next, depth + 1, sources, fileBytes);
    else if (!entry.isFile() || (await lstat(full)).size > fileBytes) throw new Error("Unsupported draft file.");
    else if (sourceFile.test(next)) sources.push(next);
  }
  return sources;
}

/** Copy workspace inputs from a checkout. */
export async function copyWorkspaceInputs(source: string, input: string, paths: ReadonlySet<string>) {
  if (!paths.size) return;
  const root = await realpath(source);
  const limits = executionPolicy().limits;
  let bytes = 0;
  if (paths.size > limits.files) throw new Error("Workspace input count exceeds execution policy.");
  for (const file of paths) {
    const from = path.resolve(root, file);
    if (path.relative(root, from) !== file || !from.startsWith(root + path.sep) ||
        await realpath(from) !== from) throw new Error("Workspace input is outside the checkout.");
    const info = await lstat(from);
    bytes += info.size;
    if (!info.isFile() || info.size > Math.min(8 * 1024 * 1024, limits.fileBytes) || bytes > limits.codeBytes)
      throw new Error("Unsupported workspace input.");
    const to = path.join(input, file);
    await mkdir(path.dirname(to), { recursive: true });
    await copyFile(from, to);
  }
}

/** Returns sparse Slice Workspace. */
export async function sparseSliceWorkspace(target: string, draft: string, related: ReadonlySet<string>, patch: boolean | "compile-only" | "diagnostics-only" = false,
  scoped?: { paths: ReadonlySet<string>; context: string }, candidateContext?: string) {
  const paths = trackedSlicePaths(target);
  const tracked = new Set(paths);
  const selected = new Set<string>();
  let bytes = 0;
  async function mount(file: string) {
    if (selected.has(file) || !tracked.has(file)) return false;
    const from = path.join(target, file);
    const info = await lstat(from);
    if (await realpath(from) !== from || !info.isFile()) throw new Error("Unsupported candidate slice input.");
    if (patch && (selected.size >= 32 || bytes + info.size > 64_000)) return false;
    selected.add(file);
    bytes += info.size;
    const to = path.join(scoped && !scoped.paths.has(file) ? scoped.context : draft, file);
    await mkdir(path.dirname(to), { recursive: true });
    await copyFile(from, to);
    return true;
  }
  let hasCandidateContext = false;
  if (patch === "diagnostics-only") {
    let missing = false;
    for (const file of related) {
      if (!await mount(file) && scoped?.paths.has(file) && !tracked.has(file)) {
        selected.add(file);
        missing = true;
        const to = path.join(draft, file);
        await mkdir(path.dirname(to), { recursive: true });
        const pkg = file.startsWith(javaRoot) && file.endsWith(".java") ?
          path.posix.dirname(file.slice(javaRoot.length)).replaceAll("/", ".") : "";
        await writeFile(to, pkg && pkg !== "." ? `package ${pkg};\n` : "");
      }
    }
    if (missing && scoped) {
      const files = new Set(paths.filter(file => !selected.has(file)));
      await copyWorkspaceInputs(target, scoped.context, files);
      hasCandidateContext = files.size > 0;
    }
  } else if (patch) {
    const affectedRoots = new Set([...related].map(file => file.split("/", 1)[0]));
    const build = paths.filter(file => affectedRoots.has(file.split("/", 1)[0]) && shared.test(file));
    const queued = new Set(related);
    async function dependencies(file: string, queue: string[]) {
      const dependencies = (patch === "compile-only" || patch === true) && file.startsWith("web/") ?
        await webDependencies(target, file, tracked) : file.endsWith(".cs") ? await csharpDependencies(target, file, tracked) :
          await javaDependencies(target, file, tracked);
      for (const dependency of dependencies) {
        if (!queued.has(dependency)) {
          queued.add(dependency);
          queue.push(dependency);
        }
      }
    }
    const direct: string[] = [];
    for (const file of related) if (await mount(file)) await dependencies(file, direct);
    const transitive: string[] = [];
    for (const file of direct) if (await mount(file) && patch !== "compile-only") await dependencies(file, transitive);
    if (patch !== "compile-only") {
      for (const file of build) if (await mount(file)) await dependencies(file, transitive);
      for (const file of transitive) if (await mount(file)) await dependencies(file, transitive);
    }
  } else {
    for (const file of paths) if (related.has(file) || shared.test(file)) await mount(file);
    if (candidateContext) {
      const files = new Set(git(target, ["ls-tree", "-rz", "--name-only", "HEAD"]).split("\0").filter(file => file && !selected.has(file)));
      await copyWorkspaceInputs(target, candidateContext, files);
      hasCandidateContext = files.size > 0;
    }
  }
  if (scoped && [...scoped.paths].some(file => !selected.has(file))) throw new Error("Cannot mount all pinned repair files.");
  return { selected, previous: tracked, writable: scoped?.paths, hasCandidateContext };
}

async function webDependencies(target: string, file: string, tracked: ReadonlySet<string>) {
  const found = new Set<string>();
  if (!/\.[cm]?[jt]sx?$/.test(file)) return found;
  const { importedFiles } = ts.preProcessFile(await readFile(path.join(target, file), "utf8"), true, true);
  for (const { fileName } of importedFiles) {
    if (!/^\.\.?\//.test(fileName)) continue;
    const base = path.posix.join(path.posix.dirname(file), fileName);
    if (!base.startsWith("web/")) continue;
    const stem = base.replace(/\.[cm]?jsx?$/, "");
    const extensions = [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"];
    const dependency = [base, ...extensions.map(ext => stem + ext), ...extensions.map(ext => base + "/index" + ext)]
      .find(candidate => candidate !== file && tracked.has(candidate));
    if (dependency) found.add(dependency);
  }
  return found;
}

async function javaDependencies(target: string, file: string, tracked: ReadonlySet<string>) {
  const found = new Set<string>();
  if (!file.startsWith(javaRoot) || !file.endsWith(".java")) return found;
  const text = (await readFile(path.join(target, file), "utf8"))
    .replace(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"""(?:\\[\s\S]|(?!""")[\s\S])*"""|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g, " ");
  const body = text.replace(/^[ \t]*import[ \t]+(?!static\b)([\w$]+(?:\.[\w$]+)+)[ \t]*;/gm, (_, qualified: string) => {
    const imported = javaRoot + qualified.replaceAll(".", "/") + ".java";
    if (tracked.has(imported)) found.add(imported);
    return " ";
  });
  for (const name of body.match(/[\w$]+/g) ?? []) {
    const sibling = path.posix.join(path.posix.dirname(file), name + ".java");
    if (sibling !== file && tracked.has(sibling)) found.add(sibling);
  }
  return found;
}

async function csharpDependencies(target: string, file: string, tracked: ReadonlySet<string>) {
  const found = new Set<string>();
  if (!file.startsWith(csharpRoot)) return found;
  const text = (await readFile(path.join(target, file), "utf8"))
    .replace(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\\r\n])*"/g, " ");
  const folders = [path.posix.dirname(file), ...[...text.matchAll(/^[ \t]*(?:global[ \t]+)?using[ \t]+(?!static\b)([\w.]+)[ \t]*;/gm)]
    .map(match => csharpRoot + match[1]!.replaceAll(".", "/"))];
  for (const name of text.match(/[A-Za-z_]\w*/g) ?? []) for (const folder of folders) {
    const candidate = path.posix.join(folder, name + ".cs");
    if (candidate !== file && tracked.has(candidate)) found.add(candidate);
  }
  return found;
}

/** Returns pinned Java Repair Site. */
export async function pinnedJavaRepairSite(target: string, entry: string, frozen: string) {
  const tracked = new Set(git(target, ["ls-files", "-z", "--", javaRoot]).split("\0").filter(Boolean));
  if (!tracked.has(entry)) return;
  const direct = await javaDependencies(target, entry, tracked);
  const matching = [...direct].filter(file => frozen.endsWith("/" + file.slice(javaRoot.length)));
  if (matching.length === 1) return matching[0];
}

/** Publish Slice Workspace. */
export async function sliceWorkspaceFiles(draft: string, relative = ""): Promise<string[]> {
  const children = await readdir(path.join(draft, relative), { withFileTypes: true });
  return (await Promise.all(children.map(child => {
    const file = path.join(relative, child.name);
    return child.isDirectory() ? sliceWorkspaceFiles(draft, file) : [file];
  }))).flat();
}

export async function publishSliceWorkspace(draft: string, target: string,
  scope: Awaited<ReturnType<typeof sparseSliceWorkspace>>, paths?: readonly string[]) {
  const files = await sliceWorkspaceFiles(draft);
  const output = paths ?? files;
  if (paths && output.some(file => !files.includes(file))) throw new Error("Parallel slice output is incomplete.");
  if (scope.writable && output.some(file => !scope.writable!.has(file)))
    throw new Error("File-scoped patch attempted to write outside its allowlist.");
  if (output.some(file => scope.previous.has(file) && !scope.selected.has(file)))
    throw new Error("A slice tried to overwrite an unrelated candidate file.");
  for (const file of output) {
    for (let location = path.join(target, file); location !== target; location = path.dirname(location)) {
      const item = await lstat(location).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (item?.isSymbolicLink()) throw new Error("Unsupported candidate slice output path.");
    }
  }
  for (const file of output) {
    const to = path.join(target, file);
    await mkdir(path.dirname(to), { recursive: true });
    await copyFile(path.join(draft, file), to);
  }
  await settleFiles(draft, target, output);
}

/** Returns whether a diagnostic may name a file that does not exist yet: a safe relative path under backend/ or web/. */
export function creatableFile(target: string, file: string) {
  const parts = file.split("/");
  return !path.isAbsolute(file) && !file.includes("\\") && parts.every(part => part && part !== "." && part !== ".." && part !== ".git" && part !== "node_modules") &&
    roots.includes(parts[0]!) && parts.length > 1 && !existsSync(path.join(target, file));
}

/** Writes the offline dependency catalogs a turn may choose package versions from. */
export async function writeContractCatalogs(input: string, maven: string, npm: string, nuget = "") {
  if (maven) await writeFile(path.join(input, "contract", "maven-catalog.txt"), maven);
  if (npm) await writeFile(path.join(input, "contract", "npm-catalog.txt"), npm);
  if (nuget) await writeFile(path.join(input, "contract", "nuget-catalog.txt"), nuget);
}
