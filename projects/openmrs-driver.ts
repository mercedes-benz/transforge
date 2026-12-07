// Implements openmrs driver.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { compareApi, responseProjection } from "../modules/twin-browser-api/index.ts";
import { loadTwinPlaybook } from "../modules/twin-browser-api/playbook.ts";
import { recordedPlaybook } from "../src/agents/assets.ts";
import { compileTwinCandidate } from "../src/engine/twin-compiler.ts";
import { writeJson } from "../src/engine/fsutil.ts";
import type { TwinCandidateDriver } from "../src/engine/twin-generation.ts";
import { createMatchedAccounts, withFixtureUserTokens } from "./openmrs-browser-accounts.mjs";
import { measureClinicalWrites } from "./openmrs-clinical-writes.ts";
import { measureRoleMatrix } from "./openmrs-role-matrix.mjs";
import { promoteClinicalCandidate } from "./openmrs-promote.ts";
import { legacy, withClinicalStage } from "./openmrs-stage.ts";
import { measureClinicalBrowser } from "./openmrs-stagehand.mjs";

const basic = (account: { username: string; password: string }) =>
  `Basic ${Buffer.from(`${account.username}:${account.password}`).toString("base64")}`;

/** Defines openmrs Driver. */
export const openmrsDriver: TwinCandidateDriver = {
  compile: compileTwinCandidate,
  async validate(candidate) {
    const { runDir } = candidate;
    const record = (file: string, data: object) => writeJson(path.join(runDir, file), data);
    const playbook = await loadTwinPlaybook(candidate.playbookFile, recordedPlaybook(process.cwd(), candidate.playbookFile, candidate.assets));
    return withClinicalStage(candidate, async stage => {
      const accounts = await createMatchedAccounts(stage.admin);
      const twins = { legacy: { base: new URL(legacy) }, target: { base: stage.target } };
      const api = [];
      for (const test of playbook.api.filter(test => !test.legacyAuthorization && !test.targetRole)) {
        api.push(await compareApi(twins, { ...test, ...(test.compareFields.length || test.compareArrayCounts.length ? {
          compare: (body: unknown) => responseProjection(body, test.compareFields, test.compareArrayCounts),
        } : {}) }).catch(() => ({ id: test.id, passed: false })));
      }
      const writes = await withFixtureUserTokens(stage.admin, accounts, (tokens: { clinician: string }) =>
        measureClinicalWrites({ authorization: basic(accounts.clinician), token: tokens.clinician,
          target: stage.target, postgres: stage.postgres })).catch(() => undefined);
      const fhir = writes?.fhir.passed === true && api.length > 0 && api.every(check => check.passed);
      const database = Boolean(writes?.search.passed && [writes.registration, writes.vitals].every(check => check.passed && check.legacy.added === 1));
      const checks = [...api, ...Object.values(writes ?? {}), { id: "clinical-database", passed: database },
        { id: "authenticated-fhir", passed: fhir }];
      const roles = await measureRoleMatrix(stage.admin, accounts, stage.target).catch(() => ({ passed: false, matrix: [] }));
      await record("authorization.json", roles);
      const visualRequested = candidate.options?.modes.sameLookAndFeel;
      const { visual, ...browser } = await measureClinicalBrowser({ runsRoot: path.dirname(runDir), runDir, targetPort: stage.targetPort, accounts,
        testIds: candidate.runtimeContract?.testIds,
        visualPolicy: visualRequested && new URL(candidate.options!.oldApplicationUrl).origin === new URL(legacy).origin ? playbook.visualParity : undefined })
        .catch(() => ({ passed: false, results: {}, visual: undefined }));
      await record("workflow.json", browser);
      checks.push({ id: "role-matrix", passed: roles.passed }, { id: "authenticated-browser", passed: browser.passed });
      if (visualRequested) checks.push({ id: "same-look-and-feel", passed: visual?.passed === true });
      await record("parity.json", { status: checks.every(check => check.passed) ? "passed" : "failed", rounds: [checks] });
      return { fhir, roles: roles.passed, database, browser: browser.passed, lookAndFeel: visual?.passed };
    });
  },
  promote: promoteClinicalCandidate,
};
