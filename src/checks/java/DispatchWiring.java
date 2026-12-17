// Checks request dispatch wiring.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import java.util.*;

final class DispatchWiring {
    private static final String MVC = "org.springframework.web.servlet.";
    private static final String CONFIG = MVC + "config.annotation.";
    private static final String BOOT = "org.springframework.boot.autoconfigure.SpringBootApplication";
    private static final String BEAN = "org.springframework.context.annotation.Bean";
    private final Map<String, Wiring.Definition> definitions;

    DispatchWiring(Map<String, Wiring.Definition> definitions) { this.definitions = definitions; }

    record Guard(String predicate, Set<String> paths, List<Integer> files, int owner) {
        boolean applies(String route) {
            return route != null && paths.stream().anyMatch(path -> path.equals(route) ||
                path.endsWith("/**") && route.startsWith(path.substring(0, path.length() - 2)));
        }
    }

    List<Integer> registrationMove(List<Guard> guards, String route, String expected) {
        var destination = guards.stream().filter(guard -> expected.equals(guard.predicate())).map(Guard::owner).distinct().toList();
        var boots = definitions.values().stream().filter(owner -> owner.annotated(owner.tree().getModifiers(), BOOT)).toList();
        if (destination.size() != 1 || boots.size() != 1) return List.of();
        var boot = boots.get(0);
        var sites = guards(boot, true).stream().filter(guard -> guard.applies(route)).toList();
        return sites.size() == 1 ? List.of(destination.get(0), boot.file()) : List.of();
    }

    record Failure(String reason, List<Integer> files) {}

    static Failure failure(List<Guard> guards, String route, String expected) {
        if (!expected.contains(",")) return new Failure("frozen-predicate-unresolved", List.of());
        var scoped = guards.stream().filter(guard -> guard.applies(route)).toList();
        if (scoped.isEmpty()) return new Failure("unregistered-route", List.of());
        if (scoped.stream().anyMatch(guard -> expected.equals(guard.predicate()))) return null;
        var table = expected.split(",", 2)[0];
        var mismatch = scoped.stream().filter(guard -> guard.predicate() != null && guard.predicate().startsWith(table + ",")).findFirst();
        if (mismatch.isPresent()) return new Failure("predicate-mismatch", mismatch.get().files());
        var unbound = scoped.stream().filter(guard -> DispatchDenyPath.UNPARAMETERIZED.equals(guard.predicate())).findFirst();
        if (unbound.isPresent()) return new Failure(DispatchDenyPath.UNPARAMETERIZED, unbound.get().files());
        var wrong = scoped.stream().filter(guard -> guard.predicate() != null).findFirst();
        if (wrong.isPresent()) return new Failure("wrong-table", wrong.get().files());
        return new Failure("unresolved-deny-path", scoped.stream().flatMap(guard -> guard.files().stream()).distinct().toList());
    }

    List<Guard> guards() {
        var apps = definitions.values().stream().filter(owner -> owner.annotated(owner.tree().getModifiers(), BOOT)).toList();
        if (apps.size() != 1) return List.of();
        var app = apps.get(0);
        var roots = scanRoots(app);
        return definitions.values().stream().filter(owner -> roots.stream().anyMatch(root -> owner.ownerPackage().equals(root) ||
            owner.ownerPackage().startsWith(root + "."))).flatMap(owner -> guards(owner, false).stream()).toList();
    }

    private static Set<String> scanRoots(Wiring.Definition app) {
        var annotations = app.tree().getModifiers().getAnnotations();
        if (annotations.size() != 1 || !ownerAnnotation(app, annotations.get(0), BOOT)) return Set.of();
        var arguments = annotations.get(0).getArguments();
        if (arguments.isEmpty()) return app.ownerPackage().isEmpty() ? Set.of() : Set.of(app.ownerPackage());
        if (arguments.size() != 1 || !(arguments.get(0) instanceof AssignmentTree setting) ||
            !setting.getVariable().toString().equals("scanBasePackages")) return Set.of();
        var value = setting.getExpression();
        var entries = value instanceof NewArrayTree array ? array.getInitializers() : List.of(value);
        if (entries == null) return Set.of();
        Set<String> roots = new HashSet<>();
        for (var entry : entries) {
            if (!(entry instanceof LiteralTree literal) || !(literal.getValue() instanceof String root) ||
                !root.matches("[A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*)*")) return Set.of();
            roots.add(root);
        }
        return roots;
    }

    private List<Guard> guards(Wiring.Definition owner, boolean boot) {
        var interfaces = owner.tree().getImplementsClause().stream().map(owner::resolve).toList();
        if (!interfaces.contains(CONFIG + "WebMvcConfigurer") ||
            owner.tree().getExtendsClause() != null ||
            owner.tree().getModifiers().getAnnotations().size() != 1 ||
            !ownerAnnotation(owner, owner.tree().getModifiers().getAnnotations().get(0),
                boot ? BOOT : "org.springframework.context.annotation.Configuration"))
            return List.of();
        var register = unique(owner, "addInterceptors");
        if (register == null || !register.getReturnType().toString().equals("void") ||
            !parameters(owner, register).equals(List.of(CONFIG + "InterceptorRegistry"))) return List.of();
        var locals = new HashMap<String, ExpressionTree>();
        var result = new ArrayList<Guard>();
        for (var statement : register.getBody().getStatements()) {
            if (statement instanceof VariableTree local && local.getInitializer() != null) {
                if (owner.tree().getMembers().stream().anyMatch(member -> member instanceof VariableTree field &&
                    field.getName().contentEquals(local.getName()))) return List.of();
                if (locals.putIfAbsent(local.getName().toString(), local.getInitializer()) != null) return List.of();
                continue;
            }
            var registration = registration(statement, register);
            if (registration == null) return List.of();
            var handle = interceptor(owner, DispatchDenyPath.substitute(registration.receiver(), locals));
            var files = new ArrayList<Integer>();
            files.add(owner.file());
            var predicate = handle == null ? null : new DispatchDenyPath(definitions).predicate(handle, new HashSet<>(), files);
            Collections.reverse(files);
            result.add(new Guard(predicate, registration.paths(), files.stream().filter(file -> file >= 0).distinct().toList(), owner.file()));
        }
        return result;
    }

    private static boolean ownerAnnotation(Wiring.Definition owner, AnnotationTree annotation, String type) {
        return owner.resolve(annotation.getAnnotationType()).equals(type);
    }

    private static List<String> parameters(Wiring.Definition owner, MethodTree method) {
        return method.getParameters().stream().map(parameter -> owner.resolve(parameter.getType())).toList();
    }

    private static MethodTree unique(Wiring.Definition owner, String name) {
        var matches = owner.methods().stream().filter(method -> method.getName().contentEquals(name)).toList();
        if (matches.size() != 1) return null;
        var method = matches.get(0);
        return method.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.PUBLIC) &&
            !method.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.STATIC) && method.getBody() != null ? method : null;
    }

    private record Registration(ExpressionTree receiver, Set<String> paths) {}

    private static Registration registration(StatementTree row, MethodTree register) {
        if (!(row instanceof ExpressionStatementTree statement) || !(statement.getExpression() instanceof MethodInvocationTree include) ||
            !(include.getMethodSelect() instanceof MemberSelectTree addPaths) || !addPaths.getIdentifier().contentEquals("addPathPatterns") ||
            !(addPaths.getExpression() instanceof MethodInvocationTree registration) ||
            !(registration.getMethodSelect() instanceof MemberSelectTree add) || !add.getIdentifier().contentEquals("addInterceptor") ||
            !(add.getExpression() instanceof IdentifierTree registry) ||
            !registry.getName().contentEquals(register.getParameters().get(0).getName()) ||
            registration.getArguments().size() != 1) return null;
        Set<String> result = new HashSet<>();
        for (var argument : include.getArguments()) {
            if (!(argument instanceof LiteralTree literal) || !(literal.getValue() instanceof String path) ||
                !path.matches("(?:/[a-z0-9-]+)+(?:/\\*\\*)?")) return null;
            result.add(path);
        }
        return result.isEmpty() ? null : new Registration(registration.getArguments().get(0), result);
    }

    record Target(Wiring.Definition owner, MethodTree method, boolean anonymous) {}

    private Target interceptor(Wiring.Definition owner, ExpressionTree expr) {
        return interceptor(owner, expr, false);
    }

    private Target interceptor(Wiring.Definition owner, ExpressionTree expr, boolean factory) {
        Wiring.Definition type = owner;
        MethodTree handle;
        boolean anonymous = false;
        if (expr instanceof NewClassTree create && create.getEnclosingExpression() == null) {
            if (create.getClassBody() != null) {
                if (!owner.resolve(create.getIdentifier()).equals(MVC + "HandlerInterceptor") || !create.getArguments().isEmpty() ||
                    create.getClassBody().getMembers().size() != 1 ||
                    !(create.getClassBody().getMembers().get(0) instanceof MethodTree method)) return null;
                handle = method;
                anonymous = true;
            } else {
                type = definitions.get(owner.resolve(create.getIdentifier()));
                if (type == null || !constructorArguments(owner, type, create.getArguments())) return null;
                handle = unique(type, "preHandle");
            }
        } else if (expr instanceof MethodInvocationTree call && !factory && call.getArguments().isEmpty() &&
            call.getMethodSelect() instanceof IdentifierTree method) {
            var bean = DispatchDenyPath.method(owner, method.getName().toString(), 0);
            if (bean != null && bean.getModifiers().getAnnotations().size() == 1 && owner.annotated(bean.getModifiers(), BEAN) &&
                bean.getBody().getStatements().size() == 1 && bean.getBody().getStatements().get(0) instanceof ReturnTree returned)
                return interceptor(owner, returned.getExpression(), true);
            return null;
        } else {
            if (!expr.toString().equals("this")) {
                type = new DispatchDenyPath(definitions).injected(owner, expr);
                if (type == null) return null;
            }
            handle = unique(type, "preHandle");
        }
        if (!anonymous && !type.tree().getImplementsClause().stream().map(type::resolve).toList().contains(MVC + "HandlerInterceptor"))
            return null;
        var signature = handle == null ? List.<String>of() : parameters(type, handle);
        if (handle == null || !handle.getName().contentEquals("preHandle") ||
            !handle.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.PUBLIC) ||
            handle.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.STATIC) ||
            handle.getBody() == null || !handle.getReturnType().toString().equals("boolean") || signature.size() != 3 ||
            !signature.subList(0, 2).equals(List.of("jakarta.servlet.http.HttpServletRequest", "jakarta.servlet.http.HttpServletResponse")) ||
            !(signature.get(2).equals("java.lang.Object") ||
                handle.getParameters().get(2).getType().toString().equals("Object") && !definitions.containsKey(signature.get(2)) &&
                !type.imports().containsKey("Object"))) return null;
        return new Target(type, handle, anonymous);
    }

    private boolean constructorArguments(Wiring.Definition sender, Wiring.Definition recipient, List<? extends ExpressionTree> values) {
        var constructors = recipient.methods().stream().filter(method -> method.getReturnType() == null).toList();
        if (constructors.isEmpty()) return values.isEmpty();
        return constructors.size() == 1 && constructors.get(0).getParameters().size() == values.size() &&
            java.util.stream.IntStream.range(0, values.size()).allMatch(i -> {
                var value = values.get(i);
                var field = DispatchDenyPath.field(value);
                var type = recipient.resolve(constructors.get(0).getParameters().get(i).getType());
                return field != null && type.equals(sender.typeOf(value)) && DispatchDenyPath.constructorInjection(sender, field, type);
            });
    }

}
