// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

const secretName = z.string().max(253).refine(value => value.split(".").every(label =>
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)));
const keyVaultSecret = z.string().regex(/^https:\/\/(?![a-z0-9-]*--)[a-z][a-z0-9-]{1,22}[a-z0-9]\.vault\.azure\.net\/secrets\/[a-zA-Z0-9-]{1,127}\/[a-f0-9]{32}$/)
  .refine(value => value === value.trim());
const formReference = z.strictObject({ type: z.literal("form"), secretName });
const vaultReference = z.strictObject({ type: z.literal("form"), keyVaultSecret });
export const formAuth = z.union([formReference, vaultReference]);
export const ssoAuth = z.strictObject({ type: z.literal("sso") });
export const legacyAuth = z.union([formReference, vaultReference, ssoAuth]);
export const sessionReadySelector = z.string().trim().min(1).max(200);
export const conversionFormDriver = "conversion-browser";
export const conversionSecretName = /^tf4-legacy-form-[a-z0-9](?:[-a-z0-9]{0,45}[a-z0-9])?$/;
type FormProject = { name: string; oldApplicationUrl?: string; legacyAuth?: z.infer<typeof formAuth> };
export const conversionFormSecret = (project: FormProject & { sessionForm?: { path: string } }, env: NodeJS.ProcessEnv) => {
  if (!project.sessionForm) return;
  const name = approvedFormSecret({ ...project, deployment: { driver: conversionFormDriver } }, env, project.sessionForm.path);
  return name && conversionSecretName.test(name) ? name : undefined;
};
const binding = z.strictObject({ project: z.string(), driver: z.string(), url: z.url(), secretName,
  keyVaultSecret: keyVaultSecret.optional(), namespace: secretName.optional(), formPath: z.string().optional() });

export function approvedFormSecret(project: FormProject & { deployment: { driver?: string } }, env: NodeJS.ProcessEnv, formPath?: string) {
  const auth = project.legacyAuth;
  if (!auth) return;
  try {
    const bindings = z.array(binding).max(100).parse(JSON.parse(env.TF4_TWIN_FORM_BINDINGS ?? "[]"));
    const namespace = env.TF4_AGENT_NAMESPACE;
    const matches = bindings.filter(item => item.project === project.name && item.driver === project.deployment.driver && item.formPath === formPath &&
      item.url === project.oldApplicationUrl && ("keyVaultSecret" in auth ?
        namespace?.startsWith("tf4-tenant-") && item.namespace === namespace && item.keyVaultSecret === auth.keyVaultSecret :
        !item.keyVaultSecret && item.secretName === auth.secretName &&
        (namespace?.startsWith("tf4-tenant-") || item.namespace !== undefined ? item.namespace === namespace : true)));
    return matches.length === 1 ? matches[0]?.secretName : undefined;
  } catch { return; }
}

export function approvedForm(project: Parameters<typeof approvedFormSecret>[0], env: NodeJS.ProcessEnv) {
  return !project.legacyAuth || Boolean(approvedFormSecret(project, env));
}
