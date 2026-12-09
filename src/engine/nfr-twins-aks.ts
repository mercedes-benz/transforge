// Provisions a socket-only generated seed fixture in an AKS verifier namespace.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { pinnedImage, VerifyNamespace } from "../checks/verify-kind.ts";
import { aksVerifier } from "../checks/verify-registry.ts";
import { generatedSeedStatements, type TorqueContract } from "./nfr-seed.ts";

const job = "nfr-generated-seed";
const database = "postgres";
const user = "tf4_fixture";
const socket = "/var/run/postgresql";
const script = "initdb -D /work/data --username=tf4_fixture --auth-local=trust --auth-host=scram-sha-256 >/dev/null && " +
  "exec postgres -D /work/data -c listen_addresses='' -c unix_socket_directories=/var/run/postgresql -c max_connections=8";
type Cluster = Pick<VerifyNamespace, "namespace" | "close" | "create" | "job" | "exec">;

/** Selects the configured AKS verifier and a stable per-run cleanup identity. */
export function aksNfrCluster(runId: string, env: NodeJS.ProcessEnv) {
  const target = aksVerifier(env);
  if (!target && env.TF4_AGENT_COMPOSITION === "agentrun-aks-workspace")
    throw new Error("The AKS NFR twin requires a configured verifier context.");
  if (target) return VerifyNamespace.candidate(target, createHash("sha256").update("nfr-seed:").update(runId).digest("hex").slice(0, 16));
}

/** Starts and verifies the generated fixture without admitting any network clients. */
export async function provisionAksSeed(cluster: Cluster, image: string | undefined, torque: TorqueContract | undefined) {
  const pinned = pinnedImage.safeParse(image);
  if (!pinned.success) throw new Error("A digest-pinned image must be configured for generated-seed-db.");
  if (!torque) throw new Error("Generated seed requires a Torque contract.");
  const sql = ["BEGIN", ...generatedSeedStatements(torque), "COMMIT"].join(";\n") + ";\n";
  await cluster.close();
  try {
    await cluster.create();
    const pod = await cluster.job(job, pinned.data, script, {},
      { tmp: true, postgresSocket: true, postgresUid: 999, deadlineSeconds: 7200, validateManifest: true });
    await cluster.exec(pod, ["sh", "-ec",
      "for i in $(seq 1 60); do pg_isready -q -h /var/run/postgresql -U tf4_fixture -d postgres && exit 0; sleep 1; done; exit 1"]);
    await cluster.exec(pod, ["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", socket, "-U", user, "-d", database],
      Buffer.from(sql));
    return { module: "generated-seed-db", address: `kubernetes://${cluster.namespace}/jobs/${job}` };
  } catch (error) {
    try { await cluster.close(); }
    catch { throw new Error("AKS generated seed provisioning and namespace cleanup failed.", { cause: error }); }
    throw new Error("The AKS generated seed fixture could not be provisioned or verified.", { cause: error });
  }
}
