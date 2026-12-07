// Identifies the approved internal license text in development checkouts.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function isInternalLicense(file: string) {
  return file === "LICENSE.md" &&
    createHash("sha256").update(readFileSync(file)).digest("hex") ===
      "3e9d337b338819e35710169abafaa76a859f0bfb8c2a7862e319633f0fc0539e";
}
