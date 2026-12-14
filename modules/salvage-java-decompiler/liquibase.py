# Implements liquibase.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
import json
from hashlib import sha256
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET


def schema_report(root, entry):
    visited = set()
    report = []
    files = []
    unsupported = []
    total = 0

    def tag(element):
        return element.tag.rsplit("}", 1)[-1]

    def omit(file, change, operation, reason):
        unsupported.append({"file": str(file), "change": change, "operation": operation, "reason": reason})

    def walk(file):
        nonlocal total
        file = file.resolve()
        relative = file.relative_to(root)
        if file in visited:
            return
        if len(visited) >= 200 or not file.is_file():
            raise ValueError("Liquibase extraction limit exceeded")
        visited.add(file)
        with file.open("rb") as stream:
            raw = stream.read(min(16_000_000, 32_000_000 - total) + 1)
        total += len(raw)
        if len(raw) > 16_000_000 or total > 32_000_000:
            raise ValueError("Liquibase extraction limit exceeded")
        if b"\x00" in raw or b"<!DOCTYPE" in raw.upper() or b"<!ENTITY" in raw.upper():
            raise ValueError("Only XML without DTD or entity declarations is accepted")
        changelog = ET.fromstring(raw)
        if tag(changelog) != "databaseChangeLog":
            raise ValueError("Expected a Liquibase XML changelog")
        files.append({"file": str(relative), "sha256": sha256(raw).hexdigest()})
        for element in changelog:
            op = tag(element)
            if op == "include":
                if any(key not in {"file", "relativeToChangelogFile"} for key in element.attrib):
                    omit(relative, None, op, "conditional-or-custom-include")
                    continue
                if not element.get("file", "").lower().endswith(".xml") or "${" in element.get("file", ""):
                    omit(relative, None, op, "non-static-xml-include")
                    continue
                base = file.parent if element.get("relativeToChangelogFile") == "true" else root
                walk(base / element.attrib["file"])
            elif op == "includeAll":
                raise ValueError("Unsupported Liquibase includeAll requires explicit changelog entries")
            elif op == "changeSet":
                identifier = element.attrib["id"]
                author = element.get("author", "")
                if any(key in element.attrib for key in ("context", "contextFilter", "labels", "dbms", "ignore")) or any(
                        tag(child) == "preConditions" for child in element):
                    omit(relative, identifier, op, "conditional-change-set")
                    continue
                for change in element:
                    name = tag(change)
                    if name in {"comment", "rollback", "validCheckSum"}:
                        continue
                    if name not in {"createTable", "renameTable", "dropTable", "addForeignKeyConstraint", "dropForeignKeyConstraint"}:
                        omit(relative, identifier, name, "not-modeled")
                        continue
                    qualifiers = [value for key, value in change.attrib.items() if re.search("(?i)(catalog|schema)name$", key)]
                    if any(qualifiers) or any("${" in value for value in change.attrib.values()):
                        omit(relative, identifier, name, "qualified-or-dynamic-identifier")
                        continue
                    if any(tag(nested) == "constraints" for column in change for nested in column):
                        omit(relative, identifier, name, "inline-constraints-not-modeled")
                    report.append({"id": identifier, "author": author, "op": name, "file": str(relative),
                                   "attributes": change.attrib, "columns": [child.attrib for child in change if tag(child) == "column"]})
            else:
                omit(relative, None, op, "not-modeled")

    walk(root / entry)
    return {"changes": report, "files": files, "unsupported": unsupported}


if __name__ == "__main__":
    print(json.dumps(schema_report(Path(sys.argv[1]).resolve(), sys.argv[2])))
