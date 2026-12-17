// Checks wiring for specialized source patterns.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import com.sun.source.util.JavacTask;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import javax.lang.model.element.Modifier;
import javax.tools.*;

class SpecializedWiring {
    static final String JDBC = "org.springframework.jdbc.core.JdbcTemplate";
    private static final String HTTP = "org.springframework.http.";
    final Map<String, Owner> owners = new HashMap<>();

    record Owner(String name, ClassTree type, String pkg, Map<String, String> imports) {
        String resolve(Tree tree) {
            if (tree == null) return "";
            String name = tree.toString();
            return name.contains(".") ? name : imports.getOrDefault(name, pkg + name);
        }
        List<MethodTree> methods(String name, int arity) {
            return type.getMembers().stream().filter(MethodTree.class::isInstance).map(MethodTree.class::cast)
                .filter(method -> method.getName().contentEquals(name) && method.getParameters().size() == arity).toList();
        }
        String field(Tree receiver) {
            return type.getMembers().stream().filter(VariableTree.class::isInstance).map(VariableTree.class::cast)
                .filter(field -> field.getModifiers().getFlags().contains(Modifier.FINAL) &&
                    (receiver.toString().equals(field.getName().toString()) || receiver.toString().equals("this." + field.getName())))
                .map(field -> resolve(field.getType())).findFirst().orElse("");
        }
    }

    record Call(ExpressionTree receiver, String name, List<? extends ExpressionTree> args) {}
    record Target(Owner owner, MethodTree method) {}
    record Value(int kind, Map<String, Value> components, String token) {
        Value(int kind, Map<String, Value> components) { this(kind, components, ""); }
        Value(int kind) { this(kind, Map.of()); }
    }
    static final int DATA = 1, LOCK = 2, PDF = 3, PDF_ENTITY = 4, RECORD = 5, FALSE = 6, DENY = 7;

    private void add(CompilationUnitTree unit) {
        String pkg = unit.getPackageName() == null ? "" : unit.getPackageName() + ".";
        var imports = new HashMap<String, String>();
        for (var item : unit.getImports()) if (!item.isStatic()) {
            var name = item.getQualifiedIdentifier().toString();
            imports.put(name.substring(name.lastIndexOf('.') + 1), name);
        }
        for (var tree : unit.getTypeDecls()) if (tree instanceof ClassTree type) {
            var name = pkg + type.getSimpleName();
            owners.put(name, new Owner(name, type, pkg, imports));
        }
    }

    static ExpressionTree unwrap(ExpressionTree tree) {
        while (tree instanceof ParenthesizedTree parent) tree = parent.getExpression();
        return tree;
    }

    static Call call(ExpressionTree tree) {
        if (!(unwrap(tree) instanceof MethodInvocationTree method) ||
                !(method.getMethodSelect() instanceof MemberSelectTree selector)) return null;
        return new Call(selector.getExpression(), selector.getIdentifier().toString(), method.getArguments());
    }

    static String id(Tree tree) { return tree instanceof IdentifierTree ident ? ident.getName().toString() : ""; }
    static String literal(Tree tree) { return tree instanceof LiteralTree lit && lit.getValue() instanceof String str ? str : ""; }

    static String string(Owner owner, Tree tree, Set<String> bindings) {
        String name = id(tree);
        if (name.isEmpty() || bindings.contains(name)) return literal(tree);
        return owner.type().getMembers().stream().filter(VariableTree.class::isInstance).map(VariableTree.class::cast)
            .filter(field -> field.getName().contentEquals(name) &&
                field.getModifiers().getFlags().containsAll(Set.of(Modifier.STATIC, Modifier.FINAL)))
            .map(field -> literal(field.getInitializer())).findFirst().orElse("");
    }

    private Target target(Owner owner, Call call, Set<String> bindings) {
        if (call == null || bindings.contains(id(call.receiver()))) return null;
        var service = owners.get(owner.field(call.receiver()));
        if (service == null || service.type().getModifiers().getAnnotations().stream().noneMatch(annotation ->
            Set.of("org.springframework.stereotype.Service", "org.springframework.stereotype.Component",
                "org.springframework.stereotype.Repository").contains(service.resolve(annotation.getAnnotationType())))) return null;
        var methods = service.methods(call.name(), call.args().size());
        return methods.size() == 1 && methods.get(0).getBody() != null ? new Target(service, methods.get(0)) : null;
    }

    private static boolean constant(ExpressionTree tree, boolean value) {
        return unwrap(tree) instanceof LiteralTree literal && Boolean.valueOf(value).equals(literal.getValue());
    }

    Value value(Owner owner, MethodTree method, ExpressionTree tree, Map<String, Value> values,
            Set<String> bindings, String detail, int depth) {
        if (depth > 8) return null;
        tree = unwrap(tree);
        if (constant(tree, false)) return new Value(FALSE);
        var contract = SpecializedClaimKeys.Contract.parse(detail);
        if (contract != null) {
            var key = SpecializedClaimKeys.symbolic(owners, owner, method, tree, values, bindings, contract, 0);
            if (key != null) return key;
        }
        if (tree instanceof IdentifierTree) return values.get(id(tree));
        if (tree instanceof BinaryTree both && both.getKind() == Tree.Kind.CONDITIONAL_AND) {
            var left = value(owner, method, both.getLeftOperand(), values, bindings, detail, depth + 1);
            var right = value(owner, method, both.getRightOperand(), values, bindings, detail, depth + 1);
            return combined(left, right);
        }
        if (detail.startsWith("/") && tree instanceof NewClassTree created && created.getClassBody() == null) {
            var record = SpecializedPdf.record(owners, owner, created);
            if (record == null) return null;
            var fields = record.getMembers().stream().map(VariableTree.class::cast).toList();
            var components = new HashMap<String, Value>();
            for (int i = 0; i < fields.size(); i++) {
                var arg = value(owner, method, created.getArguments().get(i), values, bindings, detail, depth + 1);
                if (arg != null && arg.kind() == PDF && fields.get(i).getType().toString().equals("byte[]") ||
                    arg != null && arg.kind() == RECORD) components.put(fields.get(i).getName().toString(), arg);
            }
            return components.isEmpty() ? null : new Value(RECORD, components);
        }
        var call = call(tree);
        if (contract != null && call == null && tree instanceof MethodInvocationTree invocation &&
                invocation.getMethodSelect() instanceof IdentifierTree name)
            call = new Call(null, name.getName().toString(), invocation.getArguments());
        if (call == null) return null;
        var type = call.receiver() == null || bindings.contains(id(call.receiver())) ? "" : owner.field(call.receiver());
        if (depth > 0 && type.equals(JDBC) && Set.of("query", "queryForObject", "queryForList", "queryForMap").contains(call.name()) &&
                !call.args().isEmpty()) {
            var sql = string(owner, call.args().get(0), bindings);
            if (!sql.matches("(?is)^\\s*select\\s+.+\\s+from\\s+.+$")) return null;
            return detail.startsWith("/") ? new Value(DATA) : null;
        }
        var delegated = call.receiver() == null || call.receiver().toString().equals("this") ?
            local(owner, call) : target(owner, call, bindings);
        if (delegated != null) {
            var args = new HashMap<String, Value>();
            for (int i = 0; i < call.args().size(); i++) args.put(delegated.method().getParameters().get(i).getName().toString(),
                value(owner, method, call.args().get(i), values, bindings, detail, depth + 1));
            return returned(delegated.owner(), delegated.method(), args, detail, depth + 1);
        }
        if (detail.startsWith("/")) {
            if (SpecializedPdf.passThroughGuard(owners.get(owner.resolve(call.receiver())), call))
                return value(owner, method, call.args().get(0), values, bindings, detail, depth + 1);
            if (depth > 0 && SpecializedPdf.pdfCall(this, owner, method, call, values, bindings, detail, depth + 1))
                return new Value(call.name().equals("toEntity") ? PDF_ENTITY : PDF);
            if (call.args().isEmpty()) {
                var receiver = value(owner, method, call.receiver(), values, bindings, detail, depth + 1);
                if (receiver != null && receiver.kind() == RECORD) return receiver.components().get(call.name());
                if (receiver != null && receiver.kind() == PDF_ENTITY && call.name().equals("getBody")) return new Value(PDF);
            }
        }
        return null;
    }

    private Value returned(Owner owner, MethodTree method, Map<String, Value> values, String detail, int depth) {
        if (depth > 8 || method.getBody() == null) return null;
        var contract = SpecializedClaimKeys.Contract.parse(detail);
        if (contract != null && SpecializedLock.claim(owner, method, contract.table(), true))
            return SpecializedClaimKeys.claim(contract, method, values);
        if (contract == null && !detail.startsWith("/") && SpecializedLock.claim(owner, method, detail)) return new Value(LOCK);
        var bindings = new HashSet<>(values.keySet());
        method.getParameters().forEach(param -> bindings.add(param.getName().toString()));
        return flow(owner, method, values, bindings, detail, depth, (result, state) -> {
            if (!detail.startsWith("/")) {
                if (constant(result, false)) return new Value(DENY);
                if (constant(result, true)) return state.allowed();
            }
            var returned = value(owner, method, result, state.values(), state.bindings(), detail, depth + 1);
            return returned != null && returned.kind() == LOCK ? SpecializedClaimKeys.merge(state.allowed(), returned) : returned;
        });
    }

    private static Target local(Owner owner, Call call) {
        var methods = owner.methods(call.name(), call.args().size());
        return methods.size() == 1 && methods.get(0).getBody() != null ? new Target(owner, methods.get(0)) : null;
    }

    private static Value combined(Value left, Value right) {
        return left != null && left.kind() == LOCK && right != null && right.kind() == LOCK ?
            SpecializedClaimKeys.merge(left, right) : null;
    }

    private Value flow(Owner owner, MethodTree method, Map<String, Value> values, Set<String> bindings,
            String detail, int depth, java.util.function.BiFunction<ExpressionTree, SpecializedFlow.State, Value> result) {
        return SpecializedFlow.run(method.getBody().getStatements(), new SpecializedFlow.State(values, bindings, null, false),
            new SpecializedFlow.Eval((expression, state) ->
                value(owner, method, expression, state.values(), state.bindings(), detail, depth + 1), result));
    }

    private boolean endpoint(Target target, String kind, String detail) {
        var owner = target.owner();
        var method = target.method();
        var rows = method.getBody().getStatements();
        if (kind.equals("session-only")) return SpecializedSession.session(owners, owner, method, rows);
        var values = new HashMap<String, Value>();
        var bindings = new HashSet<String>();
        method.getParameters().forEach(param -> bindings.add(param.getName().toString()));
        return flow(owner, method, values, bindings, detail, 0, (result, state) ->
            endpointResult(owner, method, result, state, kind, detail)) != null;
    }

    private Value endpointResult(Owner owner, MethodTree method, ExpressionTree result, SpecializedFlow.State state,
            String kind, String detail) {
        if (response(owner, result, false)) return new Value(DENY);
        if (kind.equals("conditional-lock")) {
            if (unwrap(result) instanceof ConditionalExpressionTree branches) {
                var decision = value(owner, method, branches.getCondition(), state.values(), state.bindings(), detail, 0);
                if (errorStatus(owner, branches.getFalseExpression()) != 409) return null;
                if (decision != null && decision.kind() == FALSE) return new Value(DENY);
                return SpecializedClaimKeys.complete(SpecializedClaimKeys.Contract.parse(detail), decision) &&
                    response(owner, branches.getTrueExpression(), true) ? decision : null;
            }
            return response(owner, result, true) &&
                SpecializedClaimKeys.complete(SpecializedClaimKeys.Contract.parse(detail), state.allowed()) ? state.allowed() : null;
        }
        var body = call(result);
        var media = body == null ? null : call(body.receiver());
        while (media != null && ((media.name().equals("cacheControl") && media.args().size() == 1) ||
                (media.name().equals("header") && media.args().size() >= 2))) media = call(media.receiver());
        if (!kind.equals("svf-pdf") || body == null || !body.name().equals("body") || body.args().size() != 1 ||
                !SpecializedPdf.media(owner, media, "contentType", "APPLICATION_PDF") ||
                !response(owner, media.receiver(), true)) return null;
        var bytes = value(owner, method, body.args().get(0), state.values(), state.bindings(), detail, 0);
        return bytes != null && bytes.kind() == PDF ? bytes : null;
    }

    private static boolean response(Owner owner, ExpressionTree expr, boolean success) {
        if (!success) return errorStatus(owner, expr) >= 400;
        var call = call(expr);
        return call != null && owner.resolve(call.receiver()).equals(HTTP + "ResponseEntity") && call.name().equals("ok");
    }

    private static int errorStatus(Owner owner, ExpressionTree expr) {
        var terminal = call(expr);
        if (terminal == null || !(terminal.name().equals("body") && terminal.args().size() == 1 ||
                terminal.name().equals("build") && terminal.args().isEmpty())) return 0;
        var call = call(terminal.receiver());
        return call != null && owner.resolve(call.receiver()).equals(HTTP + "ResponseEntity") &&
                call.name().equals("status") && call.args().size() == 1 &&
                call.args().get(0) instanceof LiteralTree code && code.getValue() instanceof Integer status &&
                status >= 400 && status <= 599 ? status : 0;
    }

    public static void main(String[] specs) throws IOException {
        var scanner = new SpecializedWiring();
        var compiler = ToolProvider.getSystemJavaCompiler();
        var diagnostics = new DiagnosticCollector<JavaFileObject>();
        try (var reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
             var manager = compiler.getStandardFileManager(diagnostics, null, StandardCharsets.UTF_8)) {
            var files = reader.lines().toList();
            var task = (JavacTask) compiler.getTask(null, manager, diagnostics, List.of("-proc:none"), null,
                manager.getJavaFileObjectsFromStrings(files));
            task.parse().forEach(scanner::add);
            if (diagnostics.getDiagnostics().stream().anyMatch(x -> x.getKind() == Diagnostic.Kind.ERROR)) return;
        }
        for (var spec : specs) {
            var parts = spec.split("[#/=,]", 5);
            var owner = scanner.owners.get(parts[0]);
            if (owner == null) continue;
            var methods = owner.methods(parts[1], Integer.parseInt(parts[2]));
            var detail = parts.length == 5 ? parts[4] : "";
            if (methods.size() == 1 && methods.get(0).getBody() != null &&
                    scanner.endpoint(new Target(owner, methods.get(0)), parts[3], detail)) System.out.println(spec.substring(0, spec.indexOf('=')));
        }
    }
}
