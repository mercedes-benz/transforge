// Implements nfr verdict.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { nfrRequirementDecision } from "../../modules/decision-rules/index.ts";
import type { LockedNfrRules } from "./nfr-contract.ts";

/** Returns nfr Verdict. */
export async function nfrVerdict(rules: LockedNfrRules, evidence: {
  functional: Partial<Record<NonNullable<LockedNfrRules[number]["verifier"]>, boolean>>;
  libraryScan?: readonly string[];
  readyTwins: readonly string[];
}) {
  return Promise.all(rules.map(async rule => {
    const checks = {
      evidence: Boolean(rule.verifier && evidence.functional[rule.verifier] === true),
      bans: !rule.banLegacyLibs.length || Boolean(evidence.libraryScan &&
        rule.banLegacyLibs.every(name => !evidence.libraryScan?.includes(name.toLowerCase()))),
      twin: rule.mode !== "twin-mock" || evidence.readyTwins.includes(rule.spec),
    };
    return { id: rule.id, mode: rule.mode, checks, passed: await nfrRequirementDecision(checks) };
  }));
}
