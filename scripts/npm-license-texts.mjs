// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const hashes = {
  "0BSD": "e3f18c71e10d673590eb9856c1d79dd3b4b0d65404efb5e8584dbede7edd608b",
  "Apache-2.0": "074e6e32c86a4c0ef8b3ed25b721ca23aca83df277cd88106ef7177c354615ff",
  "BSD-2-Clause": "017b5ee48f680e82cba79141c7895a1f02b856df2512225f5c427fe36765ef0b",
  "BSD-3-Clause": "3cf06aba3588c41c514f6946bb2d757b413ff6491647d474800f55edca75dcb4",
  "BlueOak-1.0.0": "8a1af140fdfbf5afd3df27f7e662f989c5b963a300020dfafce42033cae9e004",
  "CC0-1.0": "a2010f343487d3f7618affe54f789f5487602331c0a8d03f49e9a7c547cf0499",
  "ISC": "f2ec607f67bb0dd3053b49835b02110d5cd0f8eb6da3aac4dc0b142a6b299be9",
  "MIT": "b05785f9f18e6716bab63424b11454513b9943a222595b70411009202fc592b5",
  "MPL-2.0": "3f3d9e0024b1921b067d6f7f88deb4a60cbe7a78e76c64e3f1d7fc3b779b9d04",
  Unlicense: "0bdebfeda07d45dada625ae1317c6f833186e798b171d0db640bcf32e92a8240",
};

export function checkLicenseTexts(root, installedExpressions = []) {
  const { packages } = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const catalog = readFileSync(join(root, "THIRD-PARTY-LICENSES.md"), "utf8");
  const texts = new Set();
  for (const [, id, body] of catalog.matchAll(/^## (\S+)\n\n```text\n([\s\S]*?)^```$/gm)) {
    const hash = createHash("sha256").update(body).digest("hex");
    if (texts.has(id) || !Object.hasOwn(hashes, id) || hashes[id] !== hash) {
      throw new Error(`Unexpected or changed standard license text: ${id}`);
    }
    texts.add(id);
  }
  const lockExpressions = Object.entries(packages).filter(([path]) => path).map(([, record]) => record.license);
  for (const expression of [...new Set([...lockExpressions, ...installedExpressions])]) {
    const ids = typeof expression === "string" ? expression.split(/[\s()]+/).filter(id => id && id !== "OR" && id !== "AND") : [];
    if (!ids.length || ids.some(id => !texts.has(id))) {
      throw new Error(`Missing full license text for dependency license: ${JSON.stringify(expression)}`);
    }
  }
}
