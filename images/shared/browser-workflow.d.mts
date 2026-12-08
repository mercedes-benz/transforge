// Declares types for scripted browser workflows.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
type Locator = {
  fill(value: string, options: { timeout: number }): Promise<void>;
  selectOption(value: string, options: { timeout: number }): Promise<string[]>;
  click(options: { timeout: number }): Promise<void>;
  isVisible(): Promise<boolean>;
};
type Page = {
  url(): Promise<string>;
  goto(url: string): Promise<unknown>;
  locator(selector: string): Locator;
  getByText(text: string): Locator;
  keyPress(key: string): Promise<void>;
  screenshot(options: { path: string }): Promise<unknown>;
};
type Step = { open: string } | { selector: string; fill?: string; select?: string; press?: string;
  visible?: boolean; fromSecret?: string; credentialOrigin?: string };
type Workflow = { origins: string[]; screenshot?: boolean; phases: { id: string; steps: Step[] }[] };

/** Run Browser Workflow. */
export function runBrowserWorkflow(context: { pages(): Promise<Page[]>; newPage(): Promise<Page> },
  workflow: Workflow, out: string, env: Record<string, string | undefined>):
  Promise<Array<{ id: string; passed: boolean; step?: number }>>;
