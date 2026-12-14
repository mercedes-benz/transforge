// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";

export function reviewCounts(metrics) {
  return [metrics.missingExclusions.length + metrics.invalidExclusions.length + (metrics.invalidAssignments?.length ?? 0),
    metrics.missingLibraries.length + metrics.invalidLibraries.length,
    metrics.missingInputs.filter(input => input === "production-schedule").length,
    metrics.missingInputs.filter(input => ["database-access", "sanitized-seed-export"].includes(input)).length];
}

export function reviewTabs(entries) {
  const section = el("div", undefined, "review-tabs");
  const tabs = el("div", undefined, "review-tablist");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Operator review sections");
  const buttons = entries.map(([name, panel], index) => {
    const button = Object.assign(el("button", name), { type: "button", id: `review-tab-${index}` });
    panel.id = `review-panel-${index}`;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", panel.id);
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", button.id);
    tabs.append(button);
    return button;
  });
  function select(active, focus = false) {
    buttons.forEach((button, index) => {
      button.setAttribute("aria-selected", String(index === active));
      button.tabIndex = index === active ? 0 : -1;
      entries[index][1].hidden = index !== active;
    });
    if (focus) buttons[active].focus();
  }
  buttons.forEach((button, index) => {
    button.addEventListener("click", () => select(index));
    button.addEventListener("keydown", event => {
      const next = { ArrowRight: (index + 1) % buttons.length, ArrowLeft: (index + buttons.length - 1) % buttons.length,
        Home: 0, End: buttons.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(next, true);
    });
  });
  section.append(tabs, ...entries.map(([, panel]) => panel));
  select(0);
  return { section, update(metrics) {
    reviewCounts(metrics).forEach((count, index) => { buttons[index].textContent = `${entries[index][0]} (${count})`; });
  } };
}
