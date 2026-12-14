// Implements making a host-owned workspace writable by the fixed non-root agent uid.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { chmodSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const agentUid = 10001;

/** The agent container runs as a fixed non-root uid, so the host-owned workspace must be writable by it. */
export function openForContainer(directory: string) {
  if (statSync(directory).uid !== agentUid) chmodSync(directory, 0o777);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) openForContainer(full);
    else if (statSync(full).uid !== agentUid) chmodSync(full, 0o666);
  }
}
