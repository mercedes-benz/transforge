// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export function requestEmbedding(model: string, input: string, env: NodeJS.ProcessEnv, send?: typeof fetch):
  Promise<{ summary: string } | { values: number[]; tokens: number }>;
