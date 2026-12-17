// Checks control flow for specialized source patterns.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import com.sun.source.util.TreeScanner;
import java.util.*;
import java.util.function.Function;

class SpecializedFlow {
    record State(Map<String, SpecializedWiring.Value> values, Set<String> bindings,
                 SpecializedWiring.Value allowed, boolean caught) {
        State copy(SpecializedWiring.Value decision, boolean error) {
            return new State(new HashMap<>(values), new HashSet<>(bindings), decision, error);
        }
    }
    record Eval(java.util.function.BiFunction<ExpressionTree, State, SpecializedWiring.Value> expression,
                java.util.function.BiFunction<ExpressionTree, State, SpecializedWiring.Value> result) {}

    static SpecializedWiring.Value run(List<? extends StatementTree> rows, State state, Eval eval) {
        var outcomes = new ArrayList<SpecializedWiring.Value>();
        var remaining = new int[] {128};
        if (!walk(rows, 0, state, eval, outcomes, remaining, ignored -> false) || outcomes.isEmpty()) return null;
        var first = outcomes.get(0);
        return outcomes.stream().allMatch(first::equals) ? first : null;
    }

    private static boolean walk(List<? extends StatementTree> rows, int index, State state, Eval eval,
            List<SpecializedWiring.Value> outcomes, int[] remaining, Function<State, Boolean> finish) {
        if (--remaining[0] < 0) return false;
        if (index == rows.size()) return finish.apply(state);
        var row = rows.get(index);
        Function<State, Boolean> next = current -> walk(rows, index + 1, current, eval, outcomes, remaining, finish);
        if (row instanceof VariableTree local) {
            var name = local.getName().toString();
            if (mutates(local.getInitializer()) || !state.bindings().add(name)) return false;
            state.values().put(name, eval.expression().apply(local.getInitializer(), state));
        } else if (row instanceof ExpressionStatementTree statement) {
            var expr = statement.getExpression();
            if (expr instanceof AssignmentTree assignment) {
                var name = SpecializedWiring.id(assignment.getVariable());
                if (!state.bindings().contains(name) || mutates(assignment.getExpression())) return false;
                state.values().put(name, eval.expression().apply(assignment.getExpression(), state));
            } else if (!(expr instanceof MethodInvocationTree) || mutates(expr) || usesProof(expr, state)) return false;
        } else if (row instanceof ReturnTree result) {
            if (mutates(result.getExpression())) return false;
            var value = eval.result().apply(result.getExpression(), state);
            if (value == null) return false;
            if (value.kind() == SpecializedWiring.DENY) return true;
            if (state.caught()) return false;
            outcomes.add(value);
            return true;
        } else if (row instanceof ThrowTree failure) {
            return !mutates(failure.getExpression());
        } else if (row instanceof IfTree branch) {
            if (mutates(branch.getCondition())) return false;
            var condition = SpecializedWiring.unwrap(branch.getCondition());
            var known = eval.expression().apply(condition, state);
            if (known != null && known.kind() == SpecializedWiring.FALSE)
                return branch.getElseStatement() == null ? next.apply(state) :
                    walk(statements(branch.getElseStatement()), 0, state, eval, outcomes, remaining, next);
            var granted = decision(condition, state, eval);
            var denied = denied(condition, state, eval);
            if (!walk(statements(branch.getThenStatement()), 0, state.copy(granted, state.caught()),
                    eval, outcomes, remaining, next)) return false;
            var other = state.copy(denied, state.caught());
            return branch.getElseStatement() == null ? next.apply(other) :
                walk(statements(branch.getElseStatement()), 0, other, eval, outcomes, remaining, next);
        } else if (row instanceof SynchronizedTree block) {
            return !mutates(block.getExpression()) &&
                walk(block.getBlock().getStatements(), 0, state, eval, outcomes, remaining, next);
        } else if (row instanceof TryTree attempt) {
            if (attempt.getFinallyBlock() != null || !attempt.getResources().isEmpty()) return false;
            for (var handler : attempt.getCatches()) {
                var error = state.copy(null, true);
                if (!error.bindings().add(handler.getParameter().getName().toString()) ||
                        !walk(handler.getBlock().getStatements(), 0, error, eval, outcomes, remaining, next)) return false;
            }
            return walk(attempt.getBlock().getStatements(), 0, state, eval, outcomes, remaining, next);
        } else if (row instanceof BlockTree block) {
            return walk(block.getStatements(), 0, state, eval, outcomes, remaining, next);
        } else return false;
        return next.apply(state);
    }

    private static SpecializedWiring.Value decision(ExpressionTree condition, State state, Eval eval) {
        var proof = eval.expression().apply(condition, state);
        return proof != null && proof.kind() == SpecializedWiring.LOCK ?
            SpecializedClaimKeys.merge(state.allowed(), proof) : state.allowed();
    }

    private static SpecializedWiring.Value denied(ExpressionTree condition, State state, Eval eval) {
        condition = SpecializedWiring.unwrap(condition);
        if (condition instanceof BinaryTree either && either.getKind() == Tree.Kind.CONDITIONAL_OR) {
            var left = denied(either.getLeftOperand(), state, eval);
            return denied(either.getRightOperand(), state.copy(left, state.caught()), eval);
        }
        if (condition instanceof UnaryTree unary && unary.getKind() == Tree.Kind.LOGICAL_COMPLEMENT)
            return decision(SpecializedWiring.unwrap(unary.getExpression()), state, eval);
        return state.allowed();
    }

    private static List<? extends StatementTree> statements(StatementTree tree) {
        return tree instanceof BlockTree block ? block.getStatements() : List.of(tree);
    }

    private static boolean usesProof(Tree root, State state) {
        var found = new boolean[1];
        new TreeScanner<Void, Void>() {
            @Override public Void visitMethodInvocation(MethodInvocationTree node, Void unused) {
                var call = SpecializedWiring.call(node);
                var receiver = call == null ? null : state.values().get(SpecializedWiring.id(call.receiver()));
                if (receiver != null && receiver.kind() == SpecializedWiring.RECORD &&
                        call.args().isEmpty() && !receiver.components().containsKey(call.name())) return null;
                return super.visitMethodInvocation(node, unused);
            }
            @Override public Void visitIdentifier(IdentifierTree node, Void unused) {
                var value = state.values().get(node.getName().toString());
                if (value != null && Set.of(SpecializedWiring.DATA, SpecializedWiring.PDF, SpecializedWiring.PDF_ENTITY,
                        SpecializedWiring.RECORD).contains(value.kind())) found[0] = true;
                return null;
            }
        }.scan(root, null);
        return found[0];
    }

    private static boolean mutates(Tree root) {
        var found = new boolean[1];
        new TreeScanner<Void, Void>() {
            @Override public Void visitAssignment(AssignmentTree node, Void unused) { found[0] = true; return null; }
            @Override public Void visitCompoundAssignment(CompoundAssignmentTree node, Void unused) { found[0] = true; return null; }
            @Override public Void visitUnary(UnaryTree node, Void unused) {
                switch (node.getKind()) {
                    case PREFIX_INCREMENT, PREFIX_DECREMENT, POSTFIX_INCREMENT, POSTFIX_DECREMENT -> found[0] = true;
                    default -> { }
                }
                return super.visitUnary(node, unused);
            }
        }.scan(root, null);
        return found[0];
    }
}
