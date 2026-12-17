// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

const bucket = z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/);
const azure = z.strictObject({ kind: z.literal("azure"), account: z.string().regex(/^[a-z0-9]{3,24}$/), container: bucket });
const s3Endpoint = z.url({ protocol: /^https?$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash &&
    (url.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
});
const s3 = z.strictObject({ kind: z.literal("s3"), endpoint: s3Endpoint, bucket,
  region: z.string().regex(/^[a-z0-9-]{1,64}$/) });

export function artifactStorageConfig(env = process.env) {
  const kind = z.enum(["local", "azure", "s3"]).parse(env.TF4_ARTIFACT_STORE ?? "local");
  if (kind === "local") return;
  return kind === "azure" ? azure.parse({ kind, account: env.TF4_ARTIFACT_AZURE_ACCOUNT,
    container: env.TF4_ARTIFACT_AZURE_CONTAINER }) : s3.parse({ kind, endpoint: env.TF4_ARTIFACT_S3_ENDPOINT,
    bucket: env.TF4_ARTIFACT_S3_BUCKET, region: env.TF4_ARTIFACT_S3_REGION ?? "us-east-1" });
}
