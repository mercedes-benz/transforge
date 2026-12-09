// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

const secretName = z.string().max(253).refine(value => value.split(".").every(label =>
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)));
export const formAuth = z.strictObject({ type: z.literal("form"), secretName });
export const ssoAuth = z.strictObject({ type: z.literal("sso") });
export const legacyAuth = z.discriminatedUnion("type", [formAuth, ssoAuth]);
export const sessionReadySelector = z.string().trim().min(1).max(200);
const binding = z.strictObject({ project: z.string(), driver: z.string(), url: z.url(), secretName });

export function approvedForm(project: { name: string; oldApplicationUrl?: string; legacyAuth?: z.infer<typeof formAuth>;
  deployment: { driver?: string } }, env: NodeJS.ProcessEnv) {
  if (!project.legacyAuth) return true;
  try {
    const bindings = z.array(binding).max(100).parse(JSON.parse(env.TF4_TWIN_FORM_BINDINGS ?? "[]"));
    return bindings.some(item => item.project === project.name && item.driver === project.deployment.driver &&
      item.url === project.oldApplicationUrl && item.secretName === project.legacyAuth?.secretName);
  } catch { return false; }
}
