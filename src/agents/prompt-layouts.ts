// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import Handlebars from "handlebars";

const partialName = /^(layouts|partials)\/[a-z0-9][a-z0-9-]{0,79}$/;
const helpers = { if: true, unless: true, each: true, with: true, lookup: false, log: false };

export async function renderPromptText(source: string, data: object, load: (name: string) => Promise<string>) {
  const engine = Handlebars.create();
  const options = { strict: true, noEscape: true, knownHelpersOnly: true, knownHelpers: helpers };
  const loaded = new Set<string>(), visiting = new Set<string>();
  async function inspect(program: hbs.AST.Program, inLayout = false) {
    for (const node of program.body) {
      if (node.type === "Decorator" || node.type === "DecoratorBlock") throw new Error("Prompt decorators are not supported.");
      if (node.type === "PartialStatement" || node.type === "PartialBlockStatement") {
        const partial = node as hbs.AST.PartialStatement | hbs.AST.PartialBlockStatement;
        const name = partial.name.type === "PathExpression" ? (partial.name as hbs.AST.PathExpression).original : "";
        if (name !== "@partial-block" || !inLayout) await register(name);
        if ("program" in partial) await inspect(partial.program, inLayout);
      }
      if (node.type === "BlockStatement") {
        const block = node as hbs.AST.BlockStatement;
        await inspect(block.program, inLayout);
        if (block.inverse) await inspect(block.inverse, inLayout);
      }
    }
  }
  async function register(name: string) {
    if (!partialName.test(name)) throw new Error("Prompt partial must be a static layout or partial reference.");
    if (loaded.has(name)) return;
    if (visiting.has(name) || visiting.size >= 16) throw new Error("Prompt partial recursion is not supported.");
    visiting.add(name);
    const program = engine.parse(await load(name));
    await inspect(program, name.startsWith("layouts/"));
    engine.registerPartial(name, engine.compile(program, options));
    visiting.delete(name);
    loaded.add(name);
  }
  const program = engine.parse(source);
  await inspect(program);
  return engine.compile(program, options)(data, { allowProtoMethodsByDefault: false, allowProtoPropertiesByDefault: false }).replace(/\n$/, "");
}
