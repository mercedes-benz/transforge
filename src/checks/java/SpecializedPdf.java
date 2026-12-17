// Checks PDF handling for specialized source patterns.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import java.util.*;
import javax.lang.model.element.Modifier;

class SpecializedPdf {
    private static final String HTTP = "org.springframework.http.";
    static boolean pdfCall(SpecializedWiring scanner, SpecializedWiring.Owner owner, MethodTree method, SpecializedWiring.Call body, Map<String, SpecializedWiring.Value> values,
            Set<String> bindings, String endpoint, int depth) {
        if (!Set.of("body", "toEntity").contains(body.name()) || body.args().size() != 1 ||
                !body.args().get(0).toString().equals("byte[].class")) return false;
        var retrieve = SpecializedWiring.call(body.receiver());
        var request = retrieve == null ? null : SpecializedWiring.call(retrieve.receiver());
        if (retrieve == null || !retrieve.name().equals("retrieve") || !retrieve.args().isEmpty() || request == null ||
                !request.name().equals("body") || request.args().size() != 1 ||
                !(request.args().get(0) instanceof NewClassTree payload) || payload.getArguments().size() != 5) return false;
        var record = record(scanner.owners, owner, payload);
        if (record == null ||
                !record.getMembers().stream().filter(VariableTree.class::isInstance).map(VariableTree.class::cast)
                .map(field -> field.getName().toString()).toList().equals(List.of("form", "mode", "output", "userId", "records"))) return false;
        var args = payload.getArguments();
        var data = scanner.value(owner, method, args.get(4), values, bindings, endpoint, depth + 1);
        if (data == null || data.kind() != SpecializedWiring.DATA || !SpecializedWiring.literal(args.get(0)).matches("[\\w-]{1,96}\\.xml") ||
                !SpecializedWiring.literal(args.get(1)).equals("REPORT") || !SpecializedWiring.literal(args.get(2)).equals("PDF")) return false;
        var accept = SpecializedWiring.call(request.receiver());
        var content = accept == null ? null : SpecializedWiring.call(accept.receiver());
        var uri = content == null ? null : SpecializedWiring.call(content.receiver());
        var post = uri == null ? null : SpecializedWiring.call(uri.receiver());
        return media(owner, accept, "accept", "APPLICATION_PDF") && media(owner, content, "contentType", "APPLICATION_JSON") &&
            uri != null && uri.name().equals("uri") && uri.args().size() == 1 && SpecializedWiring.string(owner, uri.args().get(0), bindings).equals(endpoint) &&
            post != null && post.name().equals("post") && post.args().isEmpty() && !bindings.contains(SpecializedWiring.id(post.receiver())) &&
            owner.field(post.receiver()).equals("org.springframework.web.client.RestClient");
    }

    static ClassTree record(Map<String, SpecializedWiring.Owner> owners, SpecializedWiring.Owner owner, NewClassTree value) {
        var nested = owner.type().getMembers().stream().filter(ClassTree.class::isInstance).map(ClassTree.class::cast)
            .filter(type -> type.getSimpleName().contentEquals(value.getIdentifier().toString())).findFirst().orElse(null);
        var declared = owners.get(owner.resolve(value.getIdentifier()));
        var record = nested != null ? nested : declared == null ? null : declared.type();
        return record != null && record.getKind() == Tree.Kind.RECORD && value.getClassBody() == null &&
            record.getModifiers().getAnnotations().isEmpty() && record.getMembers().size() == value.getArguments().size() &&
            record.getMembers().stream().allMatch(field -> field instanceof VariableTree member && member.getInitializer() == null &&
                member.getModifiers().getAnnotations().isEmpty() && !member.getModifiers().getFlags().contains(Modifier.STATIC))
            ? record : null;
    }

    static boolean media(SpecializedWiring.Owner owner, SpecializedWiring.Call call, String method, String contentType) {
        return call != null && call.name().equals(method) && call.args().size() == 1 &&
            call.args().get(0) instanceof MemberSelectTree value && value.getIdentifier().contentEquals(contentType) &&
            owner.resolve(value.getExpression()).equals(HTTP + "MediaType");
    }

    static boolean passThroughGuard(SpecializedWiring.Owner owner, SpecializedWiring.Call call) {
        if (owner == null || call.args().size() != 1) return false;
        var methods = owner.methods(call.name(), 1);
        if (methods.size() != 1) return false;
        var method = methods.get(0);
        if (!method.getModifiers().getFlags().contains(Modifier.STATIC) || method.getBody() == null) return false;
        var rows = method.getBody().getStatements();
        var param = method.getParameters().get(0).getName().toString();
        if (rows.size() != 2 || !(rows.get(0) instanceof ExpressionStatementTree statement) ||
                !(statement.getExpression() instanceof MethodInvocationTree guard) || guard.getArguments().size() != 1 ||
                !(guard.getArguments().get(0) instanceof UnaryTree not) || not.getKind() != Tree.Kind.LOGICAL_COMPLEMENT ||
                !(rows.get(1) instanceof ReturnTree result) || !SpecializedWiring.id(result.getExpression()).equals(param)) return false;
        var empty = SpecializedWiring.call(not.getExpression());
        return empty != null && empty.name().equals("isEmpty") && empty.args().isEmpty() &&
            SpecializedWiring.id(empty.receiver()).equals(param);
    }
}
