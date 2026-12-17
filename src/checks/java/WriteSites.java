// Finds write sites in Java source.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import com.sun.source.util.*;
import java.io.*;
import java.net.URI;
import java.nio.charset.*;
import java.nio.file.*;
import java.util.*;
import javax.lang.model.element.Modifier;
import javax.tools.*;
class WriteSites {
    private static final Map<String, String> PEER = Map.of("doInsert", "insert", "doUpdate", "update", "doDelete", "delete");
    private static final Set<String> JDBC = Set.of("execute", "executeUpdate", "executeLargeUpdate",
        "executeBatch", "executeLargeBatch", "addBatch", "prepareCall", "prepareStatement");
    private static final Set<String> ORM = Set.of("persist", "merge", "remove", "save", "saveAll", "deleteById", "deleteAll", "saveAndFlush", "batchUpdate");
    public static void main(String[] args) throws Exception {
        var files = new ArrayList<JavaFileObject>();
        var indices = new HashMap<URI, Integer>();
        try (var input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
            String file;
            int index = 0;
            while ((file = input.readLine()) != null) {
                Path path = Path.of(file);
                int current = index++;
                String text;
                try { text = Files.readString(path, StandardCharsets.UTF_8); }
                catch (CharacterCodingException e) {
                    try { text = Files.readString(path, Charset.forName("windows-31j")); }
                    catch (CharacterCodingException unsupported) {
                        System.out.printf("failure\t%d\n", current);
                        continue;
                    }
                }
                var unit = new WriteSiteSource(current, text).unit();
                files.add(unit);
                indices.put(unit.toUri(), current);
            }
        }
        if (files.isEmpty()) return;
        var compiler = ToolProvider.getSystemJavaCompiler();
        var diagnostics = new DiagnosticCollector<JavaFileObject>();
        try (var manager = compiler.getStandardFileManager(diagnostics, null, StandardCharsets.UTF_8)) {
            var task = (JavacTask) compiler.getTask(null, manager, diagnostics, List.of("-proc:none"), null, files);
            var positions = Trees.instance(task).getSourcePositions();
            var units = task.parse();
            var failed = new HashSet<URI>();
            for (var diagnostic : diagnostics.getDiagnostics()) {
                if (diagnostic.getKind() != Diagnostic.Kind.ERROR) continue;
                if (diagnostic.getSource() == null) throw new IOException("Unattributed Java parse diagnostic");
                failed.add(diagnostic.getSource().toUri());
            }
            int index = 0;
            for (var unit : units) {
                final var current = indices.get(unit.getSourceFile().toUri());
                if (current == null) throw new IOException("Unattributed Java source");
                index++;
                if (failed.contains(unit.getSourceFile().toUri())) System.out.printf("failure\t%d\n", current);
                var variables = new HashSet<String>();
                new TreeScanner<Void, Void>() {
                    @Override public Void visitVariable(VariableTree tree, Void unused) {
                        variables.add(tree.getName().toString());
                        return super.visitVariable(tree, unused);
                    }
                }.scan(unit, null);
                new TreeScanner<Void, Void>() {
                    Map<String, ExpressionTree> constants = Map.of(), suppliers = Map.of();
                    Map<String, String> locals = Map.of(), prepared = Map.of();
                    String owner = "";
                    Set<String> staticSuppliers = Set.of();
                    Set<String> unstable;
                    boolean ownerType(ExpressionTree expression) {
                        return expression instanceof IdentifierTree id && id.getName().contentEquals(owner) &&
                            !variables.contains(owner);
                    }
                    String constantSql(ExpressionTree tree, int depth) {
                        return constantSql(tree, depth, locals);
                    }
                    String constantSql(ExpressionTree tree, int depth, Map<String, String> bindings) {
                        if (tree == null || depth > 8) return null;
                        if (tree instanceof LiteralTree literal && literal.getValue() instanceof String value)
                            return value.length() <= 8192 ? value : null;
                        if (tree instanceof ParenthesizedTree parens) return constantSql(parens.getExpression(), depth + 1, bindings);
                        if (tree instanceof IdentifierTree id) {
                            var name = id.getName().toString();
                            return bindings.containsKey(name) ? bindings.get(name) :
                                constantSql(constants.get(name), depth + 1, Map.of());
                        }
                        if (tree instanceof MemberSelectTree field && (ownerType(field.getExpression()) ||
                            field.getExpression() instanceof IdentifierTree receiver && receiver.getName().contentEquals("this")))
                            return constantSql(constants.get(field.getIdentifier().toString()), depth + 1, Map.of());
                        if (tree instanceof BinaryTree binary && binary.getKind() == Tree.Kind.PLUS) {
                            var left = constantSql(binary.getLeftOperand(), depth + 1, bindings);
                            var right = constantSql(binary.getRightOperand(), depth + 1, bindings);
                            return left != null && right != null && left.length() + right.length() <= 8192 ? left + right : null;
                        }
                        if (tree instanceof MethodInvocationTree call && call.getArguments().isEmpty() &&
                            call.getMethodSelect() instanceof IdentifierTree name)
                            return constantSql(suppliers.get(name.getName().toString()), depth + 1, Map.of());
                        if (tree instanceof MethodInvocationTree call && call.getArguments().isEmpty() &&
                            call.getMethodSelect() instanceof MemberSelectTree member) {
                            var name = member.getIdentifier().toString();
                            if (member.getExpression() instanceof IdentifierTree receiver && receiver.getName().contentEquals("this") ||
                                ownerType(member.getExpression()) && staticSuppliers.contains(name))
                                return constantSql(suppliers.get(name), depth + 1, Map.of());
                        }
                        return null;
                    }
                    void emitConstantSql(MethodInvocationTree call) {
                        if (call.getArguments().isEmpty() || call.getArguments().get(0) instanceof LiteralTree) return;
                        var value = constantSql(call.getArguments().get(0), 0);
                        if (value != null && !value.isBlank())
                            emit(call, "sql-constant", Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8)));
                    }
                    void emitPreparedSql(MethodInvocationTree call, String name) {
                        if (!call.getArguments().isEmpty() || !Set.of("executeUpdate", "executeLargeUpdate").contains(name) ||
                            !(call.getMethodSelect() instanceof MemberSelectTree member) ||
                            !(member.getExpression() instanceof IdentifierTree receiver)) return;
                        var value = prepared.get(receiver.getName().toString());
                        if (value != null)
                            emit(call, "sql-constant", Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8)));
                    }
                    void emit(Tree tree, String kind, String operation) {
                        long position = positions.getStartPosition(unit, tree);
                        if (position >= 0) System.out.printf("%s\t%d\t%d\t%d\t%s\n", kind, current,
                            unit.getLineMap().getLineNumber(position), unit.getLineMap().getColumnNumber(position), operation);
                    }
                    void emitSqlArgument(MethodInvocationTree call) {
                        if (call.getArguments().isEmpty()) return;
                        var argument = call.getArguments().get(0);
                        var start = positions.getStartPosition(unit, call);
                        var sql = positions.getStartPosition(unit, argument);
                        if (start < 0 || sql < 0) return;
                        System.out.printf("sql-argument\t%d\t%d\t%d\t%d\t%d\t%s\n", current,
                            unit.getLineMap().getLineNumber(start), unit.getLineMap().getColumnNumber(start),
                            unit.getLineMap().getLineNumber(sql), unit.getLineMap().getColumnNumber(sql),
                            argument.getKind() == Tree.Kind.STRING_LITERAL ? "literal" : "review");
                    }
                    String qualified(String name) {
                        if (name.contains(".")) return name;
                        for (var statement : unit.getImports()) {
                            var imported = statement.getQualifiedIdentifier().toString();
                            if (!statement.isStatic() && imported.endsWith("." + name)) return imported;
                        }
                        return unit.getPackageName() == null ? name : unit.getPackageName() + "." + name;
                    }
                    @Override public Void visitMethod(MethodTree method, Void unused) {
                        var previousLocals = locals;
                        var previousPrepared = prepared;
                        var previousUnstable = unstable;
                        locals = Map.of();
                        prepared = Map.of();
                        unstable = new HashSet<>();
                        var declared = new HashSet<String>();
                        new TreeScanner<Void, Void>() {
                            @Override public Void visitVariable(VariableTree tree, Void ignored) {
                                var name = tree.getName().toString();
                                if (!declared.add(name)) unstable.add(name);
                                return super.visitVariable(tree, ignored);
                            }
                            void markWrite(ExpressionTree tree) {
                                while (tree instanceof ParenthesizedTree p) tree = p.getExpression();
                                if (tree instanceof IdentifierTree id) unstable.add(id.getName().toString());
                            }
                            @Override public Void visitAssignment(AssignmentTree tree, Void ignored) {
                                markWrite(tree.getVariable());
                                return super.visitAssignment(tree, ignored);
                            }
                            @Override public Void visitCompoundAssignment(CompoundAssignmentTree tree, Void ignored) {
                                markWrite(tree.getVariable());
                                return super.visitCompoundAssignment(tree, ignored);
                            }
                        }.scan(method, null);
                        try { return super.visitMethod(method, unused); }
                        finally { locals = previousLocals; prepared = previousPrepared; unstable = previousUnstable; }
                    }
                    @Override public Void visitBlock(BlockTree block, Void unused) {
                        if (unstable == null) return super.visitBlock(block, unused);
                        var previous = locals;
                        var previousPrepared = prepared;
                        locals = new HashMap<>(locals);
                        prepared = new HashMap<>(prepared);
                        try {
                            for (var statement : block.getStatements()) {
                                scan(statement, unused);
                                if (!(statement instanceof VariableTree variable) || unstable.contains(variable.getName().toString())) continue;
                                var type = variable.getType().toString();
                                if ("String".equals(type)) {
                                    var value = constantSql(variable.getInitializer(), 0);
                                    if (value != null) locals.put(variable.getName().toString(), value);
                                } else if ("java.sql.PreparedStatement".equals(qualified(type)) &&
                                    variable.getInitializer() instanceof MethodInvocationTree call &&
                                    call.getMethodSelect() instanceof MemberSelectTree member &&
                                    member.getIdentifier().contentEquals("prepareStatement") && !call.getArguments().isEmpty()) {
                                    var value = constantSql(call.getArguments().get(0), 0);
                                    if (value != null && !value.isBlank()) prepared.put(variable.getName().toString(), value);
                                }
                            }
                            return null;
                        } finally { locals = previous; prepared = previousPrepared; }
                    }
                    @Override public Void visitClass(ClassTree tree, Void unused) {
                        var oldConstants = constants;
                        var oldSuppliers = suppliers;
                        var oldOwner = owner;
                        var oldStaticSuppliers = staticSuppliers;
                        var oldLocals = locals;
                        var oldPrepared = prepared;
                        var oldUnstable = unstable;
                        constants = new HashMap<>();
                        suppliers = new HashMap<>();
                        owner = tree.getSimpleName().toString();
                        staticSuppliers = new HashSet<>();
                        locals = Map.of();
                        prepared = Map.of();
                        unstable = null;
                        var duplicateMethods = new HashSet<String>();
                        var localNames = new HashSet<String>();
                        for (var member : tree.getMembers()) if (member instanceof MethodTree method) {
                            new TreeScanner<Void, Void>() {
                                @Override public Void visitVariable(VariableTree variable, Void ignored) {
                                    localNames.add(variable.getName().toString());
                                    return super.visitVariable(variable, ignored);
                                }
                            }.scan(method, null);
                        }
                        for (var member : tree.getMembers()) {
                            if (member instanceof VariableTree field && field.getInitializer() != null &&
                                field.getModifiers().getFlags().containsAll(Set.of(Modifier.STATIC, Modifier.FINAL)) &&
                                "String".equals(field.getType().toString()) && !localNames.contains(field.getName().toString()))
                                constants.put(field.getName().toString(), field.getInitializer());
                            if (member instanceof MethodTree method && method.getParameters().isEmpty()) {
                                var methodName = method.getName().toString();
                                if (!duplicateMethods.add(methodName)) suppliers.remove(methodName);
                                else if (method.getModifiers().getFlags().contains(Modifier.PRIVATE) &&
                                    method.getBody() != null && method.getBody().getStatements().size() == 1 &&
                                    method.getBody().getStatements().get(0) instanceof ReturnTree result &&
                                    result.getExpression() != null) {
                                    suppliers.put(methodName, result.getExpression());
                                    if (method.getModifiers().getFlags().contains(Modifier.STATIC)) staticSuppliers.add(methodName);
                                }
                            }
                        }
                        var name = tree.getSimpleName().toString();
                        if (unit.getTypeDecls().contains(tree) && name.endsWith("Peer")) {
                            for (var member : tree.getMembers()) if (member instanceof VariableTree field &&
                                field.getName().contentEquals("TABLE_NAME") &&
                                field.getModifiers().getFlags().containsAll(Set.of(javax.lang.model.element.Modifier.STATIC,
                                    javax.lang.model.element.Modifier.FINAL)) &&
                                field.getInitializer() instanceof LiteralTree literal && literal.getValue() instanceof String table &&
                                table.matches("[a-zA-Z0-9_]+"))
                                emit(tree, "peer-table", qualified(name) + ":" + table);
                            if (tree.getExtendsClause() != null &&
                                tree.getExtendsClause().toString().matches("[a-zA-Z_$][a-zA-Z0-9_$.]*Peer"))
                                emit(tree, "peer-parent", qualified(name) + ":" + qualified(tree.getExtendsClause().toString()));
                        }
                        try { return super.visitClass(tree, unused); }
                        finally {
                            constants = oldConstants; suppliers = oldSuppliers;
                            owner = oldOwner; staticSuppliers = oldStaticSuppliers;
                            locals = oldLocals; prepared = oldPrepared; unstable = oldUnstable;
                        }
                    }
                    @Override public Void visitMethodInvocation(MethodInvocationTree tree, Void unused) {
                        var select = tree.getMethodSelect();
                        String name = select instanceof MemberSelectTree member ? member.getIdentifier().toString()
                            : select instanceof IdentifierTree id ? id.getName().toString() : "";
                        if (PEER.containsKey(name)) {
                            emit(tree, "peer-call", PEER.get(name));
                            if (select instanceof MemberSelectTree member) {
                                var receiver = member.getExpression().toString();
                                if (receiver.matches("(?:[a-zA-Z_$][a-zA-Z0-9_$]*\\.)*[A-Z_$][a-zA-Z0-9_$]*Peer") &&
                                    !variables.contains(receiver.split("\\.", 2)[0])) {
                                    var owner = qualified(receiver);
                                    emit(tree, "peer-receiver", owner);
                                    if (owner.equals("org.apache.torque.util.BasePeer") && name.equals("doDelete") &&
                                        (tree.getArguments().size() == 2 || tree.getArguments().size() == 3)) {
                                        var table = constantSql(tree.getArguments().get(1), 0);
                                        if (table != null && table.matches("[a-zA-Z0-9_]+")) emit(tree, "peer-target", table);
                                    }
                                }
                            }
                        }
                        else if (JDBC.contains(name)) {
                            emit(tree, "jdbc-candidate", name);
                            emitSqlArgument(tree);
                            emitConstantSql(tree);
                            emitPreparedSql(tree, name);
                        }
                        else if (ORM.contains(name)) emit(tree, "orm-candidate", name);
                        return super.visitMethodInvocation(tree, unused);
                    }
                }.scan(unit, null);
            }
            if (index != files.size()) throw new IOException("Incomplete Java parse");
        }
    }
}
