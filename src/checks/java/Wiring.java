// Implements wiring.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import com.sun.source.util.JavacTask;
import com.sun.source.util.TreeScanner;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import javax.tools.*;

class Wiring {
    private static final String WEB = "org.springframework.web.bind.annotation.";
    private static final Set<String> MAPPINGS = Set.of("GetMapping", "PostMapping", "PutMapping", "PatchMapping", "DeleteMapping", "RequestMapping");
    private final Map<String, Definition> definitions = new HashMap<>();
    private final Set<String> duplicates = new HashSet<>();
    private final Set<String> forbidden = new TreeSet<>();
    private final Map<String, String> expected = new HashMap<>();
    private final Map<String, Set<String>> prerequisites = new HashMap<>();
    private final Set<String> voidForms = new HashSet<>();
    private final Set<String> banned;
    private boolean unsupported;

    Wiring(String[] args) {
        banned = new HashSet<>();
        for (String arg : args) {
            int sep = arg.indexOf('=');
            if (sep < 0) banned.add(arg);
            else if (arg.startsWith("+"))
                prerequisites.computeIfAbsent(arg.substring(1, sep), key -> new TreeSet<>()).add(arg.substring(sep + 1));
            else if (arg.startsWith("!") && arg.substring(sep + 1).equals("void-form"))
                voidForms.add(arg.substring(1, sep));
            else expected.put(arg.substring(0, sep), arg.substring(sep + 1));
        }
    }

    record Definition(ClassTree tree, String name, String ownerPackage, Map<String, String> imports, int file) {
        String resolve(Tree type) {
            if (type instanceof ParameterizedTypeTree parameterized) type = parameterized.getType();
            if (type == null) return "";
            String name = type.toString();
            if (name.contains(".")) return name;
            return imports.getOrDefault(name, ownerPackage.isEmpty() ? name : ownerPackage + "." + name);
        }

        boolean annotated(ModifiersTree modifiers, String name) {
            return modifiers.getAnnotations().stream().anyMatch(annotation -> resolve(annotation.getAnnotationType()).equals(name));
        }

        String typeOf(ExpressionTree expression) {
            String name;
            if (expression instanceof IdentifierTree id) name = id.getName().toString();
            else if (expression instanceof MemberSelectTree select && select.getExpression().toString().equals("this"))
                name = select.getIdentifier().toString();
            else return "";
            return tree.getMembers().stream().filter(VariableTree.class::isInstance).map(VariableTree.class::cast)
                .filter(field -> field.getName().contentEquals(name) && field.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.FINAL))
                .findFirst().map(field -> resolve(field.getType())).orElse("");
        }

        List<MethodTree> methods() {
            return tree.getMembers().stream().filter(MethodTree.class::isInstance).map(MethodTree.class::cast).toList();
        }
    }

    void add(CompilationUnitTree unit, int file) {
        String pkg = unit.getPackageName() == null ? "" : unit.getPackageName().toString();
        if (pkg.startsWith("org.springframework.") && !pkg.equals("org.springframework.samples") &&
            !pkg.startsWith("org.springframework.samples.")) unsupported = true;
        Map<String, String> imports = new HashMap<>();
        for (ImportTree item : unit.getImports()) {
            String full = item.getQualifiedIdentifier().toString();
            if (!item.isStatic() && !full.endsWith(".*")) imports.put(full.substring(full.lastIndexOf('.') + 1), full);
            if (full.equals(WEB + "*") || full.equals("org.springframework.stereotype.*")) unsupported = true;
            checkForbidden(full);
        }
        new TreeScanner<Void, Void>() {
            @Override public Void visitMemberSelect(MemberSelectTree tree, Void unused) {
                checkForbidden(tree.toString());
                return super.visitMemberSelect(tree, unused);
            }
        }.scan(unit, null);
        for (Tree declaration : unit.getTypeDecls()) {
            if (!(declaration instanceof ClassTree tree)) continue;
            String qualified = pkg.isEmpty() ? tree.getSimpleName().toString() : pkg + "." + tree.getSimpleName();
            if (definitions.putIfAbsent(qualified, new Definition(tree, qualified, pkg, imports, file)) != null) duplicates.add(qualified);
        }
    }

    void checkForbidden(String qualified) {
        for (String part : qualified.toLowerCase(Locale.ROOT).split("\\.")) if (banned.contains(part)) forbidden.add(part);
    }

    void report() {
        var flow = new WiringDataFlow(definitions, duplicates);
        for (String library : forbidden) System.out.println("B\t" + library);
        if (unsupported || !duplicates.isEmpty()) System.out.println("I");
        var dispatch = new DispatchWiring(definitions);
        var guards = prerequisites.isEmpty() ? List.<DispatchWiring.Guard>of() : dispatch.guards();
        for (Definition owner : definitions.values()) {
            if (!owner.annotated(owner.tree().getModifiers(), WEB + "RestController") &&
                !owner.annotated(owner.tree().getModifiers(), "org.springframework.stereotype.Controller")) continue;
            for (MethodTree method : owner.methods()) {
                if (MAPPINGS.stream().noneMatch(name -> owner.annotated(method.getModifiers(), WEB + name))) continue;
                String key = owner.name() + "#" + method.getName() + "/" + method.getParameters().size();
                var route = expected.get(key);
                if (route != null && !matchesRoute(owner, method, route)) System.out.println("F\t" + key + "\troute");
                else {
                    var missing = new TreeMap<String, DispatchWiring.Failure>();
                    for (var required : prerequisites.getOrDefault(key, Set.of())) {
                        var reason = DispatchWiring.failure(guards, route, required);
                        if (reason != null) missing.put(required.split(",", 2)[0], reason);
                    }
                    if (!missing.isEmpty()) {
                        System.out.println("F\t" + key + "\tprerequisite");
                        missing.forEach((table, failure) -> {
                            var move = failure.reason().equals("unregistered-route")
                                ? prerequisites.get(key).stream().filter(required -> required.startsWith(table + ",")).findFirst()
                                    .map(required -> dispatch.registrationMove(guards, route, required)).orElse(List.of())
                                : List.<Integer>of();
                            System.out.println("G\t" + key + "\t" + table + "\t" + failure.reason() +
                                "\t" + String.join(",", failure.files().stream().map(String::valueOf).toList()) +
                                "\t" + String.join(",", move.stream().map(String::valueOf).toList()));
                        });
                    } else if (voidForms.contains(key))
                        System.out.println((flow.provesVoidForm(owner, method) ? "P\t" + key : "F\t" + key + "\tvoid-form"));
                    else if (!flow.provesReturnedData(owner, method))
                        System.out.println("F\t" + key + "\tflow");
                    else System.out.println("P\t" + key);
                }
            }
        }
    }

    private boolean matchesRoute(Definition owner, MethodTree method, String route) {
        if (owner.annotated(owner.tree().getModifiers(), WEB + "RequestMapping")) return false;
        var annotations = method.getModifiers().getAnnotations().stream().filter(annotation ->
            MAPPINGS.stream().anyMatch(name -> owner.resolve(annotation.getAnnotationType()).equals(WEB + name))).toList();
        if (annotations.size() != 1) return false;
        var annotation = annotations.get(0);
        ExpressionTree value = null;
        Set<String> attributes = new HashSet<>();
        for (var argument : annotation.getArguments()) {
            ExpressionTree path = argument;
            if (argument instanceof AssignmentTree assignment) {
                String key = assignment.getVariable().toString();
                if (!attributes.add(key)) return false;
                if (Set.of("consumes", "produces").contains(key)) continue;
                if (key.equals("method") && owner.resolve(annotation.getAnnotationType()).equals(WEB + "RequestMapping") &&
                    assignment.getExpression() instanceof MemberSelectTree verb &&
                    owner.resolve(verb.getExpression()).equals(WEB + "RequestMethod") &&
                    Set.of("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE").contains(verb.getIdentifier().toString()))
                    continue;
                if (!Set.of("path", "value").contains(key)) return false;
                path = assignment.getExpression();
            }
            if (value != null) return false;
            value = path;
        }
        return value instanceof LiteralTree literal && route.equals(literal.getValue());
    }

    public static void main(String[] args) throws IOException {
        var paths = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8)).lines().map(Path::of).toList();
        var compiler = ToolProvider.getSystemJavaCompiler();
        var diagnostics = new DiagnosticCollector<JavaFileObject>();
        try (var files = compiler.getStandardFileManager(diagnostics, null, StandardCharsets.UTF_8)) {
            var task = (JavacTask) compiler.getTask(null, files, diagnostics, List.of("-proc:none"), null, files.getJavaFileObjectsFromPaths(paths));
            var wiring = new Wiring(args);
            for (CompilationUnitTree unit : task.parse()) wiring.add(unit, paths.indexOf(Path.of(unit.getSourceFile().toUri())));
            var errors = diagnostics.getDiagnostics().stream().filter(item -> item.getKind() == Diagnostic.Kind.ERROR).toList();
            if (errors.isEmpty()) wiring.report();
            else {
                System.out.println("I");
                for (var item : errors.stream().filter(error -> error.getSource() != null).limit(12).toList()) {
                    var index = paths.indexOf(Path.of(item.getSource().toUri()));
                    if (index >= 0) System.out.printf("D\t%d\t%d\t%d\t%s%n", index,
                        item.getLineNumber(), item.getColumnNumber(), item.getCode());
                }
            }
        }
    }
}
