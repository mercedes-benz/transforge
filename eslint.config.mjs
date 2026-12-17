// Implements eslint config.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import js from "@eslint/js";
import tseslint from "typescript-eslint";
export default tseslint.config(
  { ignores: ["node_modules", "runs", "**/dist/**", "targets/**/backend/target/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ["bin/**/*.mjs", "images/**/*.mjs"], languageOptions: { globals: { process: "readonly", URL: "readonly", setTimeout: "readonly", fetch: "readonly", Buffer: "readonly", document: "readonly" } } },
  { rules: { "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }] } },
);
