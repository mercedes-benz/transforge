<!-- Explains contribution, testing, and review requirements. -->
<!-- SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Contributing

## Before you start

Follow the [Code of Conduct](CODE_OF_CONDUCT.md). Discuss substantial changes
with the maintainers before opening a pull request. Report security issues
privately as described in [SECURITY.md](SECURITY.md).

## Developer Certificate of Origin

By signing off your commits you certify the
[Developer Certificate of Origin 1.1](https://developercertificate.org/).
Use `git commit --signoff` with your name and email.

## Pull request checklist

Keep changes focused, document behavior and configuration changes, and run
`npm run typecheck`, `npm run lint`, and `npm test` before submitting.
Include a regression test for behavior changes. Keep private configuration,
run artifacts, and project-specific data out of the repository.
