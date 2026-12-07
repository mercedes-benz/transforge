// Tests java specialized proofs.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { checkJavaCallGraph, type JavaEndpointProof } from "../src/checks/java-call-graph.ts";
import { tempDir } from "./helpers.ts";

const endpoint = "sample.Controller#handle/0";
async function verify(proof: JavaEndpointProof, body: string, service: string) {
  const root = tempDir("specialized-proofs");
  await writeFile(path.join(root, "App.java"), `package sample;
    import org.springframework.web.bind.annotation.RestController;
    import org.springframework.web.bind.annotation.PostMapping;
    import org.springframework.jdbc.core.JdbcTemplate;
    import org.springframework.http.ResponseEntity;
    import org.springframework.http.MediaType;
    import org.springframework.web.client.RestClient;
    import org.springframework.stereotype.Service;
    @RestController class Controller {
      final Worker worker;
      Controller(Worker worker) { this.worker = worker; }
      @PostMapping("/catalog") Object handle() { ${body} }
    }
    ${service}`);
  const result = await checkJavaCallGraph(root, ["App.java"], [endpoint], [], { [endpoint]: "/catalog" }, false, {},
    { [endpoint]: proof });
  assert.equal(result.invalid, false);
  return result.passed;
}

test("conditional lock needs a keyed claim, conditional creation, and another-owner rejection", async () => {
  const proof = { kind: "conditional-lock", table: "lock_claims" } as const;
  const response = 'return worker.claim("master", "key", "user") ? ResponseEntity.ok(1) : ResponseEntity.status(409).body(2);';
  const claim = `@Service class Worker {
    final JdbcTemplate jdbc;
    Worker(JdbcTemplate jdbc) { this.jdbc = jdbc; }
    boolean claim(String table, String key, String user) {
      var owners = jdbc.queryForList("SELECT dealer_code FROM lock_claims WHERE table_id = ? AND key = ?", String.class, table, key);
      if (owners.isEmpty()) {
        return jdbc.update("INSERT INTO lock_claims (table_id, key, dealer_code) VALUES (?, ?, ?)", table, key, user) == 1;
      }
      return user.equalsIgnoreCase(owners.get(0));
    }
  }`;
  for (const invalid of [
    claim.replace(/var owners =[\s\S]*?return user\.equalsIgnoreCase\(owners\.get\(0\)\);/,
      'return jdbc.queryForObject("SELECT 1 FROM lock_claims WHERE table_id = ? AND key = ? FOR UPDATE", Integer.class, table, key) == 1;'),
    claim.replace("return user.equalsIgnoreCase(owners.get(0));", "return true;"),
    claim.replaceAll("lock_claims", "another_table"),
    claim.replace("table, key, user) == 1", "table, user, key) == 1"),
  ]) assert.equal(await verify(proof, response, invalid), false);
  const guarded = `synchronized (this) {
    boolean allowed;
    try { allowed = worker.claim("master", "key", "user"); }
    catch (IllegalStateException error) { allowed = false; }
    if (allowed) return ResponseEntity.ok(1);
    return ResponseEntity.status(409).body(2);
  }`;
  for (const invalid of [
    "if (System.nanoTime() > 0) return ResponseEntity.ok(1); " + guarded,
    guarded.replace('allowed = worker.claim("master", "key", "user")', "allowed = true"),
    guarded.replace("allowed = false", "allowed = true"),
  ]) assert.equal(await verify(proof, invalid, claim), false);
  assert.equal(await verify(proof, guarded, claim), true);
  assert.equal(await verify(proof, response, claim), true);
  const frozen = { ...proof, keys: {
    tableId: "MASTER", dateGetter: "getHiddenDate", companyGetter: "getCompany",
    company: "ACME", categories: ["1", "2", "3", "4"], separator: "~",
  } };
  const three = claim.replace("    boolean claim", `    boolean edit(Form form, String owner) {
      var date = form.getHiddenDate();
      var sales = "ACME".equalsIgnoreCase(form.getCompany()) ? "3" : "4";
      if (!claim("MASTER", "1" + "~" + date + "~", owner)
          || !claim("MASTER", "2" + "~" + date + "~", owner)
          || !claim("MASTER", sales + "~" + date + "~", owner)) return false;
      return true;
    }
    boolean claim`) + ` class Form {
      String date, company;
      Form(String date, String company) { this.date = date; this.company = company; }
      String getHiddenDate() { return date; }
      String getCompany() { return company; }
    }`;
  const edit = response.replace('worker.claim("master", "key", "user")', 'worker.edit(new Form("2026/01/08", "ACME"), "user")');
  for (const invalid of [
    three.replace('"1" + "~" + date + "~"', '"fixed"'),
    three.replace('|| !claim("MASTER", "2" + "~" + date + "~", owner)', ""),
    three.replace(' ? "3" : "4"', ' ? "4" : "3"'),
    three.replace("form.getHiddenDate()", "form.getOtherDate()"),
    three.replace("return date;", 'return "fixed";'),
    three.replaceAll('"MASTER"', '"WRONG"'),
    three.replace("user.equalsIgnoreCase", "user.equals"),
  ]) assert.equal(await verify(frozen, edit, invalid), false);
  assert.equal(await verify(frozen, edit, three), true);
});

test("SVF proof follows only the byte component of the actual twin response wrapper", async () => {
  const proof = { kind: "svf-pdf", endpoint: "/v1/render" } as const;
  const response = "return ResponseEntity.ok().contentType(MediaType.APPLICATION_PDF).body(worker.render().bytes());";
  const service = `@Service class Worker {
    final JdbcTemplate jdbc;
    final RestClient client;
    Worker(JdbcTemplate jdbc, RestClient client) { this.jdbc = jdbc; this.client = client; }
    Pdf render() {
      var rows = jdbc.queryForList("SELECT name FROM catalog");
      ResponseEntity<byte[]> reply = client.post().uri("/v1/render")
        .contentType(MediaType.APPLICATION_JSON).accept(MediaType.APPLICATION_PDF)
        .body(new Request("Report.xml", "REPORT", "PDF", "fixture", rows)).retrieve().toEntity(byte[].class);
      var bytes = reply.getBody();
      return new Pdf("fixture.pdf", bytes);
    }
    record Request(String form, String mode, String output, String userId, Object records) {}
    record Pdf(String name, byte[] bytes) {}
  }`;
  for (const invalid of [
    service.replace('new Pdf("fixture.pdf", bytes)', 'new Pdf("fixture.pdf", new byte[0])'),
    service.replace('new Request("Report.xml", "REPORT", "PDF", "fixture", rows)', "new Request()"),
    service.replace(", rows)).retrieve()", ', java.util.List.of("constant"))).retrieve()'),
    service.replace("record Pdf(String name, byte[] bytes) {}", "record Pdf(String name, byte[] bytes) { public byte[] bytes() { return new byte[0]; } }"),
  ]) assert.equal(await verify(proof, response, invalid), false);
  const guarded = `if (System.nanoTime() == 0) return ResponseEntity.status(401).body(null);
    try { ${response} } catch (IllegalStateException error) { return ResponseEntity.status(502).body(null); }`;
  assert.equal(await verify(proof, guarded.replace("status(401).body(null)", "ok(new byte[0])"), service), false);
  assert.equal(await verify(proof, guarded.replace("status(502).body(null)", "ok(new byte[0])"), service), false);
  const guardedAdapter = service.replace("      var rows", "      try {\n      var rows")
    .replace('      return new Pdf("fixture.pdf", bytes);',
      `      if (bytes == null || bytes.length == 0) throw new IllegalStateException();
      return new Pdf("fixture.pdf", bytes);
      } catch (IllegalStateException error) { throw new IllegalArgumentException("PDF unavailable"); }`);
  assert.equal(await verify(proof, guarded, guardedAdapter.replace('throw new IllegalArgumentException("PDF unavailable");',
    'return new Pdf("fixture.pdf", new byte[] { 1 });')), false);
  assert.equal(await verify(proof, guarded, guardedAdapter), true);
  assert.equal(await verify(proof, guarded, service), true);
  assert.equal(await verify(proof, response, service), true);
});
