// Checks claim keys for specialized source patterns.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import java.util.*;
import javax.lang.model.element.Modifier;

class SpecializedClaimKeys {
    static final int TEXT = 8, DATE = 9, SALES = 10, KEY = 11, DATE_PREFIX = 12, CATEGORY_PREFIX = 13;

    record Contract(String table, String tableId, String date, String companyGetter, String company,
                    String first, String second, String sales, String other, String separator) {
        static Contract parse(String detail) {
            var fields = detail.split(",", -1);
            return fields.length == 10 ? new Contract(fields[0], fields[1], fields[2], fields[3], fields[4],
                fields[5], fields[6], fields[7], fields[8], fields[9]) : null;
        }
    }

    static SpecializedWiring.Value symbolic(Map<String, SpecializedWiring.Owner> owners, SpecializedWiring.Owner owner,
            MethodTree method, ExpressionTree tree,
            Map<String, SpecializedWiring.Value> values, Set<String> bindings, Contract contract, int depth) {
        if (depth > 12) return null;
        tree = SpecializedWiring.unwrap(tree);
        var alias = values.get(SpecializedWiring.id(tree));
        if (alias != null) return alias;
        var text = SpecializedWiring.string(owner, tree, bindings);
        if (!text.isEmpty()) return token(TEXT, text);
        if (getter(owners, owner, method, tree, contract.date()) instanceof String form) return token(DATE, form);
        if (tree instanceof ConditionalExpressionTree choice &&
                SpecializedWiring.string(owner, choice.getTrueExpression(), bindings).equals(contract.sales()) &&
                SpecializedWiring.string(owner, choice.getFalseExpression(), bindings).equals(contract.other())) {
            var compare = SpecializedWiring.call(choice.getCondition());
            if (compare != null && compare.name().equals("equalsIgnoreCase") && compare.args().size() == 1 &&
                    SpecializedWiring.string(owner, compare.receiver(), bindings).equals(contract.company()) &&
                    getter(owners, owner, method, compare.args().get(0), contract.companyGetter()) instanceof String companyForm)
                return token(SALES, companyForm);
        }
        if (!(tree instanceof BinaryTree plus) || plus.getKind() != Tree.Kind.PLUS) return null;
        var left = symbolic(owners, owner, method, plus.getLeftOperand(), values, bindings, contract, depth + 1);
        var right = symbolic(owners, owner, method, plus.getRightOperand(), values, bindings, contract, depth + 1);
        if (left == null || right == null) return null;
        if (right.kind() == TEXT && right.token().equals(contract.separator())) {
            if (left.kind() == TEXT && Set.of(contract.first(), contract.second()).contains(left.token()))
                return token(CATEGORY_PREFIX, left.token() + ":");
            if (left.kind() == SALES) return token(CATEGORY_PREFIX, "*:" + left.token());
            if (left.kind() == DATE_PREFIX) return token(KEY, left.token());
        }
        if (left.kind() == CATEGORY_PREFIX && right.kind() == DATE) {
            var split = left.token().split(":", -1);
            if (split[1].isEmpty() || split[1].equals(right.token())) return token(DATE_PREFIX, split[0] + ":" + right.token());
        }
        if (left.kind() == TEXT && right.kind() == DATE) {
            for (var category : List.of(contract.first(), contract.second()))
                if (left.token().equals(category + contract.separator()))
                    return token(DATE_PREFIX, category + ":" + right.token());
        }
        return null;
    }

    private static Object getter(Map<String, SpecializedWiring.Owner> owners, SpecializedWiring.Owner owner,
            MethodTree method, ExpressionTree tree, String name) {
        var call = SpecializedWiring.call(tree);
        if (call == null || !call.args().isEmpty() || !(call.name().equals(name) ||
                name.startsWith("get") && name.length() > 3 &&
                call.name().equals("get" + Character.toUpperCase(name.charAt(3)) + name.substring(4)))) return null;
        var receiver = SpecializedWiring.id(call.receiver());
        var param = method.getParameters().stream().filter(p -> p.getName().contentEquals(receiver)).findFirst().orElse(null);
        var type = param == null ? null : owners.get(owner.resolve(param.getType()));
        if (type == null) return null;
        var getters = type.methods(call.name(), 0);
        if (getters.size() != 1 || getters.get(0).getBody() == null ||
                !getters.get(0).getReturnType().toString().matches("(?:java\\.lang\\.)?String")) return null;
        var body = getters.get(0).getBody().getStatements();
        if (body.size() != 1 || !(body.get(0) instanceof ReturnTree result)) return null;
        var field = SpecializedWiring.unwrap(result.getExpression());
        String variable = field instanceof MemberSelectTree member && SpecializedWiring.id(member.getExpression()).equals("this") ?
            member.getIdentifier().toString() : SpecializedWiring.id(field);
        return type.type().getMembers().stream().filter(VariableTree.class::isInstance).map(VariableTree.class::cast)
            .anyMatch(member -> member.getName().contentEquals(variable) &&
                !member.getModifiers().getFlags().contains(Modifier.STATIC) &&
                !(member.getModifiers().getFlags().contains(Modifier.FINAL) && member.getInitializer() instanceof LiteralTree)) ? receiver : null;
    }

    static SpecializedWiring.Value claim(Contract contract, MethodTree method, Map<String, SpecializedWiring.Value> values) {
        var params = method.getParameters();
        if (params.size() != 3) return null;
        var table = values.get(params.get(0).getName().toString());
        var key = values.get(params.get(1).getName().toString());
        if (table == null || table.kind() != TEXT || !table.token().equals(contract.tableId()) || key == null || key.kind() != KEY)
            return null;
        var piece = key.token().split(":", 2);
        return new SpecializedWiring.Value(SpecializedWiring.LOCK, Map.of(piece[0], token(DATE, piece[1])));
    }

    static SpecializedWiring.Value merge(SpecializedWiring.Value first, SpecializedWiring.Value second) {
        if (first == null) return second;
        if (second == null) return first;
        var merged = new HashMap<>(first.components());
        for (var entry : second.components().entrySet()) {
            var prior = merged.putIfAbsent(entry.getKey(), entry.getValue());
            if (prior != null && !prior.equals(entry.getValue())) return null;
        }
        return new SpecializedWiring.Value(SpecializedWiring.LOCK, merged);
    }

    static boolean complete(Contract contract, SpecializedWiring.Value value) {
        return value != null && value.kind() == SpecializedWiring.LOCK && (contract == null ||
            value.components().keySet().equals(Set.of(contract.first(), contract.second(), "*")) &&
            new HashSet<>(value.components().values()).size() == 1);
    }

    private static SpecializedWiring.Value token(int kind, String text) {
        return new SpecializedWiring.Value(kind, Map.of(), text);
    }
}
