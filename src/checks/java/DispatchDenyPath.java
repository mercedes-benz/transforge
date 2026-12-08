// Checks denial paths in request dispatch.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import java.util.*;

final class DispatchDenyPath {
    static final String UNPARAMETERIZED = "unparameterized-query";
    private static final String JDBC = "org.springframework.jdbc.core.JdbcTemplate";
    private static final String IDENTIFIER = "[A-Za-z_][A-Za-z_0-9]*";
    private static final String QUERY = "SELECT (" + IDENTIFIER + ") *= *\\? FROM (" + IDENTIFIER + ") WHERE (" + IDENTIFIER + ") *= *\\?";
    private static final java.util.regex.Pattern SELECT = java.util.regex.Pattern.compile("(?i)^" + QUERY + "$");
    private static final java.util.regex.Pattern DEFAULT_DENY = java.util.regex.Pattern.compile(
        "(?i)^SELECT COALESCE\\(\\(" + QUERY + "\\), *FALSE\\)$");
    private final Map<String, Wiring.Definition> definitions;

    DispatchDenyPath(Map<String, Wiring.Definition> definitions) { this.definitions = definitions; }

    static ExpressionTree substitute(ExpressionTree expression, Map<String, ExpressionTree> locals) {
        expression = unwrap(expression);
        for (int i = 0; i < locals.size() && expression instanceof IdentifierTree id && locals.containsKey(id.getName().toString()); i++)
            expression = unwrap(locals.get(id.getName().toString()));
        return expression;
    }

    private static ExpressionTree unwrap(ExpressionTree expression) {
        while (expression instanceof ParenthesizedTree paren) expression = paren.getExpression();
        return expression;
    }

    static MethodTree method(Wiring.Definition owner, String name, int size) {
        var methods = owner.methods().stream().filter(row -> row.getName().contentEquals(name) &&
            row.getParameters().size() == size && row.getBody() != null).toList();
        return methods.size() == 1 ? methods.get(0) : null;
    }

    static String field(ExpressionTree expression) {
        if (expression instanceof IdentifierTree id) return id.getName().toString();
        return expression instanceof MemberSelectTree member && member.getExpression().toString().equals("this") ?
            member.getIdentifier().toString() : null;
    }

    Wiring.Definition injected(Wiring.Definition owner, ExpressionTree expression) {
        var field = field(expression);
        var type = definitions.get(owner.typeOf(expression));
        if (field == null || type == null || type.tree().getKind() != Tree.Kind.CLASS ||
            type.tree().getModifiers().getFlags().contains(javax.lang.model.element.Modifier.ABSTRACT) ||
            definitions.values().stream().anyMatch(candidate -> candidate.resolve(candidate.tree().getExtendsClause()).equals(type.name())) ||
            !constructorInjection(owner, field, type.name())) return null;
        return type;
    }

    String predicate(DispatchWiring.Target target, Set<MethodTree> visited, List<Integer> files) {
        if (visited.size() >= 32 || !visited.add(target.method())) return null;
        files.add(target.owner().file());
        var statements = target.method().getBody().getStatements();
        var locals = new HashMap<String, ExpressionTree>();
        int index = 0;
        for (; index < statements.size() && statements.get(index) instanceof VariableTree local; index++) {
            if (local.getInitializer() == null || locals.putIfAbsent(local.getName().toString(), local.getInitializer()) != null) return null;
        }
        if (!(statements.size() > index && statements.get(statements.size() - 1) instanceof ReturnTree last)) return null;
        var value = last.getExpression();
        if (statements.size() == index + 2 && statements.get(index) instanceof IfTree branch && branch.getElseStatement() == null &&
            literal(value, true) && unwrap(branch.getCondition()) instanceof UnaryTree negation &&
            negation.getKind() == Tree.Kind.LOGICAL_COMPLEMENT && denies(target, branch.getThenStatement())) value = negation.getExpression();
        else if (statements.size() != index + 1) return null;
        if (!(substitute(value, locals) instanceof MethodInvocationTree call)) return null;
        var select = call.getMethodSelect();
        var owner = target.owner();
        if (select instanceof MemberSelectTree equals && equals.getIdentifier().contentEquals("equals") &&
            equals.getExpression() instanceof MemberSelectTree flag && flag.getIdentifier().contentEquals("TRUE") &&
            javaBoolean(owner, flag.getExpression()) && call.getArguments().size() == 1 &&
            substitute(call.getArguments().get(0), locals) instanceof MethodInvocationTree query)
            return sql(target, query, locals);
        if (!call.getArguments().isEmpty()) return null;
        Wiring.Definition delegate = owner;
        String method;
        if (select instanceof IdentifierTree id && !target.anonymous()) method = id.getName().toString();
        else if (select instanceof MemberSelectTree member) {
            method = member.getIdentifier().toString();
            var receiver = member.getExpression();
            if (!receiver.toString().equals("this") || target.anonymous()) {
                if (shadowed(target, receiver, locals) || target.anonymous() && receiver instanceof MemberSelectTree) return null;
                delegate = injected(owner, receiver);
            }
        } else return null;
        if (delegate == null || delegate.tree().getExtendsClause() != null) return null;
        var body = method(delegate, method, 0);
        if (body == null || !Set.of("boolean", "Boolean", "java.lang.Boolean").contains(body.getReturnType().toString())) return null;
        return predicate(new DispatchWiring.Target(delegate, body, false), visited, files);
    }

    private static boolean literal(ExpressionTree tree, Object value) {
        return unwrap(tree) instanceof LiteralTree literal && value.equals(literal.getValue());
    }

    private static boolean denies(DispatchWiring.Target target, StatementTree body) {
        List<? extends StatementTree> rows = body instanceof BlockTree block ? block.getStatements() : List.of(body);
        if (rows.isEmpty() || !(rows.get(rows.size() - 1) instanceof ReturnTree last) || !literal(last.getExpression(), false)) return false;
        if (rows.size() == 1) return true;
        return rows.size() == 2 && target.method().getName().contentEquals("preHandle") &&
            rows.get(0) instanceof ExpressionStatementTree effect && effect.getExpression() instanceof MethodInvocationTree call &&
            call.getMethodSelect() instanceof MemberSelectTree select && select.getIdentifier().contentEquals("setStatus") &&
            select.getExpression().toString().equals(target.method().getParameters().get(1).getName().toString());
    }

    private static boolean shadowed(DispatchWiring.Target target, ExpressionTree expression, Map<String, ExpressionTree> locals) {
        return expression instanceof IdentifierTree id && (locals.containsKey(id.getName().toString()) ||
            target.method().getParameters().stream().anyMatch(param -> param.getName().contentEquals(id.getName())));
    }

    private String sql(DispatchWiring.Target target, MethodInvocationTree query, Map<String, ExpressionTree> locals) {
        var owner = target.owner();
        if (!(query.getMethodSelect() instanceof MemberSelectTree select) || !select.getIdentifier().contentEquals("queryForObject") ||
            shadowed(target, select.getExpression(), locals) || !owner.typeOf(select.getExpression()).equals(JDBC) ||
            definitions.containsKey(JDBC) || query.getArguments().size() < 2 ||
            !(substitute(query.getArguments().get(0), locals) instanceof LiteralTree sql) || !(sql.getValue() instanceof String text) ||
            !(query.getArguments().get(1) instanceof MemberSelectTree resultType) || !resultType.getIdentifier().contentEquals("class") ||
            !javaBoolean(owner, resultType.getExpression())) return null;
        var field = field(select.getExpression());
        if (field == null || target.anonymous() && select.getExpression() instanceof MemberSelectTree ||
            !constructorInjection(owner, field, JDBC)) return null;
        if (query.getArguments().size() == 2) return UNPARAMETERIZED;
        if (query.getArguments().size() != 4 ||
            !(substitute(query.getArguments().get(2), locals) instanceof LiteralTree value) || !(value.getValue() instanceof String expected) ||
            !(substitute(query.getArguments().get(3), locals) instanceof LiteralTree key) || !(key.getValue() instanceof String keyValue) ||
            !expected.matches("[A-Za-z0-9_-]{1,64}") || !keyValue.matches("[A-Za-z0-9_-]{1,64}"))
            return null;
        var normalized = text.strip().replaceAll("\\s+", " ");
        var match = SELECT.matcher(normalized);
        if (!match.matches()) match = DEFAULT_DENY.matcher(normalized);
        return match.matches() ? String.join(",", match.group(2).toLowerCase(Locale.ROOT), match.group(3).toLowerCase(Locale.ROOT),
            keyValue, match.group(1).toLowerCase(Locale.ROOT), expected) : null;
    }

    static boolean constructorInjection(Wiring.Definition owner, String field, String type) {
        var constructors = owner.methods().stream().filter(method -> method.getReturnType() == null).toList();
        if (constructors.size() != 1) return false;
        var constructor = constructors.get(0);
        var arguments = constructor.getParameters();
        var statements = constructor.getBody() == null ? List.<StatementTree>of() : constructor.getBody().getStatements();
        return statements.size() == arguments.size() && statements.stream().allMatch(row ->
            row instanceof ExpressionStatementTree statement && statement.getExpression() instanceof AssignmentTree set &&
            set.getVariable().toString().startsWith("this.") && set.getExpression() instanceof IdentifierTree) &&
            statements.stream().anyMatch(row -> row instanceof ExpressionStatementTree statement &&
                statement.getExpression() instanceof AssignmentTree set && set.getVariable().toString().equals("this." + field) &&
                arguments.stream().anyMatch(arg -> arg.getModifiers().getAnnotations().isEmpty() &&
                    owner.resolve(arg.getType()).equals(type) && arg.getName().contentEquals(set.getExpression().toString())));
    }

    private boolean javaBoolean(Wiring.Definition owner, ExpressionTree expression) {
        var type = owner.resolve(expression);
        return type.equals("java.lang.Boolean") || type.equals(owner.ownerPackage() + ".Boolean") &&
            !definitions.containsKey(type);
    }
}
