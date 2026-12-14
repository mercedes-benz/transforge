// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import { twinGenerationWorkflowName } from "../engine/twin-generation.ts";
import { sharedBus, subjects } from "../esb/bus/index.ts";
import { reconcileMs as busReconcileMs, waitForEvent } from "../esb/bus/wake.ts";
import { withClient } from "../esb/dbos.ts";
import type { consoleAuth, Identity } from "./auth.ts";
import { readTwinState } from "./runtime.ts";
import { send } from "./server-http.ts";
import { projectOwner } from "./tenant-access.ts";

const pollMs = 2000, reconcileMs = 30_000, maxLifetimeMs = 60_000;
const cursor = z.string().regex(/^(?:0|[1-9][0-9]{0,2})$/);
const input = z.object({ projectFile: z.string(), durableTwinState: z.literal(true) });

export function runEvents(repo: string, auth: ReturnType<typeof consoleAuth>,
  allows: (user: Identity, project: string) => boolean, external?: string, env = process.env) {
  let active = 0;
  return async (req: IncomingMessage, res: ServerResponse, id: string) => {
    const lastId = req.headers["last-event-id"];
    const parsed = cursor.optional().safeParse(lastId);
    if (!parsed.success) return send(res, 400, { error: "Invalid event cursor." });
    if (active >= 32) return send(res, 503, { error: "Live updates are busy. Try again shortly." });
    active++;
    const stop = new AbortController();
    const onClose = () => stop.abort();
    res.once("close", onClose);
    const expiry = setTimeout(maxLifetimeMs, undefined, { signal: stop.signal, ref: false })
      .then(() => stop.abort(), () => {});
    try {
      await withClient(async client => {
        const [row] = await client.listWorkflows({ workflowIDs: [id], workflowName: twinGenerationWorkflowName,
          loadInput: true, loadOutput: false, limit: 1 });
        const config = input.safeParse(row?.input?.[0]);
        const project = config.success && projectOwner(repo, config.data.projectFile, external, env);
        const allowed = async () => {
          const user = await auth.authenticate(req);
          return !!user && !!project && allows(user, project) &&
            (user.role === "admin" || !!await auth.authenticateProjectAdmin(req, project));
        };
        if (stop.signal.aborted) return;
        if (!row || !project || !await allowed()) return send(res, 404, { error: "Live updates are not available for this run." });
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" });
        res.flushHeaders();
        const bus = await sharedBus(env);
        let after = Number(parsed.data ?? 0), previousStatus: string | undefined, lastSync = 0;
        const write = (frame: string) => {
          if (!res.write(frame)) stop.abort();
        };
        while (!stop.signal.aborted && await allowed()) {
          const snapshot = await readTwinState(client, id);
          const status = (await client.retrieveWorkflow(id).getStatus())?.status;
          if (stop.signal.aborted) return;
          const latest = snapshot?.transitions.at(-1)?.sequence ?? 0;
          if (after > latest) {
            write(`id: ${latest}\nevent: sync\ndata: {}\n\n`);
            after = latest;
          }
          for (const event of snapshot?.transitions.slice(after) ?? []) {
            if (stop.signal.aborted) return;
            write(`id: ${event.sequence}\nevent: transition\ndata: {}\n\n`);
            after = event.sequence;
          }
          if (previousStatus !== status || Date.now() - lastSync >= reconcileMs) {
            if (!stop.signal.aborted) write("event: sync\ndata: {}\n\n");
            previousStatus = status;
            lastSync = Date.now();
          }
          if (bus) await waitForEvent(bus, subjects, event => event.runId === id || event.subject === "slice.done", busReconcileMs(env), stop.signal, { unref: true });
          else await setTimeout(pollMs, undefined, { signal: stop.signal, ref: false }).catch(() => {});
        }
      });
    } finally {
      stop.abort();
      await expiry;
      active--;
      res.off("close", onClose);
      if (res.headersSent && !res.writableEnded) res.end();
    }
  };
}
