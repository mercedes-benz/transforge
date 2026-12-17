// Discovers MVC 5, Web API 2 and WCF entry points and their HTTP routes in C# sources.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { csAttr, csAttrNamed, csAttrString, type CsAttr, type CsFile, type CsMethod, type CsType } from "./csharp-source.ts";

type Located = { file: string; type: CsType };
/** Describes one discovered entry point. */
export type ActionInfo = { name: string; kind: "mvc" | "webapi" | "wcf"; file: string; line: number; controller: string;
  type: CsType; method: CsMethod; extra: { path: string; line: number }[]; route?: { method: string; path: string };
  body?: { file: string; method: CsMethod }; contract?: string; unhosted?: boolean; chain: CsType[] };

const verbs: Record<string, string> = { HttpGet: "GET", HttpPost: "POST", HttpPut: "PUT", HttpDelete: "DELETE", HttpPatch: "PATCH" };
const mvcBases = new Set(["Controller", "AsyncController"]);
const joinRoute = (...parts: string[]) => "/" + parts.map(part => part.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");

function controllerKind(type: CsType, byName: ReadonlyMap<string, Located[]>) {
  const chain: CsType[] = [type], seen = new Set<CsType>([type]);
  for (let i = 0; i < chain.length && chain.length < 16; i++) for (const base of chain[i]!.bases) {
    if (mvcBases.has(base)) return { kind: "mvc" as const, chain };
    if (base === "ApiController") return { kind: "webapi" as const, chain };
    const found = byName.get(base);
    if (found?.length === 1 && !seen.has(found[0]!.type)) { seen.add(found[0]!.type); chain.push(found[0]!.type); }
  }
}

function verbOf(attrs: readonly CsAttr[]) {
  for (const attr of attrs) {
    if (verbs[attr.name]) return verbs[attr.name];
    const first = attr.name === "AcceptVerbs" ? csAttrString(attr) : undefined;
    if (first) return first.toUpperCase();
  }
}

function attributeRoute(cls: CsType[], method: CsMethod) {
  const template = csAttrString(csAttr(method.attrs, "Route")) ??
    csAttrString(method.attrs.find(attr => verbs[attr.name] && csAttrString(attr) !== undefined));
  if (template === undefined) return;
  if (template.startsWith("~/")) return joinRoute(template.slice(2));
  const prefix = cls.map(type => csAttrString(csAttr(type.attrs, "RoutePrefix"))).find(value => value !== undefined) ?? "";
  return joinRoute(prefix, template);
}

/** Finds controller actions and WCF operations across parsed C# files. */
export function discoverActions(files: ReadonlyMap<string, CsFile>, hosts: readonly { path: string; text: string }[],
  projectDirs: readonly string[]): ActionInfo[] {
  const all: Located[] = [...files].flatMap(([file, parsed]) => parsed.types.map(type => ({ file, type })));
  const byName = new Map<string, Located[]>();
  for (const item of all) byName.set(item.type.name, [...byName.get(item.type.name) ?? [], item]);
  const found: ActionInfo[] = [];
  for (const { file, type } of all) {
    const detected = type.kind === "class" && !type.mods.includes("abstract") ? controllerKind(type, byName) : undefined;
    if (!detected) continue;
    const controller = type.name.replace(/Controller$/, "");
    for (const method of type.methods) {
      if (!method.mods.includes("public") || method.mods.some(mod => ["static", "override", "abstract"].includes(mod)) ||
          csAttr(method.attrs, "NonAction")) continue;
      const action = csAttrString(csAttr(method.attrs, "ActionName")) ?? method.name;
      const verb = verbOf(method.attrs) ?? (detected.kind === "webapi" ?
        /^(Get|Post|Put|Delete|Patch)/i.exec(method.name)?.[1]?.toUpperCase() ?? "POST" : "GET");
      const route = attributeRoute(detected.chain, method) ??
        (detected.kind === "mvc" ? joinRoute(controller, action) : joinRoute("api", controller));
      found.push({ name: `${file}#${type.name}.${method.name}`, kind: detected.kind, file, line: method.line, controller, type, method,
        extra: [], route: { method: verb, path: route }, body: { file, method }, chain: detected.chain });
    }
  }
  const projectDir = (file: string) => projectDirs.filter(dir => !dir || file.startsWith(dir + "/")).sort((a, b) => b.length - a.length)[0] ?? path.posix.dirname(file);
  for (const { file, type } of all) {
    if (type.kind !== "interface" || !csAttr(type.attrs, "ServiceContract")) continue;
    const implementations = all.filter(item => item.type.kind === "class" && item.type.bases.includes(type.name));
    const hosted = implementations.flatMap(impl => hosts.flatMap(host => {
      const service = /\bService\s*=\s*"([^"]+)"/.exec(host.text);
      return service && (service[1] === impl.type.qualified || service[1]!.split(".").at(-1) === impl.type.name) ?
        [{ impl, host, line: host.text.slice(0, service.index).split("\n").length }] : [];
    }));
    const match = hosted.length === 1 ? hosted[0] : undefined;
    for (const method of type.methods) {
      const operation = csAttr(method.attrs, "OperationContract");
      if (!operation) continue;
      const web = csAttr(method.attrs, "WebGet", "WebInvoke");
      const impl = match?.impl.type.methods.find(candidate => candidate.name === method.name);
      const extra = match ? [...impl ? [{ path: match.impl.file, line: impl.line }] : [],
        { path: match.host.path, line: match.line }] : [];
      const host = match?.host.path;
      found.push({ name: `${file}#${type.name}.${method.name}`, kind: "wcf", file, line: method.line, controller: type.name, type, method, extra,
        contract: type.name, unhosted: !match, chain: [type],
        ...host && { route: { method: web?.name === "WebGet" ? "GET" : csAttrNamed(web, "Method")?.toUpperCase() ?? "POST",
          path: joinRoute(host.slice(projectDir(host).length).replace(/^\//, ""), csAttrString(web) ?? csAttrNamed(web, "UriTemplate") ?? method.name) } },
        ...impl && match && { body: { file: match.impl.file, method: impl } } });
    }
  }
  const counts = new Map<string, number>();
  for (const action of found) counts.set(action.name, (counts.get(action.name) ?? 0) + 1);
  for (const action of found) if (counts.get(action.name)! > 1) action.name += `:${action.line}`;
  return found;
}
