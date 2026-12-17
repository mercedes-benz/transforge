// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { azureOpenAiEndpoint, modelProvider } from "../config/env.ts";

const configuration = z.strictObject({
  endpoint: azureOpenAiEndpoint,
  primary: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  secondary: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
});

export function azureOpenAi(runtime: string, slot: unknown, env = process.env) {
  if (modelProvider(env.TF4_MODEL_PROVIDER) !== "azure-openai" || runtime !== "codex") return;
  if (env.TF4_AGENT_WORKSPACE !== "ephemeral") throw new Error("Azure OpenAI requires the AKS workspace composition.");
  const { endpoint, primary, secondary } = configuration.parse({ endpoint: env.TF4_AZURE_OPENAI_ENDPOINT,
    primary: env.TF4_AZURE_OPENAI_PRIMARY, secondary: env.TF4_AZURE_OPENAI_SECONDARY });
  return { endpoint, deployment: slot === "secondary" ? secondary : primary };
}
