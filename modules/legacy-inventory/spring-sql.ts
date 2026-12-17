// Locates SQL schema scripts and their CREATE TABLE statements.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const schemaFile = /(?:^|\/)(?:db\/[^/]+|resources)\/schema\.sql$/i;

/** Selects the schema scripts of the preferred dialect folder, or the only schema script when no folder is preferred. */
export function sqlDialectFiles(paths: readonly string[], dialect: string) {
  const schemas = paths.filter(path => schemaFile.test(path)).sort();
  const preferred = schemas.filter(path => path.split("/").includes(dialect));
  return preferred.length ? preferred : schemas.length === 1 ? schemas : [];
}

/** Returns the upper-cased names and lines of the tables a script creates. */
export function sqlTables(text: string) {
  return [...text.matchAll(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"\w]+\.)?[`"]?(\w+)[`"]?\s*\(/gi)]
    .map(match => ({ name: match[1]!.toUpperCase(), line: text.slice(0, match.index).split("\n").length }));
}
