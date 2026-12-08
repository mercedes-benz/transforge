// Tests enterprise wiring obligations and verdicts.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { extractLegacyInventory } from "../modules/legacy-inventory/index.ts";
import { checkJavaCallGraph } from "../src/checks/java-call-graph.ts";
import { checkTypescriptApiWiring } from "../src/checks/typescript-api-wiring.ts";
import { legacyEntryPoints } from "../src/engine/legacy-entry-points.ts";
import { recordLegacyGateVerdict } from "../src/engine/legacy-wiring-stage.ts";
import { tempDir } from "./helpers.ts";

test("specialized proofs reject ordinary wiring, missing lock flow, and a different PDF interface", async () => {
  const root = tempDir("specialized-java");
  const endpoint = "sample.Controller#handle/0";
  async function verify(proof: import("../src/checks/java-call-graph.ts").JavaEndpointProof, body: string, service = "") {
    await writeFile(path.join(root, "App.java"), `package sample;
      import org.springframework.web.bind.annotation.RestController;
      import org.springframework.web.bind.annotation.PostMapping;
      import org.springframework.jdbc.core.JdbcTemplate;
      import org.springframework.http.ResponseEntity;
      import org.springframework.http.MediaType;
      import org.springframework.web.client.RestClient;
      import org.springframework.stereotype.Service;
      @RestController class Controller {
        final JdbcTemplate jdbc;
        final RestClient client;
        final Worker worker;
        Controller(JdbcTemplate jdbc, RestClient client, Worker worker) { this.jdbc = jdbc; this.client = client; this.worker = worker; }
        @PostMapping("/catalog") Object handle() { ${body} }
      }
      ${service}`);
    return checkJavaCallGraph(root, ["App.java"], [endpoint], [], { [endpoint]: "/catalog" }, false, {},
      { [endpoint]: proof });
  }
  const lock = { kind: "conditional-lock", table: "locks" } as const;
  const pdf = { kind: "svf-pdf", endpoint: "/v1/render" } as const;
  for (const [kind, body, reason] of [
    ["session-only", "return true;", "session-only"],
    [lock, "return true ? ResponseEntity.ok(1) : ResponseEntity.status(409).body(2);", "conditional-lock"],
    [lock, 'return jdbc.queryForObject("SELECT enabled FROM other", Boolean.class) ? ResponseEntity.ok(1) : ResponseEntity.status(409).body(2);', "conditional-lock"],
    [pdf, 'return client.post().uri("/v2/render").retrieve().body(byte[].class);', "svf-pdf"],
  ] as const) {
    const result = await verify(kind, body);
    assert.equal(result.invalid, false);
    assert.deepEqual(result.unwiredReasons, { [endpoint]: reason });
  }
  const lockService = `@Service class Worker {
    final JdbcTemplate jdbc;
    Worker(JdbcTemplate jdbc) { this.jdbc = jdbc; }
    boolean lock() { return jdbc.queryForObject("SELECT acquired FROM locks WHERE id = ?", Boolean.class, 1); }
  }`;
  const decision = "return worker.lock() ? ResponseEntity.ok(1) : ResponseEntity.status(409).body(2);";
  assert.equal((await verify(lock, decision, lockService)).passed, false);
  assert.equal((await verify(lock, decision, lockService.replace("return jdbc", "return true || jdbc"))).passed, false);
  const adapter = `@Service class Worker {
    final JdbcTemplate jdbc;
    final RestClient client;
    Worker(JdbcTemplate jdbc, RestClient client) { this.jdbc = jdbc; this.client = client; }
    public byte[] render() {
      var rows = jdbc.queryForList("SELECT name FROM catalog");
      return client.post().uri("/v1/render").contentType(MediaType.APPLICATION_JSON).accept(MediaType.APPLICATION_PDF)
        .body(new Request("Report.xml", "REPORT", "PDF", "fixture", rows)).retrieve().body(byte[].class);
    }
    record Request(String form, String mode, String output, String userId, Object records) {}
  }`;
  const pdfResponse = "return ResponseEntity.ok().contentType(MediaType.APPLICATION_PDF).body(worker.render());";
  assert.equal((await verify(pdf, pdfResponse, adapter)).passed, true);
  assert.equal((await verify(pdf, pdfResponse, adapter.replace("/v1/render", "/other/path"))).passed, false);
  assert.equal((await verify(pdf, pdfResponse, adapter.replace(", rows)", ", java.util.List.of())"))).passed, false);
});

test("TypeScript HTTP guard wiring requires the returned data to derive from a reachable exact-route fetch", () => {
  const spec = { file: "web/src/api/catalog.ts", exportName: "catalog", route: "/api/catalog" };
  const check = (body: string) => checkTypescriptApiWiring([{ path: spec.file,
    source: `export async function catalog() { ${body} }` }], [], [spec], [], true);
  const fetch = 'const response = await fetch("/api/catalog");';
  const guard = 'if (!response.ok) { const error = await response.json(); throw new Error(error.message); }';
  for (const body of [
    `${fetch} ${guard} return somethingElse.json();`,
    `${fetch} ${guard} await response.json(); return { success: true };`,
    `${fetch} ${guard} return { success: true };`,
    `if (false) { ${fetch} ${guard} return response.json(); } return { success: true };`,
    `${fetch} if (!response.ok) return { success: true }; return response.json();`,
    `${fetch.replace("/api/catalog", "/api/other")} ${guard} return response.json();`,
  ]) assert.equal(check(body).passed, false, body);
  assert.equal(check(`${fetch} ${guard} return response.json() as Promise<unknown>;`).passed, true);
  assert.equal(check(`${fetch} if (!response.ok && response.status !== 409) throw new Error();
    return { pdf: await response.blob(), contentDisposition: response.headers.get("Content-Disposition") };`).passed, true);
});

test("an early wave can check TypeScript before any screens are planned without accepting forbidden imports", () => {
  const source = { path: "web/src/index.ts", source: 'export const startup = true;' };
  assert.equal(checkTypescriptApiWiring([source], [], []).passed, false);
  assert.equal(checkTypescriptApiWiring([source], [], [], [], true).passed, true);
  assert.equal(checkTypescriptApiWiring([{ ...source, source: 'import "legacy";' }], [], [], ["legacy"], true).passed, false);
});

test("the enterprise verdict consumes frozen inventory entry points instead of candidate declarations", async () => {
  const sources = [
    { path: "WEB-INF/struts-config.xml", text: '<struts-config><action-mappings><action path="/catalog" type="CatalogAction"><forward name="ok" path="/catalog.jsp"/></action></action-mappings></struts-config>' },
    { path: "catalog.jsp", text: "<main>Catalog</main>" },
  ].map(source => ({ ...source, encoding: "utf-8" as const }));
  const commit = "a".repeat(40);
  const inventory = extractLegacyInventory(sources, { errorCode: /^ERR\d{4}$/ });
  const contract = legacyEntryPoints(inventory, commit);
  assert.equal(contract.actions.length, 1);
  assert.equal(contract.screens.length, 1);
  assert.deepEqual(legacyEntryPoints({ ...inventory, nodes: inventory.nodes.toReversed() }, commit), contract);
  assert.notEqual(legacyEntryPoints(inventory, "b".repeat(40)).sha256, contract.sha256);
  const action = contract.actions[0]!;
  const screen = contract.screens[0]!;
  assert.deepEqual(screen.requiredApi, [action.api]);
  const root = tempDir("legacy-verdict");
  const record = () => recordLegacyGateVerdict(root, contract, 2, 2, {}, [], []);
  const verdict = async () => JSON.parse(await readFile(path.join(root, "inventory/gate-verdict.json"), "utf8"));
  await record();
  assert.deepEqual((await verdict()).gates, { "java-call-graph": "failed", "typescript-api-wiring": "failed" });
  const put = async (file: string, text: string) => {
    const target = path.join(root, "target", file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text);
  };
  const controller = path.basename(action.java.file, ".java");
  await put(action.java.file, `
package conversion.entry;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Service;
@RestController class ${controller} {
  private final CatalogService service;
  ${controller}(CatalogService service) { this.service = service; }
  @GetMapping("${action.api.route}") Object handle(Object input) { return service.list(); }
}
@Service class CatalogService {
  private final CatalogRepository repo;
  CatalogService(CatalogRepository repo) { this.repo = repo; }
  Object list() { return repo.findAll(); }
}
interface CatalogRepository extends JpaRepository<Object, Long> {}
`);
  const api = (route: string) => put(action.api.file, `export const ${action.api.exportName} = () => fetch("${route}");`);
  await api("/unplanned");
  const apiModule = path.basename(action.api.file, ".ts");
  await put(screen.file, `import { ${action.api.exportName} as load } from "../api/${apiModule}";
    export async function ${screen.exportName}() { const rows = await load(); return <View data={rows} />; }`);
  await record();
  assert.deepEqual((await verdict()).gates, { "java-call-graph": "passed", "typescript-api-wiring": "failed" });
  await api(action.api.route);
  await record();
  const completed = await verdict();
  assert.deepEqual(completed.gates, { "java-call-graph": "passed", "typescript-api-wiring": "passed" });
  assert.equal(completed.entryPointContractSha256, contract.sha256);
  assert.equal(completed.allow, false);
  const rules = [{ id: "report-engine", mode: "provide" as const, spec: "Use the approved report engine", banLegacyLibs: ["jasperreports"] }];
  const forbidden = await recordLegacyGateVerdict(root, contract, 2, 2, {}, [], rules, [],
    { passed: true, dependencies: ["jasperreports-fonts"], failures: [] });
  assert.equal(forbidden.patchable, true);
  assert.ok(forbidden.failures.includes("NFR report-engine / library ban: detected jasperreports."));
  const missing = await recordLegacyGateVerdict(root, contract, 2, 2, {}, [], rules, [],
    { passed: false, failures: ["Maven dependency tree failed."] });
  assert.ok(missing.failures.includes("NFR report-engine / library ban: source or resolved dependency scan was incomplete."));
  assert.equal((await verdict()).allow, false);
  const liveRules = [{ id: "encoding", mode: "provide" as const, spec: "Encoding adapter",
    banLegacyLibs: [], verifier: "shift-jis-adapter" as const }];
  const withObservation = (passed: boolean) => recordLegacyGateVerdict(root, contract, 2, 2, {}, [], liveRules, [],
    undefined, undefined, undefined, undefined,
    { passed: true, patchable: false, failures: [], nfrFunctional: { "shift-jis-adapter": passed } });
  const evidenceFailure = "NFR encoding / functional evidence: no passing independent shift-jis-adapter observation.";
  assert.ok((await withObservation(false)).failures.includes(evidenceFailure));
  assert.ok(!(await withObservation(true)).failures.includes(evidenceFailure));
  assert.equal((await verdict()).allow, false);
});

test("TypeScript AST wiring resolves real API bindings instead of matching imports or unused calls", () => {
  const client = { path: "api.ts", source: 'export const list = () => fetch("/api/catalog");' };
  const spec = { file: "screen.tsx", exportName: "Catalog" };
  const imports = 'import { list as fetchAll } from "./api";';
  const check = (source: string, banned?: string[]) => checkTypescriptApiWiring(
    [client, { path: spec.file, source: imports + source }], [spec], [{ file: client.path, exportName: "list" }], banned,
  );
  assert.equal(check("export async function Catalog(){ const rows = await fetchAll(); return <View data={rows} />; }").passed, true);
  assert.deepEqual(check("export function Catalog(){ fetchAll(); return []; }").unwired, [spec]);
  assert.deepEqual(check("export function Catalog(){ function unused(){ return fetchAll(); } return []; }").unwired, [spec]);
  assert.deepEqual(check("export function Catalog(){ return []; fetchAll(); }").unwired, [spec]);
  assert.deepEqual(check('import "./mocks/catalog"; export const Catalog = () => fetchAll();').forbidden, ["screen.tsx:1"]);
  assert.deepEqual(check('import "legacy-library/api"; export const Catalog = () => fetchAll();', ["legacy-library"]).forbidden, ["screen.tsx:1"]);
  const fake = checkTypescriptApiWiring([{ ...client, source: "export const list = () => [];" },
    { path: spec.file, source: imports + "export const Catalog = () => fetchAll();" }],
  [spec], [{ file: client.path, exportName: "list" }]);
  assert.equal(fake.passed, false);
  assert.deepEqual(fake.fakeClient, [{ file: "api.ts", exportName: "list" }]);
});
