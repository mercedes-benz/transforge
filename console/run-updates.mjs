// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export function runUpdates(refresh, platform = globalThis) {
  let stream, id, fallback;
  const startPolling = () => {
    fallback ??= platform.setInterval(refresh, 15_000);
  };
  const stopPolling = () => {
    platform.clearInterval(fallback);
    fallback = undefined;
  };
  startPolling();
  return (run) => {
    if (run === id) return;
    id = run;
    stream?.close();
    startPolling();
    if (!run || !platform.EventSource) return;
    const current = new platform.EventSource(`/api/runs/${encodeURIComponent(run)}/events`);
    stream = current;
    const update = () => {
      if (stream === current) void refresh();
    };
    current.addEventListener("open", () => {
      if (stream === current) stopPolling();
    });
    current.addEventListener("transition", update);
    current.addEventListener("sync", update);
    current.addEventListener("error", () => {
      if (stream !== current) return;
      startPolling();
      update();
    });
  };
}
