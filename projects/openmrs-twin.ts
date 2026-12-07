// Implements openmrs twin.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { runTwin } from "../src/engine/twin.ts";

const exec = promisify(execFile);
const runDir = path.resolve("runs", `openmrs-parity-${Date.now()}`);
const receipt = JSON.parse(await readFile("runs/openmrs-generation/agent/001-generate/output/receipt.json", "utf8"));
await mkdir(path.join(runDir, "receipts"), { recursive: true });
await writeFile(path.join(runDir, "receipts", "001-openmrs-generate.json"), JSON.stringify({ label: "openmrs-generate",
  usage: { inputTokens: receipt.usage.input, outputTokens: receipt.usage.output }, stoppedForBudget: false }));
const legacyBase = "http://127.0.0.1:18300";
const legacyAdmin = process.env.OPENMRS_LEGACY_CLINICIAN_AUTH;
if (!legacyAdmin) throw new Error("Set OPENMRS_LEGACY_CLINICIAN_AUTH for the local legacy fixture.");
const legacyPost = async (endpoint: "person" | "user", body: unknown) => {
  const response = await fetch(`${legacyBase}/openmrs/ws/rest/v1/${endpoint}`, { method: "POST",
    headers: { authorization: legacyAdmin, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (response.status !== 201) throw new Error(`Legacy fixture ${endpoint} returned ${response.status}.`);
  return z.object({ uuid: z.uuid() }).parse(await response.json()).uuid;
};
const viewer = `tf4-viewer-${Date.now()}`;
const password = `Aa1!${randomBytes(20).toString("hex")}`;
const person = await legacyPost("person", { gender: "U", names: [{ givenName: "Synthetic", familyName: "Viewer" }] });
await legacyPost("user", { person, username: viewer, password });
const deniedPerson = { gender: "F", names: [{ givenName: "Synthetic", familyName: "Denied" }] };
const deniedPersonId = await legacyPost("person", deniedPerson);
const deniedIdentifiers = [{
  identifier: "10000000Y", identifierType: "05a29f94-c0ed-11e2-94be-8c13b969e334",
  location: "8d6c993e-c2cc-11de-8d13-0010c6dffd0f", preferred: true,
}];
Object.assign(process.env, { OPENMRS_LEGACY_URL: legacyBase, OPENMRS_TARGET_URL: "http://127.0.0.1:18302",
  OPENMRS_LEGACY_VIEWER_AUTH: `Basic ${Buffer.from(`${viewer}:${password}`).toString("base64")}`,
  OPENMRS_LEGACY_VIEWER_REGISTRATION: JSON.stringify({ person: deniedPersonId, identifiers: deniedIdentifiers }),
  OPENMRS_TARGET_VIEWER_REGISTRATION: JSON.stringify({ person: deniedPerson, identifiers: deniedIdentifiers }) });

const result = await runTwin({ playbookFile: "playbooks/openmrs-to-spring-boot-react.yaml",
  sourceRoot: "runs/legacy-sources/openmrs-core-2.4.0/api/src/main/resources", targetRoot: "targets/openmrs-clinical", runDir,
  async snapshot(side) {
    const sql = side === "legacy"
      ? "SELECT p.uuid FROM patient a JOIN person p ON p.person_id = a.patient_id ORDER BY p.uuid LIMIT 1001"
      : "SELECT uuid FROM patient ORDER BY uuid LIMIT 1001";
    const { stdout } = side === "legacy"
      ? await exec("docker", ["exec", "tf4-openmrs-mysql", "sh", "-c", 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -N -u "$MYSQL_USER" "$MYSQL_DATABASE" -e "$1"', "snapshot", sql])
      : await exec("docker", ["exec", "tf4-postgres-1", "psql", "-U", "tf4", "-d", "tf4_openmrs_target", "-At", "-c", sql]);
    const ids = stdout.trim().split("\n").filter(Boolean);
    if (ids.length > 1000) throw new Error("This mutation probe is limited to synthetic databases.");
    return ids.map(key => ({ key }));
  },
});
console.log(runDir);
console.log(JSON.stringify(result, null, 2));
