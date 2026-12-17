// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export function workloadIdentity(audience: "postgres" | "openai", env?: NodeJS.ProcessEnv, exchange?: typeof fetch,
  clock?: () => number): () => Promise<string>;
