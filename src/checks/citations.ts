// Implements citations.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

/** Defines citation Schema. */
export const citationSchema = z.union([
  z.strictObject({ path: z.string().min(1).max(500), line: z.number().int().positive() }),
  z.strictObject({ path: z.string().min(1).max(500), offset: z.number().int().nonnegative(), length: z.number().int().positive() }),
  z.strictObject({ unknown: z.literal(true), reason: z.string().min(1).max(500) }),
]);
/** Describes citation. */
export type Citation = z.infer<typeof citationSchema>;
/** Reads a file at the pinned commit; undefined when it does not exist there. */
export type PinnedReader = (path: string) => Promise<Buffer | undefined>;

/** Returns the problems with one citation: undeclared file, absent file, or an out-of-range line/offset. */
export async function citationProblems(where: string, citation: Citation, declared: Set<string>, read: PinnedReader): Promise<string[]> {
  if ("unknown" in citation) return [];
  if (!declared.has(citation.path)) return [`${where} cites ${citation.path}, which is not a declared source file for this category.`];
  const bytes = await read(citation.path);
  if (!bytes) return [`${where} cites ${citation.path}, which does not exist at the pinned commit.`];
  if ("line" in citation) {
    const lines = bytes.toString("utf8").split(/\r?\n/).length;
    return citation.line > lines ? [`${where} cites ${citation.path}:${citation.line} beyond its ${lines} lines.`] : [];
  }
  return citation.offset + citation.length > bytes.length
    ? [`${where} cites ${citation.path} bytes ${citation.offset}+${citation.length} beyond its ${bytes.length} bytes.`] : [];
}
