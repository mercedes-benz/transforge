// Defines the isolated workload for one captured workspace, without creating it.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { editorFinalizer } from "./takeover-editor-proof.ts";

const dnsLabel = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const input = z.strictObject({
  namespace: dnsLabel,
  consoleNamespace: dnsLabel,
  session: z.string().regex(/^[a-f0-9]{32}$/),
  workspaceClaim: dnsLabel,
  image: z.string().max(256).regex(/^[a-z0-9]{5,50}\.azurecr\.io\/transforge4\/workspace-editor@sha256:[a-f0-9]{64}$/),
});

/** Requires a dedicated namespace with signature enforcement and a claim containing only the sanitized capture. */
export function takeoverEditorResources(options: z.input<typeof input>) {
  const { namespace, consoleNamespace, session, workspaceClaim, image } = input.parse(options);
  if (namespace === consoleNamespace) throw new Error("Editor requires an isolated namespace.");
  const name = `tf4-editor-${session}`;
  const labels = { "tf4.transforge.io/editor-session": session };
  return {
    network: {
      apiVersion: "networking.k8s.io/v1", kind: "NetworkPolicy", metadata: { name, namespace },
      spec: {
        podSelector: { matchLabels: labels }, policyTypes: ["Ingress", "Egress"], egress: [],
        ingress: [{
          from: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": consoleNamespace } },
            podSelector: { matchLabels: { app: "console" } } }],
          ports: [{ protocol: "TCP", port: 7681 }],
        }],
      },
    },
    pod: {
      apiVersion: "v1", kind: "Pod", metadata: { name, namespace, labels, finalizers: [editorFinalizer] },
      spec: {
        restartPolicy: "Never", activeDeadlineSeconds: 3600, terminationGracePeriodSeconds: 5,
        automountServiceAccountToken: false, enableServiceLinks: false,
        securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000,
          seccompProfile: { type: "RuntimeDefault" } },
        containers: [{
          name: "editor", image, command: ["ttyd"], args: ["-W", "-O", "-m", "1", "-p", "7681", "/bin/sh"],
          workingDir: "/workspace", ports: [{ name: "editor", containerPort: 7681 }],
          env: [{ name: "HOME", value: "/tmp" }],
          securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] } },
          resources: { requests: { cpu: "100m", memory: "64Mi" }, limits: { cpu: "500m", memory: "256Mi" } },
          volumeMounts: [{ name: "workspace", mountPath: "/workspace" }, { name: "scratch", mountPath: "/tmp" }],
        }],
        volumes: [{ name: "workspace", persistentVolumeClaim: { claimName: workspaceClaim } },
          { name: "scratch", emptyDir: { medium: "Memory", sizeLimit: "32Mi" } }],
      },
    },
  };
}
