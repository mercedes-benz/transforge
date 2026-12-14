// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export async function zipFilenames(file) {
  const tail = new DataView(await file.slice(Math.max(0, file.size - 65_557)).arrayBuffer());
  for (let at = tail.byteLength - 22; at >= 0; at--) {
    if (tail.getUint32(at, true) !== 0x06054b50 || at + 22 + tail.getUint16(at + 20, true) !== tail.byteLength) continue;
    const total = tail.getUint16(at + 10, true);
    const size = tail.getUint32(at + 12, true);
    const start = tail.getUint32(at + 16, true);
    if (total > 1000 || size > 1_048_576 || start + size > file.size - tail.byteLength + at ||
        tail.getUint32(at + 4, true) !== 0 || total !== tail.getUint16(at + 8, true))
      throw new Error("ZIP directory exceeds fingerprint limits.");
    const table = new DataView(await file.slice(start, start + size).arrayBuffer());
    const files = [];
    const decoder = new globalThis.TextDecoder();
    for (let offset = 0, index = 0; index < total; index++) {
      if (offset + 46 > size || table.getUint32(offset, true) !== 0x02014b50)
        throw new Error("Invalid ZIP directory.");
      const length = table.getUint16(offset + 28, true);
      const end = offset + 46 + length;
      offset = end + table.getUint16(offset + 30, true) + table.getUint16(offset + 32, true);
      if (offset > size) throw new Error("Invalid ZIP directory.");
      if (length && length <= 256) files.push(decoder.decode(new Uint8Array(table.buffer, end - length, length)));
    }
    return files;
  }
  throw new Error("No ZIP directory found.");
}
