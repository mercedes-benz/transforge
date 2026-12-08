<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# Skills

Reusable agent instructions referenced by playbooks. Keep technology guidance separate from run-specific evidence.

Playbooks opt in through `skills: [skill-id]`. Each selected `skills/<skill-id>.md`
starts with YAML frontmatter containing `name` (the ID), `description` and
`trigger`. Triggers document when the skill applies; they do not select it
automatically. Existing agent-defined skills and recorded paths are unchanged.

## Catalog

| Skill | Use it for |
| --- | --- |
| [Source fidelity](source-fidelity-v2.md) | Cited behavior and missing source evidence |
| [Java migration](java-migration.md) | Incremental Java generation and repair |
| [Dependency pinning](dependency-pinning.md) | Approved package versions, lockfiles and offline installs |
| [API wiring](api-wiring.md) | Literal routes, dispatch conditions and service/query flow |
| [Verification evidence](verification-evidence.md) | Distinguishing changes from independent check results |
| [Escalation](escalation.md) | Missing evidence, required approval and human gates |

Catalog entries have a numbered workflow, completion checklist and a stop
example. The original `source-fidelity.md` remains available to existing receipts.
