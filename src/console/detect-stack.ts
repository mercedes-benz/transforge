// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

export const stackInput = z.strictObject({
  repository: z.url({ protocol: /^https$/, hostname: /^github\.com$/ }).max(256).optional(),
  files: z.array(z.string().min(1).max(256)).max(1000).default([]),
  uploads: z.array(z.string().min(1).max(128)).max(20).default([]),
});
type Input = z.infer<typeof stackInput>;
const githubPath = /^\/([\w.-]{1,100})\/([\w.-]{1,100})\/?$/;

async function githubFiles(repository: string, request: typeof fetch) {
  const url = new URL(repository);
  const match = githubPath.exec(url.pathname.replace(/\.git\/?$/, ""));
  if (!match || url.username || url.password || url.search || url.hash || url.port ||
      match.slice(1).some(part => part === "." || part === "..")) return [];
  try {
    const paths = new Set<string>();
    const timeout = AbortSignal.timeout(4000);
    const api = `https://api.github.com/repos/${match[1]}/${match[2]}/contents/`;
    await Promise.all(["", "routes", "app", "src"].map(async dir => {
      const response = await request(api + dir, { redirect: "error", signal: timeout });
      if (!response.ok || !response.body) return;
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if ((size += value.length) > 256_000) return;
          chunks.push(value);
        }
      } finally { await reader.cancel(); }
      const items = z.array(z.object({ path: z.string().max(256) })).max(1000)
        .safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      if (items.success) for (const item of items.data) paths.add(item.path);
    }));
    return [...paths];
  } catch { return []; }
}

export async function detectStack(input: Input, request = fetch) {
  const paths = [...input.files, ...(input.repository ? await githubFiles(input.repository, request) : [])]
    .map(file => file.toLowerCase().split("/").at(-1)!);
  const detectors = [
    { stack: "laravel", playbook: "laravel-to-spring-boot-react", markers: ["artisan", "composer.json"] },
    { stack: "dotnet", playbook: "dotnet-to-spring-boot-react", markers: [".csproj", ".sln", ".cshtml", ".svc", "web.config", "packages.config"],
      alternatives: ["dotnet-to-aspnet-core-react"] },
    { stack: "cpp", playbook: "cpp-to-spring-boot-react", markers: ["cmakelists.txt", ".cpp"] },
    { stack: "java", playbook: "java-struts-to-spring-react", markers: ["struts-config.xml"] },
  ];
  const candidates = detectors.map(entry => ({ ...entry, matched: entry.markers.filter(marker =>
    paths.some(file => marker.startsWith(".") ? file.endsWith(marker) : file === marker)) }))
    .filter(entry => entry.matched.length && (entry.stack !== "laravel" || entry.matched.includes("artisan")))
    .sort((a, b) => b.matched.length - a.matched.length);
  const entry = candidates[0];
  const uiSuite = input.uploads.some(file => /\.side$|\.spec\.ts$/i.test(file));
  const recommendation = entry && entry.matched.length !== candidates[1]?.matched.length ? entry : undefined;
  return { stack: recommendation?.stack ?? "unknown",
    ...(recommendation && { playbook: recommendation.playbook, markers: recommendation.matched }),
    ...(recommendation?.alternatives && { alternatives: recommendation.alternatives }),
    parityEngines: [...(uiSuite ? [] : ["spider"]), "stagehand", "jmeter"] };
}
