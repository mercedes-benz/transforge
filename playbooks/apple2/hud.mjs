// Implements hud.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Defines ticks Per Minute. */
export const ticksPerMinute = 725;
const limit = 60;
const ticksPerSecond = Math.floor(ticksPerMinute / 60);
const schedule = [60, 55, 50, 45, 40, 35, 30, 25, 20, 15, 10, 5, 4, 3, 2, 1]
  .map(left => (limit - left) * ticksPerMinute + Number(left === 1))
  .concat(limit * ticksPerMinute + 5, 65535);
const settledDeath = new Set([177, 178, 185]);

/** Returns remaining Time. */
export function remainingTime(elapsed) {
  const minutes = Math.max(0, limit + 1 - Math.ceil(elapsed / ticksPerMinute));
  const seconds = minutes < 2
    ? Math.max(0, limit + 1 - Math.ceil((elapsed - (limit - 1) * ticksPerMinute) / ticksPerSecond)) : 0;
  return { minutes, seconds };
}

/** Start Hud. */
export function startHud(level, previous, showTime = false) {
  return {
    elapsed: previous?.elapsed ?? 0, nextTime: previous?.nextTime ?? 0,
    request: showTime ? 1 : previous?.request ?? 0,
    message: level !== 0 && level !== 14 ? "level" : "",
    timer: level !== 0 && level !== 14 ? 20 : 0,
    page: previous?.page ?? 0, deadTicks: 0, continueEnded: false,
  };
}

/** Returns advance Hud. */
export function advanceHud(hud, { level, alive, frame, requestTime, clockStopped = false, deathCue = false }) {
  const next = { ...hud, page: hud.page ^ 1 };
  if (requestTime) next.request = 3;
  if (alive && level > 0 && level < 14 && !clockStopped) {
    next.elapsed = Math.min(65535, next.elapsed + 1);
    const due = schedule[next.nextTime];
    if (!next.timer && due !== undefined && (next.elapsed >> 8) >= (due >> 8) && (next.elapsed & 255) >= (due & 255)) {
      next.nextTime++;
      next.request = 2;
    }
  }
  const { minutes, seconds } = remainingTime(next.elapsed);
  if (alive && next.request) {
    if (minutes < 2 && seconds && level < 14) {
      if (seconds < 2) {
        next.request = 0;
        next.timer = 0;
      } else if (next.message === "time" || !next.timer) {
        next.message = "time";
        next.request = 1;
        next.timer = 1;
      }
    } else if ((minutes >= 2 || seconds || next.request >= 3) && !next.timer) {
      next.message = "time";
      next.timer = next.request >= 4 ? 25 : 20;
      next.request = 0;
    }
  }
  if (!alive && settledDeath.has(frame)) {
    if (next.deadTicks < 4) next.deadTicks++;
    else if (level && (minutes || seconds) && !deathCue && !next.continueEnded) {
      if (next.message !== "continue" || !next.timer) {
        next.message = "continue";
        next.timer = 255;
      } else if (next.timer === 1) next.continueEnded = true;
    }
  }
  const display = next.timer > 0;
  if (display) next.timer--;
  return { ...next, display };
}

/** Returns hud Message. */
export function hudMessage(hud, level, alive) {
  if (!hud.display) return "";
  if (!alive) return hud.timer >= 15 &&
    (hud.timer >= 95 || (hud.timer & 7) < 3) ? "Press button to continue" : "";
  if (hud.timer >= 18) return "";
  if (hud.message === "level") return `Level ${Math.min(level, 12)}`;
  if (hud.message !== "time") return "";
  const { minutes, seconds } = remainingTime(hud.elapsed);
  return minutes >= 2 ? `${minutes} minutes left` : `${seconds} seconds left`;
}

const kidX = [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12];
const kidShift = [0, 1, 2, 3, 4, 5, 6, 0, 1, 2, 3, 4];
const oppX = [39, 38, 37, 36, 35, 34, 32, 31, 30, 29, 28, 27];
const oppShift = [5, 4, 3, 2, 1, 0, 6, 5, 4, 3, 2, 1];

function layer(image, x, y, shift = 0, mask = "sta", mirror = false) {
  return { image, x, y, shift, mask, mirror };
}

/** Returns strength Layers. */
export function strengthLayers(strength, maximum, flashingPage, opponent = false) {
  if (opponent && !strength) return [];
  const x = opponent ? oppX : kidX;
  const shifts = opponent ? oppShift : kidShift;
  const layers = [];
  let drawn = 0;
  while (drawn < strength && (strength !== 1 || flashingPage)) {
    const left = strength - drawn;
    const line = left >= 4 ? 3 : left === 3 ? 2 : 1;
    layers.push(layer(left > 1 ? 0x88 + line : 0x88, x[drawn], 191, shifts[drawn], "sta", opponent));
    drawn += line;
  }
  const end = opponent ? drawn + 1 : maximum;
  for (; drawn < end && drawn < x.length; drawn++)
    layers.push(layer(0x8c, x[drawn], 191, shifts[drawn], "and", opponent));
  return layers;
}

/** Returns visible Opponent Strength. */
export function visibleOpponentStrength(strength, id, level) {
  return id === 4 || id === 24 || (id === 1 && level !== 12) ? 0 : strength;
}

function messageLayers(hud, { level, alive, row, column, action }) {
  const text = hudMessage(hud, level, alive);
  if (!text) return [];
  if (!alive) return [layer(0x7c, 13, column & 1 ? 73 : 168)];
  if (hud.message === "level") {
    const displayLevel = Math.min(level, 12);
    const layers = [layer(0x7b, 15, 90), layer(0x7a, 16, 85, displayLevel < 10 ? 3 : 0, "ora")];
    if (displayLevel >= 10) layers.push(layer(0x71, 22, 85, 0, "ora"));
    return layers.concat(layer(0x70 + displayLevel % 10, 23, 85, 0, "ora"));
  }
  const { minutes, seconds } = remainingTime(hud.elapsed);
  const y = minutes < 2 && row === 1 && action !== 3 && action !== 4 ? 153 : 90;
  const amount = minutes < 2 ? seconds : minutes;
  const layers = [layer(0x7d, 11, y)];
  if (amount >= 10) layers.push(layer(0x70 + Math.floor(amount / 10), 12, y - 5, 0, "ora"));
  layers.push(layer(0x70 + amount % 10, 13, y - 5, 0, "ora"));
  if (minutes < 2) layers.push(layer(0x7f, 14, y - 5));
  return layers;
}

/** Returns hud Layers. */
export function hudLayers(hud, actor) {
  return [
    ...strengthLayers(actor.strength, actor.maxStrength, hud.page),
    ...strengthLayers(visibleOpponentStrength(actor.guardStrength, actor.guardId, actor.level), 0, hud.page, true),
    ...messageLayers(hud, actor),
  ];
}

/** Returns hud Frame Id. */
export function hudFrameId(image) {
  return `BGTAB${1 + (image >> 7)}.DUN-${image & 127}`;
}

function mirrorBits(byte) {
  let reversed = 0x80;
  for (let bit = 0; bit < 7; bit++) reversed |= ((byte >> bit) & 1) << (6 - bit);
  return reversed;
}

/** Returns paint Hud. */
export function paintHud(packed, layers, lookup) {
  const stride = 40;
  for (const { image, x, y, shift, mask, mirror } of layers) {
    const rows = lookup(hudFrameId(image));
    for (const [line, bytes] of rows.entries()) {
      const left = x - (mirror ? bytes.length : 0);
      if (left < 0 || left >= stride) continue;
      const start = (y - rows.length + 1 + line) * stride + left;
      const combine = (index, value) => mask === "sta" ? value : mask === "and" ? packed[index] & value : packed[index] | value;
      let carry = packed[start] & (0x80 | ((1 << shift) - 1));
      const width = Math.min(bytes.length, stride - left);
      for (let col = 0; col < width; col++) {
        const byte = mirror ? mirrorBits(bytes[bytes.length - 1 - col]) : bytes[col];
        packed[start + col] = combine(start + col, 0x80 | ((byte << shift) & 127) | carry);
        carry = shift ? (byte & 127) >> (7 - shift) : 0;
      }
      if (left + width < stride) {
        const end = start + width;
        packed[end] = combine(end, (packed[end] & (255 << shift)) | carry);
      }
    }
  }
}
