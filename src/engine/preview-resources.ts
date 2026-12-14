// Renders the Kubernetes resources of a TransForge-owned preview deployment.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

const maxConfigMapBytes = 900 * 1024;
const pinned = z.string().max(256).regex(/^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/);
const dnsLabel = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const input = z.strictObject({
  project: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
  namespace: dnsLabel,
  host: z.string().max(253).regex(/^[A-Za-z0-9][A-Za-z0-9.-]*$/).refine(host => !host.includes("..")),
  image: pinned,
  postgresImage: pinned,
  commit: z.string().regex(/^[a-f0-9]{40}$/),
  backend: z.enum(["spring-boot", "aspnet-core"]).optional(),
  scripts: z.array(z.strictObject({ name: z.string().regex(/^[\w.-]{1,200}$/), sql: z.string() })).min(1).max(1001),
});
/** Describes the verified candidate and cluster settings of a preview deployment. */
export type PreviewInput = z.input<typeof input>;

const restricted = { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] } };
const resources = { requests: { cpu: "100m", memory: "256Mi" }, limits: { cpu: "1", memory: "1Gi" } };
const health = { readiness: "/actuator/health/readiness", liveness: "/actuator/health/liveness" };

/** Returns the resource name prefix and secret name for a preview project. */
export const previewNames = (project: string) => ({ name: `tf4-preview-${project}`, secret: `tf4-preview-${project}-db` });

/** Renders the init ConfigMap, Deployment, Service, Traefik Middleware and IngressRoute for one preview. */
export function renderPreviewResources(raw: PreviewInput) {
  const { project, namespace, host, image, postgresImage, commit, scripts, backend } = input.parse(raw);
  const { name, secret } = previewNames(project);
  const files = Object.fromEntries(scripts.map(script => [script.name, script.sql]));
  if (Object.keys(files).length !== scripts.length) throw new Error("Preview init scripts must have unique names.");
  if (scripts.reduce((total, script) => total + Buffer.byteLength(script.sql) + script.name.length, 0) > maxConfigMapBytes)
    throw new Error("The preview database init scripts exceed the 900 KB ConfigMap limit.");
  const labels = { "tf4.transforge.io/preview": project };
  const metadata = (resourceName: string) => ({ name: resourceName, namespace, labels });
  const credential = (key: string) => ({ secretKeyRef: { name: secret, key } });
  const probe = (path: string, extra: object) => ({ httpGet: { path, port: 8080 }, periodSeconds: 3, ...extra });
  const postgres = { name: "postgres", image: postgresImage, imagePullPolicy: "IfNotPresent",
    command: ["docker-entrypoint.sh", "postgres", "-c", "listen_addresses=127.0.0.1", "-c", "max_connections=32"],
    env: [{ name: "PGDATA", value: "/work/data" }, { name: "HOME", value: "/work" }, { name: "TMPDIR", value: "/tmp" },
      { name: "POSTGRES_DB", value: "app" }, { name: "POSTGRES_USER", valueFrom: credential("username") },
      { name: "POSTGRES_PASSWORD", valueFrom: credential("password") }],
    securityContext: restricted, resources,
    volumeMounts: [{ name: "work", mountPath: "/work" }, { name: "pg-tmp", mountPath: "/tmp" },
      { name: "socket", mountPath: "/var/run/postgresql" }, { name: "init", mountPath: "/docker-entrypoint-initdb.d", readOnly: true }] };
  const launch = backend === "aspnet-core" ? { command: ["dotnet", "/app/Conversion.Backend.dll"], workingDir: "/app",
    env: [{ name: "ASPNETCORE_URLS", value: "http://0.0.0.0:8080" }, { name: "DATASOURCE_USERNAME", valueFrom: credential("username") },
      { name: "DATASOURCE_PASSWORD", valueFrom: credential("password") },
      { name: "ConnectionStrings__Default", value: "Host=127.0.0.1;Port=5432;Database=app;Username=$(DATASOURCE_USERNAME)" },
      { name: "HOME", value: "/tmp" }] } : {
    command: ["java", "-jar", "/app/app.jar"],
    env: [{ name: "SERVER_PORT", value: "8080" }, { name: "SPRING_DATASOURCE_URL", value: "jdbc:postgresql://127.0.0.1:5432/app" },
      { name: "SPRING_DATASOURCE_USERNAME", valueFrom: credential("username") },
      { name: "SPRING_DATASOURCE_PASSWORD", valueFrom: credential("password") },
      { name: "SPRING_FLYWAY_ENABLED", value: "false" }, { name: "SPRING_SQL_INIT_MODE", value: "never" },
      { name: "MANAGEMENT_ENDPOINT_HEALTH_PROBES_ENABLED", value: "true" }, { name: "HOME", value: "/tmp" }] };
  const app = { name: "app", image, imagePullPolicy: "IfNotPresent", ...launch,
    ports: [{ name: "http", containerPort: 8080 }],
    startupProbe: probe(health.liveness, { failureThreshold: 60 }),
    readinessProbe: probe(health.readiness, {}), livenessProbe: probe(health.liveness, { failureThreshold: 6 }),
    securityContext: restricted, resources, volumeMounts: [{ name: "app-tmp", mountPath: "/tmp" }] };
  return [
    { apiVersion: "v1", kind: "ConfigMap", metadata: metadata(`${name}-init`), data: files },
    { apiVersion: "apps/v1", kind: "Deployment", metadata: metadata(name), spec: {
      replicas: 1, strategy: { type: "Recreate" }, selector: { matchLabels: labels },
      template: { metadata: { labels, annotations: { "tf4.transforge.io/candidate": commit } }, spec: {
        automountServiceAccountToken: false, enableServiceLinks: false, imagePullSecrets: [{ name: "tf4-image-pull" }],
        securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001, fsGroup: 10001, seccompProfile: { type: "RuntimeDefault" } },
        containers: [postgres, app],
        volumes: [{ name: "work", emptyDir: { sizeLimit: "1Gi" } }, { name: "pg-tmp", emptyDir: { sizeLimit: "256Mi" } },
          { name: "app-tmp", emptyDir: { sizeLimit: "256Mi" } }, { name: "socket", emptyDir: { sizeLimit: "1Mi" } },
          { name: "init", configMap: { name: `${name}-init` } }],
      } } } },
    { apiVersion: "v1", kind: "Service", metadata: metadata(name), spec: {
      selector: labels, ports: [{ name: "http", port: 8080, targetPort: "http" }] } },
    { apiVersion: "traefik.io/v1alpha1", kind: "Middleware", metadata: metadata(`${name}-strip`),
      spec: { stripPrefix: { prefixes: [`/${project}`] } } },
    { apiVersion: "traefik.io/v1alpha1", kind: "IngressRoute", metadata: metadata(name), spec: {
      entryPoints: ["websecure"],
      routes: [{ match: `Host(\`${host}\`) && PathPrefix(\`/${project}\`)`, kind: "Rule", priority: 20,
        middlewares: [{ name: "corporate-only" }, { name: "security-headers" }, { name: `${name}-strip` }],
        services: [{ name, port: 8080 }] }],
      tls: { secretName: "console-tls" } } },
  ];
}
