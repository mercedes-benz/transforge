// Derives a static architecture inventory from tracked paths and structured evidence.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import type { DomainGraph } from "../graph-domain-builder/index.ts";

export const layers = ["Presentation", "Application", "Data", "Integrations", "Domains"] as const;
type Layer = typeof layers[number];
type Component = { id: string; name: string; layer: Layer;
  kind: "component" | "data-store" | "integration" | "domain" | "data-entity"; evidence: string[] };
type Relation = { from: string; to: string; label: string };
type Asset = { path: string; sha256: string };
type Contract = { configFile: string; migrationDirectory: string; browserDirectory: string;
  environment: Record<string, string>; tables: Record<string, string> };
type Input = {
  side: "baseline" | "candidate"; revision: string; files: string[];
  graph?: DomainGraph; assets?: Asset[]; contract?: Contract;
};

const manifests = new Set(["pom.xml", "package.json", "build.gradle", "build.gradle.kts", "pyproject.toml", "go.mod", "Cargo.toml", "Gemfile"]);
const ordered = (items: Iterable<string>) => [...new Set(items)].sort();
const manifestDirectory = (file: string) => manifests.has(path.posix.basename(file)) || /\.(?:csproj|fsproj)$/.test(file) ?
  path.posix.dirname(file) : undefined;
const web = /(?:^|\/)(?:web|webapp|frontend|ui|client|presentation)(?:\/|$)|\.(?:jsx|tsx|jsp|vue|svelte|html)$/i;
const migration = /(?:^|\/)(?:migrations?|liquibase|flyway)(?:\/|[.-])|(?:^|\/)liquibase[^/]*\.xml$/i;
const connectors = [
  ["HTTP API", /(?:controller|restresource|webservice|routes)\.[a-z]+$|(?:^|\/)(?:rest|controllers|webservices)(?:\/|$)/i],
  ["Messaging", /(?:^|\/)(?:messaging|kafka|amqp|rabbitmq)(?:\/|[.-])/i],
  ["Identity", /(?:^|\/)(?:oidc|oauth2?|saml|ldap)(?:\/|[.-])/i],
] as const;
const below = (file: string, dir: string) => file === dir || file.startsWith(dir + "/");

/** Produces stable IDs, evidence references and relationships without reading source contents. */
export function architectureModel({ side, revision, files, graph, assets, contract }: Input) {
  const paths = ordered(files);
  const components: Component[] = [];
  const relations: Relation[] = [];
  const add = (id: string, name: string, layer: Layer, kind: Component["kind"], evidence: string[]) => {
    components.push({ id, name, layer, kind, evidence: ordered(evidence) });
    return id;
  };
  const defined = new Set(paths.flatMap(file => manifestDirectory(file) ?? []));
  const closestModule = (file: string) => {
    for (let dir = path.posix.dirname(file); dir !== "."; dir = path.posix.dirname(dir))
      if (defined.has(dir)) return dir;
    return defined.has(".") ? "." : file.split("/").length > 1 ? file.split("/")[0]! : ".";
  };
  const modules = new Map<string, Map<Layer, string[]>>();
  const migrationFiles: string[] = [];
  const integrationFiles = new Map(connectors.map(([name]) => [name as string, [] as string[]]));
  for (const file of paths) {
    if (migration.test(file)) migrationFiles.push(file);
    for (const [name, pattern] of connectors) if (pattern.test(file)) integrationFiles.get(name)!.push(file);
    if (!manifestDirectory(file) && !/\.(?:java|kt|scala|cs|fs|go|rs|py|rb|js|ts|jsx|tsx|jsp|vue|svelte|html|asm|c|h|cpp)$/i.test(file)) continue;
    const module = closestModule(file);
    const group = modules.get(module) ?? new Map<Layer, string[]>();
    const layer = web.test(file) || (contract && below(file, contract.browserDirectory)) ? "Presentation" : "Application";
    const layerFiles = group.get(layer) ?? [];
    layerFiles.push(file);
    group.set(layer, layerFiles);
    modules.set(module, group);
  }
  for (const module of ordered(modules.keys())) for (const [layer, evidence] of modules.get(module)!)
    add(`module:${module}:${layer}`, (module === "." ? "Root" : module) + (layer === "Presentation" ? " UI" : ""), layer, "component",
      [...evidence.filter(file => manifestDirectory(file)), ...evidence.slice(0, 4)]);
  for (const [name, evidence] of integrationFiles)
    if (evidence.length) add(`integration:${name}`, name, "Integrations", "integration", evidence.slice(0, 6));
  if (contract) {
    const bindings = Object.keys(contract.environment).filter(key => /issuer|clientId|audience|oauth|oidc|external/i.test(key)).sort();
    if (bindings.length) {
      add("integration:contract", "Runtime integrations", "Integrations", "integration",
        bindings.map(key => `${contract.configFile}:${key}`));
    }
  }

  const tables = contract ? Object.entries(contract.tables).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0) : [];
  if (graph?.nodes.some(node => /table/i.test(node.kind)) || migrationFiles.length || tables.length) {
    const store = add("store:schema", "Relational schema", "Data", "data-store",
      [...migrationFiles.slice(0, 8), ...(contract ? [contract.migrationDirectory] : [])]);
    for (const [domain, table] of tables) {
      const entity = add(`contract-table:${domain}`, table, "Domains", "data-entity", contract ? [contract.migrationDirectory] : []);
      relations.push({ from: store, to: entity, label: domain });
    }
  }
  const graphNodes = new Map(graph?.nodes.map(node => [node.id, node]));
  for (const id of ordered(graphNodes.keys())) {
    const node = graphNodes.get(id)!;
    const table = /table/i.test(node.kind);
    const entity = add(`graph:${id}`, node.name, "Domains", table ? "data-entity" : "domain",
      node.source ? [node.source] : []);
    if (table) relations.push({ from: "store:schema", to: entity, label: "contains" });
  }
  for (const edge of graph?.links ?? []) relations.push({ from: `graph:${edge.from}`, to: `graph:${edge.to}`, label: edge.label });
  const sortObjects = <T>(items: T[]) => [...new Map(items.map(item => [JSON.stringify(item), item])).entries()]
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, item]) => item);
  return { side, revision, layers, components, relations: sortObjects(relations),
    provenance: { trackedFiles: paths.length, graph: graph ? { nodes: graph.nodes.length, links: graph.links.length } : null,
      assets: assets ? sortObjects(assets.map(({ path, sha256 }) => ({ path, sha256 }))) : null,
      runtimeContract: contract?.configFile ?? null } };
}

export type ArchitectureModel = ReturnType<typeof architectureModel>;
