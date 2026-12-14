<!-- Documents pop ntsc. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Prince of Persia: NTSC colour

## Decoder versus Apple2js

Apple2js `ee0aed25f73c69d0245e86a2a5fccb3324c3056c` booted the original Side A disk
(SHA-256 `7e31597f1b1c11a025238fa75027150c1b4329936bbeb4da7e33134b8ac8cdb7`).
An extracted Level 1 HGR page was fed to Apple2js's NTSC/YUV shader. This
compares its active RGB output before CRT presentation against TransForge's
decoder on the same input, with both frames line-doubled to 560×384.
It does not measure game geometry, actor state, torch phase, or display scaling.

| Receipt field | Value |
|---|---|
| Exact mismatched content pixels | 2,936 / 147,776 (1.9868%) |
| Maximum exact mismatch | 10% |
| Result | Pass |
| Extracted page JSON SHA-256 | `602a8a3c4846c168cdd404b8fe670aa37b2050adbef084c38ef2a68b371577b1` |
| Emulator shader PNG SHA-256 | `04b219d7356c84c5818787ca6b53bd2ee50a85d46491aafe6d715bd0167b9c4d` |

Repeat the check with `node projects/playbooks/apple2/check-ntsc.mjs <page.json> <emulator-shader.png>`.
Local receipt: `runs/ntsc-1796405904758/decoder-parity.json`. The
disk, extracted HGR page, and shader image are not tracked.

## Generated build

Crossplane run `ntsc-1796405904758` generated commit
`c32373da36892f262654d3d19dfb1f3b91a729e3` without hand-editing the
target. The only changes from the earlier generated candidate were the
canvas dimensions, decoder, render call and build/serve packaging.
The conversion validator passed all ten scenarios, including native canvas
dimensions and all nine gameplay/start-state checks.

Independent browser run `pop-coverage-1796406003759` passed **750/750**
directed cuts and **2/12** exit probes, retaining the agreed colour-slice
baseline. The full coverage verdict remains false: the other ten exits
and the sampled Level 7 route were not fixed by this colour-only change.

The 560×384 regenerated canvas at `~/pop-after2/ntsc-target.png`
shows blue stone and dark mortar with visible artifact texture.
This screenshot was visually inspected, not treated as the shader oracle.
