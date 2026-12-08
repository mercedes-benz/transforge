// Implements typescript api wiring.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import ts from "typescript";

type SourceFile = { path: string; source: string };
type Api = { file: string; exportName: string; route?: string };
type Screen = { file: string; exportName: string; requiredApi?: Api[] };
const mockPath = /(?:^|[/@_.-])(?:mocks?|fakes?|demos?|fixtures?|test-data)(?:$|[/@_.-])/i;
const executable = /\.[cm]?[jt]sx?$/;

/** Check Typescript Api Wiring. */
export function checkTypescriptApiWiring(files: SourceFile[], screens: Screen[], apiExports: Api[], bannedLibraries: string[] = [], partial = false) {
  const normalized = (file: string) => path.posix.join("/candidate", file);
  const sources = new Map(files.map(file => [normalized(file.path), file.source]));
  const options: ts.CompilerOptions = { allowJs: true, noLib: true, noEmit: true, jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: [] };
  const readFile = (file: string) => sources.get(file);
  const host: ts.CompilerHost = {
    fileExists: file => sources.has(file), readFile, getSourceFile(file, version) {
      const source = readFile(file);
      return source === undefined ? undefined : ts.createSourceFile(file, source, version, true);
    },
    getCurrentDirectory: () => "/candidate", getDefaultLibFileName: () => "", writeFile() {},
    getCanonicalFileName: file => file, getNewLine: () => "\n", useCaseSensitiveFileNames: () => true,
  };
  const program = ts.createProgram([...sources.keys()].filter(file => executable.test(file)), options, host);
  const checker = program.getTypeChecker();
  const resolve = (symbol?: ts.Symbol) => symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  function exported({ file, exportName }: Screen) {
    const source = program.getSourceFile(normalized(file));
    const module = source && checker.getSymbolAtLocation(source);
    return module && resolve(checker.getExportsOfModule(module).find(symbol => symbol.name === exportName));
  }

  const invalidFiles = new Set(program.getSyntacticDiagnostics().flatMap(diagnostic => diagnostic.file ? [diagnostic.file.fileName] : []));
  const forbidden: string[] = [];
  const bannedFound = new Set<string>();
  const banned = new Set(bannedLibraries.map(name => name.toLowerCase()));
  for (const source of program.getSourceFiles()) {
    if (mockPath.test(path.posix.relative("/candidate", source.fileName))) forbidden.push(path.posix.relative("/candidate", source.fileName));
    const inspect = (node: ts.Node) => {
      let specifier: ts.Node | undefined;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier = node.moduleSpecifier;
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        ts.isIdentifier(node.expression) && node.expression.text === "require")) {
        specifier = node.arguments[0];
        if (!specifier || !ts.isStringLiteralLike(specifier)) invalidFiles.add(source.fileName);
      }
      if (!specifier || !ts.isStringLiteralLike(specifier)) {
        ts.forEachChild(node, inspect);
        return;
      }
      const violations = specifier.text.toLowerCase().split("/").filter(part => banned.has(part));
      violations.forEach(name => bannedFound.add(name));
      if (mockPath.test(specifier.text) || violations.length) {
        forbidden.push(`${source.fileName.slice("/candidate/".length)}:${source.getLineAndCharacterOfPosition(specifier.getStart()).line + 1}`);
      }
      ts.forEachChild(node, inspect);
    };
    inspect(source);
  }

  const api = new Set(apiExports.flatMap(spec => {
    const method = exported(spec);
    return method?.valueDeclaration && !invalidFiles.has(method.valueDeclaration.getSourceFile().fileName) ? [method] : [];
  }));
  function callable(symbol: ts.Symbol) {
    const declaration = symbol.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration)) return declaration.initializer;
    return declaration;
  }
  function reaches(symbol: ts.Symbol, sink: (call: ts.CallExpression, called: ts.Symbol | undefined) => boolean, visited: Set<ts.Symbol>): boolean {
    const declaration = callable(symbol);
    if (!declaration || visited.has(symbol) || invalidFiles.has(declaration.getSourceFile().fileName)) return false;
    if (!ts.isFunctionDeclaration(declaration) && !ts.isArrowFunction(declaration) && !ts.isFunctionExpression(declaration)) return false;
    visited.add(symbol);
    const results = new Set<ts.Symbol>();
    const visit = (node: ts.Node): boolean => {
      if (ts.isIdentifier(node)) {
        const returned = checker.getSymbolAtLocation(node);
        return returned !== undefined && results.has(returned);
      }
      if (ts.isCallExpression(node)) {
        const called = resolve(checker.getSymbolAtLocation(node.expression));
        if (sink(node, called) || called && reaches(called, sink, visited)) return true;
      }
      if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node)) return visit(node.expression);
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node) || ts.isJsxOpeningElement(node) ||
        ts.isJsxAttributes(node) || ts.isJsxAttribute(node) || ts.isJsxExpression(node))
        return ts.forEachChild(node, child => visit(child) || undefined) ?? false;
      return false;
    };
    if (!declaration.body) return false;
    if (!ts.isBlock(declaration.body)) return visit(declaration.body);
    for (const statement of declaration.body.statements) {
      if (ts.isReturnStatement(statement)) return statement.expression ? visit(statement.expression) : false;
      if (ts.isThrowStatement(statement)) return false;
      if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
        for (const item of statement.declarationList.declarations) {
          if (!ts.isIdentifier(item.name) || !item.initializer || !visit(item.initializer)) continue;
          const binding = checker.getSymbolAtLocation(item.name);
          if (binding) results.add(binding);
        }
      }
      if (!ts.isVariableStatement(statement) && !ts.isExpressionStatement(statement) && !ts.isFunctionDeclaration(statement)) return false;
    }
    return false;
  }
  const network = (route?: string) => (call: ts.CallExpression, called: ts.Symbol | undefined) => {
    const url = call.arguments[0];
    return !called && ts.isIdentifier(call.expression) && call.expression.text === "fetch" &&
      url !== undefined && ts.isStringLiteralLike(url) && (route !== undefined ? route === url.text : /^\/(?![/\\])/.test(url.text));
  };
  function guardedResponse(symbol: ts.Symbol, route?: string) {
    const declaration = callable(symbol);
    if (!declaration || (!ts.isFunctionDeclaration(declaration) && !ts.isArrowFunction(declaration) &&
      !ts.isFunctionExpression(declaration)) || !declaration.body || !ts.isBlock(declaration.body) ||
      invalidFiles.has(declaration.getSourceFile().fileName)) return false;
    const responses = new Set<ts.Symbol>(), guarded = new Set<ts.Symbol>(), parsed = new Set<ts.Symbol>();
    const binding = (node: ts.Expression) => ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
    const responseProperty = (node: ts.Expression, name: string) => ts.isPropertyAccessExpression(node) &&
      !node.questionDotToken && node.name.text === name ? binding(node.expression) : undefined;
    const unwrap = (node: ts.Expression): ts.Expression =>
      ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isAwaitExpression(node) ? unwrap(node.expression) : node;
    const bodyValue = (value: ts.Expression): boolean => {
      const node = unwrap(value);
      const local = binding(node);
      if (local) return parsed.has(local);
      if (ts.isCallExpression(node) && !node.questionDotToken && !node.arguments.length) {
        return ["json", "text", "blob", "arrayBuffer", "formData"].some(name => {
          const response = responseProperty(node.expression, name);
          return response !== undefined && guarded.has(response);
        });
      }
      return false;
    };
    const returnedData = (value: ts.Expression) => {
      const node = unwrap(value);
      if (!ts.isObjectLiteralExpression(node)) return bodyValue(node);
      const fields = node.properties.filter(ts.isPropertyAssignment);
      const names = fields.flatMap(field => ts.isIdentifier(field.name) || ts.isStringLiteral(field.name) ? [field.name.text] : []);
      return names.length === node.properties.length && new Set(names).size === names.length &&
        fields.some(field => bodyValue(field.initializer));
    };
    const rejects = (statement: ts.IfStatement) => {
      const condition = statement.expression;
      const and = ts.isBinaryExpression(condition) && condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
      const failure = and ? condition.left : condition;
      const response = ts.isPrefixUnaryExpression(failure) && failure.operator === ts.SyntaxKind.ExclamationToken
        ? responseProperty(failure.operand, "ok") : undefined;
      if (response === undefined || !responses.has(response) || statement.elseStatement) return false;
      if (and) {
        const exception = condition.right;
        if (!ts.isBinaryExpression(exception) || exception.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken ||
          responseProperty(exception.left, "status") !== response || !ts.isNumericLiteral(exception.right)) return false;
      }
      const branch = ts.isBlock(statement.thenStatement) ? statement.thenStatement.statements : [statement.thenStatement];
      const last = branch.at(-1);
      return last && ts.isThrowStatement(last) &&
        branch.slice(0, -1).every(item => ts.isVariableStatement(item) && Boolean(item.declarationList.flags & ts.NodeFlags.Const))
        ? response : undefined;
    };
    for (const statement of declaration.body.statements) {
      if (ts.isReturnStatement(statement)) return !!statement.expression && returnedData(statement.expression);
      if (ts.isIfStatement(statement)) {
        const response = rejects(statement);
        if (!response) return false;
        guarded.add(response);
        continue;
      }
      if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) return false;
      for (const item of statement.declarationList.declarations) {
        if (!item.initializer || !ts.isIdentifier(item.name)) continue;
        const local = binding(item.name);
        if (!local) continue;
        const value = unwrap(item.initializer);
        if (ts.isAwaitExpression(item.initializer) && ts.isCallExpression(value) && !value.questionDotToken &&
          network(route)(value, resolve(checker.getSymbolAtLocation(value.expression))))
          responses.add(local);
        else if (bodyValue(value)) parsed.add(local);
      }
    }
    return false;
  }
  const fakeClient = apiExports.filter(spec => {
    const symbol = exported(spec);
    return !symbol || !reaches(symbol, network(spec.route), new Set()) && !guardedResponse(symbol, spec.route);
  });
  const unwired = screens.filter(screen => {
    const symbol = exported(screen);
    if (!symbol || api.has(symbol)) return true;
    if (!screen.requiredApi) return !reaches(symbol, (_, called) => Boolean(called && api.has(called)), new Set());
    return !screen.requiredApi.length || screen.requiredApi.some(spec => {
      const expected = exported(spec);
      return !expected || !api.has(expected) || !reaches(symbol, (_, called) => called === expected, new Set());
    });
  });
  return { passed: (partial || screens.length > 0 && api.size > 0) && api.size === apiExports.length &&
    !fakeClient.length && !unwired.length && !forbidden.length && !invalidFiles.size,
    unwired, fakeClient, forbidden, bannedFound: [...bannedFound].sort(),
    invalidFiles: [...invalidFiles].map(file => path.posix.relative("/candidate", file)) };
}
