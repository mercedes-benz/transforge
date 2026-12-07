<!-- Explains contribution, testing, and review requirements. -->
<!-- SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited -->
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

By signing off your commits you certify the
[Developer Certificate of Origin 1.1](https://developercertificate.org/).
Use `git commit --signoff` with your name and email.

## Build and quality

Follow the [quick start](README.md#quick-start) to install dependencies and
start Postgres. For changes to agent images, follow the
[agent runtime build instructions](docs/agent-runtime.md#images-and-runtimes).

Keep changes focused, document behavior and configuration changes, and run
`npm run typecheck`, `npm run lint`, and `npm test` before submitting.
Include a regression test for behavior changes. Keep private configuration,
run artifacts, and project-specific data out of the repository.
