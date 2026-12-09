// Writes architecture evidence from exact Git trees, independent of builds and live services.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { architectureModel } from "../../modules/doc-runner/architecture-model.ts";
import { architectureSvg, drawio } from "../../modules/doc-runner/architecture-render.ts";
import { graphSchema } from "../../modules/graph-domain-builder/index.ts";
import { gitAsync } from "./fsutil.ts";

export const architectureFiles = ["architecture-baseline.drawio", "architecture-baseline.svg",
  "architecture-candidate.drawio", "architecture-candidate.svg", "architecture-model.json",
  "architecture-baseline-presentation.svg", "architecture-candidate-presentation.svg"] as const;
type Evidence = Omit<Parameters<typeof architectureModel>[0], "files">;

export async function readArchitectureGraph(file: string) {
  return graphSchema.parse(JSON.parse(await readFile(file, "utf8")));
}

export async function writeArchitecture(root: string, checkout: string, evidence: Evidence) {
  const revision = z.string().regex(/^[0-9a-f]{40}$/).parse(evidence.revision);
  const tree = await gitAsync(checkout, ["ls-tree", "-rz", "--full-tree", revision]);
  const files = tree.split("\0").flatMap(entry => {
    const match = /^100(?:644|755) blob [0-9a-f]+\t([\s\S]+)$/.exec(entry);
    return match ? [match[1]!] : [];
  });
  const model = architectureModel({ ...evidence, files });
  const stem = `architecture-${evidence.side}`;
  const manifest = path.join(root, "architecture-model.json");
  await mkdir(root, { recursive: true });
  const previous = evidence.side === "candidate" ? await readFile(manifest, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  }) : undefined;
  const baseline = previous ? z.object({ baseline: z.unknown().optional() }).parse(JSON.parse(previous)).baseline : undefined;
  const write = async (file: string, value: string) => {
    const destination = path.join(root, file);
    await writeFile(destination + ".tmp", value);
    await rename(destination + ".tmp", destination);
  };
  await Promise.all([write(stem + ".drawio", drawio(model)), write(stem + ".svg", architectureSvg(model))]);
  await write("architecture-model.json", JSON.stringify({ version: 1, baseline,
    [evidence.side]: model }, null, 2) + "\n");
  return { components: model.components.length, relations: model.relations.length };
}
