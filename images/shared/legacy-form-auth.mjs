// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export async function submitLegacyForm(page, baseline, form, username, password) {
  const endpoint = new URL(form.path, baseline);
  if (baseline.protocol !== "https:" || endpoint.origin !== baseline.origin || endpoint.href === baseline.href ||
      !username || !password) throw new Error("Invalid legacy form configuration.");
  try {
    const login = await page.goto(endpoint.href, { timeout: 15000 });
    if (!login?.ok() || page.url() !== endpoint.href) throw new Error();
    const fields = await page.evaluate(({ endpoint, usernameField, passwordField }) => {
      const forms = [...document.forms].filter(form =>
        form.action === endpoint && form.method === "post" && form.enctype === "application/x-www-form-urlencoded" &&
        [...form.elements].some(input => input instanceof globalThis.HTMLInputElement && !input.disabled &&
          input.name === usernameField && ["text", "email"].includes(input.type)) &&
        [...form.elements].some(input => input instanceof globalThis.HTMLInputElement && !input.disabled &&
          input.name === passwordField && input.type === "password"));
      if (forms.length !== 1) return null;
      return [...forms[0].elements].filter(input => input instanceof globalThis.HTMLInputElement && input.type === "hidden" &&
        !input.disabled && input.name && input.name !== usernameField && input.name !== passwordField)
        .map(input => [input.name, input.value]);
    }, { endpoint: endpoint.href, usernameField: form.usernameField, passwordField: form.passwordField });
    if (!fields || page.url() !== endpoint.href || fields.length > 40 || JSON.stringify(fields).length > 16000) throw new Error();
    const response = await page.context().request.post(endpoint.href, {
      form: Object.fromEntries([...fields, [form.usernameField, username], [form.passwordField, password]]),
      headers: { Origin: endpoint.origin, Referer: endpoint.href }, maxRedirects: 0, timeout: 15000,
    });
    try {
      if (!response.ok() && ![302, 303].includes(response.status())) throw new Error();
    } finally { await response.dispose(); }
  } catch { throw new Error("Legacy form sign-in failed."); }
}
