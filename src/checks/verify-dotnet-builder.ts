// Defines the isolated .NET build and packaging scripts and their failure mapping.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { nugetCacheVersions } from "./nuget-cache.ts";
import { webAssetCheck } from "./verify-web-assets.ts";

/** Names the builder stages that map to build failures. */
export const dotnetBuildStages = new Map([
  ["nuget-restore", "NuGet restore"], ["npm-installation", "npm installation"], ["npm-dependency-tree", "npm dependency tree"],
  ["nuget-dependency-tree", "NuGet dependency tree"], ["npm-build", "npm build"], ["dotnet-test", "dotnet test"], ["dotnet-publish", "dotnet publish"],
]);

/** Returns the NuGet.Config that allows exactly one package source. */
export function nugetConfig(source: string) {
  const escaped = source.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
  return `<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <packageSources>\n    <clear />\n    <add key="verifier" value="${escaped}" />\n  </packageSources>\n</configuration>\n`;
}

/** Returns the isolated build script. */
export const dotnetBuilderScript = `set -eu
mkdir -p /work/source
cat > /work/check-web-assets.mjs <<'TF4_WEB_ASSETS'
${webAssetCheck}TF4_WEB_ASSETS
while [ ! -f /work/input-ready ]; do sleep 1; done
sh -ec '
  export NUGET_PACKAGES=/work/.nuget/packages
  cd /work/source/backend
  echo nuget-restore > /work/stage
  dotnet restore Backend.csproj --locked-mode --configfile /work/NuGet.Config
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
  echo nuget-dependency-tree > /work/stage
  dotnet list Backend.csproj package --include-transitive --format json > /work/nuget.json
  touch /work/trees-ready
  while [ ! -f /work/compile ]; do sleep 1; done
  cd ../web
  echo npm-build > /work/stage
  npm run build
  echo web-entrypoint > /work/stage
  test -f dist/index.html
  echo web-asset-paths > /work/stage
  node /work/check-web-assets.mjs
  echo web-assets > /work/stage
  mkdir -p ../backend/wwwroot
  cp -R -- dist/. ../backend/wwwroot/
  cd ../backend
  if [ "\${TF4_RUN_TESTS_SKIP:-true}" = "false" ]; then
    echo dotnet-test > /work/stage
    find tests -name "*.csproj" -type f 2>/dev/null | sort | while read -r project; do
      dotnet restore "$project" --configfile /work/NuGet.Config
      dotnet test "$project" --no-restore
    done
  fi
  echo dotnet-publish > /work/stage
  dotnet publish Backend.csproj -c Release --no-restore -o /work/publish -p:UseAppHost=false -p:Deterministic=true -p:ContinuousIntegrationBuild=true
  test -f /work/publish/Conversion.Backend.dll
  tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf /work/app.tar -C /work/publish .
' > /work/build.log 2>&1 && touch /work/build-ok || touch /work/build-failed
while [ ! -f /work/exit ]; do sleep 1; done
test -f /work/build-ok`;

/** Returns the packaging script that layers the published application on the ASP.NET base image. */
export const dotnetPackagerScript = `set -eu
mkdir -p /work/layer/app
while [ ! -f /work/input-ready ]; do sleep 1; done
tar -xf /work/app.tar --no-same-owner -C /work/layer/app
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf /work/app.tar -C /work/layer app
regctl image mod ocidir:///base:aspnet --create ocidir:///work/candidate:run \\
  --layer-add tar=/work/app.tar --config-entrypoint '["dotnet","/app/Conversion.Backend.dll"]' --config-cmd "" --workdir /app \\
  --env ASPNETCORE_URLS=http://+:8080 --label "org.opencontainers.image.revision=$CANDIDATE_SHA" > /work/package.log
regctl image digest ocidir:///work/candidate:run > /work/digest
regctl image export ocidir:///work/candidate:run --name "$OUTPUT_IMAGE:run" /work/image.tar
touch /work/packaged
while [ ! -f /work/exit ]; do sleep 1; done`;

/** Returns the package id that an offline NuGet restore could not find. */
export const offlineNugetMiss = (log: string) =>
  /\berror NU110[123]: Unable to find package ([A-Za-z0-9][\w.-]{0,127})\b/.exec(log)?.[1];

/** Describes the cached versions of a package that the offline feed lacks in the requested range. */
export async function offlineNugetMessage(feed: string, id: string) {
  const versions = (await nugetCacheVersions(feed).catch(() => new Map<string, string[]>())).get(id.toLowerCase()) ?? [];
  return `NuGet offline cache is missing ${id}.${versions.length ? ` Cached versions of this package: ${versions.join(", ")}.` : ""}`;
}
