<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# Skills

Reusable agent instructions referenced by playbooks. Keep technology guidance separate from run-specific evidence.

Playbooks opt in through `skills: [skill-id]`. Each
`skills/<skill-id>/SKILL.md` begins with Agent Skills YAML frontmatter
containing `name` and `description`. An optional `metadata.trigger`
documents when the skill applies; it does not select it automatically.
Historical run receipts retain their recorded paths.

## Catalog

| Skill | Use it for |
| --- | --- |
| [Source fidelity](source-fidelity-v2/SKILL.md) | Cited behavior and missing source evidence |
| [Java migration](java-migration/SKILL.md) | Incremental Java generation and repair |
| [Dependency pinning](dependency-pinning/SKILL.md) | Approved package versions, lockfiles and offline installs |
| [API wiring](api-wiring/SKILL.md) | Literal routes, dispatch conditions and service/query flow |
| [Verification evidence](verification-evidence/SKILL.md) | Distinguishing changes from independent check results |
| [Escalation](escalation/SKILL.md) | Missing evidence, required approval and human gates |
| [Architecture presentation](architecture-presentation/SKILL.md) | Layout from recorded architecture evidence |

Catalog entries have a numbered workflow, completion checklist and a stop
example. The short [salvage instruction](source-fidelity/SKILL.md) is included
by the salvage template rather than prepended to all turns.
