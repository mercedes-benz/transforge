// Runs the console process lifecycle and startup reconciliation.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { Server } from "node:http";
import { reconcileStaleAgentRuns } from "./reconcile.ts";

/** Starts the console process and registers lifecycle handlers. */
export function runConsole(startConsole: () => Promise<Server>) {
  void startConsole().then(server => {
    const shutdown = () => server.close();
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
    server.on("listening", () => {
      console.log(`TF4 Console listening on ${JSON.stringify(server.address())}`);
      void reconcileStaleAgentRuns()
        .then(({ scanned, terminal, missing, deleted }) => console.log(`AgentRun startup cleanup: scanned ${scanned}, terminal ${terminal}, missing workflow ${missing}, delete accepted ${deleted}.`))
        .catch(() => console.warn("AgentRun startup cleanup skipped: cluster or workflow data unavailable."));
    });
    server.on("error", () => { console.error("Could not bind the console."); process.exitCode = 1; });
  }).catch(() => { console.error("Could not start the console; check its configuration."); process.exitCode = 1; });
}
