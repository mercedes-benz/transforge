// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const apache = "Generic Apache-2.0 text, without a named copyright holder for this package.";
const blueOak = "Generic Blue Oak 1.0.0 text, without a named copyright holder.";
const mit = "MIT permission text, without a copyright attribution in the shipped license or README.";
const binary = "Platform-specific binary package; its tarball has no license, notice or README attribution.";

export const exceptions = {
  "@esbuild/linux-x64@0.28.2": binary,
  "@eslint/config-array@0.23.7": apache,
  "@eslint/config-helpers@0.7.0": apache,
  "@eslint/core@1.2.1": apache,
  "@eslint/object-schema@3.0.5": apache,
  "@eslint/plugin-kit@0.7.3": apache,
  "@gorules/zen-engine-linux-x64-gnu@2.1.12": binary,
  "@gorules/zen-engine-linux-x64-musl@2.1.12": binary,
  "@gorules/zen-engine-wasm32-wasip1@2.1.12": "WASM distribution has no license or notice file; its README has no copyright attribution.",
  "@humanfs/core@0.19.2": apache,
  "@humanfs/node@0.16.8": apache,
  "@humanfs/types@0.15.0": "README declares Apache-2.0 but contains no license text or attribution.",
  "@humanwhocodes/module-importer@1.0.1": apache,
  "@humanwhocodes/retry@0.4.3": apache,
  "@isaacs/nonrecursive-glob-match@1.1.0": blueOak,
  "@napi-rs/async-runtime@0.2.0": "Published JavaScript and declarations have no copyright attribution; no license or notice file is shipped.",
  "@napi-rs/wasm-runtime@1.2.7": "Published JavaScript and README have no copyright attribution; no license or notice file is shipped.",
  "glob@15.0.2": blueOak,
  "json-stable-stringify-without-jsonify@1.0.1": mit,
  "lru-cache@11.5.4": blueOak,
  "minimatch@11.0.10": blueOak,
  "minimist@1.2.8": mit,
  "minipass-flush@1.0.7": blueOak,
  "minipass@7.1.3": blueOak,
  "path-scurry@4.1.1": blueOak,
  "ts-api-utils@2.5.0": mit,
  "typescript@6.0.3": "Generic Apache-2.0 license; ThirdPartyNoticeText.txt credits bundled third parties, not TypeScript.",
  "wordwrap@1.0.0": mit,
};
