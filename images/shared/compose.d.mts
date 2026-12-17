// Declares types for container composition.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { PNG } from "pngjs";
type Overlay = { frameId: string; x: number; y: number; mask: "sta" | "ora" | "and" | "xor" | "transparent"; mirror?: boolean };
/** Returns compose Room. */
export function composeRoom(runDir: string, room: string, overlays?: Overlay[]): PNG;
