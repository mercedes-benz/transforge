// Resolves Razor views and detects client UI frameworks in .NET Framework web projects.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";

/** Names the client UI frameworks recognized in Razor views. */
export type UiFramework = "kendo" | "semantic" | "bootstrap" | "angularjs";

const markers: Record<UiFramework, RegExp> = {
  kendo: /Html\.Kendo\(\)|\bkendo\.[\w-]+|kendo[.\w-]*\.(?:css|js)\b/i,
  semantic: /class\s*=\s*["'][^"']*\bui\s+(?:[\w-]+\s+)*(?:button|form|grid|menu|segment|table|dropdown|modal|container|message|input)\b|semantic(?:\.min)?\.(?:css|js)\b/i,
  bootstrap: /bootstrap(?:\.min)?\.(?:css|js)\b|\bbtn\s+btn-|\bcol-(?:xs|sm|md|lg)-\d|\bnavbar\b|\bform-group\b/i,
  angularjs: /\b(?:data-)?ng-(?:app|controller|model|repeat|click|bind)\b|angular(?:\.min)?\.js\b/i,
};
const frameworkOrder = Object.keys(markers) as UiFramework[];
/** Returns the UI frameworks that a Razor view uses. */
export const uiFrameworks = (text: string) => frameworkOrder.filter(name => markers[name].test(text));
/** Maps a detected framework to its synthetic library name. */
export const uiLibraryName: Record<UiFramework, string> = { kendo: "ui.KendoUI", semantic: "ui.SemanticUI",
  bootstrap: "ui.Bootstrap", angularjs: "ui.AngularJS" };

/** Returns the view path assigned through `Layout = "~/..."`. */
export const razorLayout = (text: string) => /\bLayout\s*=\s*"([^"]+\.cshtml)"/.exec(text)?.[1];

/** Returns the project directory prefix of a controller file, including a trailing slash. */
export const projectPrefix = (controllerFile: string) => {
  const index = controllerFile.search(/(?:^|\/)Controllers\//);
  return index < 0 ? path.posix.dirname(controllerFile).replace(/^\.$/, "") + "/" : controllerFile.slice(0, index + (controllerFile[index] === "/" ? 1 : 0));
};

/** Indexes view files case-insensitively so that resolution is unambiguous on any platform. */
export function viewIndex(files: readonly string[]) {
  const index = new Map<string, string[]>();
  for (const file of files) index.set(file.toLowerCase(), [...index.get(file.toLowerCase()) ?? [], file]);
  return (candidate: string) => {
    const found = index.get(candidate.toLowerCase());
    return found?.length === 1 ? found[0] : undefined;
  };
}

/** Resolves a `View(...)`/`PartialView(...)` target to candidate view paths in lookup order. */
export function viewCandidates(prefix: string, controller: string, method: string, name?: string) {
  if (name === undefined) return [`${prefix}Views/${controller}/${method}.cshtml`];
  if (name.startsWith("~/")) return [prefix + name.slice(2)];
  return [`${prefix}Views/${controller}/${name}.cshtml`, `${prefix}Views/Shared/${name}.cshtml`];
}
