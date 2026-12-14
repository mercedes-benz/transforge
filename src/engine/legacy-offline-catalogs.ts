// Loads the offline dependency catalogs and prompt fragments that legacy generation offers to the model.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { ReceiptAsset } from "../agents/assets.ts";
import { catalogSpringBootVersions, mavenCacheCatalog } from "../checks/maven-cache.ts";
import { npmCacheCatalog } from "../checks/npm-cache.ts";
import { nugetCacheCatalog } from "../checks/nuget-cache.ts";
import type { Playbook } from "../playbook/schema.ts";
import { backendTarget } from "../playbook/target-stack.ts";
import { writeContractCatalogs } from "./legacy-slice-workspace.ts";
import { legacyPromptFragment } from "./legacy-prompt-fragments.ts";

/** Reads the offline Maven, NuGet and npm catalogs for the target stack and checks the pinned stack against them. */
export async function offlineCatalogs(targetStack: Playbook["targetStack"], assets?: ReceiptAsset[]) {
  const dotnet = backendTarget(targetStack) === "aspnet-core";
  const mavenCache = dotnet ? undefined : process.env.TF4_VERIFY_MAVEN_OFFLINE_CACHE;
  const cachedDependencies = mavenCache ? await mavenCacheCatalog(mavenCache) : "";
  const nugetCache = dotnet ? process.env.TF4_VERIFY_NUGET_OFFLINE_CACHE : undefined;
  const cachedNuget = nugetCache ? await nugetCacheCatalog(nugetCache) : "";
  const npmCache = process.env.TF4_VERIFY_NPM_OFFLINE_CACHE;
  const cachedNpm = npmCache ? await npmCacheCatalog(npmCache) : "", npmInstructions = cachedNpm ?
    "\n" + await legacyPromptFragment("legacy-npm-catalog", assets) : "";
  if (targetStack && "springBoot" in targetStack && mavenCache && !catalogSpringBootVersions(cachedDependencies).includes(targetStack.springBoot))
    throw new Error(`Playbook Spring Boot ${targetStack.springBoot} is unavailable in the offline Maven catalog.`);
  if (targetStack && npmCache && ["react", "react-dom"].some(name =>
    !cachedNpm.split("\n").find(row => row.startsWith(name + ": "))?.slice(name.length + 2).split(", ").includes(targetStack.react)))
    throw new Error(`Playbook React ${targetStack.react} is unavailable in the offline npm catalog.`);
  return {
    cachedDependencies, cachedNpm, npmInstructions,
    /** Fragment appended to the generation prompt. */
    planInstructions: async () => cachedDependencies ? "\n\n" + await legacyPromptFragment("legacy-maven-plan", assets) :
      cachedNuget ? "\n\n" + await legacyPromptFragment("legacy-nuget-plan", assets) : "",
    /** Fragment appended to unscoped wave repair prompts. */
    repairInstructions: async () => cachedDependencies ? "\n" + await legacyPromptFragment("legacy-maven-repair", assets) :
      cachedNuget ? "\n" + await legacyPromptFragment("legacy-nuget-repair", assets) : "",
    /** Mounts the catalogs under `contract/`; `maven: false` skips the Maven catalog. */
    mount: (input: string, maven = true) => writeContractCatalogs(input, maven ? cachedDependencies : "", cachedNpm, cachedNuget),
  };
}
