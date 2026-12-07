// Tests aks runtime secrets.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

const configure = (env: NodeJS.ProcessEnv) => spawnSync("bash", ["-c", `
  set -euo pipefail
  die() { printf '%s\\n' "$*" >&2; exit 1; }
  k() {
    if [[ $1 == create ]]; then cat >/dev/null
    elif [[ $3 == console-oidc ]]; then echo secret/console-oidc
    fi
  }
  secret_manifest() {
    printf '%s\\n' "manifest: $*"
    case "$1" in
      runtime-db) [[ $# == 2 && $2 == TF4_DATABASE_URL ]];;
      tf4-llm) [[ "$CODEX_API_KEY" == "$AI_API_KEY" && $# == 4 ]];;
    esac
  }
  source infra/aks/runtime-secrets.sh
  configure_runtime_secrets
`], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });

test("AKS runtime Secrets are separate and an existing Secret is not rotated", () => {
  const result = configure({
    TF4_DATABASE_URL: "postgresql://runtime@db.example.invalid/runtime",
    TF4_CONSOLE_OIDC_ISSUER: "https://issuer.example.invalid/realms/tf4",
    TF4_CONSOLE_PUBLIC_URL: "https://console.example.invalid",
    TF4_CONSOLE_OIDC_CLIENT_ID: "tf4-console",
    TF4_CONSOLE_OIDC_CLIENT_SECRET: "FAKE-KEY-FOR-TESTING",
    TF4_CONSOLE_OIDC_SCOPES: "openid profile",
    TF4_CONSOLE_OIDC_ROLE_CLAIMS: "groups",
    TF4_CONSOLE_OIDC_ROLE_MAP: '{"operator":["example-project-user"]}',
    AI_API_KEY: "FAKE-KEY-FOR-TESTING",
    AI_BASE_URL: "https://model.example.invalid",
    AI_MODEL: "test-model",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, [
    "Retained existing Secret: console-oidc",
    "Created Secret: runtime-db",
    "Created Secret: tf4-llm",
    "",
  ].join("\n"));
});

test("AKS runtime Secret configuration fails before creating anything when inputs are missing", () => {
  const result = configure({});
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "Set TF4_DATABASE_URL via the environment.\n");
  assert.equal(result.stdout, "");
});
