// Implements decision groups.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";

/** Returns decision Group Controls. */
export function decisionGroupControls(autoApprove) {
  const section = el("section");
  const accepted = new Map();
  const rejected = new Set();
  let proposals = [];
  const staged = el("p", "0 items staged");
  const list = el("div");
  section.hidden = true;
  section.className = "decision-groups";
  section.append(el("h3", "Grouped decisions"),
    el("p", "Review exact inventory members before accepting. Groups without a proposal need an explicit decision. Unaccepted items remain blocking."),
    staged, list);
  const stagedRows = () => [
    ...accepted.values(),
    ...(!autoApprove?.checked ? [] : proposals.filter(row => !accepted.has(row) && !rejected.has(row) &&
      row.reason && (row.kind === "exclusion" || row.disposition))),
  ];
  const updateCount = () => { staged.textContent = `${stagedRows().reduce((total, row) => total + row.members.length, 0)} items staged for submission`; };
  autoApprove?.addEventListener("change", updateCount);
  function show(groups) {
    section.hidden = !groups?.length;
    accepted.clear();
    rejected.clear();
    proposals = groups ?? [];
    updateCount();
    list.replaceChildren(...(groups ?? []).map(group => {
      const details = el("details");
      const heading = el("summary");
      const label = `${group.label} · ${group.members.length} ${group.kind === "exclusion" ? "files" : "libraries"}`;
      const proposal = group.assumption ? `${group.members.length} assumed · ${group.disposition?.mode ?? "exclude"}` :
        group.disposition?.mode ?? (group.reason ? "proposed exclusion" : "operator decision needed");
      const setStatus = status => { heading.textContent = `${label} · ${status}`; };
      setStatus(proposal);
      const roster = el("details");
      roster.append(el("summary", "Exact inventory members"), el("pre", group.members.join("\n")));
      if (group.assumption) roster.prepend(el("p", group.assumption.rule));
      const reason = el("input");
      reason.maxLength = 240;
      reason.value = group.assumption ? "" : group.reason ?? "";
      const reasonLabel = el("label", "Reason");
      reasonLabel.append(reason);
      const mode = el("select");
      for (const value of ["", "keep", "replace-with", "drop", "out-of-scope"]) {
        const option = el("option", value || "Choose disposition");
        option.value = value;
        mode.append(option);
      }
      mode.value = group.assumption ? "" : group.disposition?.mode ?? "";
      const modeLabel = el("label", "Disposition");
      modeLabel.append(mode);
      const replacement = el("input");
      replacement.maxLength = 500;
      replacement.value = group.disposition?.replacement ?? "";
      const replacementLabel = el("label", "Replacement");
      replacementLabel.append(replacement);
      const updateReplacement = () => { replacementLabel.hidden = mode.value !== "replace-with"; };
      mode.addEventListener("change", updateReplacement);
      updateReplacement();
      const notice = el("output");
      const controls = el("div");
      const button = (label, fn) => {
        const control = el("button", label);
        control.type = "button";
        control.addEventListener("click", fn);
        return control;
      };
      const edit = button("Edit", () => {
        clear("Editing; accept to stage");
        reason.focus();
      });
      const clear = status => {
        accepted.delete(group);
        rejected.add(group);
        reason.disabled = mode.disabled = replacement.disabled = false;
        accept.disabled = false;
        notice.textContent = "";
        setStatus(status);
        updateCount();
      };
      const accept = button("Accept group", () => {
        const why = reason.value.trim();
        const replace = replacement.value.trim();
        if (!why || (group.kind === "library" && (!mode.value || (mode.value === "replace-with" && !/^[\w@+.*/-]+$/.test(replace))))) {
          notice.textContent = "Enter a reason and, for libraries, a valid disposition and replacement if required.";
          return;
        }
        const disposition = mode.value === "replace-with" ? { mode: mode.value, replacement: replace } : { mode: mode.value };
        accepted.set(group, { kind: group.kind, members: group.members, reason: why, disposition });
        rejected.delete(group);
        reason.disabled = mode.disabled = replacement.disabled = accept.disabled = true;
        notice.textContent = "";
        setStatus("Accepted for submission");
        updateCount();
      });
      notice.setAttribute("aria-live", "polite");
      controls.append(accept, edit, button("Reject group", () => clear("Rejected; not staged")));
      details.append(heading, roster, reasonLabel, ...(group.kind === "library" ? [modeLabel, replacementLabel] : []), controls, notice);
      return details;
    }));
  }
  function apply(exclusions, libraries, assigned = new Set()) {
    const files = new Set(exclusions.map(row => row.path));
    const deps = new Set(libraries.map(row => row.id));
    const entries = { exclusions: [...exclusions], libraries: [...libraries] };
    const explicit = new Set(accepted.values());
    for (const row of stagedRows()) {
      const { kind, members, reason, disposition, assumption } = row;
      for (const id of members) {
        if (kind === "exclusion" && !files.has(id)) {
          if (assigned.has(id) && !explicit.has(row)) continue;
          entries.exclusions.push({ path: id, reason, ...(assumption && { assumption }) });
          files.add(id);
        }
        if (kind === "library" && !deps.has(id)) {
          entries.libraries.push({ id, reason, disposition, ...(assumption && { assumption }) });
          deps.add(id);
        }
      }
    }
    return entries;
  }
  return { section, show, apply };
}
