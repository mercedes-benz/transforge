// Binds a packaged twin artifact to its SHA-256 digest.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";

/** Hash a regular file, rejecting a substituted symlink anywhere in the path. */
export async function artifactDigest(file: string) {
  if (!(await lstat(file)).isFile() || await realpath(file) !== file)
    throw new Error("Twin release artifact must be a regular file.");
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

/** Launch only the exact artifact; verify a private copy before executing it. */
export const verifiedJarCommand = [
  "/bin/sh", "-ec",
  'rm -f /tmp/candidate.jar && cp /workspace/candidate.jar /tmp/candidate.jar && printf "%s  %s\\n" "$TF4_ARTIFACT_DIGEST" /tmp/candidate.jar | sha256sum -c - && exec java -jar /tmp/candidate.jar',
];
