// Renders an isolated, digest-pinned operator Job for one approved Maven receipt.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import console from "node:console";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

/** Renders the offline writer and its isolation policy. */
export function mavenImportJob(name, image, claim, script, receipt) {
  if (![name, claim, script].every(value => /^[a-z][a-z0-9-]{0,60}[a-z0-9]$/.test(value)) ||
      !/^[a-z0-9.-]+\/[a-z0-9/_-]+@sha256:[a-f0-9]{64}$/.test(image) || !/^[a-f0-9]{64}$/.test(receipt))
    throw new Error("Expected a job name, signed image digest, cache claim, immutable script ConfigMap and reviewed receipt digest.");
  const labels = { "tf4-maven-import": name };
  return {
    apiVersion: "v1", kind: "List", items: [{
      apiVersion: "networking.k8s.io/v1", kind: "NetworkPolicy", metadata: { name },
      spec: { podSelector: { matchLabels: labels }, policyTypes: ["Ingress", "Egress"], ingress: [], egress: [] },
    }, {
      apiVersion: "batch/v1", kind: "Job", metadata: { name },
      spec: { activeDeadlineSeconds: 600, ttlSecondsAfterFinished: 900, backoffLimit: 0, template: {
        metadata: { labels, annotations: { "tf4.io/maven-import-receipt": receipt } },
        spec: {
          automountServiceAccountToken: false, restartPolicy: "Never", imagePullSecrets: [{ name: "tf4-image-pull" }],
          securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000,
            seccompProfile: { type: "RuntimeDefault" } },
          containers: [{ name: "import", image, command: ["sh", "-ec", `
while [ ! -f /work/ready ]; do sleep 1; done
exec node /tool/maven-cache.mjs apply /work/delta /work/manifest /work/receipt "$1" /cache/repository
`, "maven-import", receipt],
            securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] } },
            resources: { requests: { cpu: "100m", memory: "256Mi" }, limits: { cpu: "500m", memory: "512Mi" } },
            volumeMounts: [{ name: "cache", mountPath: "/cache" }, { name: "stage", mountPath: "/work" },
              { name: "script", mountPath: "/tool", readOnly: true }] }],
          volumes: [{ name: "cache", persistentVolumeClaim: { claimName: claim } },
            { name: "stage", emptyDir: { sizeLimit: "150Mi" } }, { name: "script", configMap: { name: script } }],
        },
      } },
    }],
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)
  console.log(JSON.stringify(mavenImportJob(...process.argv.slice(2))));
