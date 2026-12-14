---
name: architecture-presentation
description: Plan a presentation-quality view of recorded architecture evidence.
metadata:
  trigger: Use only on the opt-in architecture presentation turn.
---

<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->

# Architecture presentation

## Process

1. Select the main components of the supplied model and order them so connected elements are near one another. Balance the different layers rather than showing every entity.
2. Select a small number of meaningful links that are explicitly listed in the model. Prefer short routes and avoid visual clutter. Do not infer links from names.
3. Write only the requested layout JSON. The renderer supplies the dark background, layer colors, labels and connectors.

## Verification

- [ ] All component IDs and relation indexes appear in the supplied model.
- [ ] Every selected relation has both endpoints on the slide.
- [ ] No prose, markup, external references, or claims about runtime verification.

## Anti-Rationalization

Example: If the model does not include an expected database connection, omit the link instead of adding it.

## Red Flags

- Uncited component IDs, invented links, or claims about runtime verification.
