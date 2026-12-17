<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Portable playbook packages

From a reviewed checkout, with the usual installed dependencies:

```sh
node --import tsx scripts/playbook-package.ts pack conversion \
  playbooks/java-struts-to-spring-react.yaml codex /path/to/output
node --import tsx scripts/playbook-package.ts verify \
  /path/to/offline-packages java-struts-to-spring-react <trusted-sha256>
```

Use `twin` for twin playbooks. The destination directory must exist. The
producer emits a deterministic `<id>.tf4-playbook.json` and prints the SHA-256
of its exact bytes. Deliver the digest through a **separate trusted channel**
(for example, reviewed deployment configuration), not a checksum file from the
untrusted package directory. No digest means no resolution; no registry,
network or repository fallback is used.

Version 1 declares the TransForge 4 asset ABI (version 1), playbook kind and
entrypoint. The resolver checks the supplied trusted digest before parsing,
rejects unsupported schema/ABI versions and duplicate or unexpected paths,
verifies the embedded asset hashes, then validates the native playbook and
its declared prompt, skill and rule references. The bundle contains the playbook,
the selected agent definition, its skills, the playbook's selected skills,
the applicable prompt catalogs, and declared conversion-rule text. It does not
install or execute anything. A package is not a replacement for the project
manifest, source/target repos, runtime images, environment or credentials.

Consumers can use `resolvePlaybookPackage` to get the typed playbook, receipt
assets (usable with the existing prompt renderer), and a declared-rule
lookup that has no disk fallback. The Console's existing YAML catalog remains
unchanged; package resolution is opt-in.
