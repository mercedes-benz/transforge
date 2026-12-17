// Implements verify image builder.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { dependencyNames, dotnetDependencyNames, mavenMirrorSettings, offlineMavenMiss } from "../../images/shared/enterprise-build.mjs";
import { writeJson } from "../engine/fsutil.ts";
import { cacheKeys, buildCacheSettings, type CacheReceipt } from "./build-cache.ts";
import { cacheMountReady, planBuildCache, restoreHits, reuseEnvironment, storeBuilt } from "./build-cache-pod.ts";
import { pinnedImage, importVerifierImage, VerifyNamespace } from "./verify-kind.ts";
import { cachedMavenVersions, mavenCacheCatalog } from "./maven-cache.ts";
import { migrationContractAdvice } from "./deployment-failure.ts";
import { backendHasDatasource, MigrationContractError, migrationFiles } from "./migration-sources.ts";
import { checkNpmLockfile, npmErrorDiagnostics } from "./npm-lockfile.ts";
import { npmCacheCatalog, npmOfflineMiss } from "./npm-cache.ts";
import { aksVerifier, candidateRepository, publishVerifierImage } from "./verify-registry.ts";
import { webAssetCheck } from "./verify-web-assets.ts";
import { buildDiagnostics, compilerDiagnostics, dotnetBuildDiagnostics, nativeModuleMiss, type BuildDiagnostic } from "./build-diagnostics.ts";
import { backendLayout, type BackendTarget } from "../playbook/target-stack.ts";
import { dotnetBuilderScript, dotnetBuildStages, dotnetPackagerScript, nugetConfig, offlineNugetMessage, offlineNugetMiss } from "./verify-dotnet-builder.ts";

const run = promisify(execFile);
const maxSource = 100_000_000;
const maxJar = 150_000_000;
const maxImage = 400_000_000;
const maxOfflineCache = 300_000_000;
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const imageDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
/** Verify Builder Settings. */
export const verifyBuilderSettings = z.strictObject({
  builder: pinnedImage, packager: pinnedImage, mavenMirror: z.string().url(),
  dotnetBuilder: pinnedImage.optional(), nugetMirror: z.string().url().optional(),
});
type Settings = z.infer<typeof verifyBuilderSettings>;
const runId = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/);
/** Describes enterprise Build. */
export type EnterpriseBuild =
  | { passed: true; dependencies: string[]; failures: [] }
  | { passed: false; failures: string[]; diagnostics?: BuildDiagnostic[]; compilation?: BuildDiagnostic[]; blocked?: string };
type CandidateBuild = (Extract<EnterpriseBuild, { passed: true }> & { image: string; imageDigest: string; cache?: CacheReceipt }) |
  Extract<EnterpriseBuild, { passed: false }>;

const cachedReceipt = z.object({
  candidateSha: sha, passed: z.literal(true), dependencies: z.array(z.string()),
  failures: z.tuple([]), image: pinnedImage, imageDigest, runTests: z.boolean().optional(), backend: z.literal("aspnet-core").optional(),
});

/** Returns configured Verify Builder. */
export function configuredVerifyBuilder(runsRoot: string, config?: Settings) {
  const input = config ? { builder: config.builder, packager: config.packager, mavenMirror: config.mavenMirror,
    dotnetBuilder: config.dotnetBuilder, nugetMirror: config.nugetMirror } :
    { builder: process.env.TF4_VERIFY_BUILDER_IMAGE, packager: process.env.TF4_VERIFY_PACKAGER_IMAGE, mavenMirror: process.env.TF4_VERIFY_MAVEN_MIRROR,
      dotnetBuilder: process.env.TF4_VERIFY_DOTNET_BUILDER_IMAGE, nugetMirror: process.env.TF4_VERIFY_NUGET_MIRROR };
  if (Object.values(input).every(value => value === undefined)) return;
  const settings = verifyBuilderSettings.parse(input);
  return async (request: { runId: string; candidateSha: string; runTests?: boolean; backend?: BackendTarget; buildCache?: { project: string } }): Promise<CandidateBuild> => {
    const runDir = path.join(runsRoot, runId.parse(request.runId));
    const receiptFile = path.join(runDir, "receipts", "image-build", `${sha.parse(request.candidateSha)}.json`);
    const cached = cachedReceipt.safeParse(await readFile(receiptFile, "utf8").then(JSON.parse, () => undefined));
    if (cached.success && cached.data.candidateSha === request.candidateSha && Boolean(cached.data.runTests) === Boolean(request.runTests) &&
        (cached.data.backend ?? "spring-boot") === (request.backend ?? "spring-boot")) {
      const { passed, dependencies, failures, image, imageDigest: digest } = cached.data;
      return { passed, dependencies, failures, image, imageDigest: digest };
    }
    const target = aksVerifier();
    const result = await buildVerifierImage({ candidateSha: request.candidateSha, targetDir: path.join(runDir, "target"),
      runTests: request.runTests, backend: request.backend, buildCache: request.buildCache }, settings, target);
    if (result.passed) await writeJson(receiptFile,
      { runId: request.runId, candidateSha: request.candidateSha, cluster: target?.context ?? "kind-tf4-verify",
        verifier: "crossplane-kubernetes", ...(request.runTests && { runTests: true }), ...(request.backend === "aspnet-core" && { backend: request.backend }), ...result });
    return result;
  };
}

export const builder = `set -eu
mkdir -p /work/source
cat > /work/check-web-assets.mjs <<'TF4_WEB_ASSETS'
${webAssetCheck}TF4_WEB_ASSETS
while [ ! -f /work/input-ready ]; do sleep 1; done
sh -ec '
  cd /work/source/backend
  if [ -n "$TF4_MAVEN_OFFLINE" ]; then
    echo maven-dependency-resolution > /work/stage
    mvn -B -o -Dmaven.repo.local=/work/.m2/repository \${TF4_CACHE_MOUNT:+-Dmaven.repo.local.tail=/cache/m2/repository} -s /work/settings.xml org.apache.maven.plugins:maven-dependency-plugin:3.8.1:resolve
  fi
  cd ../web
  if [ "$TF4_WEB_REUSE" != "1" ]; then
    echo npm-installation > /work/stage
    set --
    if [ "$TF4_NPM_PROXY_CACHE" = "1" ]; then
      set -- --registry=http://tf4-npm-proxy.transforge4.svc.cluster.local:4873/ --replace-registry-host=always
    fi
    npm ci --offline --ignore-scripts --no-fund --no-audit "$@"
    echo npm-dependency-tree > /work/stage
    npm ls --all --long --json > /work/npm.json
  fi
  cd ../backend
  echo maven-dependency-tree > /work/stage
  mvn -B \${TF4_MAVEN_OFFLINE:+-o -Dmaven.repo.local=/work/.m2/repository \${TF4_CACHE_MOUNT:+-Dmaven.repo.local.tail=/cache/m2/repository}} -s /work/settings.xml org.apache.maven.plugins:maven-dependency-plugin:3.8.1:tree -DoutputType=json -DoutputFile=/work/maven.json
  touch /work/trees-ready
  while [ ! -f /work/compile ]; do sleep 1; done
  cd ../web
  if [ "$TF4_WEB_REUSE" != "1" ]; then
    echo npm-build > /work/stage
    npm run build
  fi
  echo web-entrypoint > /work/stage
  test -f dist/index.html
  echo web-asset-paths > /work/stage
  node /work/check-web-assets.mjs
  echo web-assets > /work/stage
  mkdir -p ../backend/src/main/resources/static
  cp -R -- dist/. ../backend/src/main/resources/static/
  cd ../backend
  if [ "$TF4_BACKEND_REUSE" = "1" ]; then
    rm -rf target/classes/static
    find target/classes target/maven-status -exec touch {} +
  fi
  echo maven-package > /work/stage
  mvn -B \${TF4_MAVEN_OFFLINE:+-o -Dmaven.repo.local=/work/.m2/repository \${TF4_CACHE_MOUNT:+-Dmaven.repo.local.tail=/cache/m2/repository}} -s /work/settings.xml -Dproject.build.outputTimestamp=1980-01-01T00:00:02Z -DskipTests="\${TF4_RUN_TESTS_SKIP:-true}" package
  set -- target/*.jar
  test "$#" -eq 1 && test -f "$1" && test ! -L "$1"
  cp -- "$1" /work/app.jar
' > /work/build.log 2>&1 && touch /work/build-ok || touch /work/build-failed
while [ ! -f /work/exit ]; do sleep 1; done
test -f /work/build-ok`;

const packager = `set -eu
mkdir -p /work/layer/app
while [ ! -f /work/input-ready ]; do sleep 1; done
mv /work/app.jar /work/layer/app/app.jar
chmod 0644 /work/layer/app/app.jar
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf /work/app.tar -C /work/layer app
regctl image mod ocidir:///base:jre --create ocidir:///work/candidate:run \\
  --layer-add tar=/work/app.tar --config-entrypoint '["java","-jar","/app/app.jar"]' --config-cmd "" \\
  --env SERVER_PORT=8080 --label "org.opencontainers.image.revision=$CANDIDATE_SHA" > /work/package.log
regctl image digest ocidir:///work/candidate:run > /work/digest
regctl image export ocidir:///work/candidate:run --name "$OUTPUT_IMAGE:run" /work/image.tar
touch /work/packaged
while [ ! -f /work/exit ]; do sleep 1; done`;

const waitFor = (path: string, reject?: string) =>
  ["sh", "-c", `while [ ! -f "$1" ]; do [ -z "$2" ] || [ ! -f "$2" ] || exit 1; sleep 1; done`, "tf4", path, reject ?? ""];
const receive = (file: string) => ["sh", "-c", 'umask 077; cat > "$1"', "tf4", file];
async function copyOfflineCache(cluster: VerifyNamespace, pod: string, source: string, destination: string) {
  const { stdout } = await run("tar", ["-czf", "-", "-C", source, "."],
    { encoding: "buffer", maxBuffer: maxOfflineCache, timeout: 60_000 });
  await cluster.exec(pod, ["mkdir", "-p", destination]);
  await cluster.exec(pod, ["tar", "-xzf", "-", "--no-same-owner", "-C", destination], stdout);
}
const buildStages = new Map([
  ["npm-installation", "npm installation"], ["npm-dependency-tree", "npm dependency tree"],
  ["maven-dependency-tree", "Maven dependency tree"], ["npm-build", "npm build"], ["maven-package", "Maven package"],
  ["maven-dependency-resolution", "Maven offline dependency resolution"],
]);

/** Rejects a database-backed candidate without committed versioned migrations before an image is built. */
async function migrationContract(root: string, revision: string, backend: BackendTarget): Promise<Extract<CandidateBuild, { passed: false }> | undefined> {
  const dir = backendLayout[backend].migrations;
  if (!await backendHasDatasource(root, revision, backend)) return;
  try { await migrationFiles(root, revision, dir); } catch (error) {
    if (!(error instanceof MigrationContractError)) throw error;
    return { passed: false, failures: [error.message], diagnostics: [{ file: dir, message: `${migrationContractAdvice} ${error.message}` }] };
  }
}

/** Build Verifier Image. */
export async function buildVerifierImage(input: { candidateSha: string; targetDir: string; runTests?: boolean; backend?: BackendTarget; buildCache?: { project: string } }, settings: Settings,
  target = aksVerifier()): Promise<CandidateBuild> {
  const candidateSha = sha.parse(input.candidateSha);
  const base = candidateRepository(candidateSha, target?.host);
  const { builder: javaBuilderImage, packager: packagerImage, mavenMirror, dotnetBuilder, nugetMirror } = verifyBuilderSettings.parse(settings);
  const dotnet = input.backend === "aspnet-core";
  const nugetCache = dotnet ? process.env.TF4_VERIFY_NUGET_OFFLINE_CACHE : undefined;
  if (dotnet && !dotnetBuilder) return { passed: false, failures: ["The .NET verifier builder image is not configured (TF4_VERIFY_DOTNET_BUILDER_IMAGE)."] };
  if (dotnet && !nugetCache && !nugetMirror)
    return { passed: false, failures: ["No NuGet source is configured (TF4_VERIFY_NUGET_OFFLINE_CACHE or TF4_VERIFY_NUGET_MIRROR)."] };
  const builderImage = dotnet ? dotnetBuilder! : javaBuilderImage;
  const contract = await migrationContract(input.targetDir, candidateSha, input.backend ?? "spring-boot");
  if (contract) return contract;
  const { stdout: snapshot } = await run("git", ["archive", "--format=tar", candidateSha, "--", "backend", "web"],
    { cwd: input.targetDir, encoding: "buffer", maxBuffer: maxSource, timeout: 30_000 });
  const cluster = VerifyNamespace.candidate(target);
  const offlineCache = dotnet ? undefined : process.env.TF4_VERIFY_MAVEN_OFFLINE_CACHE;
  const npmCache = process.env.TF4_VERIFY_NPM_OFFLINE_CACHE;
  const proxyCache = process.env.TF4_VERIFY_NPM_PROXY_CACHE === "1";
  if (proxyCache && (!target || !npmCache)) throw new Error("The AKS npm proxy cache requires a configured offline cache and AKS verifier.");
  const cacheVolume = input.buildCache && !dotnet && target ? buildCacheSettings().cacheVolume : undefined;
  const plan = input.buildCache && !dotnet ? await planBuildCache(input.buildCache.project, cacheKeys({ targetDir: input.targetDir, candidateSha, builderImage,
    npmCatalog: npmCache ? await npmCacheCatalog(npmCache) : "", mavenCatalog: offlineCache ? await mavenCacheCatalog(offlineCache) : "" })) : undefined;
  try {
    await cluster.create();
    if (dotnet ? !nugetCache : !offlineCache) await cluster.allowEgressToMirror("candidate-build", new URL(dotnet ? nugetMirror! : mavenMirror));
    const build = await cluster.job("candidate-build", builderImage, dotnet ? dotnetBuilderScript : builder, {
      ...(offlineCache && { TF4_MAVEN_OFFLINE: "1" }), ...(proxyCache && { TF4_NPM_PROXY_CACHE: "1" }),
      ...(input.runTests && { TF4_RUN_TESTS_SKIP: "false" }), ...reuseEnvironment(plan),
      ...(cacheVolume && offlineCache && { TF4_CACHE_MOUNT: "1" }),
    }, { cacheVolume });
    await cluster.exec(build, ["tar", "--extract", "--no-same-owner", "-C", "/work/source"], snapshot);
    if (dotnet) {
      if (npmCache) await copyOfflineCache(cluster, build, path.join(npmCache, "_cacache"), "/work/.npm/_cacache");
      if (nugetCache) await copyOfflineCache(cluster, build, nugetCache, "/work/nuget-feed");
      await cluster.exec(build, receive("/work/NuGet.Config"), Buffer.from(nugetConfig(nugetCache ? "/work/nuget-feed" : nugetMirror!)));
    } else {
      if (cacheVolume) {
        const needed = [...(offlineCache ? ["/cache/m2/repository"] : []), ...(npmCache ? ["/cache/npm/_cacache"] : [])];
        if (!await cacheMountReady(cluster, build, needed)) return { passed: false, failures: ["Isolated enterprise build verification was unavailable."] };
        if (npmCache) await cluster.exec(build, ["sh", "-c", "mkdir -p /work/.npm && cp -R /cache/npm/_cacache /work/.npm/_cacache"]);
      } else {
        if (offlineCache) await copyOfflineCache(cluster, build, offlineCache, "/work/.m2/repository");
        if (npmCache) await copyOfflineCache(cluster, build, path.join(npmCache, "_cacache"), "/work/.npm/_cacache");
      }
      await restoreHits(cluster, build, plan);
      await cluster.exec(build, receive("/work/settings.xml"), Buffer.from(mavenMirrorSettings(mavenMirror, Boolean(offlineCache))));
    }
    await cluster.exec(build, ["touch", "/work/input-ready"]);
    const failure = async (): Promise<Extract<CandidateBuild, { passed: false }>> => {
      const step = await cluster.exec(build, ["cat", "/work/stage"]).then(output => output.toString().trim(), () => undefined);
      if (step === "web-entrypoint") return { passed: false, failures: ["The web build must produce web/dist/index.html and its browser assets."] };
      if (step === "web-asset-paths") return { passed: false, failures: ["The web build must reference non-empty browser assets with relative paths in web/dist/index.html and call API routes without a leading slash so the app works under a path prefix."] };
      if (step === "web-assets") return { passed: false, failures: ["The verifier could not stage the web build assets."] };
      const stage = step && (dotnet ? dotnetBuildStages : buildStages).get(step);
      const failures = [stage ? `${stage} failed.` : "Isolated enterprise build verification was unavailable."];
      const maven = Boolean(stage?.startsWith("Maven"));
      const log = stage && await cluster.exec(build, ["tail", "-c", "65536", "/work/build.log"]).catch(() => undefined);
      const diagnostics = log ? [...buildDiagnostics(log.toString(), maven), ...dotnet ? dotnetBuildDiagnostics(log.toString()) : []] : [];
      const nativeMiss = stage === "npm build" && log ? nativeModuleMiss(log.toString()) : undefined;
      if (nativeMiss) return { passed: false, failures: [...failures, nativeMiss], blocked: nativeMiss };
      const compilation = log && stage ? compilerDiagnostics(log.toString(), stage) : [];
      if (dotnet && nugetCache && stage === "NuGet restore" && log) {
        const missed = offlineNugetMiss(log.toString());
        if (missed) failures.push(await offlineNugetMessage(nugetCache, missed));
      }
      if (stage === "npm installation" && log) {
        const missed = await npmOfflineMiss(log.toString(), npmCache);
        if (missed) failures.push(missed);
        diagnostics.push(...await checkNpmLockfile(input.targetDir, candidateSha), ...npmErrorDiagnostics(log.toString()));
      }
      if (offlineCache && maven && log) {
        const missed = offlineMavenMiss(log.toString());
        if (missed) {
          const [group, artifact, type] = missed.split(":") as [string, string, string];
          const versions = await cachedMavenVersions(offlineCache, group, artifact);
          const cached = versions.filter(item => type === "pom" || item.jar).map(item => item.version);
          failures.push(`Maven offline cache is missing ${missed}.${cached.length ? ` Cached versions of this artifact: ${cached.join(", ")}.` : ""}`);
        }
      }
      return { passed: false, failures, ...(diagnostics.length && { diagnostics }), ...(compilation.length && { compilation }) };
    };
    const ready = (file: string) => cluster.exec(build, waitFor(file, "/work/build-failed")).then(() => true, () => false);
    if (!await ready("/work/trees-ready")) return await failure();
    const [maven, npm] = await Promise.all([dotnet ? "nuget" : "maven", "npm"].map(name => cluster.exec(build, ["cat", `/work/${name}.json`], undefined, 4_000_000)));
    let dependencies: string[];
    try { dependencies = (dotnet ? dotnetDependencyNames : dependencyNames)(JSON.parse(maven!.toString()), JSON.parse(npm!.toString())); }
    catch { return { passed: false, failures: ["Dependency trees could not be verified."] }; }
    await cluster.exec(build, ["touch", "/work/compile"]);
    if (!await ready("/work/build-ok")) return await failure();
    const cache = await storeBuilt(cluster, build, plan);
    const jar = await cluster.exec(build, ["cat", dotnet ? "/work/app.tar" : "/work/app.jar"], undefined, maxJar);
    await cluster.exec(build, ["touch", "/work/exit"]);
    await cluster.command(["wait", "--for=condition=complete", "--timeout=25s", "job/candidate-build"]);
    if (!jar.length) throw new Error(dotnet ? "The build did not provide a published application." : "The build did not provide an executable JAR.");
    const pack = await cluster.job("candidate-package", packagerImage, dotnet ? dotnetPackagerScript : packager, { CANDIDATE_SHA: candidateSha, OUTPUT_IMAGE: base });
    await cluster.exec(pack, receive(dotnet ? "/work/app.tar" : "/work/app.jar"), jar);
    await cluster.exec(pack, ["touch", "/work/input-ready"]);
    await cluster.exec(pack, waitFor("/work/packaged"));
    const digest = imageDigest.parse((await cluster.exec(pack, ["cat", "/work/digest"])).toString().trim());
    const archive = await cluster.exec(pack, ["cat", "/work/image.tar"], undefined, maxImage);
    const image = `${base}@${digest}`;
    if (target) await publishVerifierImage(target.host, candidateSha, digest, archive);
    else await importVerifierImage(image, digest, archive);
    await cluster.exec(pack, ["touch", "/work/exit"]);
    await cluster.command(["wait", "--for=condition=complete", "--timeout=25s", "job/candidate-package"]);
    return { passed: true, dependencies, failures: [], image, imageDigest: digest, ...(input.buildCache && { cache: cache ?? { web: "off", backend: "off" } }) };
  } finally {
    await cluster.close();
  }
}
