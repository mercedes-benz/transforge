<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Prompt layouts and partials

Top-level `prompts/<id>.hbs` templates may use a static
`{{> partials/<id>}}` reference or wrap a block in
`{{#> layouts/<id>}}…{{/layouts/<id>}}`. Layouts place the caller's block
with `{{> @partial-block}}`. Templates and their dependencies are recorded
in the same run asset receipt. Rendering a recorded run never looks for
missing templates on disk.

Templates render plain-text model input, not HTML. Interpolated Markdown,
source snippets and JSON remain literal and are never recompiled as
templates. Missing data fails under strict mode. Dynamic partial names,
recursive includes, decorators and custom helpers are not supported.
