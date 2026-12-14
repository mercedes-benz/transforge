// Implements hires.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const palette = [[0, 0, 0], [255, 255, 255], [255, 68, 253], [20, 245, 60], [20, 207, 253], [255, 106, 60]];

/** Expand a standard HGR page into 192 consecutive rows of 40 display bytes. */
export function unpackHgrPage(page) {
  if (page.length !== 8192) throw new RangeError("An HGR page must contain 8192 bytes.");
  const raster = new Uint8Array(40 * 192);
  for (let y = 0; y < 192; y++) {
    const offset = ((y & 7) << 10) + (((y >> 3) & 7) << 7) + (y >> 6) * 40;
    raster.set(page.subarray(offset, offset + 40), y * 40);
  }
  return raster;
}

/** Decode complete rows, not individual sprites: adjacent bits span byte and layer boundaries. */
export function decodeHgr(raster, stride = 40, originX = 0) {
  if (!Number.isSafeInteger(stride) || stride < 1 || raster.length % stride !== 0 || !Number.isSafeInteger(originX))
    throw new RangeError("Invalid HGR raster dimensions or horizontal origin.");
  const width = stride * 7, height = raster.length / stride;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const bit = x => x >= 0 && x < width && ((raster[row + Math.floor(x / 7)] >> (x % 7)) & 1);
    for (let x = 0; x < width; x++) {
      const on = bit(x), left = bit(x - 1), right = bit(x + 1);
      const phase = (x + originX) & 1;
      const pair = raster[row + Math.floor(x / 7)] & 128 ? 4 : 2;
      const color = on ? (left || right ? 1 : pair + phase) : (left && right ? pair + (phase ^ 1) : 0);
      const offset = (y * width + x) * 4;
      const intensity = !on && color ? 0.75 : 1;
      for (let channel = 0; channel < 3; channel++) data[offset + channel] = Math.floor(palette[color][channel] * intensity);
      data[offset + 3] = 255;
    }
  }
  return { width, height, data };
}

const sampleRate = 14_318_180;
const radius = 8;
const tau = 2 * Math.PI;
const filterWindow = Array.from({ length: radius * 2 + 1 }, (_, i) => {
  const order = radius * 2;
  const beta = Math.cosh(Math.acosh(10 ** (50 / 20)) / order);
  const tap = Array.from({ length: order }, (_, k) => {
    const x = Math.abs(beta * Math.cos(Math.PI * k / order));
    const amplitude = x > 1 ? Math.cosh(order * Math.acosh(x)) : Math.cos(order * Math.acos(x));
    return amplitude * Math.cos(tau * k * (i + radius) / order);
  }).reduce((sum, value) => sum + value, 0);
  return i === 0 || i === order ? tap / 2 : tap;
});

function lowPass(bandwidth, gain) {
  const taps = filterWindow.map((weight, i) => {
    const angle = tau * bandwidth * (i - radius) / sampleRate;
    return weight * (angle ? Math.sin(angle) / angle : 1);
  });
  const sum = taps.reduce((total, tap) => total + tap, 0);
  return taps.map(tap => tap * gain / sum);
}

const luma = lowPass(2_000_000, 1);
const chroma = lowPass(600_000, 2 * 0.8);
const carrier = Array.from({ length: 4 }, (_, i) => tau * ((i + 0.5) / 4 - 33 / 360));
const sine = carrier.map(Math.sin);
const cosine = carrier.map(Math.cos);

/** Decode the active HGR signal using the Apple2js NTSC/YUV monitor settings, without CRT display effects. */
export function decodeHgrNtsc(raster, stride = 40, originX = 0) {
  if (!Number.isSafeInteger(stride) || stride < 1 || raster.length % stride !== 0 || !Number.isSafeInteger(originX))
    throw new RangeError("Invalid HGR raster dimensions or horizontal origin.");
  const width = stride * 14, height = (raster.length / stride) * 2;
  const data = new Uint8ClampedArray(width * height * 4);
  const signal = new Uint8Array(width + radius * 2);
  for (let y = 0; y < height / 2; y++) {
    signal.fill(0);
    for (let col = 0; col < stride; col++) {
      const index = y * stride + col;
      const cell = raster[index];
      const delay = cell >> 7;
      const start = radius + col * 14 + delay;
      if (delay) signal[start - 1] = col ? (raster[index - 1] >> 6) & 1 : 0;
      for (let bit = 0; bit < 7; bit++) {
        const sample = (cell >> bit) & 1;
        const x = start + bit * 2;
        signal[x] = sample;
        if (x + 1 < radius + width) signal[x + 1] = sample;
      }
    }
    const row = y * 2 * width * 4;
    for (let x = 0; x < width; x++) {
      let yValue = 0, u = 0, v = 0;
      for (let i = 0; i < luma.length; i++) {
        if (!signal[x + i]) continue;
        const phase = (x + i - radius - originX * 2) & 3;
        yValue += luma[i];
        u += chroma[i] * sine[phase];
        v += chroma[i] * cosine[phase];
      }
      const pixel = row + x * 4;
      data[pixel] = 255 * (yValue + 1.139883 * v);
      data[pixel + 1] = 255 * (yValue - 0.394642 * u - 0.580622 * v);
      data[pixel + 2] = 255 * (yValue + 2.032062 * u);
      data[pixel + 3] = 255;
    }
    data.copyWithin(row + width * 4, row, row + width * 4);
  }
  return { width, height, data };
}
