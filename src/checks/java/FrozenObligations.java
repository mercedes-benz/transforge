// Checks frozen source obligations.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import com.sun.source.util.*;
import java.io.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.*;
import javax.tools.*;

class FrozenObligations {
    record Owner(String name, int file, ClassTree tree, CompilationUnitTree unit, Trees trees, Map<String, String> imports) {
        String resolve(Tree type) {
            if (type == null) return "";
            String name = type.toString();
            if (name.contains(".")) return name;
            var prefix = unit.getPackageName() == null ? "" : unit.getPackageName() + ".";
            return imports.getOrDefault(name, prefix + name);
        }
        long line(Tree node) { return unit.getLineMap().getLineNumber(trees.getSourcePositions().getStartPosition(unit, node)); }
        List<MethodTree> methods(String name) {
            return tree.getMembers().stream().filter(MethodTree.class::isInstance).map(MethodTree.class::cast)
                .filter(m -> m.getName().contentEquals(name) && m.getBody() != null).toList();
        }
    }

    record Target(Owner owner, MethodTree method) {}
    final Map<String, Owner> types = new HashMap<>();
    final Set<String> duplicated = new HashSet<>();
    final String dispatch, executor, command, pdf, lock, read;

    FrozenObligations(String[] args) {
        dispatch = args[0]; executor = args[1]; command = args[2]; pdf = args[3]; lock = args[4]; read = args[5];
    }

    static String name(Tree node) {
        if (node instanceof MemberSelectTree member) return member.getIdentifier().toString();
        return node instanceof IdentifierTree ident ? ident.getName().toString() : "";
    }
    static ExpressionTree unwrap(ExpressionTree node) {
        while (node instanceof ParenthesizedTree paren) node = paren.getExpression();
        return node;
    }
    static List<MethodInvocationTree> calls(Tree root) {
        var result = new ArrayList<MethodInvocationTree>();
        new TreeScanner<Void, Void>() {
            @Override public Void visitMethodInvocation(MethodInvocationTree call, Void unused) {
                result.add(call);
                return super.visitMethodInvocation(call, unused);
            }
            @Override public Void visitLambdaExpression(LambdaExpressionTree ignored, Void unused) { return null; }
            @Override public Void visitClass(ClassTree ignored, Void unused) { return null; }
        }.scan(root, null);
        return result;
    }

    Owner owner(String name) { return duplicated.contains(name) ? null : types.get(name); }

    Target method(Owner type, String name, int arity) {
        Set<Owner> seen = new HashSet<>();
        for (; type != null && seen.add(type); type = owner(type.resolve(type.tree().getExtendsClause()))) {
            var methods = type.methods(name).stream().filter(m -> arity < 0 || m.getParameters().size() == arity).toList();
            if (!methods.isEmpty()) return methods.size() == 1 ? new Target(type, methods.get(0)) : null;
        }
        return null;
    }

    void add(CompilationUnitTree unit, Trees trees, int file) {
        String prefix = unit.getPackageName() == null ? "" : unit.getPackageName() + ".";
        var imports = new HashMap<String, String>();
        for (var imp : unit.getImports()) if (!imp.isStatic())
            imports.put(name(imp.getQualifiedIdentifier()), imp.getQualifiedIdentifier().toString());
        for (var decl : unit.getTypeDecls()) if (decl instanceof ClassTree type) {
            var name = prefix + type.getSimpleName();
            if (types.putIfAbsent(name, new Owner(name, file, type, unit, trees, imports)) != null) duplicated.add(name);
        }
    }

    String table(Owner peer) {
        var seen = new HashSet<Owner>();
        for (; peer != null && seen.add(peer); peer = owner(peer.resolve(peer.tree().getExtendsClause()))) {
            for (var row : peer.tree().getMembers()) if (row instanceof VariableTree field && field.getName().contentEquals("TABLE_NAME") &&
                    field.getInitializer() instanceof LiteralTree value && value.getValue() instanceof String name &&
                    name.matches("[A-Za-z_][A-Za-z_0-9]{0,62}")) return name;
        }
        return "";
    }

    Set<String> tables(Target target, Set<Target> seen, boolean includeConnection) {
        var result = new TreeSet<String>();
        if (target == null || seen.size() >= 64 || !seen.add(target)) return result;
        for (var call : calls(target.method().getBody())) {
            var select = call.getMethodSelect();
            if (select instanceof MemberSelectTree member && name(select).equals(read)) {
                var table = table(owner(target.owner().resolve(member.getExpression())));
                if (!table.isEmpty()) result.add(table);
            } else if (select instanceof IdentifierTree || select instanceof MemberSelectTree member &&
                    member.getExpression().toString().equals("this")) {
                if (includeConnection && name(select).equals("getConnection")) result.add("?");
                else result.addAll(tables(method(target.owner(), name(select), call.getArguments().size()), seen, includeConnection));
            }
        }
        return result;
    }

    Target dispatchBody(Owner type) {
        var seen = new HashSet<Owner>();
        for (; type != null && seen.add(type); type = owner(type.resolve(type.tree().getExtendsClause()))) {
            var methods = type.methods(dispatch);
            if (methods.isEmpty()) continue;
            var bodies = methods.stream().filter(method -> calls(method.getBody()).stream()
                .anyMatch(call -> name(call.getMethodSelect()).equals("invoke"))).toList();
            if (bodies.size() != 1) return null;
            var body = bodies.get(0);
            for (var other : methods) if (other != body && !delegates(type, other, body)) return null;
            return new Target(type, body);
        }
        return null;
    }

    boolean delegates(Owner owner, MethodTree wrapper, MethodTree body) {
        var rows = wrapper.getBody().getStatements();
        if (rows.size() != 2 || !(rows.get(0) instanceof VariableTree wrapped) ||
                !(wrapped.getInitializer() instanceof NewClassTree construct) || !(rows.get(1) instanceof ReturnTree ret) ||
                !(ret.getExpression() instanceof MethodInvocationTree call) || !(call.getMethodSelect() instanceof IdentifierTree) ||
                !name(call.getMethodSelect()).equals(dispatch) || !owner.resolve(wrapped.getType()).equals(owner.resolve(construct.getIdentifier())) ||
                construct.getArguments().size() != 1 || call.getArguments().size() != wrapper.getParameters().size() ||
                call.getArguments().size() != body.getParameters().size()) return false;
        boolean swapped = false;
        for (int i = 0; i < call.getArguments().size(); i++) {
            var arg = name(call.getArguments().get(i));
            var wrapperParam = wrapper.getParameters().get(i);
            var type = owner.resolve(body.getParameters().get(i).getType());
            if (wrapped.getName().contentEquals(arg) && !swapped && type.equals(owner.resolve(wrapped.getType())) &&
                    wrapperParam.getName().contentEquals(name(construct.getArguments().get(0)))) swapped = true;
            else if (!wrapperParam.getName().contentEquals(arg) || !type.equals(owner.resolve(wrapperParam.getType()))) return false;
        }
        return swapped;
    }

    void prerequisites(String id, Owner action) {
        var inherited = dispatchBody(action);
        if (inherited == null) return;
        var rows = inherited.method().getBody().getStatements();
        var tries = rows.stream().filter(TryTree.class::isInstance).map(TryTree.class::cast).filter(block ->
            calls(block.getBlock()).stream().anyMatch(call -> name(call.getMethodSelect()).equals("invoke"))).toList();
        if (tries.size() == 1) rows = tries.get(0).getBlock().getStatements();
        if (rows.isEmpty() || !(rows.get(0) instanceof IfTree check) || check.getElseStatement() != null ||
                !(unwrap(check.getCondition()) instanceof UnaryTree negated) || negated.getKind() != Tree.Kind.LOGICAL_COMPLEMENT ||
                !(unwrap(negated.getExpression()) instanceof MethodInvocationTree guard) ||
                !(guard.getMethodSelect() instanceof MemberSelectTree member) || guard.getArguments().size() != 0 ||
                rows.subList(1, rows.size()).stream().flatMap(row -> calls(row).stream())
                    .noneMatch(call -> name(call.getMethodSelect()).equals("invoke"))) return;
        var body = check.getThenStatement() instanceof BlockTree block ? block.getStatements() : List.of(check.getThenStatement());
        if (body.isEmpty() || !(body.get(body.size() - 1) instanceof ReturnTree)) return;
        var target = method(owner(inherited.owner().resolve(member.getExpression())), name(member), 0);
        var tables = tables(target, new HashSet<>(), false);
        if (target != null && tables.size() == 1) {
            var table = tables.iterator().next();
            var predicate = new FrozenDispatchPredicate(this).predicate(target, table);
            System.out.printf("G\t%s\t%s#%s/0\t%s\t%d\t%d\t%s\t%d\t%d%n", id, target.owner().name(), name(member),
                table, inherited.owner().file(), inherited.owner().line(check), predicate == null ? "?" : predicate,
                target.owner().file(), target.owner().line(target.method()));
        }
    }

    void proof(String[] request) {
        String id = request[0];
        var action = owner(request[1]);
        var declared = owner(request[2]);
        if (action == null || declared == null || declared.file() != Integer.parseInt(request[5])) return;
        var handlers = declared.methods(request[3]).stream().filter(m -> declared.line(m) == Long.parseLong(request[4])).toList();
        if (handlers.size() != 1) return;
        prerequisites(id, action);
        var executed = new ArrayList<NewClassTree>();
        for (var call : calls(handlers.get(0).getBody())) {
            if (call.getMethodSelect() instanceof MemberSelectTree invoke && name(invoke).equals(command) &&
                    invoke.getExpression() instanceof MethodInvocationTree factory &&
                    factory.getMethodSelect() instanceof MemberSelectTree selector &&
                    name(selector.getExpression()).equals(executor) &&
                    !call.getArguments().isEmpty() && call.getArguments().get(0) instanceof NewClassTree cmd)
                executed.add(cmd);
        }
        if (executed.size() != 1) return;
        var target = method(owner(declared.resolve(executed.get(0).getIdentifier())), command, 1);
        if (target == null || !target.method().getReturnType().toString().equals("void")) return;
        var body = target.method().getBody();
        var calls = calls(body);
        String kind = "", table = "-";
        Target claim = null;
        String keys = "?";
        if (calls.stream().anyMatch(call -> call.getArguments().stream().anyMatch(arg ->
                arg instanceof MemberSelectTree member && name(member).equals(pdf)))) kind = "svf-pdf";
        else {
            var locks = new ArrayList<MethodInvocationTree>();
            new TreeScanner<Void, Void>() {
                @Override public Void visitIf(IfTree branch, Void unused) {
                    calls(branch.getCondition()).stream().filter(call -> name(call.getMethodSelect()).equals(lock)).forEach(locks::add);
                    return super.visitIf(branch, unused);
                }
            }.scan(body, null);
            if (!locks.isEmpty()) {
                var helper = method(target.owner(), lock, locks.get(0).getArguments().size());
                var tables = tables(helper, new HashSet<>(), false);
                if (tables.size() == 1) {
                    kind = "conditional-lock"; table = tables.iterator().next(); claim = helper;
                    keys = FrozenClaimKeys.extract(this, target, helper, locks);
                }
            } else {
                var rows = body.getStatements();
                var mutable = new HashSet<String>();
                mutable.add(target.method().getParameters().get(0).getName().toString());
                var derived = new HashSet<String>();
                boolean simple = true, wrote = false, populated = false;
                for (var row : rows) {
                    if (row instanceof VariableTree alias && alias.getInitializer() instanceof TypeCastTree cast &&
                            mutable.contains(name(cast.getExpression()))) mutable.add(alias.getName().toString());
                    else if (row instanceof ExpressionStatementTree expr && expr.getExpression() instanceof MethodInvocationTree call &&
                            call.getMethodSelect() instanceof MemberSelectTree setter && name(setter).startsWith("set") &&
                            mutable.contains(name(setter.getExpression())) && call.getArguments().size() == 1) {
                        var arg = call.getArguments().get(0);
                        if (arg instanceof LiteralTree) wrote = true;
                        else {
                            simple = false;
                            populated |= dataExpression(arg, derived, target.owner());
                        }
                    } else {
                        simple = false;
                        if (row instanceof VariableTree local && dataExpression(local.getInitializer(), derived, target.owner()))
                            derived.add(local.getName().toString());
                    }
                }
                if (simple && wrote) kind = "session-only";
                else if (populated) kind = "void-form";
            }
        }
        if (kind.isEmpty()) return;
        System.out.printf("P\t%s\t%s\t%s\t%d\t%d", id, kind, table, target.owner().file(), target.owner().line(target.method()));
        if (claim != null) System.out.printf("\t%d\t%d\t%d\t%s", claim.owner().file(), claim.owner().line(claim.method()), claimEnd(claim), keys);
        System.out.println();
    }

    private static long claimEnd(Target claim) {
        var owner = claim.owner();
        var rejections = new ArrayList<Long>();
        new TreeScanner<Void, Void>() {
            @Override public Void visitIf(IfTree branch, Void unused) {
                if (branch.getElseStatement() instanceof BlockTree other && !other.getStatements().isEmpty() &&
                    other.getStatements().get(other.getStatements().size() - 1) instanceof ThrowTree rejection)
                    rejections.add(owner.line(rejection));
                return super.visitIf(branch, unused);
            }
        }.scan(claim.method().getBody(), null);
        return rejections.stream().mapToLong(Long::longValue).max().orElseGet(() ->
            owner.unit().getLineMap().getLineNumber(owner.trees().getSourcePositions().getEndPosition(owner.unit(), claim.method()) - 1));
    }

    boolean dataExpression(ExpressionTree expr, Set<String> derived, Owner owner) {
        return derived.contains(name(expr)) || calls(expr).stream().anyMatch(call ->
            name(call.getMethodSelect()).equals("getConnection") ||
            call.getMethodSelect() instanceof MemberSelectTree member && name(member).equals(read) &&
                !table(owner(owner.resolve(member.getExpression()))).isEmpty());
    }

    static final class Source extends SimpleJavaFileObject {
        final String text;
        Source(int index, String encoded) {
            super(URI.create("mem:///source/" + index + ".java"), Kind.SOURCE);
            text = new String(Base64.getDecoder().decode(encoded), StandardCharsets.UTF_8);
        }
        @Override public CharSequence getCharContent(boolean ignore) { return text; }
    }

    public static void main(String[] args) throws IOException {
        var scanner = new FrozenObligations(args);
        var compiler = ToolProvider.getSystemJavaCompiler();
        var diagnostics = new DiagnosticCollector<JavaFileObject>();
        try (var reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
             var manager = compiler.getStandardFileManager(diagnostics, null, StandardCharsets.UTF_8)) {
            var files = new ArrayList<Source>();
            for (String line; (line = reader.readLine()) != null && !line.isEmpty();) files.add(new Source(files.size() + 1, line));
            var task = (JavacTask) compiler.getTask(null, manager, diagnostics, List.of("-proc:none"), null, files);
            var units = new ArrayList<CompilationUnitTree>();
            task.parse().forEach(units::add);
            var broken = new HashSet<URI>();
            for (var diagnostic : diagnostics.getDiagnostics())
                if (diagnostic.getKind() == Diagnostic.Kind.ERROR) broken.add(diagnostic.getSource().toUri());
            var trees = Trees.instance(task);
            for (int i = 0; i < units.size(); i++) if (!broken.contains(units.get(i).getSourceFile().toUri())) scanner.add(units.get(i), trees, i + 1);
            for (String line; (line = reader.readLine()) != null;) scanner.proof(line.split("\t"));
        }
    }
}
