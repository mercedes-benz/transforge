<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# Projects

Project YAML and driver modules define the source, target, and app-specific browser and twin behavior. Do not add credentials to a checked-in project file.

Project-specific playbooks and Console metadata live in `projects/playbooks/`.
Their `@project-prompt/<id>` references resolve to templates in its `prompts/`
directory. Generic technology playbooks and prompt templates remain under the
root `playbooks/` and `prompts/` directories.
