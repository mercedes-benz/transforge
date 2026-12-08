// Handles versioned run commands after authentication.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { IncomingMessage } from "node:http";
import { deferredParityWaiting, deferredPromotionWaiting } from "../engine/deferred-parity.ts";
import { sourceOnlyWaiting } from "../engine/source-only.ts";
import { lockRunAction, runAction, runActionBody } from "./actions.ts";
import { runDirectory, runStatus } from "./artifacts.ts";
import { canAct, type Identity } from "./auth.ts";
import { attestLegacySignIn, currentLegacySession, legacyStatus, resumeLegacySession } from "./legacy-session.ts";
import { timeline, type runRuntime } from "./runtime.ts";
import { body, type JsonRouteResponse } from "./server-http.ts";
import { stateVersion } from "./summary.ts";

type RunCommand = {
  repo: string;
  runs: string;
  id: string;
  runtime: Pick<ReturnType<typeof runRuntime>, "action" | "confirmSourceOnly" | "confirmDeferredPhase">;
};

/** Matches a command and checks permission before loading or changing the run. */
export async function runActionRoute(req: IncomingMessage, action: string | undefined, user: Identity,
  { repo, runs, id, runtime }: RunCommand): Promise<JsonRouteResponse | undefined> {
  const operation = runAction.safeParse(action);
  if (req.method === "POST" && operation.success) {
    if (!canAct(user, ["resume", "source-only", "start-deferred-parity", "attest-sign-in"].includes(operation.data) ? "launch" : "approve"))
      return [403, { error: "Your role cannot perform this run action." }];
    const request = runActionBody.safeParse(await body(req));
    if (!request.success) return [400, { error: "Invalid run action request." }];
    const result = await lockRunAction(id, async () => {
      const [root, state] = await Promise.all([runDirectory(runs, id), timeline(repo, id)]);
      if (!state) return { status: 404, body: { error: "Run not found." } };
      const session = root && state.state === "PENDING" ? await currentLegacySession(root) : undefined;
      const status = legacyStatus(root ? await runStatus(root) : undefined, session);
      const version = stateVersion(id, state, status);
      if (request.data.stateVersion !== version) return;
      if (operation.data === "attest-sign-in")
        return session && await attestLegacySignIn(id, session) ? { status: 202, body: { id } } : undefined;
      if (operation.data === "source-only") {
        if (state.state !== "PENDING" || status?.state !== sourceOnlyWaiting) return;
        await runtime.confirmSourceOnly(id, user.subject, version);
        return { status: 202, body: { id } };
      }
      if (operation.data === "resume" && root && session && await resumeLegacySession(root))
        return { status: 202, body: { id } };
      if (operation.data === "start-deferred-parity" ||
          (operation.data === "promote" && status?.state === deferredPromotionWaiting)) {
        const topic = operation.data === "promote" ? deferredPromotionWaiting : deferredParityWaiting;
        if (state.state !== "PENDING" || status?.state !== topic) return;
        await runtime.confirmDeferredPhase(id, user.subject, version, topic);
        return { status: 202, body: { id } };
      }
      const accepted = await runtime.action(operation.data, id, root, state.state, version);
      if (accepted) return { status: 202, body: accepted };
    });
    return result ? [result.status, result.body] :
      [409, { error: "The run changed or does not meet this action's prerequisites. Refresh and review the run." }];
  }
}
