// Tests struts selector evidence.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { strutsSelectorEvidence } from "../src/checks/struts-selector-evidence.ts";

test("Struts evidence binds selectors to paths and does not guess dynamic or absent selectors", () => {
  const pairs = [
    { id: "link", strutsPath: "/unit/link", parameter: "method", method: "list" },
    { id: "tag", strutsPath: "/unit/reset", parameter: "method", method: "reset" },
    { id: "form", strutsPath: "/unit/form", parameter: "submit", method: "save" },
    { id: "script", strutsPath: "/unit/export", parameter: "method", method: "pdf" },
    { id: "dynamic", strutsPath: "/unit/dynamic", parameter: "method", method: "list" },
    { id: "comment", strutsPath: "/unit/comment", parameter: "method", method: "list" },
    { id: "other", strutsPath: "/unit/reset", parameter: "method", method: "delete" },
  ];
  const sources = [{ file: "views/panel.jsp", blob: "b".repeat(40), text: `
<a href="/unit/link.do?method=list&amp;page=1">List</a>
<x:button area="unit" name="reset"/>
<html:form action="/unit/form"><input name="submit" type="hidden" value="save"/></html:form>
<!-- <a href="/unit/comment.do?method=list">Commented</a> -->
<script>
  // location.href = "/unit/comment.do?method=list";
  run("form", "unit", "export.do?method=pdf");
  location.href = "/unit/dynamic.do?method=" + selection;
</script>
` }];
  const result = strutsSelectorEvidence(pairs, sources, {
    tags: [{ name: "x:button", pathAttribute: "area", methodAttribute: "name", parameter: "method" }],
    submitHelpers: [{ name: "run", pathArgument: 1, targetArgument: 2 }],
  });
  assert.deepEqual(result.invoked.map(item => item.id), ["link", "tag", "form", "script"]);
  assert.deepEqual(result.reachableOnly, ["comment", "other"]);
  assert.deepEqual(result.reviewRequired.map(item => item.id), ["dynamic"]);
  assert.deepEqual(result.invoked[0]?.evidence, [{ path: "views/panel.jsp", line: 2, blob: "b".repeat(40), kind: "literal-target" }]);
});
