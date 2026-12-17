// Checks lock behavior for specialized source patterns.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import java.util.List;
import java.util.regex.Pattern;

class SpecializedLock {
    private static final String KEY = "(?:key|\"key\")";

    static boolean claim(SpecializedWiring.Owner owner, MethodTree method, String table) {
        return claim(owner, method, table, false);
    }

    static boolean claim(SpecializedWiring.Owner owner, MethodTree method, String table, boolean positional) {
        var rows = method.getBody().getStatements();
        if (rows.size() != 3 || !(rows.get(0) instanceof VariableTree owners) ||
                !(rows.get(1) instanceof IfTree absent) || absent.getElseStatement() != null ||
                !(rows.get(2) instanceof ReturnTree existing)) return false;
        var read = SpecializedWiring.call(owners.getInitializer());
        if (read == null || !read.name().equals("queryForList") || read.args().size() != 4 ||
                !owner.field(read.receiver()).equals(SpecializedWiring.JDBC) ||
                method.getParameters().stream().anyMatch(param -> param.getName().contentEquals(SpecializedWiring.id(read.receiver()))) ||
                !read.args().get(1).toString().equals("String.class")) return false;
        var mapped = Pattern.quote(table);
        if (!sql(owner, method, read, "select dealer_code from " + mapped + " where table_id = \\? and " + KEY + " = \\?")) return false;
        String tableId = SpecializedWiring.id(read.args().get(2)), key = SpecializedWiring.id(read.args().get(3));
        String list = owners.getName().toString();
        if (!parameter(method, tableId) || !parameter(method, key) || tableId.equals(key) ||
                !listCall(SpecializedWiring.call(absent.getCondition()), list, "isEmpty", 0)) return false;
        var compare = SpecializedWiring.call(existing.getExpression());
        if (compare == null || !compare.name().equals("equalsIgnoreCase") || compare.args().size() != 1) return false;
        String user = SpecializedWiring.id(compare.receiver());
        if (positional && !method.getParameters().stream().map(p -> p.getName().toString()).toList().equals(List.of(tableId, key, user)))
            return false;
        var priorOwner = SpecializedWiring.call(compare.args().get(0));
        if (!parameter(method, user) || user.equals(tableId) || user.equals(key) ||
                !(listCall(priorOwner, list, "getFirst", 0) || listCall(priorOwner, list, "get", 1) &&
                    integer(priorOwner.args().get(0), 0))) return false;
        var create = absent.getThenStatement() instanceof BlockTree block ? block.getStatements() : List.of(absent.getThenStatement());
        if (create.size() != 1 || !(create.get(0) instanceof ReturnTree result) ||
                !(SpecializedWiring.unwrap(result.getExpression()) instanceof BinaryTree count) ||
                count.getKind() != Tree.Kind.EQUAL_TO || !integer(count.getRightOperand(), 1)) return false;
        var insert = SpecializedWiring.call(count.getLeftOperand());
        return insert != null && insert.receiver().toString().equals(read.receiver().toString()) &&
            insert.name().equals("update") && insert.args().size() == 4 &&
            sql(owner, method, insert, "insert into " + mapped + " \\(table_id, " + KEY + ", dealer_code\\) values \\(\\?, \\?, \\?\\)" +
                "(?: on conflict \\(table_id, " + KEY + "\\) do nothing)?") &&
            List.of(tableId, key, user).equals(insert.args().subList(1, 4).stream().map(SpecializedWiring::id).toList());
    }

    private static boolean parameter(MethodTree method, String name) {
        return method.getParameters().stream().anyMatch(param -> param.getName().contentEquals(name) &&
            List.of("String", "java.lang.String").contains(param.getType().toString()));
    }

    private static boolean integer(ExpressionTree expression, int expected) {
        return SpecializedWiring.unwrap(expression) instanceof LiteralTree lit && Integer.valueOf(expected).equals(lit.getValue());
    }

    private static boolean listCall(SpecializedWiring.Call call, String receiver, String name, int arity) {
        return call != null && SpecializedWiring.id(call.receiver()).equals(receiver) && call.name().equals(name) && call.args().size() == arity;
    }

    private static boolean sql(SpecializedWiring.Owner owner, MethodTree method, SpecializedWiring.Call call, String pattern) {
        return Pattern.compile(pattern, Pattern.CASE_INSENSITIVE)
            .matcher(SpecializedWiring.string(owner, call.args().get(0), method.getParameters().stream()
                .map(p -> p.getName().toString()).collect(java.util.stream.Collectors.toSet())).trim().replaceAll("\\s+", " ")).matches();
    }
}
