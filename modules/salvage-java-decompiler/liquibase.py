# Implements liquibase.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET


def schema_report(root, entry):
    visited = set()
    report = []

    def walk(file):
        file = file.resolve()
        relative = file.relative_to(root)
        if file in visited:
            return
        if len(visited) >= 200 or file.stat().st_size > 16_000_000:
            raise ValueError("Liquibase extraction limit exceeded")
        visited.add(file)
        raw = file.read_bytes()
        if b"\x00" in raw or b"<!DOCTYPE" in raw.upper() or b"<!ENTITY" in raw.upper():
            raise ValueError("Only XML without DTD or entity declarations is accepted")
        changelog = ET.fromstring(raw)
        for element in changelog:
            op = element.tag.rsplit("}", 1)[-1]
            if op == "include":
                base = file.parent if element.get("relativeToChangelogFile") == "true" else root
                walk(base / element.attrib["file"])
            elif op == "includeAll":
                raise ValueError("includeAll requires explicit changelog entries")
            elif op == "changeSet":
                for change in element:
                    name = change.tag.rsplit("}", 1)[-1]
                    if name in {"createTable", "renameTable", "dropTable", "addColumn", "dropColumn", "addForeignKeyConstraint",
                                "addPrimaryKey", "addUniqueConstraint", "createIndex", "modifyDataType", "renameColumn", "sqlFile", "sql"}:
                        report.append({"id": element.attrib["id"], "op": name, "file": str(relative), "attributes": change.attrib,
                                       "columns": [child.attrib for child in change if child.tag.rsplit("}", 1)[-1] == "column"]})

    walk(root / entry)
    return report


if __name__ == "__main__":
    print(json.dumps(schema_report(Path(sys.argv[1]).resolve(), sys.argv[2])))
