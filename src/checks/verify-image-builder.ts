// Implements verify image builder.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { dependencyNames, mavenMirrorSettings, offlineMavenMiss } from "../../images/shared/enterprise-build.mjs";
import { writeJson } from "../engine/fsutil.ts";
import { pinnedImage, importVerifierImage, VerifyNamespace } from "./verify-kind.ts";
import { cachedMavenVersions } from "./maven-cache.ts";
import { npmOfflineMiss } from "./npm-cache.ts";
import { aksVerifier, candidateRepository, publishVerifierImage } from "./verify-registry.ts";
import { buildDiagnostics, compilerDiagnostics, type BuildDiagnostic } from "./build-diagnostics.ts";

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
});
type Settings = z.infer<typeof verifyBuilderSettings>;
const runId = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/);
/** Describes enterprise Build. */
export type EnterpriseBuild =
  | { passed: true; dependencies: string[]; failures: [] }
  | { passed: false; failures: string[]; diagnostics?: BuildDiagnostic[]; compilation?: BuildDiagnostic[] };
type CandidateBuild = (Extract<EnterpriseBuild, { passed: true }> & { image: string; imageDigest: string }) |
  Extract<EnterpriseBuild, { passed: false }>;

/** Returns configured Verify Builder. */
export function configuredVerifyBuilder(runsRoot: string, config?: Settings) {
  const input = config ? { builder: config.builder, packager: config.packager, mavenMirror: config.mavenMirror } :
    { builder: process.env.TF4_VERIFY_BUILDER_IMAGE, packager: process.env.TF4_VERIFY_PACKAGER_IMAGE, mavenMirror: process.env.TF4_VERIFY_MAVEN_MIRROR };
  if (Object.values(input).every(value => value === undefined)) return;
  const settings = verifyBuilderSettings.parse(input);
  return async (request: { runId: string; candidateSha: string; runTests?: boolean }): Promise<CandidateBuild> => {
    const runDir = path.join(runsRoot, runId.parse(request.runId));
    const target = aksVerifier();
    const result = await buildVerifierImage({ candidateSha: request.candidateSha, targetDir: path.join(runDir, "target"),
      runTests: request.runTests }, settings, target);
    if (result.passed) await writeJson(path.join(runDir, "receipts", "image-build", `${request.candidateSha}.json`),
      { runId: request.runId, candidateSha: request.candidateSha, cluster: target?.context ?? "kind-tf4-verify",
        verifier: "crossplane-kubernetes", ...result });
    return result;
  };
}

const builder = `set -eu
mkdir -p /work/source
while [ ! -f /work/input-ready ]; do sleep 1; done
sh -ec '
  cd /work/source/backend
  if [ -n "$TF4_MAVEN_OFFLINE" ]; then
    echo maven-dependency-resolution > /work/stage
    mvn -B -o -Dmaven.repo.local=/work/.m2/repository -s /work/settings.xml org.apache.maven.plugins:maven-dependency-plugin:3.8.1:resolve
  fi
  cd ../web
  echo npm-installation > /work/stage
  set --
  if [ "$TF4_NPM_PROXY_CACHE" = "1" ]; then
    set -- --registry=http://tf4-npm-proxy.transforge4.svc.cluster.local:4873/ --replace-registry-host=always
  fi
  npm ci --offline --ignore-scripts --no-fund --no-audit "$@"
  echo npm-dependency-tree > /work/stage
  npm ls --all --long --json > /work/npm.json
  cd ../backend
  echo maven-dependency-tree > /work/stage
  mvn -B \${TF4_MAVEN_OFFLINE:+-o -Dmaven.repo.local=/work/.m2/repository} -s /work/settings.xml org.apache.maven.plugins:maven-dependency-plugin:3.8.1:tree -DoutputType=json -DoutputFile=/work/maven.json
  touch /work/trees-ready
  while [ ! -f /work/compile ]; do sleep 1; done
  cd ../web
  echo npm-build > /work/stage
  npm run build
  test -f dist/index.html
  mkdir -p ../backend/src/main/resources/static
  cp -R -- dist/. ../backend/src/main/resources/static/
  cd ../backend
  echo maven-package > /work/stage
  mvn -B \${TF4_MAVEN_OFFLINE:+-o -Dmaven.repo.local=/work/.m2/repository} -s /work/settings.xml -DskipTests="\${TF4_RUN_TESTS_SKIP:-true}" package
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

/** Build Verifier Image. */
export async function buildVerifierImage(input: { candidateSha: string; targetDir: string; runTests?: boolean }, settings: Settings,
  target = aksVerifier()): Promise<CandidateBuild> {
  const candidateSha = sha.parse(input.candidateSha);
  const base = candidateRepository(candidateSha, target?.host);
  const { builder: builderImage, packager: packagerImage, mavenMirror } = verifyBuilderSettings.parse(settings);
  const { stdout: snapshot } = await run("git", ["archive", "--format=tar", candidateSha, "--", "backend", "web"],
    { cwd: input.targetDir, encoding: "buffer", maxBuffer: maxSource, timeout: 30_000 });
  const cluster = VerifyNamespace.candidate(target);
  const offlineCache = process.env.TF4_VERIFY_MAVEN_OFFLINE_CACHE;
  const npmCache = process.env.TF4_VERIFY_NPM_OFFLINE_CACHE;
  const proxyCache = process.env.TF4_VERIFY_NPM_PROXY_CACHE === "1";
  if (proxyCache && (!target || !npmCache)) throw new Error("The AKS npm proxy cache requires a configured offline cache and AKS verifier.");
  try {
    await cluster.create();
    if (!offlineCache) await cluster.allowEgressToMirror("candidate-build", new URL(mavenMirror));
    const build = await cluster.job("candidate-build", builderImage, builder, {
      ...(offlineCache && { TF4_MAVEN_OFFLINE: "1" }), ...(proxyCache && { TF4_NPM_PROXY_CACHE: "1" }),
      ...(input.runTests && { TF4_RUN_TESTS_SKIP: "false" }),
    });
    await cluster.exec(build, ["tar", "--extract", "--no-same-owner", "-C", "/work/source"], snapshot);
    if (offlineCache) await copyOfflineCache(cluster, build, offlineCache, "/work/.m2/repository");
    if (npmCache) await copyOfflineCache(cluster, build, path.join(npmCache, "_cacache"), "/work/.npm/_cacache");
    await cluster.exec(build, receive("/work/settings.xml"), Buffer.from(mavenMirrorSettings(mavenMirror, Boolean(offlineCache))));
    await cluster.exec(build, ["touch", "/work/input-ready"]);
    const failure = async (): Promise<Extract<CandidateBuild, { passed: false }>> => {
      const stage = await cluster.exec(build, ["cat", "/work/stage"]).then(output => buildStages.get(output.toString().trim()), () => undefined);
      const failures = [stage ? `${stage} failed.` : "Isolated enterprise build verification was unavailable."];
      const maven = Boolean(stage?.startsWith("Maven"));
      const log = stage && await cluster.exec(build, ["tail", "-c", "65536", "/work/build.log"]).catch(() => undefined);
      const diagnostics = log ? buildDiagnostics(log.toString(), maven) : [];
      const compilation = log && stage ? compilerDiagnostics(log.toString(), stage) : [];
      if (stage === "npm installation" && log) {
        const missed = await npmOfflineMiss(log.toString(), npmCache);
        if (missed) failures.push(missed);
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
    const [maven, npm] = await Promise.all(["maven", "npm"].map(name => cluster.exec(build, ["cat", `/work/${name}.json`], undefined, 4_000_000)));
    let dependencies: string[];
    try { dependencies = dependencyNames(JSON.parse(maven!.toString()), JSON.parse(npm!.toString())); }
    catch { return { passed: false, failures: ["Dependency trees could not be verified."] }; }
    await cluster.exec(build, ["touch", "/work/compile"]);
    if (!await ready("/work/build-ok")) return await failure();
    const jar = await cluster.exec(build, ["cat", "/work/app.jar"], undefined, maxJar);
    await cluster.exec(build, ["touch", "/work/exit"]);
    await cluster.command(["wait", "--for=condition=complete", "--timeout=25s", "job/candidate-build"]);
    if (!jar.length) throw new Error("The build did not provide an executable JAR.");
    const pack = await cluster.job("candidate-package", packagerImage, packager, { CANDIDATE_SHA: candidateSha, OUTPUT_IMAGE: base });
    await cluster.exec(pack, receive("/work/app.jar"), jar);
    await cluster.exec(pack, ["touch", "/work/input-ready"]);
    await cluster.exec(pack, waitFor("/work/packaged"));
    const digest = imageDigest.parse((await cluster.exec(pack, ["cat", "/work/digest"])).toString().trim());
    const archive = await cluster.exec(pack, ["cat", "/work/image.tar"], undefined, maxImage);
    const image = `${base}@${digest}`;
    if (target) await publishVerifierImage(target.host, candidateSha, digest, archive);
    else await importVerifierImage(image, digest, archive);
    await cluster.exec(pack, ["touch", "/work/exit"]);
    await cluster.command(["wait", "--for=condition=complete", "--timeout=25s", "job/candidate-package"]);
    return { passed: true, dependencies, failures: [], image, imageDigest: digest };
  } finally {
    await cluster.close();
  }
}
