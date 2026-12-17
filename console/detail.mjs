// Implements detail.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Returns el. */
export function el(tag, text, className) {
  const node = globalThis.document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
/** Format. */
export const format = value => value?.toLocaleString() ?? "—";
const percent = value => value === undefined ? "—" : `${(value * 100).toFixed(2)}%`;
const verdict = value => value ? "Pass" : "Fail";
const time = value => value ? new Date(value).toLocaleTimeString() : "—";
const duration = value => Number.isFinite(value) ? `${(value / 1000).toFixed(1)} s` : "—";
/** Defines file Url. */
export const fileUrl = (id, name) => `/api/runs/${encodeURIComponent(id)}/file?name=${encodeURIComponent(name)}`;

/** Returns card. */
export function card(title, ...children) {
  const section = el("section", undefined, "card");
  section.append(el("h2", title), ...children);
  return section;
}

function table(head, rows) {
  const grid = el("table");
  const header = grid.createTHead().insertRow();
  head.forEach(name => header.append(el("th", name)));
  const body = grid.createTBody();
  rows.forEach(values => {
    const row = body.insertRow();
    values.forEach(value => row.append(el("td", value ?? "—", value === "Pass" ? "pass" : value === "Fail" ? "fail" : undefined)));
  });
  return grid;
}

function gallery(id, images, twins) {
  const gallery = card("Baseline vs. candidate", el("p", "Read-only evidence from this run. Paired screenshots do not by themselves establish parity.", "muted"));
  const used = new Set();
  const pairs = [...twins];
  for (const reference of images.filter(file => file.endsWith("-reference.png"))) {
    const stem = reference.slice(0, -"-reference.png".length);
    const target = `${stem}-game.png`;
    const diff = [`${stem}-native-diff.png`, `${stem}-diff.png`].find(file => images.includes(file));
    if (!images.includes(target)) continue;
    pairs.push({ name: stem.split("/").at(-1), reference, target, diff });
  }
  for (const { name, reference, target, diff } of pairs) {
    const panel = el("details", undefined, "evidence-pair");
    panel.append(el("summary", name));
    const frames = el("div", undefined, "frames");
    const image = (name, alt) => {
      const img = el("img");
      img.alt = alt;
      img.loading = "lazy";
      img.src = fileUrl(id, name);
      used.add(name);
      return img;
    };
    for (const [file, label] of [[reference, "Legacy reference"], [target, "Generated target"]]) {
      const figure = el("figure");
      figure.append(el("figcaption", label));
      const stack = el("div", undefined, "image-stack");
      stack.append(image(file, label));
      if (file === target && diff) {
        const overlay = image(diff, "Pixel differences");
        overlay.className = "overlay";
        stack.append(overlay);
        const control = el("input");
        control.type = "range";
        control.max = "100";
        control.value = "45";
        control.setAttribute("aria-label", "Diff overlay opacity");
        control.addEventListener("input", () => { overlay.style.opacity = Number(control.value) / 100; });
        figure.append(stack, control);
      } else figure.append(stack);
      frames.append(figure);
    }
    panel.append(frames);
    gallery.append(panel);
  }
  const other = images.filter(file => !used.has(file));
  const list = el("div", undefined, "contact-grid");
  for (const file of other) {
    const label = file.replace(/^agent\//, "").replace("/output/", " · ");
    const link = el("a", label);
    link.href = fileUrl(id, file);
    const item = el("figure");
    const caption = el("figcaption");
    caption.append(link);
    const image = el("img");
    image.src = link.href;
    image.alt = label;
    image.loading = "lazy";
    item.append(image, caption);
    list.append(item);
  }
  if (other.length) {
    const attachments = el("details");
    attachments.append(el("summary", `Recorded contact sheet and attachments (${other.length})`), list);
    gallery.append(attachments);
  }
  return gallery;
}

function docs(id, files, links) {
  const section = card("Generated documentation");
  for (const [label, url] of Object.entries(links ?? {})) {
    const candidate = new globalThis.URL(url);
    if (candidate.protocol !== "https:") continue;
    const link = el("a", label);
    link.href = candidate.href;
    section.append(link, el("br"));
  }
  for (const file of files) {
    const panel = el("details");
    const content = el("pre", "Loading…");
    panel.append(el("summary", file.split("/").at(-1)), content);
    panel.addEventListener("toggle", async () => {
      if (!panel.open || content.textContent !== "Loading…") return;
      try {
        const response = await globalThis.fetch(fileUrl(id, file));
        content.textContent = response.ok ? await response.text() : "Document unavailable.";
      } catch { content.textContent = "Document unavailable."; }
    });
    section.append(panel);
  }
  if (!files.length && !Object.keys(links ?? {}).length) section.append(el("p", "No documentation was recorded.", "muted"));
  return section;
}

function sliceProgress(workflow, turns) {
  const slices = new Map();
  for (const turn of turns) {
    const key = /^(?:convert|validate)-(.+)-\d+$/.exec(turn.label)?.[1];
    if (key) slices.set(key, (slices.get(key) ?? 0) + 1);
  }
  const commits = new Set(workflow?.steps.filter(step => step.finished && !step.failed)
    .flatMap(step => /^convert:([^:]+):commit$/.exec(step.name)?.[1] ?? []));
  for (const key of commits) if (!slices.has(key)) slices.set(key, 0);
  if (!slices.size) return;
  const progress = el("div", undefined, "step-progress");
  for (const [key, recorded] of slices) progress.append(el("span",
    `${key} · ${commits.has(key) ? "committed" : `${recorded} recorded turns`}`));
  return card("Recorded slice progress", progress);
}

/** Run Logs. */
export function runLogs({ workflow, turns }) {
  const logs = el("details", undefined, "run-logs");
  logs.append(el("summary", "Run logs"));
  if (workflow?.steps.length) logs.append(table(["Stage / step", "Start", "Status"],
    workflow.steps.map(step => [step.name, time(step.started), step.failed ? "Fail" : step.finished ? "Done" : "Running"])));
  if (turns.length) logs.append(table(["Agent turn", "Finished", "Phase"],
    turns.map(turn => [turn.label, time(Date.parse(turn.finishedAt)), turn.phase])));
  if (!workflow?.steps.length && !turns.length) logs.append(el("p", "No workflow or agent logs recorded.", "muted"));
  return logs;
}

/** Returns architecture evidence without embedding executable content. */
export function architectureEvidence(data, sideOnly) {
  if (!data.architecture?.length) return;
  const { id } = data;
  const diagrams = card("Architecture", el("p", "Static evidence from the recorded Git trees, not a live parity result.", "muted"));
  for (const side of sideOnly ? [sideOnly] : ["baseline", "candidate"]) {
    const svg = `architecture-${side}.svg`, drawio = `architecture-${side}.drawio`;
    if (!data.architecture.includes(svg)) continue;
    const label = side === "baseline" ? "Baseline" : "Candidate";
    const preview = el("img", undefined, "architecture-preview");
    preview.src = fileUrl(id, svg);
    preview.alt = `${label} architecture overview`;
    preview.loading = "lazy";
    const link = el("a", "Download editable Draw.io");
    link.href = fileUrl(id, drawio);
    const html = `architecture-${side}.html`;
    const frame = el("iframe", undefined, "architecture-preview");
    frame.setAttribute("sandbox", "");
    frame.title = `${label} architecture overview`;
    frame.loading = "lazy";
    if (data.architecture.includes(html)) frame.src = fileUrl(id, html);
    diagrams.append(el("h4", label), data.architecture.includes(html) ? frame : preview);
    if (data.architecture.includes(drawio)) diagrams.append(link);
    const presentation = `architecture-${side}-presentation.svg`;
    if (data.architecture.includes(presentation)) {
      const image = el("img", undefined, "architecture-preview");
      image.src = fileUrl(id, presentation);
      image.alt = `${label} presentation architecture diagram`;
      image.loading = "lazy";
      const download = el("a", "Download presentation SVG");
      download.href = image.src;
      download.download = presentation;
      diagrams.append(image, download);
    }
  }
  if (data.architecture.includes("architecture-model.json")) {
    const model = el("a", "Download architecture model (JSON)");
    model.href = fileUrl(id, "architecture-model.json");
    const row = el("p");
    row.append(model);
    diagrams.append(row);
  }
  return diagrams;
}

/** Returns detail. */
export function detail(data, selectedStep) {
  const { id, workflow, status, turns, metrics, images, checks, parity, authorization, coverage, colour, browser, builds } = data;
  const nodes = selectedStep ? [] : [el("h2", id)];
  const show = (panel, ...children) => {
    if (!selectedStep || selectedStep.panels.includes(panel)) nodes.push(...children);
  };
  const state = workflow && !["PENDING", "SUCCESS"].includes(workflow.state) ? workflow.state : status?.state ?? workflow?.state ?? "Recorded evidence";
  const estimated = data.estimatedTakeoverTokens ?? 0;
  const measured = turns.filter(turn => turn.runtime === "codex" || turn.model).reduce((sum, turn) => sum + (turn.usage?.input ?? 0) + (turn.usage?.output ?? 0), 0);
  const tokens = Math.max(data.rawTokens ?? 0, measured + estimated);
  const summary = el("div", undefined, "summary");
  for (const [label, value] of [
    ["Status", state], ["Run raw tokens", `${format(tokens)} / ${format(data.generationBudget?.perRunRawTokens ?? workflow?.budget)}`],
    ...(estimated ? [["Estimated takeover charge", `${format(estimated)} raw tokens (reserved allowance)`]] : []),
    ["Duration", duration(workflow?.started ? (workflow.finished ?? Date.now()) - workflow.started : undefined)],
    ["Recovery attempts", format(workflow?.retries)], ["Agent jobs", format(turns.length)],
    ["Budget breaker", data.budgetStopped ? "Tripped" : "—"],
  ]) {
    const cell = el("div");
    cell.append(el("small", label), el("strong", value));
    summary.append(cell);
  }
  if (!selectedStep) nodes.push(summary);
  if (workflow?.steps.length) show("timeline", card("DBOS timeline", table(["Stage / step", "Start", "Duration", "Status"],
    workflow.steps.map(step => [step.name, time(step.started), duration(step.finished - step.started), step.failed ? "Fail" : step.finished ? "Done" : "Running"]))));
  const resources = new Map();
  for (const sample of metrics) {
    if (!resources.has(sample.job)) resources.set(sample.job, sample);
  }
  const stages = new Map();
  const slices = sliceProgress(workflow, turns);
  if (slices) show("slices", slices);
  const revision = data.generationPlanRevision;
  if (revision) show("slices", card(`Generation plan revision ${revision.revision}`,
    el("p", `Replanned from slice ${revision.firstUnstarted}: ${revision.originalSliceCount} → ${revision.revisedSliceCount} slices. ${revision.coveredPackets} packets covered by prior slices (not parity).`),
    el("p", `Target raw tokens per slice: ${format(revision.targetRawPerSlice)}. Base candidate: ${revision.candidateSha}.`)));
  const dispatch = data.dispatchRevision;
  if (dispatch) show("slices", card(`Frozen dispatch contract revision ${dispatch.revision}`,
    el("p", `${format(dispatch.counts.invoked)} invoked · ${format(dispatch.counts.reachableOnly)} reachable-only · ${format(dispatch.counts.reviewRequired)} review-required`),
    el("p", "Reachable-only pairs require denial. Review-required pairs block publication.")));
  for (const turn of turns) {
    if (!turn.usage) continue;
    const stage = turn.label.split("-")[0];
    const previous = stages.get(stage) ?? { used: 0, caps: 0 };
    stages.set(stage, { used: previous.used + turn.usage.input + turn.usage.output, caps: previous.caps + (turn.budget ?? 0) });
  }
  if (turns.length) show("turns", card("Agent turns", el("p", [...stages].map(([stage, totals]) =>
    `${stage}: ${format(totals.used)} / ${format(totals.caps)} tokens (combined turn caps)`).join(" · "), "muted"),
  table(["Turn", "Model", "Raw tokens / cap", "Duration", "CPU m", "Memory MiB", "Phase"],
    turns.map(turn => {
      const sample = resources.get(turn.job);
      const used = turn.usage ? turn.usage.input + turn.usage.output : undefined;
      return [turn.label, turn.model, `${format(used)} / ${format(turn.budget)}`,
        duration(Date.parse(turn.finishedAt) - Date.parse(turn.startedAt)),
        sample?.cpu.toFixed(1), sample && (sample.memory / (1024 ** 2)).toFixed(1),
        turn.budget > 0 && used > turn.budget ? "Budget exceeded" : turn.phase];
    }))));
  if (builds?.length) show("compiler", card("Compiler gates", table(["Check", "Tool", "Result", "Duration", "Failure"],
    builds.map(check => [check.id, check.tool, verdict(check.passed), duration(check.elapsedMs), check.failure]))));
  if (data.contract) show("contract", card("Static runtime contract", el("p", verdict(data.contract.passed)),
    ...data.contract.failures.map(failure => el("p", failure))));
  if (data.promotion) show("promotion", card("Promotion receipt", el("p",
    `${verdict(data.promotion.passed)} · port ${data.promotion.port} · candidate ${data.promotion.commit}`)));
  if (coverage) show("coverage", card("Coverage", table(["Probe", "Passed"], Object.entries(coverage).map(([name, result]) => [name, `${result.passed} / ${result.total}`]))));
  if (colour) show("scenarios", card("Decoder parity", el("p", `${verdict(colour.passed)} · ${percent(colour.mismatch)} mismatch · ${percent(colour.maxExactMismatch)} limit`)));
  if (checks.length) show("scenarios", card("Scenario checks · all recorded attempts", table(["Turn", "Scenario", "Result", "Exact pixel mismatch"],
    checks.flatMap(turn => Object.entries(turn.perScenario).map(([name, result]) => [turn.label, name, verdict(result.passed), percent(result.nativeScore)])))));
  if (parity) {
    const last = parity.rounds.at(-1) ?? [];
    show("api", card("Twin checks", table(["Check", "Legacy HTTP", "Target HTTP", "Result"],
      last.map(check => [check.id, check.legacyStatus, check.targetStatus,
        check.status === "blocked" ? `Blocked: ${check.reason}` : verdict(check.passed)]))));
    const changes = delta => delta && `+${delta.added} / ~${delta.changed} / −${delta.removed}`;
    if (last.some(check => check.legacy || check.target)) show("rows", card("Database diffs", table(["Check", "Legacy", "Target", "Result"],
      last.filter(check => check.legacy || check.target).map(check => [check.id, changes(check.legacy), changes(check.target), verdict(check.passed)]))));
  }
  if (authorization) show("roles", card("Role matrix", table(["Role", "Side", "Search", "Registration", "Vitals", "Result"],
    authorization.matrix.map(row => [row.role, row.side, row.search, row.registration, row.vitals, verdict(row.passed)]))));
  if (browser || parity?.status === "blocked") show("browser", card("Browser workflows", table(["Side", "Check", "Result"], [
    ...(parity?.status === "blocked" ? [["legacy", "legacy-browser",
      `Blocked: ${parity.rounds.at(-1)?.find(check => check.id === "legacy-browser")?.reason}`]] : []),
    ...Object.entries(browser?.results ?? {}).flatMap(([side, results]) => results.map(result => [side, result.id, verdict(result.passed)])),
  ])));
  if (images.length) show("images", gallery(id, images, data.twins ?? []));
  if (selectedStep && !selectedStep.architectureSide && data.architecture?.length) show("docs", architectureEvidence(data));
  show("docs", docs(id, data.docs, data.links));
  return nodes;
}
