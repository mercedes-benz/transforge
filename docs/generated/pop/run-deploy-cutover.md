<!-- Documents run deploy cutover. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Apple II 6502 assembly game to HTML5 canvas — run deploy cutover

Run: shadow-1796426445861

### Run
- Run the conversion playbook; verify the contact sheet and frame map before approving assets.

### Deploy
- Run node web/build.mjs and serve web/dist with the target server.

### Cutover
- Retain the original game and switch only after the required gameplay and level checks pass.
