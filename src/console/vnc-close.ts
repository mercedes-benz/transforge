// Implements vnc close.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Returns vnc Close Code. */
export function vncCloseCode(masked: boolean, log: (code: number) => void) {
  const header = Buffer.alloc(14);
  const status = Buffer.alloc(2);
  let used = 0, length = 0, remaining = 0n, read = 0, stopped = false;
  return (chunk: Buffer) => {
    let offset = 0;
    while (!stopped && offset < chunk.length) {
      if (remaining === 0n) {
        header[used++] = chunk[offset++]!;
        if (used < 2) continue;
        length = header[1]! & 127;
        const extended = length === 126 ? 2 : length === 127 ? 8 : 0;
        if (used < 2 + extended + (masked ? 4 : 0)) continue;
        if (Boolean(header[1]! & 128) !== masked) { stopped = true; return; }
        remaining = extended === 8 ? header.readBigUInt64BE(2) :
          BigInt(extended ? header.readUInt16BE(2) : length);
        if ((header[0]! & 15) === 8) {
          if (header[0] !== 0x88 || length === 1 || extended) { stopped = true; return; }
          if (remaining === 0n) { stopped = true; log(1005); }
        }
        if (remaining === 0n) used = 0;
        continue;
      }
      if ((header[0]! & 15) === 8) {
        status[read] = chunk[offset++]! ^ (masked ? header[2 + read]! : 0);
        remaining--; read++;
        if (read === 2) {
          stopped = true;
          const code = status.readUInt16BE();
          if ((code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
            (code >= 3000 && code <= 4999)) log(code);
        }
      } else {
        const available = BigInt(chunk.length - offset);
        const skip = remaining < available ? remaining : available;
        offset += Number(skip);
        remaining -= skip;
        if (remaining === 0n) used = 0;
      }
    }
  };
}
