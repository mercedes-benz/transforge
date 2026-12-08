// Checks session handling for specialized source patterns.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import java.util.*;

class SpecializedSession {
    private static final String SESSION = "jakarta.servlet.http.HttpSession";
    static boolean session(Map<String, SpecializedWiring.Owner> owners, SpecializedWiring.Owner owner, MethodTree method, List<? extends StatementTree> rows) {
        var sessions = new HashSet<String>();
        method.getParameters().forEach(param -> {
            if (owner.resolve(param.getType()).equals(SESSION)) sessions.add(param.getName().toString());
        });
        if (rows.size() == 1 && rows.get(0) instanceof SynchronizedTree sync && sessions.contains(SpecializedWiring.id(SpecializedWiring.unwrap(sync.getExpression()))))
            rows = sync.getBlock().getStatements();
        if (rows.size() == 5 && rows.get(0) instanceof VariableTree state &&
                rows.get(1) instanceof VariableTree form &&
                SpecializedWiring.unwrap(form.getInitializer()) instanceof ConditionalExpressionTree fallback &&
                SpecializedWiring.unwrap(fallback.getCondition()) instanceof InstanceOfTree matches &&
                matches.getPattern() instanceof BindingPatternTree existing &&
                state.getName().contentEquals(SpecializedWiring.id(matches.getExpression())) &&
                existing.getVariable().getName().contentEquals(SpecializedWiring.id(fallback.getTrueExpression())) &&
                fallback.getFalseExpression() instanceof NewClassTree empty && empty.getArguments().isEmpty() &&
                owner.resolve(empty.getIdentifier()).equals(owner.resolve(existing.getVariable().getType())))
            return sessionRows(owners, owner, rows.subList(1, 5), form, owner.resolve(empty.getIdentifier()), SpecializedWiring.call(state.getInitializer()), sessions);
        if (rows.size() == 4 && rows.get(0) instanceof VariableTree form && SpecializedWiring.unwrap(form.getInitializer()) instanceof TypeCastTree cast)
            return sessionRows(owners, owner, rows, form, owner.resolve(cast.getType()), SpecializedWiring.call(cast.getExpression()), sessions);
        return false;
    }

    private static boolean sessionRows(Map<String, SpecializedWiring.Owner> owners, SpecializedWiring.Owner owner, List<? extends StatementTree> rows, VariableTree form, String formType,
            SpecializedWiring.Call get, Set<String> sessions) {
        if (!(rows.get(1) instanceof ExpressionStatementTree change) || !(rows.get(2) instanceof ExpressionStatementTree save) ||
                !(rows.get(3) instanceof ReturnTree result)) return false;
        var put = SpecializedWiring.call(save.getExpression());
        var mutation = SpecializedWiring.call(change.getExpression());
        var type = owners.get(formType);
        if (type == null || get == null || put == null || mutation == null || !get.name().equals("getAttribute") || get.args().size() != 1 ||
                !put.name().equals("setAttribute") || put.args().size() != 2 || !sessions.contains(SpecializedWiring.id(get.receiver())) ||
                !SpecializedWiring.id(get.receiver()).equals(SpecializedWiring.id(put.receiver())) || SpecializedWiring.literal(get.args().get(0)).isBlank() ||
                !SpecializedWiring.literal(get.args().get(0)).equals(SpecializedWiring.literal(put.args().get(0))) || !form.getName().contentEquals(SpecializedWiring.id(put.args().get(1))) ||
                !form.getName().contentEquals(SpecializedWiring.id(mutation.receiver())) || !returnsForm(owner, form, result.getExpression()) ||
                mutation.args().stream().anyMatch(arg -> !(arg instanceof LiteralTree))) return false;
        var methods = type.methods(mutation.name(), mutation.args().size());
        if (methods.size() != 1 || methods.get(0).getBody() == null) return false;
        var statements = methods.get(0).getBody().getStatements();
        var params = methods.get(0).getParameters();
        return !statements.isEmpty() && statements.stream().allMatch(row -> row instanceof ExpressionStatementTree expr &&
            expr.getExpression() instanceof AssignmentTree assignment && type.type().getMembers().stream()
                .anyMatch(member -> member instanceof VariableTree field &&
                    (assignment.getVariable().toString().equals("this." + field.getName()) ||
                     field.getName().contentEquals(SpecializedWiring.id(assignment.getVariable())) &&
                        params.stream().noneMatch(p -> p.getName().contentEquals(field.getName())))) &&
            (assignment.getExpression() instanceof LiteralTree || params.stream().anyMatch(p ->
                p.getName().contentEquals(SpecializedWiring.id(assignment.getExpression())))));
    }

    private static boolean returnsForm(SpecializedWiring.Owner owner, VariableTree form, ExpressionTree value) {
        if (form.getName().contentEquals(SpecializedWiring.id(value))) return true;
        if (!(value instanceof NewClassTree result) ||
                result.getArguments().stream().noneMatch(arg -> form.getName().contentEquals(SpecializedWiring.id(arg)))) return false;
        return owner.type().getMembers().stream().anyMatch(member -> member instanceof ClassTree record &&
            record.getKind() == Tree.Kind.RECORD && record.getSimpleName().contentEquals(result.getIdentifier().toString()) &&
            record.getMembers().stream().noneMatch(MethodTree.class::isInstance));
    }

}
