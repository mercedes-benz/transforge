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
  const hookCall = (node: ts.Expression, name: string) => ts.isCallExpression(node) && (
    (ts.isIdentifier(node.expression) && node.expression.text === name) ||
    (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === name));
  function reaches(symbol: ts.Symbol, sink: (call: ts.CallExpression, called: ts.Symbol | undefined) => boolean,
    visited: Set<ts.Symbol>, params: ReadonlyMap<ts.Symbol, ts.Symbol> = new Map()): boolean {
    const declaration = callable(symbol);
    if (!declaration || visited.has(symbol) || invalidFiles.has(declaration.getSourceFile().fileName)) return false;
    if (!ts.isFunctionDeclaration(declaration) && !ts.isArrowFunction(declaration) && !ts.isFunctionExpression(declaration)) return false;
    visited.add(symbol);
    const effective = (target?: ts.Symbol) => {
      let current = target;
      while (current && params.has(current)) current = params.get(current);
      return current;
    };
    const results = new Set<ts.Symbol>(), setters = new Map<ts.Symbol, ts.Symbol>(), handlers = new Map<ts.Symbol, ts.FunctionDeclaration>();
    const visit = (node: ts.Node): boolean => {
      if (ts.isIdentifier(node)) {
        const returned = effective(resolve(ts.isShorthandPropertyAssignment(node.parent)
          ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node)));
        return returned !== undefined && results.has(returned);
      }
      if (ts.isCallExpression(node)) {
        const called = effective(resolve(checker.getSymbolAtLocation(node.expression)));
        const callee = called && callable(called);
        const nextParams = new Map(params);
        if (callee && (ts.isFunctionDeclaration(callee) || ts.isArrowFunction(callee) || ts.isFunctionExpression(callee))) {
          node.arguments.forEach((arg, index) => {
            const param = callee.parameters[index];
            const argSymbol = ts.isIdentifier(arg) ? effective(resolve(checker.getSymbolAtLocation(arg))) : undefined;
            const paramSymbol = param && ts.isIdentifier(param.name) ? checker.getSymbolAtLocation(param.name) : undefined;
            if (argSymbol && paramSymbol) nextParams.set(paramSymbol, argSymbol);
          });
        }
        if (sink(node, called) || called && reaches(called, sink, visited, nextParams)) return true;
        return node.arguments.some(arg => visit(arg));
      }
      if (ts.isObjectLiteralExpression(node))
        return node.properties.some(prop => (ts.isPropertyAssignment(prop) && visit(prop.initializer)) ||
          (ts.isShorthandPropertyAssignment(prop) && visit(prop.name)) || (ts.isSpreadAssignment(prop) && visit(prop.expression)));
      if (ts.isTemplateExpression(node)) return node.templateSpans.some(span => visit(span.expression));
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName) && /^[A-Z]/.test(node.tagName.text)) {
        const component = effective(resolve(checker.getSymbolAtLocation(node.tagName)));
        if (component && reaches(component, sink, visited, params)) return true;
      }
      if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node) ||
        ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return visit(node.expression);
      if (ts.isBinaryExpression(node) || ts.isConditionalExpression(node) || ts.isSpreadElement(node) ||
        ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node) || ts.isJsxOpeningElement(node) ||
        ts.isJsxAttributes(node) || ts.isJsxAttribute(node) || ts.isJsxExpression(node))
        return ts.forEachChild(node, child => visit(child) || undefined) ?? false;
      return false;
    };
    const inspectEffect = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && visit(node.initializer)) {
        const local = checker.getSymbolAtLocation(node.name);
        if (local) results.add(local);
      }
      if (ts.isCallExpression(node)) {
        const called = effective(resolve(checker.getSymbolAtLocation(node.expression)));
        const target = called && setters.get(called);
        if (target && node.arguments[0] && visit(node.arguments[0])) results.add(target);
        if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "then" &&
          visit(node.expression.expression) && node.arguments[0]) {
          const cb = node.arguments[0];
          if (ts.isIdentifier(cb)) {
            const state = setters.get(resolve(checker.getSymbolAtLocation(cb))!);
            if (state) results.add(state);
          } else if ((ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) && cb.parameters[0] && ts.isIdentifier(cb.parameters[0].name)) {
            const param = checker.getSymbolAtLocation(cb.parameters[0].name);
            if (param) results.add(param);
          }
        }
      }
      ts.forEachChild(node, inspectEffect);
    };
    const referencedHandlers = (node: ts.Node) => {
      if (ts.isIdentifier(node)) {
        const sym = resolve(checker.getSymbolAtLocation(node));
        const fn = sym && handlers.get(sym);
        if (sym && fn?.body) { handlers.delete(sym); inspectEffect(fn.body); }
      }
      ts.forEachChild(node, referencedHandlers);
    };
    if (!declaration.body) return false;
    if (!ts.isBlock(declaration.body)) return visit(declaration.body);
    for (const statement of declaration.body.statements) {
      if (ts.isReturnStatement(statement)) {
        if (!statement.expression) return false;
        referencedHandlers(statement.expression);
        return visit(statement.expression);
      }
      if (ts.isThrowStatement(statement)) return false;
      if (ts.isFunctionDeclaration(statement) && statement.name) {
        const sym = checker.getSymbolAtLocation(statement.name);
        if (sym) handlers.set(sym, statement);
      }
      if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
        for (const item of statement.declarationList.declarations) {
          if (ts.isArrayBindingPattern(item.name) && item.initializer && hookCall(item.initializer, "useState")) {
            const [first, second] = item.name.elements;
            if (first && second && ts.isBindingElement(first) && ts.isBindingElement(second) &&
              ts.isIdentifier(first.name) && ts.isIdentifier(second.name)) {
              const state = checker.getSymbolAtLocation(first.name), setter = checker.getSymbolAtLocation(second.name);
              if (state && setter) setters.set(setter, state);
            }
          }
          if (ts.isObjectBindingPattern(item.name) && item.initializer && visit(item.initializer)) {
            for (const element of item.name.elements) if (ts.isBindingElement(element) && ts.isIdentifier(element.name)) {
              const bound = checker.getSymbolAtLocation(element.name);
              if (bound) results.add(bound);
            }
            continue;
          }
          if (!ts.isIdentifier(item.name) || !item.initializer || !visit(item.initializer)) continue;
          const binding = checker.getSymbolAtLocation(item.name);
          if (binding) results.add(binding);
        }
      }
      if (ts.isExpressionStatement(statement) && hookCall(statement.expression, "useEffect") &&
        ts.isCallExpression(statement.expression) && statement.expression.arguments[0])
        inspectEffect(statement.expression.arguments[0]);
      if (!ts.isVariableStatement(statement) && !ts.isExpressionStatement(statement) &&
        !ts.isFunctionDeclaration(statement) && !ts.isIfStatement(statement)) return false;
    }
    return false;
  }
  const routeMatches = (url: ts.Expression, route?: string) => {
    const text = ts.isStringLiteralLike(url) ? url.text :
      ts.isBinaryExpression(url) && url.operatorToken.kind === ts.SyntaxKind.PlusToken && ts.isStringLiteralLike(url.left) ? url.left.text :
      ts.isTemplateExpression(url) ? url.head.text.replace(/\?.*$/, "") : undefined;
    return text !== undefined && (route !== undefined ? text === route || text === route.replace(/^\//, "") : /^\/(?![/\\])/.test(text));
  };
  const network = (route?: string) => (call: ts.CallExpression, called: ts.Symbol | undefined) => {
    const url = call.arguments[0];
    return !called && ts.isIdentifier(call.expression) && call.expression.text === "fetch" &&
      url !== undefined && routeMatches(url, route);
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
