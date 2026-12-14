// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import YAML from "yaml";

const [mode, namespace, arg, image] = process.argv.slice(2);
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
const clientLabel = "tf4.transforge.io/git-egress";
const modelProxy = "TF4_CODEX_HTTPS_PROXY";
const defaultWorkspace = "agentrun-aks-workspace";
const proxyApp = "tf4-git-egress-proxy";
const proxyUrl = port => `http://${proxyApp}.${namespace}.svc.cluster.local:${port}`;
const modelPort = 3129;
const modelHosts = [...new Set((process.env.TF4_CODEX_MODEL_HOSTS ?? "").trim().split(/\s+/).filter(Boolean))].sort();
const hostLabel = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const hostname = new RegExp(`^(?:${hostLabel}\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`);
if (modelHosts.some(host => host.length > 253 || !hostname.test(host)))
  throw new Error("Expected exact model DNS hostnames (no wildcards, IPs, ports or URLs).");
if (!label.test(namespace ?? "")) throw new Error("Expected a valid TF4 namespace.");
if (modelHosts.length && namespace !== "transforge4")
  throw new Error("Model proxy wiring requires the default TF4 AKS namespace.");

function addModelProxy(items, template) {
  const selector = {
    matchLabels: { "tf4.transforge.io/runtime": "codex" },
    matchExpressions: [{ key: "tf4.transforge.io/workspace", operator: "DoesNotExist" }],
  };
  const ports = [{ protocol: "TCP", port: modelPort }];
  const config = read("git-egress-proxy/squid.conf")
    .replace("http_port 3128", `http_port 3128 name=git\nhttp_port ${modelPort} name=model`)
    .replace("http_access allow github", [
      "acl git_listener myportname git",
      "acl model_listener myportname model",
      `acl model_hosts dstdomain -n ${modelHosts.join(" ")}`,
      "http_access allow git_listener github",
      "http_access allow model_listener model_hosts",
    ].join("\n"));
  const configName = "tf4-proxy-config-" + createHash("sha256").update(config).digest("hex").slice(0, 16);
  const container = template.spec.containers[0];
  container.ports.push({ name: "model", containerPort: modelPort });
  container.volumeMounts.push({ name: "proxy-config", mountPath: "/etc/squid/tf4.conf", subPath: "tf4.conf", readOnly: true });
  template.spec.volumes.push({ name: "proxy-config", configMap: { name: configName } });
  items[1].spec.ports[0].name = "proxy";
  items[1].spec.ports.push({ name: "model", port: modelPort, targetPort: "model" });
  items[2].spec.ingress.push({ from: [{ podSelector: selector }], ports });
  items.push({ apiVersion: "v1", kind: "ConfigMap", metadata: { name: configName, namespace },
    immutable: true, data: { "tf4.conf": config } });
  items.push({
    apiVersion: "networking.k8s.io/v1", kind: "NetworkPolicy",
    metadata: { name: "tf4-codex-model-egress", namespace },
    spec: { podSelector: selector, policyTypes: ["Egress"],
      egress: [{ to: [{ podSelector: { matchLabels: { app: proxyApp } } }], ports }] },
  });
}

if (mode === "manifest" || mode === "admission") {
  if (!/^[a-z0-9]{5,50}\.azurecr\.io$/.test(arg ?? "") ||
      !/^sha256:[0-9a-f]{64}$/.test(image ?? ""))
    throw new Error("Expected an approved ACR login server and a SHA-256 Git proxy image digest.");
  const items = YAML.parseAllDocuments(read("git-egress-proxy.yaml")).map(doc => doc.toJS());
  for (const item of items) item.metadata.namespace = namespace;
  const { spec: { template } } = items[0];
  template.spec.containers[0].image = `${arg}/transforge4/git-egress-proxy@${image}`;
  if (modelHosts.length) addModelProxy(items, template);
  const pod = { apiVersion: "v1", kind: "Pod", metadata: {
    ...template.metadata, name: "tf4-git-egress-admission-check", namespace,
  }, spec: template.spec };
  process.stdout.write(JSON.stringify(mode === "manifest" ? { apiVersion: "v1", kind: "List", items } : pod));
} else if (mode === "worker" || mode === "agent") {
  let input = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) input += chunk;
  const obj = JSON.parse(input);
  let path = "/spec/template";
  let template = obj.spec?.template;
  let containerName = "worker";
  if (mode === "agent") {
    const stage = obj.spec?.pipeline?.findIndex(step => step.input?.resources?.some(resource => resource.name === "job")) ?? -1;
    const resources = obj.spec?.pipeline?.[stage]?.input?.resources;
    const index = resources?.findIndex(resource => resource.name === "job") ?? -1;
    const job = resources?.[index]?.base?.spec?.forProvider?.manifest;
    if (obj.kind !== "Composition" || obj.metadata?.name !== arg || job?.kind !== "Job" || job.metadata?.namespace !== namespace)
      throw new Error("Expected the designated AKS AgentRun composition for this namespace.");
    path = `/spec/pipeline/${stage}/input/resources/${index}/base/spec/forProvider/manifest/spec/template`;
    template = job.spec?.template;
    containerName = "agent";
  } else if (obj.kind !== "Deployment" || obj.metadata?.name !== "worker" ||
      obj.metadata.namespace !== namespace || template?.metadata?.labels?.app !== "worker") {
    throw new Error("Expected the TF4 worker Deployment for this namespace.");
  }
  const containers = template?.spec?.containers;
  const index = containers?.findIndex(container => container.name === containerName) ?? -1;
  if (index < 0 || !obj.metadata?.resourceVersion) throw new Error("Expected a versioned TF4 runtime container.");
  const hosts = /^acl github dstdomain -n (.+)$/m.exec(read("git-egress-proxy/squid.conf"))[1].split(" ");
  const proxy = proxyUrl(3128);
  const desired = [{ name: "GIT_CONFIG_COUNT", value: String(hosts.length) }, ...hosts.flatMap((host, i) => [
    { name: `GIT_CONFIG_KEY_${i}`, value: `http.https://${host}.proxy` }, { name: `GIT_CONFIG_VALUE_${i}`, value: proxy },
  ])];
  const env = containers[index].env ?? [];
  const existing = env.filter(entry => /^GIT_CONFIG_(COUNT$|KEY_|VALUE_)/.test(entry.name));
  if (existing.length && (existing.length !== desired.length ||
      !desired.every(entry => existing.some(current => current.name === entry.name && current.value === entry.value && !current.valueFrom))))
    throw new Error("Refusing to replace an existing Git configuration.");
  const envPath = `${path}/spec/containers/${index}/env`;
  const patches = existing.length ? [] : containers[index].env
    ? desired.map(value => ({ op: "add", path: envPath + "/-", value }))
    : [{ op: "add", path: envPath, value: desired }];
  const labels = template.metadata?.labels;
  if (mode === "agent" && modelHosts.length) {
    if (arg !== defaultWorkspace || labels?.["tf4.transforge.io/workspace"] !== undefined)
      throw new Error("Model proxy wiring requires the default TF4 AKS workspace.");
    const proxyEnv = { name: modelProxy, value: proxyUrl(modelPort) };
    const current = env.filter(entry => entry.name === modelProxy);
    if (current.length && (current.length !== 1 || current[0].value !== proxyEnv.value || current[0].valueFrom))
      throw new Error("Refusing to replace an existing model proxy configuration.");
    if (!current.length) {
      if (containers[index].env) patches.push({ op: "add", path: envPath + "/-", value: proxyEnv });
      else patches[0].value.push(proxyEnv);
    }
  }
  if (mode === "agent" && labels?.[clientLabel] !== "enabled") {
    if (labels?.[clientLabel] !== undefined) throw new Error("Refusing to replace an existing Git egress label.");
    if (template.metadata) patches.push({ op: "add", path: `${path}/metadata/labels`, value: { ...labels, [clientLabel]: "enabled" } });
    else patches.push({ op: "add", path: `${path}/metadata`, value: { labels: { [clientLabel]: "enabled" } } });
  }
  if (patches.length) patches.unshift({ op: "test", path: "/metadata/resourceVersion", value: obj.metadata.resourceVersion });
  process.stdout.write(JSON.stringify(patches));
} else {
  throw new Error("Expected manifest, admission, worker, or agent mode.");
}
