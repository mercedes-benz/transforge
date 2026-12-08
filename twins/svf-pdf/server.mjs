// Implements server.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { TextDecoder } from "node:util";

const maxBody = 4 * 1024 * 1024;
const record = value => value && typeof value === "object" && !Array.isArray(value);
const scalar = value => value === null || typeof value === "string" ||
  typeof value === "boolean" || Number.isFinite(value);

function valid(value) {
  if (!record(value) || Object.keys(value).length !== 5 ||
      typeof value.form !== "string" || !/^[a-zA-Z0-9_-]{1,96}\.xml$/i.test(value.form) ||
      value.mode !== "REPORT" || value.output !== "PDF" ||
      typeof value.userId !== "string" || !value.userId.trim() || value.userId.length > 160 ||
      !Array.isArray(value.records) || !value.records.length || value.records.length > 10_000) return false;
  return value.records.every(row => record(row) && Object.keys(row).length > 0 && Object.keys(row).length <= 256 &&
    Object.values(row).every(scalar));
}

function pdf(digest) {
  const content = `BT /F0 10 Tf 24 64 Td (Synthetic PDF fixture; fidelity deferred) Tj 0 -16 Td (${digest}) Tj ET\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 96] /Resources << /Font << /F0 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
  ];
  let data = "%PDF-1.4\n";
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(data.length);
    data += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return data + `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n` +
    offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${data.length}\n%%EOF\n`;
}

/** Create Pdf Twin. */
export function createPdfTwin() {
  return createServer({ requestTimeout: 10_000 }, async (req, res) => {
    if (req.method === "GET" && req.url === "/healthz") return res.writeHead(200).end();
    if (req.method !== "POST" || req.url !== "/v1/render") return res.writeHead(404).end();
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? ""))
      return res.writeHead(415).end();
    const chunks = [];
    let size = 0;
    let bytes, request;
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBody) {
          req.resume();
          return res.writeHead(413).end();
        }
        chunks.push(chunk);
      }
      bytes = Buffer.concat(chunks, size);
      request = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      return res.writeHead(400).end();
    }
    if (!valid(request)) return res.writeHead(400).end();
    const digest = createHash("sha256").update(bytes).digest("hex");
    const document = pdf(digest);
    return res.writeHead(200, {
      "content-type": "application/pdf", "content-length": document.length,
      "content-disposition": 'attachment; filename="fixture.pdf"',
      "x-tf4-request-sha256": digest, "cache-control": "no-store",
    }).end(document);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  createPdfTwin().listen(8080, process.env.TF4_PDF_TWIN_HOST ?? "127.0.0.1");
