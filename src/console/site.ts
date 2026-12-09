// Declares the Console's static asset allowlist.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export const site: ReadonlyMap<string, readonly [filename: string, contentType: string]> = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/console.mjs", ["console.mjs", "text/javascript; charset=utf-8"]],
  ["/detail.mjs", ["detail.mjs", "text/javascript; charset=utf-8"]],
  ["/operator.mjs", ["operator.mjs", "text/javascript; charset=utf-8"]],
  ["/onboarding.mjs", ["onboarding.mjs", "text/javascript; charset=utf-8"]],
  ["/readiness.mjs", ["readiness.mjs", "text/javascript; charset=utf-8"]],
  ["/legacy-decisions.mjs", ["legacy-decisions.mjs", "text/javascript; charset=utf-8"]],
  ["/decision-groups.mjs", ["decision-groups.mjs", "text/javascript; charset=utf-8"]],
  ["/operator-decisions.mjs", ["operator-decisions.mjs", "text/javascript; charset=utf-8"]],
  ["/nfr-contract.mjs", ["nfr-contract.mjs", "text/javascript; charset=utf-8"]],
  ["/block-card.mjs", ["block-card.mjs", "text/javascript; charset=utf-8"]],
  ["/mutation-approval.mjs", ["mutation-approval.mjs", "text/javascript; charset=utf-8"]], ["/replay-review.mjs", ["replay-review.mjs", "text/javascript; charset=utf-8"]],
  ["/vnc.mjs", ["vnc.mjs", "text/javascript; charset=utf-8"]],
  ["/workspace-steps.mjs", ["workspace-steps.mjs", "text/javascript; charset=utf-8"]],
  ["/workspace-view.mjs", ["workspace-view.mjs", "text/javascript; charset=utf-8"]],
  ["/run-feedback.mjs", ["run-feedback.mjs", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/assets/favicon.svg", ["assets/favicon.svg", "image/svg+xml"]],
  ["/assets/transforge-mark.svg", ["assets/transforge-mark.svg", "image/svg+xml"]],
  ["/fonts/dm-sans-variable.ttf", ["fonts/dm-sans-variable.ttf", "font/ttf"]],
  ["/fonts/manrope-variable.ttf", ["fonts/manrope-variable.ttf", "font/ttf"]],
]);
