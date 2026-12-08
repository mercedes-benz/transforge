#!/usr/bin/env python3
# Generates a dependency license inventory from npm lockfiles and resolved Maven POMs.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
import argparse
import json
from pathlib import Path
import re
import xml.etree.ElementTree as ET


MAVEN = {"m": "http://maven.apache.org/POM/4.0.0"}
ROOT = Path(__file__).resolve().parent.parent


def npm_licenses():
    """Collect package names, versions, and declared license expressions."""
    result = {}
    for lockfile in (ROOT / "package-lock.json", *sorted(ROOT.glob("targets/*/web/package-lock.json"))):
        packages = json.loads(lockfile.read_text())["packages"]
        for path, metadata in packages.items():
            if not path or "version" not in metadata:
                continue
            package = metadata.get("name", path.rsplit("node_modules/", 1)[-1])
            result[f'{package}@{metadata["version"]}'] = metadata.get("license") or "Undeclared"
    return result


def pom_licenses(repository, coordinates, seen=frozenset()):
    """Read Maven licenses, following parent POMs when they are inherited."""
    if coordinates in seen:
        return "Undeclared"
    group, artifact, version = coordinates
    pom = repository.joinpath(*group.split("."), artifact, version, f"{artifact}-{version}.pom")
    if not pom.is_file():
        return "Undeclared"
    raw = pom.read_bytes()
    if re.search(rb"<!\s*(?:DOCTYPE|ENTITY)\b", raw, re.IGNORECASE):
        raise ValueError(f"DTD not allowed in Maven metadata: {coordinates}")
    project = ET.fromstring(raw)
    names = [element.text.strip() for element in project.findall("m:licenses/m:license/m:name", MAVEN)
             if element.text and element.text.strip()]
    if names:
        return " OR ".join(sorted(set(names)))
    parent = project.find("m:parent", MAVEN)
    if parent is not None:
        parent_coordinates = tuple(parent.findtext(f"m:{key}", namespaces=MAVEN)
                                   for key in ("groupId", "artifactId", "version"))
        if all(value and re.fullmatch(r"[\w.-]+", value) and value not in (".", "..") for value in parent_coordinates):
            return pom_licenses(repository, parent_coordinates, seen | {coordinates})
    return "Undeclared"


def maven_licenses(repository, dependency_list):
    """Collect licenses for the resolved Maven dependency list."""
    result = {}
    for line in dependency_list.read_text().splitlines():
        match = re.match(r"\s+([\w.-]+):([\w.-]+):[\w.-]+:(?:[\w.-]+:)?([\w.-]+):(?:compile|runtime|test|provided|system)\b", line)
        if match:
            coordinates = match.groups()
            if any(value in (".", "..") for value in coordinates):
                raise ValueError("Invalid Maven coordinates")
            result[":".join(coordinates)] = pom_licenses(repository, coordinates)
    if not result:
        raise ValueError("No Maven dependencies found in the resolved list")
    return result


def print_group(label, entries):
    """Print a compact, reproducible inventory grouped by declared license."""
    print(f"\n{label} ({len(entries)} package versions)")
    for license_name in sorted(set(entries.values())):
        print(f"\n{license_name}:")
        names = sorted(name for name, license_value in entries.items() if license_value == license_name)
        for index in range(0, len(names), 5):
            print("  " + ", ".join(names[index:index + 5]))


def main():
    """Write notices to stdout from an existing Maven resolution."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dependency_list", type=Path)
    parser.add_argument("--maven-repository", type=Path, default=Path.home() / ".m2/repository")
    args = parser.parse_args()
    names = maven_licenses(args.maven_repository, args.dependency_list)
    print("# Generated license inventory for third-party dependencies.")
    for header in Path(__file__).read_text().splitlines()[:4]:
        if header.startswith("# SPDX-"):
            print(header)
    print("\nThird-party dependencies remain subject to their own license and notice terms.")
    print("Bundled fonts: see console/fonts/ for the DM Sans and Manrope OFL notices.")
    print_group("npm lockfiles", npm_licenses())
    print_group("Maven resolved dependencies", names)


if __name__ == "__main__":
    main()
