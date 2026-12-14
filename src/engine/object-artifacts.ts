// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { WorkloadIdentityCredential } from "@azure/identity";
import { BlobServiceClient } from "@azure/storage-blob";
import { z } from "zod";
import { artifactStorageConfig } from "../config/artifact-storage.ts";

export const maxArtifactBytes = 16 * 1024 * 1024;
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const artifactPointer = z.strictObject({ version: z.literal(1), uri: z.string().min(1).max(512),
  sha256: digest, bytes: z.int().min(0).max(maxArtifactBytes) });
export type ArtifactPointer = z.infer<typeof artifactPointer>;
type Download = { chunks: AsyncIterable<Uint8Array>; length?: number };
export interface ObjectBackend {
  readonly origin: string;
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Download | undefined>;
}

const tenantNamespace = z.string().max(63).regex(/^tf4-tenant-[a-z0-9]+(?:-[a-z0-9]+)*$/);
export function objectArtifacts(backend: ObjectBackend, namespace?: string) {
  const prefix = namespace === undefined ? "tf4/v1" : `tf4/v1/tenants/${tenantNamespace.parse(namespace)}`;
  const key = (id: string) => `${prefix}/${digest.parse(id)}`;
  return {
    async put(bytes: Uint8Array, max = maxArtifactBytes): Promise<ArtifactPointer> {
      if (bytes.byteLength > Math.min(max, maxArtifactBytes)) throw new Error("Artifact exceeds its size limit.");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const name = key(sha256);
      await backend.put(name, bytes);
      return artifactPointer.parse({ version: 1, uri: `${backend.origin}/${name}`, sha256, bytes: bytes.byteLength });
    },
    async getByDigest(id: string, max: number, expected?: ArtifactPointer) {
      const name = key(id);
      if (expected && (expected.sha256 !== id || expected.uri !== `${backend.origin}/${name}`))
        throw new Error("Artifact pointer does not match configured storage.");
      const download = await backend.get(name);
      if (!download) return;
      const limit = Math.min(max, maxArtifactBytes, expected?.bytes ?? maxArtifactBytes);
      const chunks: Uint8Array[] = [];
      const hash = createHash("sha256");
      let bytes = 0;
      for await (const chunk of download.chunks) {
        bytes += chunk.byteLength;
        if (bytes > limit || (download.length !== undefined && download.length > limit))
          throw new Error("Artifact exceeds its size limit.");
        chunks.push(chunk);
        hash.update(chunk);
      }
      if (hash.digest("hex") !== id || (expected && expected.bytes !== bytes) ||
          (download.length !== undefined && download.length !== bytes))
        throw new Error("Artifact integrity check failed.");
      return Buffer.concat(chunks, bytes);
    },
  };
}
export type ObjectArtifacts = ReturnType<typeof objectArtifacts>;

function status(error: unknown) {
  const value = error as { statusCode?: number; $metadata?: { httpStatusCode?: number } } | undefined;
  return value?.statusCode ?? value?.$metadata?.httpStatusCode;
}

let configured: { key: string; storage: ObjectArtifacts } | undefined;
export function configuredObjectArtifacts(env = process.env) {
  const config = artifactStorageConfig(env);
  if (!config) return;
  const namespace = env.TF4_AGENT_NAMESPACE?.startsWith("tf4-tenant-") ? tenantNamespace.parse(env.TF4_AGENT_NAMESPACE) : undefined;
  const key = JSON.stringify({ config, namespace });
  if (env === process.env && configured?.key === key) return configured.storage;
  const requestOptions = () => ({ abortSignal: globalThis.AbortSignal.timeout(30_000) });
  let storage: ObjectArtifacts;
  if (config.kind === "azure") {
    const url = `https://${config.account}.blob.core.windows.net`;
    const client = new BlobServiceClient(url, new WorkloadIdentityCredential(), { retryOptions: { maxTries: 2 } })
      .getContainerClient(config.container);
    storage = objectArtifacts({ origin: `${url}/${config.container}`,
      async put(key, bytes) {
        try { await client.getBlockBlobClient(key).upload(bytes, bytes.byteLength,
          { ...requestOptions(), conditions: { ifNoneMatch: "*" } }); }
        catch (error) { if (status(error) !== 412) throw error; }
      },
      async get(key) {
        try {
          const response = await client.getBlobClient(key).download(undefined, undefined, requestOptions());
          if (!response.readableStreamBody) throw new Error("Artifact response has no body.");
          return { chunks: response.readableStreamBody as AsyncIterable<Uint8Array>, length: response.contentLength };
        } catch (error) { if (status(error) !== 404) throw error; }
      },
    }, namespace);
  } else {
    const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey, AWS_SESSION_TOKEN: sessionToken } = env;
    if (!accessKeyId || !secretAccessKey) throw new Error("S3 artifact storage requires configured credentials.");
    const client = new S3Client({ endpoint: config.endpoint, region: config.region, forcePathStyle: true, maxAttempts: 2,
      credentials: { accessKeyId, secretAccessKey, sessionToken } });
    storage = objectArtifacts({ origin: `s3://${config.bucket}`,
      async put(key, bytes) {
        try { await client.send(new PutObjectCommand({ Bucket: config.bucket, Key: key, Body: bytes, IfNoneMatch: "*" }),
          requestOptions()); }
        catch (error) { if (status(error) !== 412) throw error; }
      },
      async get(key) {
        try {
          const response = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }), requestOptions());
          if (!response.Body || !(Symbol.asyncIterator in response.Body)) throw new Error("Artifact response has no stream.");
          return { chunks: response.Body as AsyncIterable<Uint8Array>, length: response.ContentLength };
        } catch (error) { if (status(error) !== 404) throw error; }
      },
    }, namespace);
  }
  if (env === process.env) configured = { key, storage };
  return storage;
}
