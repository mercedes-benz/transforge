// Checks data flow through source wiring.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import com.sun.source.util.TreeScanner;
import java.util.*;

class WiringDataFlow {
    private static final Set<String> REPOSITORIES = Set.of("org.springframework.data.jpa.repository.JpaRepository",
        "org.springframework.data.repository.CrudRepository", "org.springframework.data.repository.ListCrudRepository",
        "org.springframework.data.repository.PagingAndSortingRepository", "org.springframework.data.repository.Repository");
    private static final Set<String> JDBC = Set.of("org.springframework.jdbc.core.JdbcTemplate",
        "org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate");
    private static final Set<String> JDBC_METHODS = Set.of("query", "queryForList", "queryForMap", "queryForObject", "queryForRowSet",
        "update", "batchUpdate", "execute");
    private static final Set<String> CRUD_METHODS = Set.of("save", "saveAll", "findById", "existsById", "findAll", "findAllById",
        "count", "deleteById", "delete", "deleteAllById", "deleteAll", "saveAndFlush", "getReferenceById");
    private static final Set<String> FACTORY_TYPES = Set.of("java.util.Map", "java.util.List", "java.util.Set", "java.util.Collections");
    private static final Set<String> FACTORY_METHODS = Set.of("of", "ofEntries", "entry", "copyOf", "singletonMap", "singletonList", "singleton");
    private final Map<String, Wiring.Definition> definitions;
    private final Set<String> duplicates;

    WiringDataFlow(Map<String, Wiring.Definition> definitions, Set<String> duplicates) {
        this.definitions = definitions;
        this.duplicates = duplicates;
    }

    private record Edge(String type, String name, int arity) {}

    boolean provesReturnedData(Wiring.Definition owner, MethodTree method) {
        Edge direct = returnedCall(owner, method, true);
        return serviceReachesData(direct, new HashSet<>()) || reachesData(direct, new HashSet<>()) ||
            returnsDataViaLocals(owner, method, new HashSet<>());
    }

    private Edge returnedCall(Wiring.Definition owner, MethodTree method, boolean responseWrapper) {
        if (method.getBody() == null) return null;
        List<? extends StatementTree> statements = method.getBody().getStatements();
        if (statements.size() != 1 || !(statements.get(0) instanceof ReturnTree result)) return null;
        ExpressionTree value = result.getExpression();
        if (responseWrapper && value instanceof MethodInvocationTree wrapper &&
            wrapper.getMethodSelect() instanceof MemberSelectTree name && name.getIdentifier().contentEquals("ok") &&
            owner.resolve(name.getExpression()).equals("org.springframework.http.ResponseEntity") && wrapper.getArguments().size() == 1) {
            value = wrapper.getArguments().get(0);
        }
        if (isFactory(owner, value)) {
            List<ExpressionTree> found = new ArrayList<>();
            if (!factoryInvocations(owner, method, value, found) || found.size() != 1) return null;
            value = found.get(0);
        }
        return call(owner, method, value, Set.of());
    }

    private boolean isFactory(Wiring.Definition owner, ExpressionTree value) {
        return value instanceof MethodInvocationTree call && call.getMethodSelect() instanceof MemberSelectTree member &&
            FACTORY_METHODS.contains(member.getIdentifier().toString()) && FACTORY_TYPES.contains(owner.resolve(member.getExpression()));
    }

    private boolean factoryInvocations(Wiring.Definition owner, MethodTree method, ExpressionTree factory, List<ExpressionTree> found) {
        for (ExpressionTree argument : ((MethodInvocationTree) factory).getArguments()) {
            if (isFactory(owner, argument)) {
                if (!factoryInvocations(owner, method, argument, found)) return false;
            } else if (argument instanceof MethodInvocationTree) found.add(argument);
            else if (!(argument instanceof LiteralTree) && !(argument instanceof IdentifierTree id &&
                method.getParameters().stream().anyMatch(param -> param.getName().contentEquals(id.getName())))) return false;
        }
        return true;
    }

    private Edge call(Wiring.Definition owner, MethodTree method, ExpressionTree value, Set<String> locals) {
        if (!(value instanceof MethodInvocationTree invocation) || !(invocation.getMethodSelect() instanceof MemberSelectTree member)) return null;
        if (member.getExpression() instanceof IdentifierTree receiver &&
            (locals.contains(receiver.getName().toString()) ||
            method.getParameters().stream().anyMatch(param -> param.getName().contentEquals(receiver.getName())))) return null;
        return new Edge(owner.typeOf(member.getExpression()), member.getIdentifier().toString(), invocation.getArguments().size());
    }

    private boolean serviceReachesData(Edge edge, Set<Edge> seen) {
        if (edge == null || !seen.add(edge) || duplicates.contains(edge.type())) return false;
        Wiring.Definition service = definitions.get(edge.type());
        if (service == null || !service.annotated(service.tree().getModifiers(), "org.springframework.stereotype.Service")) return false;
        var methods = service.methods().stream().filter(method -> method.getName().contentEquals(edge.name()) &&
            method.getParameters().size() == edge.arity()).toList();
        if (methods.size() != 1) return false;
        MethodTree method = methods.get(0);
        Edge called = returnedCall(service, method, false);
        return called != null ? reachesData(called, seen) :
            returnsPopulatedForm(service, method, null) || returnsDataViaLocals(service, method, seen);
    }

    private boolean returnsDataViaLocals(Wiring.Definition service, MethodTree method, Set<Edge> seen) {
        if (method.getBody() == null || method.getBody().getStatements().size() <= 1 || method.getReturnType() == null ||
            method.getReturnType().toString().equals("void") ||
            method.getParameters().stream().anyMatch(p -> p.getType().toString().equals(method.getReturnType().toString()))) return false;
        Set<String> locals = new HashSet<>(), data = new HashSet<>();
        var checker = new TreeScanner<Boolean, Void>() {
            @Override public Boolean reduce(Boolean r1, Boolean r2) { return Boolean.TRUE.equals(r1) || Boolean.TRUE.equals(r2); }
            @Override public Boolean visitIdentifier(IdentifierTree id, Void u) { return data.contains(id.getName().toString()); }
            @Override public Boolean visitMethodInvocation(MethodInvocationTree inv, Void u) {
                Edge e = call(service, method, inv, locals);
                return (e != null && reachesData(e, new HashSet<>(seen))) || Boolean.TRUE.equals(super.visitMethodInvocation(inv, u));
            }
        };
        for (StatementTree stmt : method.getBody().getStatements()) {
            if (stmt instanceof ReturnTree ret) return Boolean.TRUE.equals(checker.scan(ret.getExpression(), null));
            new TreeScanner<Void, Void>() {
                @Override public Void visitVariable(VariableTree v, Void u) {
                    if (Boolean.TRUE.equals(checker.scan(v.getInitializer(), null))) data.add(v.getName().toString());
                    locals.add(v.getName().toString()); return super.visitVariable(v, u);
                }
                @Override public Void visitEnhancedForLoop(EnhancedForLoopTree loop, Void u) {
                    String item = loop.getVariable().getName().toString(); locals.add(item);
                    if (Boolean.TRUE.equals(checker.scan(loop.getExpression(), null))) data.add(item); return super.visitEnhancedForLoop(loop, u);
                }
                @Override public Void visitMethodInvocation(MethodInvocationTree inv, Void u) {
                    if (inv.getMethodSelect() instanceof MemberSelectTree m && m.getExpression() instanceof IdentifierTree recv &&
                        locals.contains(recv.getName().toString()) && inv.getArguments().stream().anyMatch(a -> Boolean.TRUE.equals(checker.scan(a, null)))) data.add(recv.getName().toString());
                    return super.visitMethodInvocation(inv, u);
                }
            }.scan(stmt, null);
        }
        return false;
    }

    private boolean reachesData(Edge called, Set<Edge> seen) {
        if (called == null || duplicates.contains(called.type())) return false;
        if (JDBC.contains(called.type()) && !definitions.containsKey(called.type())) return JDBC_METHODS.contains(called.name());
        Wiring.Definition repository = definitions.get(called.type());
        if (repository == null) return false;
        if (repository.tree().getKind() == Tree.Kind.INTERFACE &&
            repository.tree().getImplementsClause().stream().map(repository::resolve).anyMatch(name -> REPOSITORIES.contains(name) && !definitions.containsKey(name))) {
            if (repository.methods().stream().anyMatch(method -> method.getName().contentEquals(called.name()) && method.getBody() != null)) return false;
            return CRUD_METHODS.contains(called.name()) || called.name().matches("(?:find|read|get|query|count|exists).*By[A-Z].*") ||
                repository.methods().stream().anyMatch(method -> method.getName().contentEquals(called.name()) &&
                    method.getParameters().size() == called.arity() && repository.annotated(method.getModifiers(), "org.springframework.data.jpa.repository.Query"));
        }
        return serviceReachesData(called, seen);
    }

    boolean provesVoidForm(Wiring.Definition owner, MethodTree method) {
        if (method.getBody() == null) return false;
        var statements = method.getBody().getStatements();
        if (statements.size() != 2 || !(statements.get(0) instanceof ExpressionStatementTree statement) ||
            !(statement.getExpression() instanceof MethodInvocationTree invocation) ||
            !(statements.get(1) instanceof ReturnTree result) ||
            !(result.getExpression() instanceof IdentifierTree form)) return false;
        var actualForm = method.getParameters().stream().filter(param -> param.getName().contentEquals(form.getName())).findFirst();
        if (actualForm.isEmpty()) return false;
        Edge edge = call(owner, method, invocation, Set.of());
        if (edge == null || duplicates.contains(edge.type())) return false;
        Wiring.Definition service = definitions.get(edge.type());
        if (service == null || service.tree().getExtendsClause() != null || !service.tree().getImplementsClause().isEmpty() ||
            !service.annotated(service.tree().getModifiers(), "org.springframework.stereotype.Service")) return false;
        var methods = service.methods().stream().filter(candidate -> candidate.getName().contentEquals(edge.name()) &&
            candidate.getParameters().size() == edge.arity()).toList();
        if (methods.size() != 1) return false;
        MethodTree writer = methods.get(0);
        if (writer.getReturnType() == null || !writer.getReturnType().toString().equals("void")) return false;
        String parameter = null;
        for (int i = 0; i < invocation.getArguments().size(); i++) {
            if (invocation.getArguments().get(i) instanceof IdentifierTree actual && actual.getName().contentEquals(form.getName())) {
                var formal = writer.getParameters().get(i);
                if (parameter != null || !owner.resolve(actualForm.get().getType()).equals(service.resolve(formal.getType()))) return false;
                parameter = formal.getName().toString();
            }
        }
        return parameter != null && returnsPopulatedForm(service, writer, parameter);
    }

    private String setterField(String type, CharSequence name) {
        Wiring.Definition definition = definitions.get(type);
        if (definition == null || duplicates.contains(type) || definition.tree().getExtendsClause() != null ||
            !definition.tree().getImplementsClause().isEmpty()) return null;
        var methods = definition.methods().stream().filter(method -> method.getName().contentEquals(name) &&
            method.getParameters().size() == 1).toList();
        if (methods.size() != 1 || methods.get(0).getBody() == null) return null;
        var setter = methods.get(0);
        var statements = setter.getBody().getStatements();
        if (statements.size() != 1 || !(statements.get(0) instanceof ExpressionStatementTree expression) ||
            !(expression.getExpression() instanceof AssignmentTree assignment) ||
            !(assignment.getVariable() instanceof MemberSelectTree member) || !member.getExpression().toString().equals("this") ||
            !(assignment.getExpression() instanceof IdentifierTree value) ||
            !value.getName().contentEquals(setter.getParameters().get(0).getName())) return null;
        return member.getIdentifier().toString();
    }

    private boolean returnsPopulatedForm(Wiring.Definition service, MethodTree method, String voidForm) {
        if (method.getBody() == null) return false;
        var parameters = method.getParameters().stream().filter(parameter ->
            voidForm != null ? parameter.getName().contentEquals(voidForm) :
                parameter.getType().toString().equals(method.getReturnType().toString())).toList();
        if (parameters.size() != 1) return false;
        String form = parameters.get(0).getName().toString();
        Set<String> locals = new HashSet<>(), data = new HashSet<>(), populated = new HashSet<>();
        class Flow extends TreeScanner<Void, Void> {
            boolean innerReturn;

            boolean fromData(ExpressionTree value) {
                if (value instanceof IdentifierTree id) return data.contains(id.getName().toString());
                if (value instanceof ConditionalExpressionTree choice &&
                    choice.getCondition() instanceof MethodInvocationTree predicate && predicate.getArguments().isEmpty() &&
                    predicate.getMethodSelect() instanceof MemberSelectTree test && test.getIdentifier().contentEquals("isEmpty") &&
                    test.getExpression() instanceof IdentifierTree collection && choice.getTrueExpression() instanceof LiteralTree empty &&
                    empty.getValue() == null && choice.getFalseExpression() instanceof MethodInvocationTree selected &&
                    selected.getMethodSelect() instanceof MemberSelectTree selector && selector.getExpression() instanceof IdentifierTree receiver &&
                    receiver.getName().contentEquals(collection.getName())) return fromData(selected);
                if (!(value instanceof MethodInvocationTree call) ||
                    !(call.getMethodSelect() instanceof MemberSelectTree member)) return false;
                Edge edge = WiringDataFlow.this.call(service, method, value, locals);
                if (edge != null && JDBC.contains(edge.type()) && !definitions.containsKey(edge.type()) &&
                    !duplicates.contains(edge.type()) && edge.name().startsWith("query") && JDBC_METHODS.contains(edge.name()))
                    return true;
                return call.getArguments().isEmpty() && Set.of("getFirst", "getLast").contains(member.getIdentifier().toString()) &&
                    fromData(member.getExpression());
            }

            String field(ExpressionTree target) {
                return target instanceof MemberSelectTree member && member.getExpression() instanceof IdentifierTree receiver &&
                    receiver.getName().contentEquals(form) ? member.getIdentifier().toString() : null;
            }

            void forget(ExpressionTree target) {
                if (target instanceof IdentifierTree id) {
                    if (id.getName().contentEquals(form)) populated.clear();
                    data.remove(id.getName().toString());
                }
                populated.remove(field(target));
            }
            @Override public Void visitAssignment(AssignmentTree assignment, Void unused) {
                forget(assignment.getVariable()); return super.visitAssignment(assignment, unused);
            }
            @Override public Void visitCompoundAssignment(CompoundAssignmentTree assignment, Void unused) {
                forget(assignment.getVariable()); return super.visitCompoundAssignment(assignment, unused);
            }
            @Override public Void visitReturn(ReturnTree result, Void unused) { innerReturn = true; return null; }
            @Override public Void visitLambdaExpression(LambdaExpressionTree lambda, Void unused) {
                boolean oldReturn = innerReturn; scan(lambda.getBody(), unused); innerReturn = oldReturn; return null;
            }

            @Override public Void visitUnary(UnaryTree unary, Void unused) {
                switch (unary.getKind()) {
                    case PREFIX_INCREMENT, PREFIX_DECREMENT, POSTFIX_INCREMENT, POSTFIX_DECREMENT -> forget(unary.getExpression());
                    default -> {}
                }
                return super.visitUnary(unary, unused);
            }
        }
        var flow = new Flow();
        for (StatementTree statement : method.getBody().getStatements()) {
            if (statement instanceof ReturnTree result)
                return (voidForm != null ? result.getExpression() == null :
                    result.getExpression() instanceof IdentifierTree returned && returned.getName().contentEquals(form)) &&
                    !populated.isEmpty();
            if (statement instanceof VariableTree variable) {
                if (variable.getInitializer() instanceof IdentifierTree alias && alias.getName().contentEquals(form)) return false;
                flow.scan(variable.getInitializer(), null);
                var name = variable.getName().toString();
                if (flow.fromData(variable.getInitializer())) data.add(name);
                else if (voidForm != null) return false;
                locals.add(name);
            } else if (statement instanceof ExpressionStatementTree expression &&
                expression.getExpression() instanceof AssignmentTree assignment) {
                flow.scan(assignment, null);
                String field = flow.field(assignment.getVariable());
                if (voidForm != null && field == null) return false;
                if (field != null && flow.fromData(assignment.getExpression())) populated.add(field);
            } else if (voidForm != null) {
                if (!(statement instanceof ExpressionStatementTree expression) ||
                    !(expression.getExpression() instanceof MethodInvocationTree setter) ||
                    !(setter.getMethodSelect() instanceof MemberSelectTree member) ||
                    !(member.getExpression() instanceof IdentifierTree receiver) || !receiver.getName().contentEquals(form) ||
                    setter.getArguments().size() != 1) return false;
                var field = setterField(service.resolve(parameters.get(0).getType()), member.getIdentifier());
                if (field == null) return false;
                var value = setter.getArguments().get(0);
                flow.scan(value, null);
                if (flow.fromData(value)) populated.add(field);
                else populated.remove(field);
            } else if (statement instanceof IfTree branch) {
                ExpressionTree condition = branch.getCondition();
                while (condition instanceof ParenthesizedTree group) condition = group.getExpression();
                if (condition instanceof LiteralTree) return false;
                flow.scan(branch, null);
            } else if (statement instanceof ForLoopTree ||
                statement instanceof EnhancedForLoopTree || statement instanceof ExpressionStatementTree) {
                flow.scan(statement, null);
            } else return false;
            if (flow.innerReturn) return false;
        }
        return voidForm != null && !populated.isEmpty();
    }

}
