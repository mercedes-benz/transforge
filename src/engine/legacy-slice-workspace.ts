// Implements legacy slice workspace.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { copyFile, lstat, mkdir, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import { git } from "./fsutil.ts";

const roots = ["backend", "web"];
const javaRoot = "backend/src/main/java/";
const ignored = new Set([".git", "node_modules", "target", "dist"]);
/** Defines source File. */
export const sourceFile = /^(?:backend|web)\/src\/.*\.(?:java|sql|[cm]?[jt]sx?|css|html)$/i;
const shared = /^(?:backend\/(?:pom\.xml|src\/main\/(?:resources\/application[^/]*\.(?:ya?ml|properties)|java\/(?:[^/]+\/)*(?:[^/]*Application|[^/]*Config)\.java))|web\/(?:package(?:-lock)?\.json|index\.html|(?:tsconfig|vite\.config)[^/]*|src\/(?:main|App)\.[jt]sx?))$/;

/** Defines slice Commit Paths. */
export const sliceCommitPaths = (target: string, commit: string) =>
  git(target, ["diff-tree", "--no-commit-id", "--diff-filter=AM", "--name-only", "-z", "-r", commit, "--", ...roots])
    .split("\0").filter(Boolean);

/** Inspect Draft. */
export async function inspectDraft(root: string, relative = "", depth = 0, sources: string[] = []): Promise<string[]> {
  if (depth > 24 || await realpath(root) !== root) throw new Error("Unsafe draft directory.");
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const next = path.join(relative, entry.name);
    if (!/^[a-zA-Z0-9_.-]+$/.test(entry.name) || entry.name.startsWith(".") || ignored.has(entry.name) ||
        !/^(?:backend|web)(?:\/|$)/.test(next)) throw new Error("File outside the enterprise draft layout.");
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) await inspectDraft(full, next, depth + 1, sources);
    else if (!entry.isFile() || (await lstat(full)).size > 4_000_000) throw new Error("Unsupported draft file.");
    else if (sourceFile.test(next)) sources.push(next);
  }
  return sources;
}

/** Copy Cited Legacy Files. */
export async function copyCitedLegacyFiles(source: string, input: string, paths: ReadonlySet<string>) {
  if (!paths.size) return;
  const root = await realpath(source);
  for (const file of paths) {
    const from = path.resolve(root, file);
    if (path.relative(root, from) !== file || !from.startsWith(root + path.sep) ||
        await realpath(from) !== from) throw new Error("Citation is outside the source checkout.");
    const info = await lstat(from);
    if (!info.isFile() || info.size > 8 * 1024 * 1024) throw new Error("Unsupported cited source.");
    const to = path.join(input, file);
    await mkdir(path.dirname(to), { recursive: true });
    await copyFile(from, to);
  }
}

/** Returns sparse Slice Workspace. */
export async function sparseSliceWorkspace(target: string, draft: string, related: ReadonlySet<string>, patch: boolean | "compile-only" = false,
  scoped?: { paths: ReadonlySet<string>; context: string }) {
  const paths = git(target, ["ls-files", "-z", "--", ...roots]).split("\0").filter(Boolean);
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
  if (patch) {
    const affectedRoots = new Set([...related].map(file => file.split("/", 1)[0]));
    const build = paths.filter(file => affectedRoots.has(file.split("/", 1)[0]) && shared.test(file));
    const queued = new Set(related);
    async function dependencies(file: string, queue: string[]) {
      const dependencies = patch === "compile-only" && file.startsWith("web/") ?
        await webDependencies(target, file, tracked) : await javaDependencies(target, file, tracked);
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
  }
  if (scoped && [...scoped.paths].some(file => !selected.has(file))) throw new Error("Cannot mount all pinned repair files.");
  return { selected, previous: tracked, writable: scoped?.paths };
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

/** Returns pinned Java Repair Site. */
export async function pinnedJavaRepairSite(target: string, entry: string, frozen: string) {
  const tracked = new Set(git(target, ["ls-files", "-z", "--", javaRoot]).split("\0").filter(Boolean));
  if (!tracked.has(entry)) return;
  const direct = await javaDependencies(target, entry, tracked);
  const matching = [...direct].filter(file => frozen.endsWith("/" + file.slice(javaRoot.length)));
  if (matching.length === 1) return matching[0];
}

/** Publish Slice Workspace. */
export async function publishSliceWorkspace(draft: string, target: string,
  scope: Awaited<ReturnType<typeof sparseSliceWorkspace>>) {
  async function files(relative = ""): Promise<string[]> {
    const children = await readdir(path.join(draft, relative), { withFileTypes: true });
    return (await Promise.all(children.map(child => {
      const file = path.join(relative, child.name);
      return child.isDirectory() ? files(file) : [file];
    }))).flat();
  }
  const output = await files();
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
}
