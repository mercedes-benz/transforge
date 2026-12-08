// Implements rendered action.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Returns rendered Action. */
export async function renderedAction(page, address, read, messages, marker, apiAddress) {
  const api = apiAddress && page.waitForResponse(response => response.url() === apiAddress &&
    response.request().method() === "GET" && ["xhr", "fetch"].includes(response.request().resourceType()),
  { timeout: 10000 }).catch(() => undefined);
  const document = await page.goto(address, { timeout: 15000 });
  if ([401, 403].includes(document?.status()) || new URL(page.url()).origin !== new URL(address).origin)
    return { authRequired: true };
  if (page.url() !== address) throw new Error("Action did not render at its reviewed URL.");
  if (marker && await page.evaluate(marker => globalThis.document.body?.innerText.includes(marker), marker))
    return { authRequired: true };
  const response = api ? await api : document;
  if (!response) throw new Error("Action response unavailable.");
  const data = await page.locator(read).innerText({ timeout: 5000 });
  const outcomes = await page.locator(messages).allInnerTexts();
  const normalize = text => text.replace(/\s+/gu, " ").trim();
  if (!normalize(data)) throw new Error("Action displayed data unavailable.");
  if (marker && await page.evaluate(marker => globalThis.document.body?.innerText.includes(marker), marker))
    return { authRequired: true };
  return { status: response.status(), value: { data: normalize(data), messages: outcomes.map(normalize).filter(Boolean) } };
}
