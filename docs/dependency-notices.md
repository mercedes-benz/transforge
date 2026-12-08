<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Dependency notice review

To review the packages installed from the root lockfile on your platform, use
a clean copy of the filtered export:

```sh
npm ci --ignore-scripts
npm run --silent notices:npm > ../installed-npm-notices.txt
```

The generated report includes shipped license text and copyright evidence,
and skips optional packages that are not installed on the review platform.
CI checks this evidence. Review the version-specific exceptions in
`scripts/npm-copyright-exceptions.mjs` when updating dependencies. This
report does not replace policy checks or notice review for other distributions.

## Black Duck copyright findings

A follow-up to the prior source scan compared its 75 flagged package names
with a clean Linux x64 root installation and the generated notice report.
This name-level reconciliation is not a rescan or a package-version match:

| Disposition | Names | Follow-up |
| --- | ---: | --- |
| Installed; shipped copyright evidence present | 32 | Compare the installed versions with the scanner's component versions at the next scan. |
| Installed; a version-specific exception is recorded | 5 | Keep the exception review open. An exception documents missing shipped copyright text; it does not waive license obligations. |
| Absent from the current root lockfile | 38 | Reconcile against the sample targets and other distributions before classifying these as out of scope. |

The clean root check verified 156 installed package versions. Before a
release, rescan the exact intended distribution and review unmatched entries
and the notices required for any packaged sample targets or container images.
