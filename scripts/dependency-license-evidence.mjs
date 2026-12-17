// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const noticeFile = /^(?:copying|copyright|licen[sc]e|notice)(?:[._-]|$)/i;
const readmeFile = /^readme(?:[._-]|$)/i;

export function copyrightLines(text) {
  return text.split(/\r?\n/).map(line => line.trim()).filter(line => {
    const match = /^(?:[-*>]\s+)?(?:(?:[\w.-]+ )+(?=(?:copyright \(c\)|©))|[\w .&]+&\s+(?=©)|TypeScript port |Original code |Port to TypeScript )?(?:SPDX-FileCopyrightText:\s*|copyright(?=\s|[:©(])\s*:?\s*|©\s*)(?:\(c\)\s*)?(.+)$/i.exec(line);
    return match && !/^(?:notices?\b|holders?\b|owners?\b|in (?:it|the)\b|law\b|and\b|is\b|to\b|or\b|license\b|statement\b|\(s\)|\[|<year>|\{)/i.test(match[1])
      && /\p{L}/u.test(match[1]);
  });
}

export function readEvidence(dir) {
  const names = readdirSync(dir).sort().filter(name =>
    (noticeFile.test(name) || readmeFile.test(name)) && lstatSync(join(dir, name)).isFile());
  const evidence = names.map(name => [name, readFileSync(join(dir, name), "utf8")]);
  const notices = evidence.filter(([name]) => noticeFile.test(name));
  const readmes = evidence.filter(([name]) => readmeFile.test(name)).flatMap(([name, text]) => {
    const section = /(?:^|\n)#{1,6}\s+licen[sc]e\b[^\n]*\n([\s\S]*?)(?=\n#{1,6}\s|$)/i.exec(text)?.[1]?.trim();
    if (!notices.length && section) return [[name + " (License section)", section]];
    const lines = copyrightLines(text);
    return lines.length ? [[name + " (copyright excerpts)", lines.join("\n")]] : [];
  });
  return [...notices, ...readmes];
}
