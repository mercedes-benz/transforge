// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { DefaultAzureCredential } from "@azure/identity";
export function azureOpenAiToken(credential?: Pick<DefaultAzureCredential, "getToken">): () => Promise<string>;
