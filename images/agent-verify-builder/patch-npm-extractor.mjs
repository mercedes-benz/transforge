// Adapts the pinned npm registry extractor to tar 8's asynchronous API.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const npmRoot = execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim();
const dependencies = path.join(npmRoot, "npm", "node_modules");
const fetcher = path.join(dependencies, "pacote", "lib", "fetcher.js");
const source = readFileSync(fetcher, "utf8");
const original = "b7d5a642322323017f778d113729a87dd340d4155bab90c44089b8b0ffced486";
const tar = JSON.parse(readFileSync(path.join(dependencies, "tar", "package.json"), "utf8"));
if (createHash("sha256").update(source).digest("hex") !== original || tar.version !== "8.1.4")
  throw new Error("Revalidate the npm registry extractor patch for the installed pacote and tar.");
const start = source.indexOf("  #extract (dest, tarball) {");
const end = source.indexOf("  // always ensure that entries", start);
if (start < 0 || end < start) throw new Error("Pinned pacote extractor not found.");
const extract = `  async #extract (dest, tarball) {
    const options = this.#tarxOptions({ cwd: dest })
    await tar.extract({ ...options, input: tarball })
    return {
      resolved: this.resolved,
      integrity: this.integrity && String(this.integrity),
      from: this.from,
    }
  }

`;
writeFileSync(fetcher, source.slice(0, start) + extract + source.slice(end));
