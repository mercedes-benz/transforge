// Implements parity schema.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

/** Defines screen Path: the root path or an absolute path without a leading double slash. */
export const screenPath = z.string().min(1).max(400).regex(/^\/(?:(?!\/)[A-Za-z0-9._~!$&'()*+,;=:@%/?-]+)?$/)
  .refine(value => !/%(?:2e|2f|5c)|\.{2}|%0[ad]/i.test(value), "Unsafe parity screen path.");

/** Defines parity Screen. */
export const parityScreen = z.strictObject({
  kind: z.literal("screen"),
  legacyPath: screenPath,
  candidatePath: screenPath,
  read: z.string().min(1).max(120),
  inputs: z.array(z.strictObject({ selector: z.string().min(1).max(120), value: z.string().max(120) })).max(8).default([]),
});
/** Describes parity Screen. */
export type ParityScreen = z.infer<typeof parityScreen>;
