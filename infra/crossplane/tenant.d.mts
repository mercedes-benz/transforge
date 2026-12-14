// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export function tenantResources(input: unknown): Array<{
  apiVersion: string; kind: string; metadata: { name: string; namespace?: string }; spec?: unknown;
}>;
