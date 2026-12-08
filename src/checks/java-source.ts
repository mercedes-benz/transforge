// Implements java source.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/** With Java Source. */
export async function withJavaSource<T>(main: string, support: string[], run: (source: string) => Promise<T>): Promise<T> {
  const files = await Promise.all([main, ...support.map(file => path.join(path.dirname(main), file))]
    .map(file => readFile(file, "utf8")));
  const imports = new Set<string>();
  const bodies = files.map(file => file.replace(/^import [^;\n]+;$/gm, line => {
    imports.add(line);
    return "";
  }));
  const dir = await mkdtemp(path.join(tmpdir(), "tf4-java-source-"));
  try {
    const source = path.join(dir, path.basename(main));
    await writeFile(source, [...imports, ...bodies].join("\n"));
    return await run(source);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
