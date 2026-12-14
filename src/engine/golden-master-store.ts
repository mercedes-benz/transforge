// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { configuredObjectArtifacts, type ObjectArtifacts } from "./object-artifacts.ts";
import { indexRunArtifact } from "./artifact-index.ts";

export const bundleId = z.string().regex(/^[0-9a-f]{64}$/);
export const maxBundleBytes = 256_000;
export const bundleDigest = (contents: Uint8Array) => createHash("sha256").update(contents).digest("hex");

/** Immutable bundles addressed by content digest, not a storage-specific path. */
export interface GoldenMasterStore {
  put(id: string, contents: Uint8Array): Promise<void>;
  get(id: string): Promise<Uint8Array | undefined>;
}

export function configuredGoldenMasterStore(runDir: string, storage: ObjectArtifacts | undefined = configuredObjectArtifacts(),
  index = indexRunArtifact): GoldenMasterStore {
  const local = localGoldenMasterStore(runDir);
  if (!storage) return local;
  return {
    async put(id, bytes) {
      if (bundleDigest(bytes) !== bundleId.parse(id)) throw new Error("Invalid Golden Master content.");
      await index(path.basename(runDir), "golden-master.json", await storage.put(bytes, maxBundleBytes));
    },
    async get(id) {
      return await storage.getByDigest(id, maxBundleBytes) ?? local.get(id);
    },
  };
}

export function localGoldenMasterStore(runDir: string): GoldenMasterStore {
  const root = path.join(runDir, "golden-master");
  const file = (id: string) => path.join(root, bundleId.parse(id) + ".json");
  const locate = async () => {
    if (await realpath(root) !== root) throw new Error("Invalid Golden Master storage path.");
  };
  return {
    async put(id, contents) {
      const target = file(id);
      if (contents.length > maxBundleBytes || bundleDigest(contents) !== id) throw new Error("Invalid Golden Master content.");
      await mkdir(root, { recursive: true, mode: 0o700 });
      await locate();
      const scratch = path.join(root, `.${randomUUID()}.tmp`);
      try {
        await writeFile(scratch, contents, { flag: "wx", mode: 0o600 });
        await link(scratch, target).catch(async (error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
          const original = await this.get(id);
          if (!original || bundleDigest(original) !== id) throw new Error("Existing Golden Master content does not match its digest.");
        });
      } finally { await unlink(scratch).catch(() => {}); }
    },
    async get(id) {
      const target = file(id);
      try {
        await locate();
        const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > maxBundleBytes) throw new Error("Invalid Golden Master file.");
          const buffer = Buffer.alloc(maxBundleBytes + 1);
          const { bytesRead } = await handle.read({ buffer });
          if (bytesRead !== stat.size) throw new Error("Golden Master file changed during reading.");
          return buffer.subarray(0, bytesRead);
        } finally { await handle.close(); }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    },
  };
}
