// Implements server.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import process from "node:process";
import { pathToFileURL, URLSearchParams } from "node:url";

const maxObject = 32 * 1024 * 1024;
const hash = (kind, bytes) => createHash(kind).update(bytes).digest("hex");
const xml = text => text.replace(/[&<>"']/g, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]);
const responseXml = (res, status, text) => res.writeHead(status, { "content-type": "application/xml" })
  .end('<?xml version="1.0" encoding="UTF-8"?>' + text);
const fail = (res, status, code) => responseXml(res, status, `<Error><Code>${code}</Code><Message>${code}</Message></Error>`);
const missing = error => error.code === "ENOENT";
const exists = file => stat(file).then(() => true, error => { if (missing(error)) return false; throw error; });
const objectFile = (dir, key) => path.join(dir, hash("sha256", key));
const headers = bytes => ({ "content-length": bytes.length, etag: `"${hash("md5", bytes)}"` });

async function list(dir, bucket, query, res) {
  const prefix = query.get("prefix") ?? "";
  const delimiter = query.get("delimiter");
  const token = query.get("continuation-token");
  const after = token ? Buffer.from(token, "base64url").toString() : query.get("start-after") ?? "";
  const max = Math.min(1000, Number(query.get("max-keys") ?? 1000));
  if (!Number.isInteger(max) || max < 0) return fail(res, 400, "InvalidArgument");
  const rows = new Map();
  for (const name of await readdir(dir)) {
    if (!/^[a-f0-9]{64}$/.test(name)) continue;
    const entry = await readFile(path.join(dir, name)).catch(error => { if (!missing(error)) throw error; });
    if (!entry) continue;
    const split = entry.indexOf(0);
    const key = entry.subarray(0, split).toString();
    if (!key.startsWith(prefix)) continue;
    const index = delimiter ? key.indexOf(delimiter, prefix.length) : -1;
    if (index >= 0) rows.set(key.slice(0, index + delimiter.length), null);
    else {
      const data = entry.subarray(split + 1);
      rows.set(key, { size: data.length, etag: headers(data).etag });
    }
  }
  const entries = [...rows.keys()].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    .filter(key => Buffer.compare(Buffer.from(key), Buffer.from(after)) > 0);
  const page = entries.slice(0, max);
  const more = max > 0 && entries.length > max;
  const encode = value => xml(query.get("encoding-type") === "url" ? encodeURIComponent(value) : value);
  const contents = page.map(key => {
    const row = rows.get(key);
    return row ? `<Contents><Key>${encode(key)}</Key><Size>${row.size}</Size><ETag>${xml(row.etag)}</ETag></Contents>` :
      `<CommonPrefixes><Prefix>${encode(key)}</Prefix></CommonPrefixes>`;
  }).join("");
  responseXml(res, 200, `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${xml(bucket)}</Name><Prefix>${encode(prefix)}</Prefix><KeyCount>${page.length}</KeyCount><MaxKeys>${max}</MaxKeys><IsTruncated>${more}</IsTruncated>${query.get("encoding-type") === "url" ? "<EncodingType>url</EncodingType>" : ""}${more ? `<NextContinuationToken>${Buffer.from(page.at(-1)).toString("base64url")}</NextContinuationToken>` : ""}${contents}</ListBucketResult>`);
}

/** Returns s3 Mock. */
export function s3Mock(root) {
  return createServer(async (req, res) => {
    try {
      const [pathname, search] = req.url.split("?", 2);
      if (pathname === "/healthz" && req.method === "GET") return res.writeHead(200).end();
      const [, bucket, ...parts] = pathname.split("/");
      if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) return fail(res, 400, "InvalidBucketName");
      let key;
      try { key = decodeURIComponent(parts.join("/")); } catch { return fail(res, 400, "InvalidArgument"); }
      if (Buffer.byteLength(key) > 1024 || [...key].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) >= 0xfffe))
        return fail(res, 400, "InvalidArgument");
      const dir = path.join(root, bucket);
      const query = new URLSearchParams(search);
      if (req.method === "PUT" && !key) {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        req.resume();
        return res.writeHead(200, { location: "/" + bucket }).end();
      }
      if (!await exists(dir)) return fail(res, 404, "NoSuchBucket");
      if (!key && req.method === "HEAD") return res.writeHead(200).end();
      if (!key && req.method === "GET" && query.get("list-type") === "2") return await list(dir, bucket, query, res);
      if (!key) return fail(res, 501, "NotImplemented");
      const file = objectFile(dir, key);
      if (req.method === "PUT") {
        if (req.headers["content-encoding"]?.split(",").some(value => value.trim() === "aws-chunked"))
          return fail(res, 501, "NotImplemented");
        const chunks = [];
        let size = 0;
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          size += chunk.length;
          if (size > maxObject) { req.resume(); return fail(res, 413, "EntityTooLarge"); }
          chunks.push(chunk);
        }
        const bytes = Buffer.concat(chunks);
        const temp = path.join(dir, randomUUID());
        try {
          await writeFile(temp, Buffer.concat([Buffer.from(key + "\0"), bytes]), { flag: "wx", mode: 0o600 });
          await rename(temp, file);
        } finally { await rm(temp, { force: true }); }
        return res.writeHead(200, { etag: headers(bytes).etag }).end();
      }
      if (req.method === "DELETE") {
        await rm(file, { force: true });
        return res.writeHead(204).end();
      }
      if (req.method === "GET" || req.method === "HEAD") {
        const entry = await readFile(file).catch(error => { if (!missing(error)) throw error; });
        if (!entry) return fail(res, 404, "NoSuchKey");
        const bytes = entry.subarray(entry.indexOf(0) + 1);
        return res.writeHead(200, headers(bytes)).end(req.method === "HEAD" ? undefined : bytes);
      }
      return fail(res, 501, "NotImplemented");
    } catch {
      if (!res.headersSent) fail(res, 500, "InternalError");
      else res.destroy();
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  s3Mock(process.env.TF4_S3_MOCK_ROOT ?? "/tmp/tf4-s3-mock")
    .listen(9000, process.env.TF4_S3_MOCK_HOST ?? "127.0.0.1");
}
