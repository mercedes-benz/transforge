// Tests legacy architecture.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { verifyLegacyArchitecture } from "../src/checks/legacy-architecture.ts";
import { git } from "../src/engine/fsutil.ts";
import { architectureContract } from "../src/project/architecture.ts";
import { tempDir } from "./helpers.ts";

test("project architecture requires used imports, configured adapters and resolved dependencies", async () => {
  const root = tempDir("architecture");
  git(root, ["init", "-q"]);
  const java = "backend/src/main/java/Adapter.java";
  const config = "backend/src/main/resources/application.yaml";
  for (const file of [java, config]) await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, java), "import com.fixture.Client;\n// import com.legacy.Mock;\nclass Adapter { Client client; }");
  await writeFile(path.join(root, config), "integration:\n  remote:\n    endpoint: ${FIXTURE_ENDPOINT}\n");
  git(root, ["add", "--", java, config]);
  const contract = architectureContract.parse({ forbiddenLibraries: ["legacy"], forbiddenJavaImports: ["com.legacy.Mock"],
    requirements: [{ id: "remote", rationale: "Remote adapter", dependencies: ["fixture-client"],
      javaImports: ["com.fixture.Client"], configKeys: ["integration.remote.endpoint"] }] });
  const build = { passed: true, dependencies: ["fixture-client"], failures: [] } as const;
  assert.equal((await verifyLegacyArchitecture(root, contract)).passed, false);
  assert.equal((await verifyLegacyArchitecture(root, undefined, { ...build, dependencies: [...build.dependencies], failures: [] })).passed, false);
  const accepted = await verifyLegacyArchitecture(root, contract, { passed: true, dependencies: ["fixture-client"], failures: [] });
  assert.equal(accepted.passed, true);
  assert.deepEqual(accepted.evidence?.[0]?.javaImports, [{ name: "com.fixture.Client", citation: `${java}:1` }]);
  await writeFile(path.join(root, config), "integration:\n  remote:\n    endpoint: ${FIXTURE_ENDPOINT:default}\n");
  const fallback = await verifyLegacyArchitecture(root, contract, { passed: true, dependencies: ["fixture-client"], failures: [] });
  assert.equal(fallback.passed, false);
  assert.deepEqual(fallback.failures, [
    "Architecture remote requires externalized configuration integration.remote.endpoint: declare it in Spring application configuration as a standalone environment placeholder (e.g. ${EXAMPLE_SETTING}), without a fallback or literal value.",
  ]);
  await writeFile(path.join(root, java), 'import com.legacy.Mock;\nimport com.fixture.Client;\nclass Adapter { String decoy = "Client"; }');
  await writeFile(path.join(root, config), "integration.remote.endpoint: literal\n");
  const rejected = await verifyLegacyArchitecture(root, contract, { passed: true, dependencies: ["legacy-ssh"], failures: [] });
  assert.equal(rejected.passed, false);
  assert.equal(rejected.failures.length, 5);
  assert.match(rejected.failures.join("\n"), /forbids Java import com\.legacy\.Mock at .*Adapter\.java:1/);
});

test("project architecture checks resolved versions and rejects mail and Quartz artifacts", async () => {
  const root = tempDir("architecture-dependencies");
  git(root, ["init", "-q"]);
  const coordinate = "org.springframework.boot:spring-boot-starter-data-jpa:3.5.8";
  const contract = architectureContract.parse({
    forbiddenLibraries: ["quartz", "spring-boot-starter-mail"],
    requirements: [{ id: "version", rationale: "Use the cached version only.", dependencies: [coordinate] }],
  });
  const verify = (dependencies: string[]) => verifyLegacyArchitecture(root, contract, { passed: true, dependencies, failures: [] });
  assert.equal((await verify([coordinate])).passed, true);
  const rejected = await verify(["org.springframework.boot:spring-boot-starter-data-jpa:3.5.7", "org.quartz-scheduler",
    "quartz-jobs", "spring-boot-starter-mail"]);
  assert.equal(rejected.passed, false);
  assert.match(rejected.failures.join("\n"), /requires resolved dependency org\.springframework\.boot:spring-boot-starter-data-jpa:3\.5\.8/);
  assert.match(rejected.failures.join("\n"), /forbids resolved dependency .* \(rule: quartz\)/);
  assert.match(rejected.failures.join("\n"), /forbids resolved dependency spring-boot-starter-mail/);
});

test("architecture rejects logging session identifiers, credentials and request parameter values", async () => {
  const root = tempDir("architecture-log-safety");
  const file = "backend/src/main/java/Handler.java";
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  git(root, ["init", "-q"]);
  await writeFile(path.join(root, file), "");
  git(root, ["add", "--", file]);
  const verify = async (body: string) => {
    await writeFile(path.join(root, file), `import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.MDC;
import org.springframework.web.bind.annotation.RequestParam;
class Handler {
  private Logger audit;
  void handle(HttpServletRequest input, @RequestParam String dealer, String token) {
    ${body}
  }
}`);
    return verifyLegacyArchitecture(root, architectureContract.parse({
      requirements: [{ id: "logging", rationale: "Use framework logging.", dependencies: ["slf4j-api"] }],
    }), { passed: true, dependencies: ["slf4j-api"], failures: [] });
  };
  for (const [body, category] of [
    ['audit.debug("Session {}", input.getSession().getId());', "session identifier"],
    ['var s = input.getSession(false); var id = s.getId(); audit.info("Session " + id);', "session identifier"],
    ['String value = input.getHeader("Authorization"); MDC.put("auth", value);', "credential"],
    ['audit.atInfo().addArgument(() -> token).log("Auth {}");', "credential"],
    ['String value = input.getParameter("dealer"); audit.warn("Dealer {}", value);', "request parameter value"],
    ['for (var entry : input.getParameterMap().entrySet()) { audit.info("Dealer {}", entry.getValue()); }', "request parameter value"],
    ['System.out.println(dealer);', "request parameter value"],
  ] as const) {
    const result = await verify(body);
    assert.equal(result.passed, false);
    assert.equal(result.patchable, true);
    assert.deepEqual(result.failures, [`Architecture forbids logging a ${category} at ${file}:8.`]);
  }
  assert.equal((await verify(`var session = input.getSession(false);
    audit.info("Session present: {}", session != null);
    audit.info("Parameter names {}", input.getParameterNames());
    audit.info("getParameter() and tokens are not logged");
    // audit.info(input.getParameter("dealer"));
    `)).passed, true);
});
