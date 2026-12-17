<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Shipped components and license evidence

After the usual Linux x64 `npm ci`, run
`node scripts/shipped-license-inventory.mjs > shipped-license-inventory.json`.
It verifies the reviewed EPL-2.0 license, the committed source dependency notices
for root npm, the Vite/React template and kubectl, the [full license texts](../THIRD-PARTY-LICENSES.md),
and the vendored font and terminal notices.
It reports the tracked Dockerfiles, their pinned base and embedded images,
known toolchain license declarations, and the original installation recipes.
Unknown image repositories and unpinned image references fail the check.
It does not build images, pull images, or execute install recipes. To record
installed OS package versions, pass `--local-image tf4/agent-fake:0.1.0`
after building the image locally. Repeat the option for each trusted build.
The output records its content ID; the scanner runs the image without network
access or a writable root and never pulls a missing image.

The salvage inventory distinguishes the first-party Liquibase schema parser
from the operator-supplied Vineflower JAR. When redistributing the latter,
check the license and notices for the exact JAR used by the deployment.

This is a **source inventory**, not a per-platform SBOM or redistribution
approval. Upstream license declarations describe the named tools, not every
package in their images. The actual versions of resolved OS packages and
bundled/transitive components depend on the build platform and package
repositories. Before distributing an image, capture an SBOM from each exact
image digest, review the listed components against the original upstream
notices, and include applicable notices and source offers. In particular,
Claude Code is proprietary; the presence of its Dockerfile does not grant
permission to redistribute it. Existing publication and security gates remain
independent and unchanged.
