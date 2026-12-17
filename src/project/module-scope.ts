// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

const unique = <T>(items: T[]) => new Set(items).size === items.length;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const moduleScope = z.strictObject({
  inventorySha256: digest,
  name: z.string().trim().min(1).max(100),
  entryPoints: z.array(z.string().regex(/^(action|screen):[a-f0-9]{64}$/)).min(1).max(4000).refine(unique),
  tables: z.array(z.string().regex(/^[A-Z_][A-Z0-9_.]{0,127}$/)).min(1).max(10000).refine(unique),
  files: z.array(z.string().max(500).refine(value =>
    !/[\\:\p{C}]/u.test(value) && value.split("/").every(part => part && part !== "." && part !== "..")))
    .max(5000).refine(unique),
  deferredReason: z.string().trim().min(1).max(500),
});
export type ModuleScope = z.infer<typeof moduleScope>;
