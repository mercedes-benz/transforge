// Implements legacy mutation definition.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { z } from "zod";
import { screenPath } from "../project/parity-schema.ts";

const actionId = z.string().min(1).max(240);
const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/);
const scalar = z.union([z.string().max(500), z.number().int(), z.boolean()]);
const field = identifier.refine(value => !/password|passwd|secret|credential|token|session|authorization|api_?key/i.test(value));
const request = z.strictObject({
  method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
  path: screenPath.refine(value => value !== "/" && !/[?%]/.test(value) && !/(?:^|[/.])(?:log|sign)[_-]?out(?:$|[/.])/i.test(value)),
  encoding: z.enum(["form", "json"]),
  fields: z.record(field, scalar).refine(value => Object.keys(value).length <= 32),
});
const table = z.strictObject({ schema: identifier, table: identifier });
const column = z.strictObject({ legacy: identifier, target: identifier });
const key = column.extend({ value: scalar });
/** Defines mutation Definition. */
export const mutationDefinition = z.strictObject({ actionId, legacy: request, target: request,
  snapshot: z.strictObject({
    legacy: table, target: table, keys: z.array(key).min(1).max(8), columns: z.array(column).min(1).max(50),
  }).refine(({ keys, columns }) => {
    const all = [...keys, ...columns];
    return new Set(all.map(item => item.legacy)).size === all.length && new Set(all.map(item => item.target)).size === all.length;
  }),
});
/** Describes mutation Definition. */
export type MutationDefinition = z.infer<typeof mutationDefinition>;
/** Defines mutation Definition Sha. */
export const mutationDefinitionSha = (definition: MutationDefinition) =>
  createHash("sha256").update(JSON.stringify(mutationDefinition.parse(definition))).digest("hex");
