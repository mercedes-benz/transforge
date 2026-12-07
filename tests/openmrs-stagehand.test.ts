// Tests openmrs stagehand.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { selectKindIPv4Gateway } from "../projects/openmrs-stagehand.mjs";

test("the OpenMRS kind relay selects IPv4 from dual-stack gateways", () => {
  assert.equal(selectKindIPv4Gateway("fd00::1\n192.0.2.1\n"), "192.0.2.1");
  assert.equal(selectKindIPv4Gateway("192.0.2.1\nfd00::1\n"), "192.0.2.1");
  assert.throws(() => selectKindIPv4Gateway("fd00::1\n"), /no IPv4 gateway/);
});
