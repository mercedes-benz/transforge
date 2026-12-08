<!-- Documents pop level seven. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Prince of Persia: Level 7 route investigation

Crossplane candidate `b85c85a026471a884406f849c514ec2919b7b1e4` passes the new entry
scenario. `SUBS.S:STARTKID1` cuts from room 17 to 1, and holding Shift reaches
the ledge-grab condition in `CTRL.S:fallon` at tick 8, at (91, 118). Without
Shift, the candidate reaches room 3 at velocity 33 and dies; `CTRL.S:hitflr`
makes 33 lethal. The independent `pop-coverage-1796412074543` run retained
750/750 directed cuts and 12/12 exit probes but still failed the full route.

The original `LEVEL7` bytes identify a route back to the bottom of room 1:

1. Climb from the opening grab, cross the top gap, and take the right links
   1 → 2 → 7. The `EQ.S:INFO` guard fields in `LEVEL7` place a guard in
   room 2 at block 4, facing left. Use `CTRL.S`'s running jump to bypass
   that guard on the upper floor; running straight through is lethal.
2. Room 7's loose floor at block 4 has empty space below at block 14 and a
   lower plate at block 24. Blocks are zero-based. `CTRL.S:CHECKPRESS` and
   `MOVER.S:BREAKLOOSE/animfloor` are the source path for detaching the floor.
   Plate 24 links to gate 22; the falling block closes it. Jump across the
   opening and enter room 9 on the right. Drop through room 9's gap to its
   bottom floor and return left to room 7. This approach reaches raise plate
   27 from the right; it opens gates 22 and 25. Room 9 has chompers at blocks
   23 and 25. The old crouch-drop trajectory put the prince in block 25's
   jaw when it closed (phase 2 in `MOVER.S:animslicer` and
   `COLL.S:CHECKSLICE`). Jump right, then drop while moving left to land
   between the jaws, and time the leftward crossing. Return before the gates
   close, following the lower floors 7 → 2 → 1.
3. Room 1's block 28 is the modifier-3 potion. `FRAMEADV.S:GETINITOBJ` shifts
   the modifier left five bits; `CTRL.S:PickItUp` decodes it.
   `MISC.S:POTIONEFFECT` sets weightlessness for 200 ticks and
   `SUBS.S:GRAVITY` caps weightless falling speed at 4.
4. Room 1 links down to 3. Room 3 plate 21 opens gate 26. Pass plate 28 to open
   staircase 23, enter room 4 on the right, then return to room 3. Press Up
   at the stairs; `SEQTABLE.S:climbstairs` hands off to Level 8.

The replacement `source-level-seven-route` gate drives only the startup and
normal inputs. It checks the shattered floor, gate 25 opening from plate 27,
effect-3 pickup and weightlessness through the drop, entry to room 4, and
arrival in Level 8 room 1. The separate `source-level-seven-entry` gate still
checks the exact Shift-grab frame. The input timings are from the generated
simulation, not an emulator trace. The older receipt below predates guards;
the current route jumps the guard without a hit and crosses the live chompers.

Independent browser run `pop-coverage-1796414667098` passed the full route on
the unedited Crossplane commit `3e386e2fbcbcc8d95fc0a062d1d1bab4d6747b47`.
Movement remained 9/9, cuts 750/750 and exits 12/12. The separate probes passed
loose floors 1/1, potions 5/5, and gates and plates 3/3.
