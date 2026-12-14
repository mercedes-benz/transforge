// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const apache = "Generic Apache-2.0 text, without a named copyright holder for this package.";
const blueOak = "Generic Blue Oak 1.0.0 text, without a named copyright holder.";
const mit = "MIT permission text, without a copyright attribution in the shipped license or README.";
const binary = "Platform-specific binary package; its tarball has no license, notice or README attribution.";
const aws = "Upstream aws-sdk-js-v3 LICENSE (v3.1175.0): Copyright 2018 Amazon.com, Inc. or its affiliates. All Rights Reserved.";

export const exceptions = {
  "@aws-sdk/credential-provider-http@3.972.90": aws,
  "@aws-sdk/credential-provider-login@3.972.95": aws,
  "@aws-sdk/nested-clients@3.998.6": aws,
  "@aws/lambda-invoke-store@0.3.0": "Upstream NOTICE (4b2c7152b3f48975059585a09a59c8007ab008fa): Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.",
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
  "@nats-io/jetstream@3.5.0": apache,
  "@nats-io/nats-core@3.5.0": apache,
  "@nats-io/nkeys@2.1.0": apache,
  "@napi-rs/async-runtime@0.2.0": "Published JavaScript and declarations have no copyright attribution; no license or notice file is shipped.",
  "@napi-rs/wasm-runtime@1.2.7": "Published JavaScript and README have no copyright attribution; no license or notice file is shipped.",
  "@nodable/entities@3.1.0": "Upstream MIT LICENSE (ac48e7ea591da372be023a481875c747535812b3): Copyright (c) 2026 Nodable.",
  "flatbuffers@25.9.23": "Shipped Apache-2.0 LICENSE has no named copyright holder. Upstream src/idl_parser.cpp (187240970746d00bbd26b0f5873ed54d2477f9f3): Copyright 2014 Google Inc. All rights reserved.",
  "glob@15.0.2": blueOak,
  "json-stable-stringify-without-jsonify@1.0.1": mit,
  "lru-cache@11.5.4": blueOak,
  "minimatch@11.0.10": blueOak,
  "minimist@1.2.8": mit,
  "minipass-flush@1.0.7": blueOak,
  "minipass@7.1.3": blueOak,
  "path-scurry@4.1.1": blueOak,
  "path-expression-matcher@1.6.2": "Shipped and upstream MIT LICENSE (0326c2e78b7dc9b5e3e04a580ce2de7f428f1672): Copyright (c) 2024 (holder not named). Package manifest credits author Amit Gupta.",
  "ts-api-utils@2.5.0": mit,
  "tweetnacl@1.0.3": "Shipped LICENSE is the Unlicense public-domain dedication, without a copyright holder.",
  "typescript@6.0.3": "Generic Apache-2.0 license; ThirdPartyNoticeText.txt credits bundled third parties, not TypeScript.",
  "wordwrap@1.0.0": mit,
};
