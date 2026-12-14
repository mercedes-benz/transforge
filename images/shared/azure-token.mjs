// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import process from "node:process";
import { DefaultAzureCredential } from "@azure/identity";

const scope = "https://cognitiveservices.azure.com/.default";
const requiredEnvVars = ["AZURE_TOKEN_CREDENTIALS", "AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_FEDERATED_TOKEN_FILE"];

export function azureOpenAiToken(credential) {
  if (!credential) {
    process.env.AZURE_TOKEN_CREDENTIALS ??= "WorkloadIdentityCredential";
    if (process.env.AZURE_TOKEN_CREDENTIALS.trim().toLowerCase() !== "workloadidentitycredential")
      throw new Error("Azure OpenAI requires the Workload Identity credential.");
    credential = new DefaultAzureCredential({ requiredEnvVars });
  }
  return async () => {
    try {
      const value = await credential.getToken(scope, { abortSignal: globalThis.AbortSignal.timeout(10_000) });
      if (!value?.token) throw new Error("Missing credential.");
      return value.token;
    } catch {
      throw new Error("Azure OpenAI Workload Identity token request failed.");
    }
  };
}
