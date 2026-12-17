<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# BookStack: authenticated Books architecture

The evidence is the approved Step 5 freeze from run `bookstack-1796924861830`
(`482312e33ce605f142ecc3a63ad96f8735783bdb5ae9eaed68188b87b617f9f9`),
inventory `71c055ce39211dcc6b97976f1709907c5a66ca2f370353d83f85733d1f5e1acf`,
and the `laravel-to-spring-boot-react` target stack. The reviewed scope is
the authenticated `GET /books` action and its `#main-content` screen
(2 of 459 entries). The frozen baseline digest is
`d9c2fc11bc74f4b7e8a5a6b43ee19ab51bc49e3528f833d2e7688ececc7b8ffb`.
The scoped schema covers ENTITIES, IMAGES, JOINT_PERMISSIONS, PERMISSION_ROLE,
ROLES, ROLE_PERMISSIONS, ROLE_USER, SESSIONS, SETTINGS and USERS.

The YAML marks the dependency and datasource checks as **inferred target
constraints**, not facts about the legacy app. The datasource keys follow the
independent deployment verifier's runtime bindings. The contract specifies no
authentication implementation or legacy-library bans: the freeze establishes
behavior and reviewed FOSS dispositions, not a particular Java security
adapter or blanket ban. In particular, the frozen FOSS mapping lists some
Boot 3.5.16 starters. This architecture contract does not change or reapprove
any mapping; reconcile incompatible pins through the existing operator review
before relying on them. The architecture checker cannot establish Java or npm
versions, schema equivalence, or Books parity.

## Registration after review

The Console and worker resolve the existing tenant catalog project before any
file fallback. Copying this YAML to a ConfigMap or bundling it in the image
does not update that row. With the tenant's Console/worker idle, use the
authorized operator environment with `TF4_CATALOG_TENANT` and
`TF4_DATABASE_URL` already configured. From the repository root:

```sh
node --import tsx scripts/project-architecture.ts review projects/bookstack-books.architecture.yaml
node --import tsx scripts/project-architecture.ts install projects/bookstack-books.architecture.yaml <reviewed-project-digest> <reviewed-architecture-digest>
```

Review prints the current project digest and proposed architecture digest for
the named tenant and project. Install appends only a missing architecture
field, checks the source commit and reviewed project digest, and refuses to
overwrite a contract or a concurrently changed project. It preserves existing
launch settings and playbook revisions. Start a fresh run after registration;
do not resume the old blocked run against changed project data.
