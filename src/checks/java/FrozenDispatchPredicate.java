// Checks dispatch predicates against frozen evidence.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import com.sun.source.util.TreeScanner;
import java.util.*;

final class FrozenDispatchPredicate {
    private final FrozenObligations frozen;

    FrozenDispatchPredicate(FrozenObligations frozen) { this.frozen = frozen; }

    private static <T extends Tree> List<T> nodes(Tree root, Class<T> type) {
        var result = new ArrayList<T>();
        new TreeScanner<Void, Void>() {
            @Override public Void scan(Tree node, Void unused) {
                if (type.isInstance(node)) result.add(type.cast(node));
                return super.scan(node, unused);
            }
            @Override public Void visitLambdaExpression(LambdaExpressionTree ignored, Void unused) { return null; }
            @Override public Void visitClass(ClassTree ignored, Void unused) { return null; }
        }.scan(root, null);
        return result;
    }

    private static boolean args(MethodInvocationTree call, int count) { return call.getArguments().size() == count; }

    private static String constant(ExpressionTree expression) {
        return expression instanceof LiteralTree literal && literal.getValue() instanceof String value &&
            value.matches("[A-Za-z0-9_-]{1,64}") ? value : "";
    }

    String predicate(FrozenObligations.Target target, String table) {
        var body = target.method().getBody();
        String key = null, accepted = null, cache = null;
        for (var row : nodes(body, ReturnTree.class)) {
            if (row.getExpression() instanceof LiteralTree literal && Boolean.FALSE.equals(literal.getValue())) continue;
            if (!(row.getExpression() instanceof MethodInvocationTree equals) || !args(equals, 1) ||
                !(equals.getMethodSelect() instanceof MemberSelectTree compare) || !FrozenObligations.name(compare).equals("equals") ||
                !(equals.getArguments().get(0) instanceof IdentifierTree local)) return null;
            var value = constant(compare.getExpression());
            if (value.isEmpty() || accepted != null && !accepted.equals(value)) return null;
            accepted = value;
            var declarations = nodes(body, VariableTree.class).stream().filter(var -> var.getName().contentEquals(local.getName())).toList();
            if (declarations.isEmpty() || nodes(body, AssignmentTree.class).stream().anyMatch(set -> FrozenObligations.name(set.getVariable()).equals(FrozenObligations.name(local))))
                return null;
            for (var declaration : declarations) {
                if (!(declaration.getInitializer() instanceof MethodInvocationTree get) || !args(get, 1) ||
                    !(get.getMethodSelect() instanceof MemberSelectTree selected) || !FrozenObligations.name(selected).equals("get") ||
                    !(selected.getExpression() instanceof IdentifierTree receiver)) return null;
                var lookup = constant(get.getArguments().get(0));
                if (lookup.isEmpty() || key != null && !key.equals(lookup) || cache != null && !cache.equals(FrozenObligations.name(receiver))) return null;
                key = lookup;
                cache = FrozenObligations.name(receiver);
            }
        }
        if (cache == null || key == null || accepted == null) return null;
        var cacheName = cache;
        var cacheFields = target.owner().tree().getMembers().stream().filter(VariableTree.class::isInstance).map(VariableTree.class::cast)
            .filter(field -> field.getName().contentEquals(cacheName)).toList();
        if (cacheFields.size() != 1 || !cacheFields.get(0).getModifiers().getFlags().containsAll(Set.of(
            javax.lang.model.element.Modifier.PRIVATE, javax.lang.model.element.Modifier.FINAL)) ||
            !emptyMap(cacheFields.get(0).getInitializer())) return null;
        for (var member : target.owner().tree().getMembers())
            if (member != target.method() && nodes(member, IdentifierTree.class).stream().anyMatch(id -> id.getName().contentEquals(cacheName)))
                return null;
        var uses = FrozenObligations.calls(body).stream().filter(call -> call.getMethodSelect() instanceof MemberSelectTree selected &&
            selected.getExpression().toString().equals(cacheName)).toList();
        var refresh = uses.stream().filter(call -> FrozenObligations.name(call.getMethodSelect()).equals("putAll")).toList();
        if (refresh.size() != 1 || !args(refresh.get(0), 1) || uses.stream().anyMatch(call ->
            !Set.of("get", "isEmpty", "clear", "putAll").contains(FrozenObligations.name(call.getMethodSelect())))) return null;
        var value = refresh.get(0).getArguments().get(0);
        if (!(value instanceof IdentifierTree local)) return null;
        var bindings = nodes(body, AssignmentTree.class).stream().filter(set -> set.getVariable().toString().equals(FrozenObligations.name(local))).toList();
        var initial = nodes(body, VariableTree.class).stream().filter(var -> var.getName().contentEquals(FrozenObligations.name(local))).toList();
        if (bindings.size() != 1 || initial.size() != 1 || !(initial.get(0).getInitializer() instanceof LiteralTree empty) ||
            empty.getValue() != null || !(bindings.get(0).getExpression() instanceof MethodInvocationTree load) ||
            !(load.getMethodSelect() instanceof IdentifierTree helper) || !args(load, 0)) return null;
        var loader = frozen.method(target.owner(), FrozenObligations.name(helper), 0);
        var columns = loader == null ? null : cacheColumns(loader, table);
        return columns == null ? null : String.join(",", columns.get(0), key, columns.get(1), accepted);
    }

    private List<String> cacheColumns(FrozenObligations.Target loader, String table) {
        var body = loader.method().getBody();
        var rows = nodes(body, VariableTree.class).stream().filter(var -> var.getInitializer() instanceof MethodInvocationTree call &&
            call.getMethodSelect() instanceof MemberSelectTree member && FrozenObligations.name(member).equals(frozen.read)).toList();
        if (rows.size() != 1) return null;
        var row = rows.get(0);
        var query = (MethodInvocationTree) row.getInitializer();
        var receiver = (MemberSelectTree) query.getMethodSelect();
        var peer = frozen.owner(loader.owner().resolve(receiver.getExpression()));
        if (!frozen.table(peer).equals(table) || query.getArguments().isEmpty() || !(query.getArguments().get(0) instanceof IdentifierTree criteria)) return null;
        if (!forwardsCriteria(peer, query.getArguments().size())) return null;
        var definitions = nodes(body, VariableTree.class).stream().filter(var -> var.getName().contentEquals(FrozenObligations.name(criteria))).toList();
        if (definitions.size() != 1 || !(definitions.get(0).getInitializer() instanceof NewClassTree created) ||
            !FrozenObligations.name(created.getIdentifier()).equals("Criteria") || !created.getArguments().isEmpty() ||
            nodes(body, IdentifierTree.class).stream().filter(id -> FrozenObligations.name(id).equals(FrozenObligations.name(criteria))).count() != 1) return null;
        var loops = nodes(body, EnhancedForLoopTree.class).stream().filter(loop -> loop.getExpression().toString().equals(row.getName().toString())).toList();
        if (loops.size() != 1) return null;
        var loop = loops.get(0);
        var puts = FrozenObligations.calls(loop.getStatement()).stream().filter(call -> FrozenObligations.name(call.getMethodSelect()).equals("put")).toList();
        if (puts.size() != 1 || !args(puts.get(0), 2) || !(puts.get(0).getMethodSelect() instanceof MemberSelectTree put) ||
            !(put.getExpression() instanceof IdentifierTree destination)) return null;
        var data = nodes(body, VariableTree.class).stream().filter(var -> var.getName().contentEquals(FrozenObligations.name(destination))).toList();
        if (data.size() != 1 || !emptyMap(data.get(0).getInitializer()) ||
            FrozenObligations.calls(body).stream().filter(call -> call.getMethodSelect() instanceof MemberSelectTree use &&
                use.getExpression().toString().equals(FrozenObligations.name(destination))).anyMatch(call ->
                    call != puts.get(0) && !Set.of("isEmpty", "size").contains(FrozenObligations.name(call.getMethodSelect()))) ||
            nodes(body, ReturnTree.class).stream().anyMatch(ret -> !ret.getExpression().toString().equals(FrozenObligations.name(destination)) &&
                !(ret.getExpression() instanceof LiteralTree literal && literal.getValue() == null))) return null;
        if (nodes(body, ReturnTree.class).stream().noneMatch(ret -> ret.getExpression().toString().equals(FrozenObligations.name(destination)))) return null;
        var result = new ArrayList<String>();
        for (var arg : puts.get(0).getArguments()) {
            if (!(arg instanceof MethodInvocationTree getter) || !args(getter, 0) ||
                !(getter.getMethodSelect() instanceof MemberSelectTree select) ||
                !select.getExpression().toString().equals(loop.getVariable().getName().toString()) || !FrozenObligations.name(select).matches("get[A-Z][A-Za-z0-9]*"))
                return null;
            var model = frozen.owner(loader.owner().resolve(loop.getVariable().getType()));
            var getterName = FrozenObligations.name(select);
            var setter = "set" + getterName.substring(3);
            if (!attribute(model, getterName, setter)) return null;
            var column = peerColumn(peer, setter, table);
            if (column == null) return null;
            result.add(column);
        }
        return result;
    }

    private boolean forwardsCriteria(FrozenObligations.Owner peer, int arity) {
        var select = frozen.method(peer, frozen.read, arity);
        if (select == null || select.method().getBody().getStatements().size() != 1 ||
            !(select.method().getBody().getStatements().get(0) instanceof ReturnTree returned) ||
            !(returned.getExpression() instanceof MethodInvocationTree populate) || !args(populate, 1) ||
            !(populate.getMethodSelect() instanceof IdentifierTree conversion) || !conversion.getName().contentEquals("populateObjects") ||
            !(populate.getArguments().get(0) instanceof MethodInvocationTree village) ||
            !(village.getMethodSelect() instanceof IdentifierTree read) || !read.getName().contentEquals("doSelectVillageRecords") ||
            !args(village, arity) || !village.getArguments().get(0).toString().equals(select.method().getParameters().get(0).getName().toString()))
            return false;
        var delegate = frozen.method(select.owner(), read.getName().toString(), arity);
        if (delegate == null) return false;
        var method = delegate.method();
        var criteria = method.getParameters().get(0).getName().toString();
        if (arity == 1 && method.getBody().getStatements().size() == 1 &&
            method.getBody().getStatements().get(0) instanceof ReturnTree forwarding &&
            forwarding.getExpression() instanceof MethodInvocationTree next && args(next, 2) &&
            FrozenObligations.name(next.getMethodSelect()).equals(read.getName().toString()) &&
            next.getArguments().get(0).toString().equals(criteria) && next.getArguments().get(1).toString().equals("(Connection)null")) {
            delegate = frozen.method(delegate.owner(), read.getName().toString(), 2);
            if (delegate == null) return false;
            method = delegate.method();
            criteria = method.getParameters().get(0).getName().toString();
        }
        var argument = criteria;
        var returns = nodes(method.getBody(), ReturnTree.class);
        if (returns.isEmpty() || returns.stream().anyMatch(ret -> !(ret.getExpression() instanceof MethodInvocationTree query) ||
            !query.getMethodSelect().toString().equals("BasePeer.doSelect") || query.getArguments().isEmpty() ||
            !query.getArguments().get(0).toString().equals(argument))) return false;
        var permitted = Set.of("BasePeer.doSelect", "addSelectColumns", argument + ".getSelectColumns", argument + ".setDbName",
            argument + ".getDbName", "Torque.getDefaultDB", argument + ".getSelectColumns().size");
        return FrozenObligations.calls(method.getBody()).stream().allMatch(call -> permitted.contains(call.getMethodSelect().toString())) &&
            nodes(method.getBody(), AssignmentTree.class).stream().noneMatch(set -> set.getVariable().toString().equals(argument));
    }

    private static boolean emptyMap(ExpressionTree initializer) {
        return initializer instanceof NewClassTree fresh && fresh.getArguments().isEmpty() && fresh.getClassBody() == null &&
            Set.of("HashMap<>", "ConcurrentHashMap<>", "LinkedHashMap<>").contains(fresh.getIdentifier().toString());
    }

    private boolean attribute(FrozenObligations.Owner model, String getter, String setter) {
        var get = frozen.method(model, getter, 0);
        var set = frozen.method(model, setter, 1);
        if (get == null || set == null || !get.owner().equals(set.owner())) return false;
        var statements = get.method().getBody().getStatements();
        if (statements.size() != 1 || !(statements.get(0) instanceof ReturnTree returned) ||
            !(returned.getExpression() instanceof IdentifierTree field)) return false;
        var parameter = set.method().getParameters().get(0).getName();
        var assignments = nodes(set.method().getBody(), AssignmentTree.class);
        return assignments.size() == 1 && assignments.get(0).getVariable().toString().equals("this." + field.getName()) &&
            assignments.get(0).getExpression().toString().equals(parameter.toString()) &&
            get.owner().tree().getMembers().stream().anyMatch(member ->
                member instanceof VariableTree declared && declared.getName().contentEquals(field.getName()));
    }

    private String peerColumn(FrozenObligations.Owner peer, String setter, String table) {
        var columns = frozen.method(peer, "addSelectColumns", 1);
        var population = frozen.method(peer, "populateObject", 3);
        if (columns == null || population == null || !columns.owner().equals(population.owner())) return null;
        var sets = FrozenObligations.calls(population.method().getBody()).stream().filter(call -> FrozenObligations.name(call.getMethodSelect()).equals(setter) &&
            call.getMethodSelect() instanceof MemberSelectTree member &&
            member.getExpression().toString().equals(population.method().getParameters().get(2).getName().toString())).toList();
        if (sets.size() != 1 || !args(sets.get(0), 1) ||
            !(sets.get(0).getArguments().get(0) instanceof MethodInvocationTree convert) ||
            !(convert.getMethodSelect() instanceof MemberSelectTree conversion) || !FrozenObligations.name(conversion).equals("asString") ||
            !(conversion.getExpression() instanceof MethodInvocationTree get) || !args(get, 1) ||
            !(get.getMethodSelect() instanceof MemberSelectTree read) || !FrozenObligations.name(read).equals("getValue") ||
            !read.getExpression().toString().equals(population.method().getParameters().get(0).getName().toString()) ||
            !(get.getArguments().get(0) instanceof BinaryTree index) || index.getKind() != Tree.Kind.PLUS ||
            !index.getLeftOperand().toString().equals(population.method().getParameters().get(1).getName().toString()) ||
            !(index.getRightOperand() instanceof LiteralTree offset) || !(offset.getValue() instanceof Integer position)) return null;
        var fields = columns.method().getBody().getStatements();
        if (position < 0 || position >= fields.size() || !(fields.get(position) instanceof ExpressionStatementTree row) ||
            !(row.getExpression() instanceof MethodInvocationTree add) || !args(add, 1) ||
            !(add.getMethodSelect() instanceof MemberSelectTree select) || !FrozenObligations.name(select).equals("addSelectColumn") ||
            !select.getExpression().toString().equals(columns.method().getParameters().get(0).getName().toString()) ||
            !(add.getArguments().get(0) instanceof IdentifierTree field)) return null;
        var owner = columns.owner();
        var constants = new ArrayList<String>();
        for (var entry : owner.tree().getMembers()) {
            if (entry instanceof VariableTree declared && declared.getName().contentEquals(field.getName()) &&
                declared.getInitializer() instanceof LiteralTree literal && literal.getValue() instanceof String value) constants.add(value);
            if (entry instanceof BlockTree block && block.isStatic())
                for (var assign : nodes(block, AssignmentTree.class))
                    if (assign.getVariable().toString().equals(FrozenObligations.name(field)) && assign.getExpression() instanceof LiteralTree literal &&
                        literal.getValue() instanceof String value) constants.add(value);
        }
        if (constants.size() != 1 || !constants.get(0).startsWith(table + ".")) return null;
        var column = constants.get(0).substring(table.length() + 1);
        return column.matches("[A-Za-z_][A-Za-z_0-9]{0,62}") ? column : null;
    }
}
