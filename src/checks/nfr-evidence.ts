// Implements nfr evidence.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const shiftJis = [
  { text: "ABC\r\n", hex: "4142430d0a" },
  { text: "日本", hex: "93fa967b" },
  { text: "あいう", hex: "82a082a282a4" },
  { text: "ｶﾅ", hex: "b6c5" },
];

/** Returns measure Shift Jis Adapter. */
export async function measureShiftJisAdapter(adapter: {
  encode(text: string): Promise<Uint8Array>;
  decode(bytes: Uint8Array): Promise<string>;
}) {
  try {
    const observations = await Promise.all(shiftJis.map(async ({ text, hex }) => ({
      encode: Buffer.from(await adapter.encode(text)).toString("hex") === hex,
      decode: await adapter.decode(Buffer.from(hex, "hex")) === text,
    })));
    return observations.every(row => row.encode && row.decode);
  } catch { return false; }
}

/** Returns measure Nfr Role Matrix. */
export async function measureNfrRoleMatrix(rows: { role: string; screen: string; allowed: boolean }[],
  observe: (role: string, screen: string) => Promise<{ reachedScreen: boolean; status: number }>) {
  const cells = new Set(rows.map(row => `${row.role}\0${row.screen}`));
  const screens = new Set(rows.map(row => row.screen));
  if (cells.size !== rows.length || !screens.size || [...screens].some(screen =>
    !rows.some(row => row.screen === screen && row.allowed) || !rows.some(row => row.screen === screen && !row.allowed))) return false;
  try {
    const observations = await Promise.all(rows.map(async row => {
      const result = await observe(row.role, row.screen);
      return row.allowed ? result.reachedScreen && result.status === 200 :
        !result.reachedScreen && (result.status === 401 || result.status === 403);
    }));
    return observations.every(Boolean);
  } catch { return false; }
}
