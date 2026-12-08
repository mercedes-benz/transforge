<!-- Documents pop all levels. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Prince of Persia: source-oracle gameplay and traversal

## Promoted HTML5 build
Crossplane run `shadow-1796426445861` produced `f3bd16c3e687fc6f80ddcfb47962511551c70bf1`. Port `18304` serves matching game, Shadow, reunion, and XOR modules. All three slices passed; the largest module is 292 lines (limit: 299).

Independent browser run `pop-coverage-1796427576664` passed fixed-tick movement and the [Level 7 route](pop-level-seven.md), 750/750 directed room cuts, 12/12 exits, 1/1 loose floors, 5/5 potions, 3/3 gates and plates, 4/4 combat, 2/2 spikes, 2/2 chompers, 3/3 live HUD, 3/3 live audio, 3/3 skeleton, and 5/5 Shadow probes.
The Level 3 probes check the bones trigger, five arise poses, hidden strength, sword recoil, and no duplicate resurrection.
The Shadow probes check the Level 4 mirror, Level 5 potion theft, Level 6 plunge and handoff, and both Level 12 outcomes (shared death or reunion with delayed bridge creation).
Evidence: `runs/pop-coverage-1796427576664/agent/001-source-traversal/output/` (`result.json`, `skeleton.png`, `shadow.png`).
These are source-oracle gameplay checks, not an uninterrupted playthrough, new emulator pixel comparison, or listening comparison.

## Original Apple II comparison

The prior preview is **not visually equivalent** to the original. Apple2js (`ee0aed25f73c69d0245e86a2a5fccb3324c3056c`) booted the published
Side A disk
(`7e31597f1b1c11a025238fa75027150c1b4329936bbeb4da7e33134b8ac8cdb7`).
The original Level 1 room has black recesses, blue ledges and pillars,
two animated torches near the entrance, and three orange health triangles.
Ctrl+K selects keyboard control in the original; holding L then visibly
moves the prince to the right.

Evidence in `~/pop-after2/`: `original-l1-settled.png`,
`original-l1-keyboard-moving.png`, and the baseline comparison
`l1-{original-view,prior-build,prior-build-diff}.png`. The comparison crops
the emulator border and scales the prior 280×192 canvas to the emulator's
560×384 display area. The coarse comparator flagged **8,740 / 9,427**
content cells (**92.71%**) against the prior build's Level 1 start canvas.
This is a diagnostic comparison, not native-pixel parity: pose, flame
phase, and artifact-color decoding are not aligned.

The coverage runner accepts a third argument: a JSON file with a
`scenarios` array using the browser scenario schema. Each supplied visual
scenario must name an adjacent independent PNG and its SHA-256 under
`composite.reference`. A run without that manifest checks gameplay and
traversal only.

Conversion `pop-1796396974036` verified 652 art frames, 225 animation
references (two marked unknown), 288 rooms, and 20 sound events. It wrote
a target but stopped before conversion validation: the first converter
turn used 2,998,869 raw tokens against the 2,000,000 per-turn limit.
Standalone browser run `pop-coverage-1796397383081` checked that uncommitted
target. It failed the emulator comparison (**91.98%** mismatch; **15%**
maximum), passed **748/750** room cuts and **10/12** exits, and passed the
real-keyboard scenario. The missed cuts were L6 room 1 down to room 3 and
L12 room 23 right to room 13; the missed exits were L4→L5 and L10→L11.
The generated settled frame shows the opening room's window, recesses,
pillars, torches, and prince on the floor, but its color and pixel patterns
still differ from the emulator. The entry and several movement assertions
failed, and combat, object interactions, and sound were not verified.
The `original-l1-settled-{reference,game,diff}.png` triplet in
`~/pop-after2/` is from that failing run. The prior preview was not replaced.

### Packed HGR color and native-grid follow-up

The asset-only run `pop-1796397880073` produced 652 images and 652
packed Hi-Res payloads; a separate byte comparison found all 652 payloads
identical to their cited source image rows after reversing row order.
The converter must retain bit 7 and apply artifact colors to the final
composited scanline, rather than reverse-engineering phase from RGB art.

Using Apple2js page flips to advance the original, I compared its 2D
video output and the decoded emulated framebuffer at **280×192**. All
**25,168/25,168** nonblack pixels matched exactly. The
previous generated frame still had **49.62% mismatch** on the same grid.
This lower baseline is not a rendering pass, and the poses and torches
in that comparison are not synchronized.
`~/pop-after2/stepped-original-settled-{reference,game,diff,decoded,decoder-diff}.png`
contains the diagnostic frames.

The background-only conversion `pop-1796398136671` passed the separate
emulator-backed gate in one turn: **1.5758% mismatch** against the **15%**
limit. The independent idle reference is SHA-256 pinned, supplied by
`--references-dir`, and not available to the converter agent. The
generated background has the window, blue ledges and pillars, left wall
shading, and two torches; it does not contain the hero or HUD. The
original flame phase is not yet synchronized. I inspected the generated
background and original reference. See
`~/pop-after2/original-l1-background-{reference,game,diff}.png`.
This static target has no room movement or exits, so it is not a preview
replacement or a traversal pass.

The separate opening-entry conversion `slice2-project-1796398767585`
passed both configured checks on generated commit `f0ee7bb`. The hero
starts airborne in frame `CHTAB2-50`, moves down on the next tick, and is
grounded by tick 10. The background comparator reported **2.9461%**
mismatch. That score is a coarse color-cell comparison on a normalized
280×192 grid, not exact pixel parity: the opening sprite is airborne in
the capture and the original reference is standing. Exact native-pixel
mismatch was **24.77%** for the static target and **25.69%** for the
entry target. See `~/pop-after2/slice2-l1-{reference,game,diff}.png`
and `~/pop-after2/slice2-opening-landed.png`. The entry target does not
provide playable traversal and did not replace the preview.

The separate movement conversion `slice3-project-1796399173517`
kept the entry and background checks green but did not pass walk/run
after three verifier rounds. The final attempt passed **6/7 scenarios**:
running advanced 26 units in eight ticks, but the preceding walk and
run-start intervals moved 18 and 32 units instead of 14 and 36.
See `agent/007-validate-s3-motion-2/output/result.json` in that run.
This target was not accepted or used for traversal or preview.

### Emulator-traced controls and exact color gate

The original was paused on the Level 1 standing frame (6502 frame 15,
`KidX=77`, `KidY=118`). I restored the same machine checkpoint for the
two branches and sampled the character record in zero page at each video
page flip. Right with keyboard action button 0 moved **11** units in
**12** frames (77→88); right without the button moved **36** in **14**
(77→113). The next eight unmodified frames moved **23** (113→136) and
stepped off the ledge to y=136. The earlier 26-unit repeated-cycle check
did not account for that ledge. The new checks exercise the separate
button branches of `CTRL.S:standing`, with Shift mapped to the action button.
The raw traces and PNGs are `~/pop-after2/action-{walk-settled,run-start-settled,run-cycle-settled}*`.

The old background renderer rounded the 75% artifact fringe instead of
truncating it like Apple2js's 2D renderer. **5,910** mismatches were blue
fringe pixels differing by one blue-channel unit. Re-decoding the static
target's packed composition with the chassis decoder reduced exact
mismatch from **24.77%** to **1.73%** (443/25,658 content pixels); the
coarse score remained **1.5758%**. This is a diagnostic, not a new
generated target verdict. See `~/pop-after2/fringe-truncated-diagnostic-{game,native-diff}.png`.
The playbook now requires both **≤15%** coarse and **≤10%** exact
mismatch; the additional settled comparison pins the paused original
frame and checks the generated standing pose before comparing. Torch
phase is not locked, and the pinned standing frame still shows the
original transient level label.

Unpatched movement conversion `slice3-project-1796400646832` passed
**9/9** checks at generated commit `bd8ea17`. Background mismatch was
**2.95% coarse / 2.98% exact**; the pose-matched standing frame was
**5.18% coarse / 4.01% exact**. See `~/pop-after2/original-l1-settled-{reference,game,native-diff}.png`
and `agent/005-validate-s3-motion-1/output/result.json` in that run.
The combined room/exit turn exceeded its budget. Its unfinished output, seeded from the older entry commit,
scored **750/750 cuts** and **1/12 exits** in `pop-coverage-1796401493854`, failing movement and exact color.

The room-only conversion `s4base-1796401714244` started from the accepted
movement target. Generated commit `c5850ce` passed **10/10** checks,
retaining both visual scores and the source-faithful movement assertions.
Independent traversal run `pop-coverage-1796401973655` passed **750/750**
directed room cuts but **0/12** exits; this room slice deferred exit behavior.
The earlier exit attempt (`s5exit-1796401974572`, validation `pop-coverage-1796402652125`) failed: only **2/12 exits** passed, and nine stair probes overshot by one level.
Crossplane run `source-exits-ntsc-1796407922735` produced unedited target commit `4e2ace9131717cc2bb74b624fba4f7cc13e8edea`, passing **9/9 movement and level-start checks**. Independent run `pop-coverage-1796408133331` passed **750/750 directed cuts** and **12/12 exits**; the Level 12 probe enters room 23 using movement input.
The previous Level 7 route gate used a no-Shift entry that lands lethally in room 3. The [source-derived Level 7 route](pop-level-seven.md) replaces it with the Shift grab, loose floor, gate and potion path while retaining the required visit to room 4 and exit to Level 8. This remains separate from the passing direct Level 7 exit probe.
Visually checked the candidate's blue-stone opening in `~/pop-after2/source-exits-target.png`.

## Preview presentation and keyboard follow-up

Historical run `pop-coverage-1796395403212` passed **10/10** scenarios, including **750/750** cuts and **12/12** exits.
The 280×192 Level 1 and 2 snapshots matched the salvaged compositions exactly, not the emulator.
The Level 1 snapshot was the generated tick-zero stand, not the `SUBS.S:STARTKID` step-fall.
A real ArrowRight press after landing moved and animated the hero without manual stepping.

Browser captures: `~/pop-before/{l1-start,l1-moving}.png` and `~/pop-after/{l1-start,l1-moving}.png`. Verdict and evidence:
`runs/pop-coverage-1796395403212/agent/001-source-traversal/output/`.

## Earlier traversal and gameplay

Crossplane run `pop-coverage-1796394160767` passed **8/8 scenarios**:
the six gameplay scenarios below, **750/750 directed room cuts**, and
**12/12 level exit conditions**, with no failing probes. The validator
read destinations from the original level files' `MAP` table and decoded
exit plate targets using `LINKLOC` and `LINKMAP`.

Room probes use the gameplay cut routine without replaying the approach.
Exit probes use the linked plate and stairs, the Level 6 plunge, or the
Level 12 handoff from room 23; they do not test Level 13 gameplay.

The run root contains `coverage.json`; under
`agent/001-source-traversal/output/` are `result.json`, `room-cuts.json`,
`level-exits.json`, `room-cuts.png`, and `level-exits.png`.

To reproduce on the recorded generated build after rebuilding and loading
the validator-browser image:

```sh
node --import tsx projects/pop-coverage.ts runs/pop-browser-1796392535447 runs/legacy-sources/apple2
```

Crossplane verdict `runs/pop-browser-1796392535447/parity.json` recorded
**6/6 passing** on the generated all-level build. There is no legacy disk
image in the source checkout; the 6502 data tables are the parity reference.
These scenarios do not establish exhaustive gameplay parity or cutover readiness.

| Scenario | Browser result |
|---|---|
| Composition | **1.54%** mismatch (25% limit); the captured frame visibly shows the room and hero |
| Walk/run | After the opening fall and turn, exactly 14 units in 12 walk ticks, 36 in 14 run-start ticks, and 26 in 8 running ticks |
| Turn | Facing right, then left, under manual frame stepping |
| Jump | Airborne from the jump input and grounded after landing |
| Fixed-tick movement | Verified airborne start, then landing and movement by tick 30 |
| Source level starts | Loaded **12/12** start rooms at tick zero; also traversed Level 7 down links 17 → 1 → 3, lateral links 3 → 4 → 3, and the exit to Level 8 room 1 |

The Level 7 input route opens the exit via its linked floor plate before
pressing Up; the final transition does not call `__LOAD_LEVEL__`.
Local captures are in `runs/pop-browser-1796392535447/evidence/`:
`composite-match-game.png`, `composite-match-reference.png`,
`composite-match-diff.png`, `walk-run.png`, `turn.png`, `jump.png`,
`fixed-tick-movement.png`, and `source-level-starts.png` (Level 8 after the exit).

## Asset approval

The original run, `pop-1796388348953`, did not reach the gate. Retry
`pop-1796389327043` used the verified salvage from
`pop-1796388614316` and reran gameplay extraction. Before approving
the retry, I inspected the 1280×3900 contact sheet, including the dungeon
tile art and indexed character frames. The independent checks reported
652 art frames, 114 animation sequences, 85 gameplay records, 24 rooms
and 68 links, 32 composition pieces, and 20 sound entries. The frame
map covered 225/225 animation references, including two explicit unknowns.

Contact sheet: `runs/pop-1796389327043/contact-sheet.png`
(SHA-256 `e2c7c5bf6b56536f287f943606ba2c0ff07a0440c64cdf059ac99d29e2679bc1`).

## Browser evidence: all-level build

The first integrated validation in `pop-1796391105570` passed **2/6**
scenarios. The composition mismatch was **9.35%** (25% limit), and
`__LOAD_LEVEL__(n)` returned the expected level, source start room and
reset tick for **12/12 levels**. Walk/run, turn, jump, and fixed-tick
movement failed. The initial fixed-tick test expected a grounded hero,
but the target reported airborne; the legacy `STARTKID` routine selects
`stepfall` for level 1. That mismatch needs a source-based check, not a
change that forces the generated hero to start on the ground.

The verdict and screenshots are under
`runs/pop-1796391105570/agent/006-validate-s1-movement-0/output/`
(`result.json`, `source-level-starts.png`, `walk-run.png`,
`turn.png`, `jump.png`, `fixed-tick-movement.png`, and the three
composition comparison images). The level-load check does not exercise
room-edge or exit-door transitions.

The run exhausted three conversion/validation iterations. The second passed
**3/6** (walk/run, jump, and level starts); the third passed **2/6** (jump and
level starts). The final composition mismatch was **94.79%** against the same
25% limit. Walk/run passed in only one of the three rounds, which is not
deterministic speed parity. Final screenshots and verdict are in
`runs/pop-1796391105570/agent/010-validate-s1-movement-2/output/`.

## Earlier browser evidence: first-room build

The first two integrated validation attempts stopped before testing gameplay:
first the target build lacked `salvaged/levels.json`, then the reference
compositor rejected a flat tile grid. After fixing both, and making the
validator wait for asynchronously initialized frame-step hooks, a
Crossplane browser run against the generated L1 snapshot returned **4/5**:

| L1 first-room check | Result |
|---|---|
| Canvas vs. salvaged composition | Pass: 1.55% mismatch (25% limit) |
| Walk/run | Fail: `data-x` was 135 but did not meet the required 20 px increase |
| Turn | Pass |
| Jump | Pass in this run |
| Fixed-tick movement | Pass: grounded initially; moved right after exactly 20 ticks |

Saved captures are under `runs/pop-s1-evidence/ready/`:
`composite-match-game.png`, `composite-match-reference.png`,
`composite-match-diff.png`, `walk-run.png`, `turn.png`, `jump.png`
and `fixed-tick-movement.png`. The corresponding machine verdict is
`runs/pop-s1-evidence/agent/002-validate-s1-ready/output/result.json`.
The captures stay in the local run directory under the repository's
asset-publication rule.

## L1–L12 source verification

In retry `pop-1796391105570`, an independent comparison against
`EQ.S` and the raw level files matched both tile planes for all **288
rooms**, all **750 directed room links**, and every level's start room,
block, and facing. The animation extraction records `fullstep` at
14 logical units over 12 frames and the repeated `running` cycle at
26 units over 8 frames, from `chx` commands in `SEQTABLE.S`. These are
source displacements, not measured browser velocities.

I inspected the retry's 1280×3900 contact sheet before approval:
`runs/pop-1796391105570/contact-sheet.png`
(SHA-256 `201dca33765a84e64689d871bbf88d2bdb31a89b14925cc24e280259005849e5`).
Salvage reported 652 art frames, 118 animations, 225/225 frame-map
references, and no failures. This is not gameplay evidence.

| Level | Nonzero legacy room links | Generated coverage |
|---|---:|---|
| L1 | 68 | Browser loaded source start room 1 |
| L2 | 58 | Browser loaded source start room 5 |
| L3 | 67 | Browser loaded source start room 9 |
| L4 | 62 | Browser loaded source start room 1 |
| L5 | 52 | Browser loaded source start room 7 |
| L6 | 56 | Browser loaded source start room 24 |
| L7 | 66 | Browser loaded source start room 17 |
| L8 | 58 | Browser loaded source start room 1 |
| L9 | 72 | Browser loaded source start room 11 |
| L10 | 64 | Browser loaded source start room 1 |
| L11 | 59 | Browser loaded source start room 6 |
| L12 | 68 | Browser loaded source start room 3 |

The table records source inventory and the initial start-room check. The
separate runtime traversal above covers every listed link and all 12 exit
conditions. It is not a full playthrough from all level starts.
