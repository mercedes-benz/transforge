<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Convert now, parity later

For an enterprise project with source-only settings and interactive parity
configured, select **Source-only** and **Convert now, parity later** when
launching. Choose **Interactive noVNC Login** for the later phase. The standard
NFR and inventory review gates still apply, but conversion does not sign in
to the legacy application, run a live crawl, or publish the target.

After source and build checks pass, the worker records the exact candidate
commit. Open the same Console run and select **Generate → Start Parity**
within seven days. This attaches live verification to the frozen clean
checkout without another generation pass. Authenticate at **Legacy Sign-In**,
then review crawl, replay mapping and any mutation approvals before
verification. **Promote** is available only if the full live verdict passes.
Failed or incomplete evidence never promotes the candidate.

Treat deferred output as unverified. Preserve the original run files and
use the candidate-checkpoint receipt to recover an exact commit if needed.
The runtime still requires its approved target publisher before promotion.
