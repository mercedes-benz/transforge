// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export function setupHeader(doc, session, message) {
  const account = doc.querySelector("#user-menu");
  const notifications = doc.querySelector("#notifications-menu");
  doc.querySelector("#account-name").textContent = session.user.name;
  const logout = doc.querySelector("#sign-out");
  logout.hidden = session.mode !== "oidc";
  logout.addEventListener("click", async () => {
    try {
      const response = await globalThis.fetch("/auth/logout", { method: "POST", headers: { "X-TF4-Console": "1" } });
      if (!response.ok) throw new Error("Sign-out failed.");
      globalThis.location.replace("/");
    } catch (error) { account.open = false; message(error.message, true); }
  });
  const menus = [notifications, doc.querySelector("#capacity-menu"), account];
  doc.addEventListener("pointerdown", event => {
    for (const menu of menus) if (menu.open && !menu.contains(event.target)) menu.open = false;
  }, true);
  for (const menu of menus) {
    menu.querySelector("summary").addEventListener("click", () => {
      if (!menu.open) for (const other of menus) if (other !== menu) other.open = false;
    });
    menu.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !menu.open) return;
      menu.open = false;
      menu.querySelector("summary").focus();
    });
  }
}
