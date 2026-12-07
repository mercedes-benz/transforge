// Tests enterprise wiring.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { checkJavaCallGraph } from "../src/checks/java-call-graph.ts";
import { tempDir } from "./helpers.ts";

test("Java AST wiring checks a controller-to-service-to-repository return and rejects a constant response", async () => {
  const root = tempDir("java-wiring");
  const source = `
package sample;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Service;
@RestController class Controller {
  private final CatalogService service;
  Controller(CatalogService service) { this.service = service; }
  @GetMapping("/catalog") Object catalog() { return service.list(); }
}
@Service class CatalogService {
  private final CatalogRepository repo;
  CatalogService(CatalogRepository repo) { this.repo = repo; }
  Object list() { return repo.findAll(); }
}
interface CatalogRepository extends JpaRepository<Object, Long> {}
`;
  const put = (text: string) => writeFile(path.join(root, "Catalog.java"), text);
  const check = (expected = ["sample.Controller#catalog/0"], banned?: string[]) => checkJavaCallGraph(root, ["Catalog.java"], expected, banned);
  await put(source);
  assert.deepEqual(await check(), { checked: ["sample.Controller#catalog/0"], unwired: [], forbidden: [], missing: [], invalid: false, passed: true });
  const wave = () => checkJavaCallGraph(root, ["Catalog.java"], [], ["banned"], {}, true);
  assert.equal((await wave()).passed, true);
  assert.deepEqual((await check(["sample.Controller#unknown/0"])).missing, ["sample.Controller#unknown/0"]);
  await put(source.replace("return service.list();", 'service.list(); return "success";'));
  assert.deepEqual((await check()).unwired, ["sample.Controller#catalog/0"]);
  await put(source.replace("import org.springframework.stereotype.Service;", "import org.springframework.stereotype.Service; import sample.banned.Legacy;"));
  assert.deepEqual((await check(undefined, ["banned"])).forbidden, ["banned"]);
  assert.equal((await wave()).passed, false);
  await put("class Catalog { void broken( { }");
  const invalid = await check();
  assert.equal(invalid.passed, false);
  assert.ok(invalid.diagnostics?.some(item => /^Catalog\.java:1:\d+: compiler\.err\./.test(item.message)));
});

test("Java form wiring rejects unresolved, unused, overwritten, and dead data flow", async () => {
  const root = tempDir("java-form-wiring");
  const check = async (body: string, returned = "service.populate(form)") => {
    await writeFile(path.join(root, "Catalog.java"), `
package sample;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
@RestController class Controller {
  private final CatalogService service;
  Controller(CatalogService service) { this.service = service; }
  @PostMapping(path = "/catalog", consumes = "application/json")
  Object catalog(Form form) { return ${returned}; }
}
@Service class CatalogService {
  private final JdbcTemplate jdbc;
  CatalogService(JdbcTemplate jdbc) { this.jdbc = jdbc; }
  Form populate(Form form) { ${body} }
}
class Form { String name; }
`);
    return checkJavaCallGraph(root, ["Catalog.java"], ["sample.Controller#catalog/1"], [],
      { "sample.Controller#catalog/1": "/catalog" });
  };
  const query = 'var rows = jdbc.queryForList("SELECT name FROM catalog", String.class);';
  for (const body of [
    'form.name = unresolved(); return form;',
    `${query} form.name = "success"; return form;`,
    `${query} form.name = rows.getFirst(); form.name = "success"; return form;`,
    `if (false) { ${query} form.name = rows.getFirst(); } return form;`,
    `if (true) throw new IllegalStateException(); ${query} form.name = rows.getFirst(); return form;`,
    `${query} form.name = rows.getFirst(); return new Form();`,
  ]) assert.equal((await check(body)).passed, false, body);
  assert.equal((await check(`${query} if (rows.isEmpty()) { throw new IllegalStateException(); }
    var name = rows.getFirst(); form.name = name; return form;`)).passed, true);
  assert.equal((await check(`${query} form.name = rows.isEmpty() ? null : rows.getFirst(); return form;`)).passed, true);
});

test("Java wiring distinguishes literal route mismatches from unproven return flow", async () => {
  const root = tempDir("java-wiring-reason");
  const check = async (route: string, result: string) => {
    await writeFile(path.join(root, "Catalog.java"), `
package sample;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.stereotype.Service;
import org.springframework.jdbc.core.JdbcTemplate;
@RestController class Controller {
  private final CatalogService service;
  Controller(CatalogService service) { this.service = service; }
  @RequestMapping(path = "${route}", method = RequestMethod.POST, consumes = "application/json")
  Object catalog() { return ${result}; }
}
@Service class CatalogService {
  private final JdbcTemplate jdbc;
  CatalogService(JdbcTemplate jdbc) { this.jdbc = jdbc; }
  Object list() { return jdbc.queryForList("SELECT name FROM catalog"); }
}
`);
    const key = "sample.Controller#catalog/0";
    return checkJavaCallGraph(root, ["Catalog.java"], [key], [], { [key]: "/catalog" });
  };
  assert.equal((await check("/catalog", "service.list()")).passed, true);
  assert.deepEqual((await check("/other", "service.list()")).unwiredReasons, { "sample.Controller#catalog/0": "route" });
  assert.deepEqual((await check("/catalog", '"success"')).unwiredReasons, { "sample.Controller#catalog/0": "flow" });
});

test("specialized enterprise endpoints reject empty PDF, untouched form, and constant lock shortcuts", async () => {
  const root = tempDir("java-specialized-wiring");
  const endpoint = "sample.Controller#handle/1";
  const check = async (handler: string, service: string) => {
    await writeFile(path.join(root, "Actions.java"), `
package sample;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.jdbc.core.JdbcTemplate;
@RestController class Controller {
    private final DataService service;
    Controller(DataService service) { this.service = service; }
    @PostMapping("/action")
    Object handle(Form form) { ${handler} }
}
class Form { String name; }
@Service class DataService {
    private final JdbcTemplate jdbc;
    DataService(JdbcTemplate jdbc) { this.jdbc = jdbc; }
    ${service}
}
`);
    const result = await checkJavaCallGraph(root, ["Actions.java"], [endpoint], [], { [endpoint]: "/action" });
    assert.equal(result.invalid, false);
    return result;
  };
  const query = 'jdbc.queryForList("SELECT name FROM catalog", String.class)';
  assert.deepEqual((await check("service.report(); return ResponseEntity.ok().body(new byte[0]);",
    `Object report() { return ${query}; }`)).unwired, [endpoint]);
  assert.deepEqual((await check("service.populate(form); return form;",
    `void populate(Form form) { ${query}; }`)).unwired, [endpoint]);
  assert.deepEqual((await check("return service.lock(form) ? ResponseEntity.ok(form) : ResponseEntity.status(409).body(form);",
    "boolean lock(Form form) { return true; }")).unwired, [endpoint]);
  assert.deepEqual((await check("return service.lock(form) ? ResponseEntity.ok(form) : ResponseEntity.status(409).body(form);",
    `boolean lock(Form form) { if (form.name == null || ${query}.isEmpty()) return false; return true; }`)).unwired, [endpoint]);
});

test("an explicit void-form obligation rejects the ordinary query-return proof", async () => {
  const root = tempDir("java-void-form"), endpoint = "sample.Controller#handle/1";
  const check = async (handler: string, service: string, form = "String name;") => {
    await writeFile(path.join(root, "Actions.java"), `package sample;
      import org.springframework.web.bind.annotation.RestController;
      import org.springframework.web.bind.annotation.PostMapping;
      import org.springframework.stereotype.Service;
      import org.springframework.jdbc.core.JdbcTemplate;
      @RestController class Controller {
        private final DataService service;
        Controller(DataService service) { this.service = service; }
        @PostMapping("/action") Object handle(Form form) { ${handler} }
      }
      class Form { ${form} }
      @Service class DataService {
        private final JdbcTemplate jdbc;
        DataService(JdbcTemplate jdbc) { this.jdbc = jdbc; }
        ${service}
      }`);
    return checkJavaCallGraph(root, ["Actions.java"], [endpoint], [], { [endpoint]: "/action" }, false, {}, { [endpoint]: "void-form" });
  };
  const query = 'jdbc.queryForObject("SELECT name FROM catalog", String.class)';
  const populated = `void populate(Form form) { form.name = ${query}; }`;
  for (const [handler, service] of [
    ["return service.list();", `Object list() { return ${query}; }`],
    ["service.populate(form); return form;", `void populate(Form form) { ${query}; form.name = "constant"; }`],
    ["service.populate(form); return form;", `void populate(Form form) { if (false) { form.name = ${query}; } }`],
    ["service.populate(new Form()); return form;", populated],
    ["service.populate(form); return new Form();", populated],
  ]) {
    const result = await check(handler!, service!);
    assert.equal(result.invalid, false);
    assert.deepEqual(result.unwiredReasons, { [endpoint]: "void-form" });
  }
  assert.equal((await check("service.populate(form); return form;", populated)).passed, true);
  const setter = `void populate(Form form) { String row = ${query}; form.setName(row); }`;
  assert.deepEqual((await check("service.populate(form); return form;", setter,
    'String name; void setName(String value) { this.name = "constant"; }')).unwiredReasons, { [endpoint]: "void-form" });
  assert.equal((await check("service.populate(form); return form;", setter,
    "String name; void setName(String value) { this.name = value; }")).passed, true);
});
