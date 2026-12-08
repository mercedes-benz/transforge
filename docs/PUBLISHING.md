<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->
# Publishing TF4

Develop and review changes in the internal repository. Publish periodic snapshots
to a separate public repository under EPL-2.0; do not directly push internal Git
branches, tags, or history to it.

Update your local `main` with approved changes. The sync reads that committed
tree, not your working files. Use Node 22.23.5, npm, Git, and Gitleaks on your
`PATH` (or set `GITLEAKS_BIN` to a verified executable). Start only the local
test Postgres with `docker compose -f infra/compose.yaml up -d`.

```sh
bash scripts/public-sync.sh
```

The dry run exports the source with `git archive`, then validates the snapshot
with the public reference scan, Gitleaks, the SPDX header check, and the test
suite. No remote is contacted by the publication steps. The archive excludes the
internal license, known ops files and environment values. Put other internal
paths in `.publicignore` on `main`; the file itself is not published. Use one
repository-relative Git glob pathspec per line: `private/report.md`, `ops/`,
or `private/**/*.json`. Blank lines and lines beginning with `#` are ignored;
negation is not supported. The EPL-2.0 `LICENSE` stays in the public snapshot.

After reviewing the dry run and confirming the destination is the separate
public repository, publish explicitly:

```sh
PUBLIC_REMOTE=https://github.com/ORGANIZATION/PUBLIC-REPO.git PUBLIC_BRANCH=main \
  bash scripts/public-sync.sh --push
```

`PUBLIC_REMOTE` may also name a configured Git remote. Use your normal Git
credential helper, not credentials in a URL. The sync revalidates the export,
creates one commit on top of the public branch (or a root commit if it does not
exist), and pushes without force. It never attaches internal commits as parents.
If a concurrent push or branch protection rejects the update, do not bypass it.
