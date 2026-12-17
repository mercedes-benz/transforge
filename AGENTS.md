<!-- Gives contributors and coding agents the repository's development rules. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# TransForge 4

- `docker compose -f infra/compose.yaml up -d` (Postgres for DBOS), then `npm run typecheck` and `npm run lint`.
- Keep files under 300 lines. No game/project names in `src/`: project facts go in `projects/`, technology knowledge in `playbooks/`.
- Agents run only as Crossplane-managed containers: `bash infra/kind/up.sh`, `bash images/build.sh codex fake`, `bash infra/kind/secret.sh`. No local `codex exec`.
- Never print, log or commit `.env.local` values. Codex gets its key only from the K8s Secret `tf4-llm` inside the container.
- AKS: never apply the AgentRun workspace composition with `--force-conflicts`; it drops the model-proxy and Git egress patch. If it happens, restore it with `TF4_CODEX_MODEL_HOSTS=<model host> node infra/aks/render-git-egress-proxy.mjs agent transforge4 agentrun-aks-workspace` and apply the resulting JSON patch.
