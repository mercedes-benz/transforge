<!-- Explains contribution, testing, and review requirements. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Contributing

## Before you start

Follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Communication and issue tracker

Open an [issue](https://github.com/mercedes-benz/transforge/issues) for a defect,
question, or proposal. Discuss substantial changes there before implementing
them. For a defect, include the affected version, environment, steps to
reproduce, and expected and actual results; remove credentials and private data.
Report suspected vulnerabilities privately as described in [SECURITY.md](SECURITY.md),
not in issues or pull requests.

## Submitting a change

Fork the repository, create a branch, and open a pull request against the
default branch. Describe the change and its test results, and link any
related issue. Use the pull request for review and follow-up.

## Developer Certificate of Origin

Contributors must agree to the "Developer Certificate of Origin Version 1.1" (DCO) and comply with the sign-off procedure for contributing to `TransForge`.
All contributions submitted to the `TransForge` repository have to carry a signed-off-by statement in the commit message using the following format:

    Signed-off-by: Firstname Lastname <email.address>

where the specified email address must be associated with your [GitHub account](https://docs.github.com/en/account-and-profile/concepts/email-addresses). You can do this automatically with `git commit -s`.

If a commit does not carry such a signed-off-by statement, the pull request cannot be merged into the official `TransForge` repository because by adding signed-off-by statements to the commit messages, you convey that you have the necessary rights to contribute the respective changes.

We will accept pull requests without a signing comment, but you must still include the signed-off-by line in your commit messages.

### Developer Certificate of Origin (Text)

```text
Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I have the right to submit it under the open source license indicated in the file; or

(b) The contribution is based upon previous work that, to the best of my knowledge, is covered under an appropriate open source license and I have the right under that license to submit that work with modifications, whether created in whole or in part by me, under the same open source license (unless I am permitted to submit under a different license), as indicated in the file; or

(c) The contribution was provided directly to me by some other person who certified (a), (b) or (c) and I have not modified it.

(d) I understand and agree that this project and the contribution are public and that a record of the contribution (including all personal information I submit with it, including my sign-off) is maintained indefinitely and may be redistributed consistent with this project or the open source license(s) involved.
```

The text of the DCO is also available at <https://developercertificate.org>.

## Build and quality

Follow the [quick start](README.md#quick-start) to install dependencies and
start Postgres. For changes to agent images, follow the
[agent runtime build instructions](docs/agent-runtime.md#images-and-runtimes).

Keep changes focused, document behavior and configuration changes, and run
`npm run typecheck` and `npm run lint` before submitting.
Keep private configuration,
run artifacts, and project-specific data out of the repository.

### License metadata

Use the existing SPDX header for new first-party files that support comments.
Keep upstream copyright notices intact. When updating either npm lockfile or the kubectl module,
regenerate the [third-party notices](THIRD-PARTY-NOTICES.md) on Linux x64:

```sh
npm ci --ignore-scripts
npm run --silent notices:npm -- --markdown > THIRD-PARTY-NOTICES.md
```

The Markdown covers all entries in the root and Vite/React playbook lockfiles,
including dev and platform-specific packages, and the kubectl module graph.
Linked modules are marked separately from graph-only modules. To refresh the
checked-in evidence in `scripts/source-dependency-evidence.mjs`, install the Vite/React
playbook packages with `npm ci --ignore-scripts --prefix playbooks/assets/npm/vite-react18`.
From `infra/aks/kubectl`, collect `go mod download -json all` in a disposable copy
(it can add checksums) and collect the linked IDs with:

```sh
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go list -mod=readonly -deps \
  -f '{{with .Module}}{{if not .Main}}{{.Path}}@{{.Version}}{{end}}{{end}}' . |
  sed '/^$/d' | sort -u > linked.txt
```

Run `node scripts/refresh-source-dependency-evidence.mjs SPDX.json BOM-review.json
Notices.txt modules.jsonseq linked.txt` from the repository root and review the
output before replacing the evidence file. Use the SPDX and Notices exports and
their matching BOM review JSON from the same scan. Local LICENSE/NOTICE evidence
takes precedence over Black Duck origin copyright text. CI regenerates the
notices without access to Black Duck.

If a dependency introduces a new license, add its complete standard text to
[Third-party license texts](THIRD-PARTY-LICENSES.md) and pin the SHA-256 of the
text block in `scripts/npm-license-texts.mjs`. The notices check verifies the
texts against both the lockfile and the installed package declarations.
