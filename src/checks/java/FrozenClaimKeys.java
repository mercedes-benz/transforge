// Checks claim keys against frozen evidence.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import java.util.*;
import java.util.regex.Pattern;

class FrozenClaimKeys {
    private record Key(String category, String date, String form) {}
    private record Choice(String company, String getter, Key yes, Key no, long line) {}

    static String extract(FrozenObligations scanner, FrozenObligations.Target target,
            FrozenObligations.Target helper, List<MethodInvocationTree> claims) {
        if (claims.size() != 3 || claims.stream().anyMatch(call -> call.getArguments().size() != 3)) return "?";
        var owner = target.owner();
        var rows = target.method().getBody().getStatements();
        var variables = new HashMap<String, ExpressionTree>();
        var choices = new HashMap<String, Choice>();
        for (var row : rows) {
            if (row instanceof VariableTree local) variables.put(local.getName().toString(), local.getInitializer());
            if (!(row instanceof IfTree branch) || !(branch.getThenStatement() instanceof BlockTree yes) ||
                    !(branch.getElseStatement() instanceof BlockTree no)) continue;
            var a = assignment(yes);
            var b = assignment(no);
            if (a.isEmpty() || !a.equals(assignment(no))) continue;
            var first = key(scanner, owner, ((VariableTree) yes.getStatements().get(0)).getInitializer());
            var second = key(scanner, owner, ((VariableTree) no.getStatements().get(0)).getInitializer());
            if (first == null || second == null) continue;
            if (FrozenObligations.unwrap(branch.getCondition()) instanceof BinaryTree equal &&
                    equal.getKind() == Tree.Kind.EQUAL_TO && equal.getRightOperand() instanceof LiteralTree zero &&
                    Integer.valueOf(0).equals(zero.getValue()) && equal.getLeftOperand() instanceof MethodInvocationTree compare &&
                    compare.getMethodSelect() instanceof MemberSelectTree selector &&
                    FrozenObligations.name(selector).equals("compareToIgnoreCase") && compare.getArguments().size() == 1 &&
                    variables.get(FrozenObligations.name(selector.getExpression())) instanceof MethodInvocationTree getter &&
                    getter.getMethodSelect() instanceof MemberSelectTree receiver && getter.getArguments().isEmpty() &&
                    FrozenObligations.name(receiver.getExpression()).equals(first.form())) {
                var company = constant(scanner, owner, compare.getArguments().get(0));
                if (!company.isEmpty()) choices.put(b, new Choice(company, FrozenObligations.name(receiver), first, second, owner.line(branch)));
            }
        }
        var args = claims.get(0).getArguments();
        String table = table(scanner, owner, args.get(1));
        String form = FrozenObligations.name(args.get(0));
        if (table.isEmpty() || form.isEmpty() || claims.stream().anyMatch(call ->
                !table.equals(table(scanner, owner, call.getArguments().get(1))) ||
                !form.equals(FrozenObligations.name(call.getArguments().get(0))))) return "?";
        var first = key(scanner, owner, variables.get(FrozenObligations.name(args.get(2))));
        var second = key(scanner, owner, variables.get(FrozenObligations.name(claims.get(1).getArguments().get(2))));
        var choice = choices.get(FrozenObligations.name(claims.get(2).getArguments().get(2)));
        if (first == null || second == null || choice == null ||
                List.of(first, second, choice.yes(), choice.no()).stream().anyMatch(k -> !form.equals(k.form()) || !first.date().equals(k.date())))
            return "?";
        var pattern = Pattern.compile("\\b(\\w+) = \\1 \\+ " +
            Pattern.quote(helper.method().getParameters().get(2).getName().toString()) +
            "\\[\\w+\\] \\+ \"([~|:_-])\";");
        var match = pattern.matcher(helper.method().getBody().toString());
        if (!match.find()) return "?";
        return String.join(",", table, first.date(), choice.getter(), choice.company(), first.category(), second.category(),
            choice.yes().category(), choice.no().category(), match.group(2), Long.toString(choice.line()),
            Long.toString(owner.line(claims.get(2))));
    }

    private static String assignment(BlockTree block) {
        var rows = block.getStatements();
        if (rows.size() == 2 && rows.get(0) instanceof VariableTree local &&
                rows.get(1) instanceof ExpressionStatementTree statement && statement.getExpression() instanceof AssignmentTree assign &&
                assign.getExpression() instanceof IdentifierTree rhs && rhs.getName().equals(local.getName()) &&
                assign.getVariable() instanceof IdentifierTree lhs) return lhs.getName().toString();
        return "";
    }

    private static Key key(FrozenObligations scanner, FrozenObligations.Owner owner, ExpressionTree expression) {
        if (!(expression instanceof NewArrayTree array) || array.getInitializers() == null || array.getInitializers().size() != 2 ||
                !(array.getInitializers().get(1) instanceof MethodInvocationTree getter) || !getter.getArguments().isEmpty() ||
                !(getter.getMethodSelect() instanceof MemberSelectTree member) ||
                !(member.getExpression() instanceof IdentifierTree form)) return null;
        var category = constant(scanner, owner, array.getInitializers().get(0));
        return category.isEmpty() ? null : new Key(category, FrozenObligations.name(member), form.getName().toString());
    }

    private static String constant(FrozenObligations scanner, FrozenObligations.Owner owner, ExpressionTree expression) {
        if (expression instanceof MemberSelectTree member) {
            var declared = scanner.owner(owner.resolve(member.getExpression()));
            if (declared == null) return "";
            expression = declared.tree().getMembers().stream().filter(VariableTree.class::isInstance).map(VariableTree.class::cast)
                .filter(field -> field.getName().equals(member.getIdentifier()) &&
                    field.getModifiers().getFlags().containsAll(Set.of(javax.lang.model.element.Modifier.STATIC, javax.lang.model.element.Modifier.FINAL)))
                .map(VariableTree::getInitializer).findFirst().orElse(null);
        }
        return expression instanceof LiteralTree literal && literal.getValue() instanceof String text &&
            text.matches("[A-Za-z0-9_-]{1,64}") ? text : "";
    }

    private static String table(FrozenObligations scanner, FrozenObligations.Owner owner, ExpressionTree expression) {
        if (expression instanceof MemberSelectTree member && member.getIdentifier().contentEquals("TABLE_NAME"))
            return scanner.table(scanner.owner(owner.resolve(member.getExpression())));
        return constant(scanner, owner, expression);
    }
}
