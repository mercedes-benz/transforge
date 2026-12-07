// Tests console actions ui.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import test from "node:test";

test("the console enables only authorized available actions and sends the displayed version", async () => {
  class Button {
    textContent = "";
    disabled = false;
    title = "";
    click?: () => Promise<void>;
    addEventListener(event: string, listener: () => Promise<void>) {
      assert.equal(event, "click");
      this.click = listener;
    }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => new Button() } });
  try {
    const consoleModule = "../console/operator.mjs";
    const { runActionControls } = await import(consoleModule);
    const summary = { stateVersion: "displayed-version", availableActions: ["retry", "resume"] };
    const calls: string[][] = [];
    const submit = async (action: string, version: string) => { calls.push([action, version]); };
    const controls = runActionControls(summary, { canApprove: true }, submit) as Button[];
    assert.deepEqual(controls.map(button => [button.textContent, button.disabled]), [
      ["Retry", false], ["Promote", true], ["Resume", false],
    ]);
    await controls[0]?.click?.();
    await controls[2]?.click?.();
    assert.deepEqual(calls, [["retry", "displayed-version"], ["resume", "displayed-version"]]);
    assert.ok((runActionControls(summary, { canApprove: false }, submit) as Button[]).every(button => button.disabled && !button.click));
  } finally {
    if (original === undefined) Reflect.deleteProperty(globalThis, "document");
    else Object.defineProperty(globalThis, "document", original);
  }
});
