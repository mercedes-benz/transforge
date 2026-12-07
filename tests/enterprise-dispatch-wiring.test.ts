// Tests the Java dispatch wiring proof.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { checkJavaCallGraph } from "../src/checks/java-call-graph.ts";
import { tempDir } from "./helpers.ts";

test("Java wiring rejects missing, constant, wrong-table, and out-of-scope dispatch prerequisites", async () => {
  const root = tempDir("java-dispatch-wiring");
  const endpoint = "sample.Controller#handle/0";
  const route = "/api/actions/catalog";
  const predicate = { keyColumn: "system_id", keyValue: "R", valueColumn: "enabled", value: "1" };
  const prerequisites = { [endpoint]: [{ id: "legacy.Dispatch#isOnline/0", table: "online_status", predicate }] };
  const check = async (gate: string, handler = "return service.list();", session = false,
    criteria: typeof predicate | "review-required" = predicate) => {
    await writeFile(path.join(root, "App.java"), `
package sample;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
${gate.includes("class App implements") ? "" : '@SpringBootApplication(scanBasePackages = {"sample", "other"}) class App {}'}
@RestController class Controller {
    private final Catalog service;
    Controller(Catalog service) { this.service = service; }
    @PostMapping("${route}") Object handle(${session ? "HttpSession session" : ""}) { ${handler} }
}
class Form { private int page; void setPage(int n) { page = n; } }
@Service class Catalog {
    private final JdbcTemplate jdbc;
    Catalog(JdbcTemplate jdbc) { this.jdbc = jdbc; }
    Object list() { return jdbc.queryForList("SELECT name FROM catalog"); }
}
${gate}
`);
    if (!session) return checkJavaCallGraph(root, ["App.java"], [endpoint], [], { [endpoint]: route }, false,
      { [endpoint]: [{ ...prerequisites[endpoint]![0]!, predicate: criteria }] });
    const key = "sample.Controller#handle/1";
    return checkJavaCallGraph(root, ["App.java"], [key], [], { [key]: route }, false, { [key]: prerequisites[endpoint]! },
      { [key]: "session-only" });
  };
  const config = (predicate: string, scope = route, suffix = "") => `
@Configuration class OnlineGate implements WebMvcConfigurer, HandlerInterceptor {
    private final JdbcTemplate jdbc;
    OnlineGate(JdbcTemplate jdbc) { this.jdbc = jdbc; }
    @Override public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(this).addPathPatterns("${scope}")${suffix};
    }
    @Override public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        return ${predicate};
    }
}`;
  const query = (table: string) => `Boolean.TRUE.equals(jdbc.queryForObject("SELECT enabled = ? FROM ${table} WHERE system_id = ?", Boolean.class, "1", "R"))`;
  for (const gate of ["", config("true"), config(query("unrelated")), config(query("online_status"), "/api/actions/other"),
    config(query("online_status"), "/api/actions/**", `.excludePathPatterns("${route}")`)]) {
    const result = await check(gate);
    assert.equal(result.invalid, false);
    assert.deepEqual(result.unwiredReasons, { [endpoint]: "prerequisite" });
    assert.equal(result.passed, false);
  }
  const delegated = (body: string, registration = `registry.addInterceptor(interceptor).addPathPatterns("${route}");`) => `
@Configuration class OnlineGate implements WebMvcConfigurer {
    private final Status status;
    OnlineGate(Status status) { this.status = status; }
    @Override public void addInterceptors(InterceptorRegistry registry) {
        HandlerInterceptor interceptor = new HandlerInterceptor() {
            @Override public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
                if (!status.online()) { response.setStatus(503); return false; }
                return true;
            }
        };
        ${registration}
    }
}
@Service final class Status {
    private final JdbcTemplate jdbc;
    private final boolean cached = true;
    Status(JdbcTemplate jdbc) { this.jdbc = jdbc; }
    boolean online() { return enabled(); }
    boolean enabled() { ${body} }
}`;
  const matched = `return Boolean.TRUE.equals(jdbc.queryForObject("SELECT enabled = ? FROM online_status WHERE system_id = ?", Boolean.class, "1", "R"));`;
  for (const [gate, reason] of [
    [delegated("return true;"), "unresolved-deny-path"],
    [delegated(matched.replace("FROM online_status", "FROM unrelated")), "wrong-table"],
    [delegated(matched, 'registry.addInterceptor(interceptor).addPathPatterns("/other");'), "unregistered-route"],
    [delegated(matched.replace('"1", "R"', '"0", "R"')), "predicate-mismatch"],
    [delegated("return cached;"), "unresolved-deny-path"],
    [delegated('return Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS (SELECT 1 FROM online_status)", Boolean.class));'),
      "unparameterized-query"],
  ]) {
    const proof = await check(gate!);
    assert.equal(proof.passed, false);
    assert.equal(proof.missingPrerequisites?.[0]?.reason, reason);
    assert.deepEqual(proof.missingPrerequisites?.[0]?.files, reason === "unregistered-route" ? [] : ["App.java"]);
  }
  const unresolved = await check(delegated(matched), undefined, false, "review-required");
  assert.equal(unresolved.passed, false);
  assert.equal(unresolved.missingPrerequisites?.[0]?.reason, "frozen-predicate-unresolved");
  const misplaced = config(query("online_status"))
    .replace("@Configuration class OnlineGate", "@SpringBootApplication class App").replace("OnlineGate(JdbcTemplate", "App(JdbcTemplate");
  const move = await check(misplaced + config(query("online_status"), "/existing"));
  assert.equal(move.passed, false);
  assert.equal(move.missingPrerequisites?.[0]?.reason, "unregistered-route");
  assert.deepEqual(move.missingPrerequisites?.[0]?.registrationMove, ["App.java", "App.java"]);
  assert.equal((await check(misplaced)).missingPrerequisites?.[0]?.registrationMove, undefined);
  assert.equal((await check(delegated(matched))).passed, true);
  assert.equal((await check(delegated(matched.replace("SELECT enabled = ? FROM online_status WHERE system_id = ?",
    "SELECT COALESCE((SELECT enabled = ? FROM online_status WHERE system_id = ?), FALSE)")))).passed, true);
  const named = (inline: boolean) => `
@Configuration class OnlineGate implements WebMvcConfigurer {
    private final Status status;
    OnlineGate(Status status) { this.status = status; }
    @Override public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(${inline ? "new Gate(status)" : "gate()"}).addPathPatterns("${route}");
    }
    @Bean HandlerInterceptor gate() { return new Gate(status); }
}
final class Gate implements HandlerInterceptor {
    private final Status status;
    Gate(Status status) { this.status = status; }
    @Override public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        return status.online();
    }
}
@Service final class Status {
    private final JdbcTemplate jdbc;
    Status(JdbcTemplate jdbc) { this.jdbc = jdbc; }
    boolean online() { ${matched} }
}`;
  assert.equal((await check(named(true))).passed, true);
  assert.equal((await check(named(false))).passed, true);
  assert.equal((await check(config(query("online_status")))).passed, true);
  const body = 'var form = (Form) session.getAttribute("form"); form.setPage(1); session.setAttribute("form", form); return form;';
  assert.equal((await check(config(query("online_status")), body, true)).passed, true);
  assert.equal((await check("", body, true)).passed, false);
  assert.equal((await check(config(query("online_status")), body.replace("return form", "return new Form()"), true)).passed, false);
});
