// Checks Struts request dispatch.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import com.sun.source.tree.*;
import com.sun.source.util.JavacTask;
import com.sun.source.util.TreeScanner;
import com.sun.source.util.Trees;
import java.io.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.*;
import javax.lang.model.element.Modifier;
import javax.tools.*;

class StrutsDispatch {
    static final String DISPATCH = "org.apache.struts.actions.DispatchAction";
    static final String SERVLET_HTTP = "javax.servlet.http.";
    static final List<String> STOCK = List.of("org.apache.struts.action.ActionMapping", "org.apache.struts.action.ActionForm",
        "javax.servlet.http.HttpServletRequest", "javax.servlet.http.HttpServletResponse");
    final Map<String, Definition> types = new HashMap<>();
    final Set<String> duplicate = new HashSet<>();

    static final class Source extends SimpleJavaFileObject {
        final int index;
        final String text;

        Source(int index, String line) {
            super(URI.create("mem:///source/" + index + ".java"), Kind.SOURCE);
            this.index = index;
            text = new String(Base64.getDecoder().decode(line), StandardCharsets.UTF_8);
        }

        @Override public CharSequence getCharContent(boolean ignore) { return text; }
    }

    record Definition(String name, String pkg, ClassTree tree, CompilationUnitTree unit, int file, Trees trees,
        Map<String, String> imports, boolean wildcard) {
        String resolve(Tree type) {
            if (type == null) return "";
            if (type instanceof ParameterizedTypeTree generic) type = generic.getType();
            var spelling = type.toString();
            if (spelling.contains(".")) return spelling;
            return imports.getOrDefault(spelling, pkg.isEmpty() ? spelling : pkg + "." + spelling);
        }

        List<MethodTree> methods() {
            return tree.getMembers().stream().filter(MethodTree.class::isInstance).map(MethodTree.class::cast).toList();
        }

        List<String> params(MethodTree method) {
            return method.getParameters().stream().map(parameter -> resolve(parameter.getType())).toList();
        }

        long line(Tree location) {
            return unit.getLineMap().getLineNumber(trees.getSourcePositions().getStartPosition(unit, location));
        }
    }

    void add(CompilationUnitTree unit, int file, Trees trees) {
        String pkg = unit.getPackageName() == null ? "" : unit.getPackageName().toString();
        Map<String, String> imports = new HashMap<>();
        boolean wildcard = false;
        for (ImportTree item : unit.getImports()) {
            var target = item.getQualifiedIdentifier().toString();
            if (!item.isStatic() && target.equals(SERVLET_HTTP + "*")) {
                for (String simple : List.of("HttpServletRequest", "HttpServletResponse"))
                    imports.putIfAbsent(simple, SERVLET_HTTP + simple);
            } else if (target.endsWith(".*")) wildcard = true;
            else if (!item.isStatic()) imports.put(target.substring(target.lastIndexOf('.') + 1), target);
        }
        for (Tree declaration : unit.getTypeDecls()) if (declaration instanceof ClassTree type) {
            var name = (pkg.isEmpty() ? "" : pkg + ".") + type.getSimpleName();
            if (types.putIfAbsent(name, new Definition(name, pkg, type, unit, file, trees, imports, wildcard)) != null)
                duplicate.add(name);
        }
    }

    private List<Definition> classChain(String name) {
        var classes = new ArrayList<Definition>();
        Set<String> seen = new HashSet<>();
        while (!name.equals(DISPATCH)) {
            var definition = types.get(name);
            if (definition == null || duplicate.contains(name) || definition.wildcard() ||
                !seen.add(name) || definition.tree().getKind() != Tree.Kind.CLASS) return List.of();
            classes.add(definition);
            name = definition.resolve(definition.tree().getExtendsClause());
        }
        return classes;
    }

    private record SignatureChange(boolean resolved, List<String> types) {}

    private SignatureChange signatureChange(Definition owner) {
        var writes = new ArrayList<AssignmentTree>();
        var scan = new TreeScanner<Void, Void>() {
            boolean unsupported;
            boolean signature(Tree lhs) {
                var value = lhs.toString();
                return value.equals("types") || value.equals("this.types") || value.equals("super.types") ||
                    value.startsWith("types[") || value.startsWith("this.types[") || value.startsWith("super.types[");
            }
            @Override public Void visitAssignment(AssignmentTree node, Void unused) {
                if (signature(node.getVariable())) writes.add(node);
                return super.visitAssignment(node, unused);
            }
            @Override public Void visitCompoundAssignment(CompoundAssignmentTree node, Void unused) {
                unsupported |= signature(node.getVariable());
                return super.visitCompoundAssignment(node, unused);
            }
        };
        scan.scan(owner.tree(), null);
        if (scan.unsupported) return new SignatureChange(false, null);
        if (writes.isEmpty()) return new SignatureChange(true, null);
        var constructors = owner.methods().stream().filter(method -> method.getReturnType() == null).toList();
        var assignment = writes.get(0);
        if (writes.size() != 1 || constructors.size() != 1 || constructors.get(0).getBody() == null ||
            !Set.of("types", "this.types", "super.types").contains(assignment.getVariable().toString()) ||
            constructors.get(0).getBody().getStatements().stream().noneMatch(statement ->
                statement instanceof ExpressionStatementTree expression && expression.getExpression() == assignment))
            return new SignatureChange(false, null);
        var value = assignment.getExpression();
        if (value instanceof IdentifierTree id) {
            var fields = owner.tree().getMembers().stream().filter(VariableTree.class::isInstance).map(VariableTree.class::cast)
                .filter(field -> field.getName().contentEquals(id.getName())).toList();
            if (fields.size() != 1 || constructors.get(0).getParameters().stream().anyMatch(param ->
                param.getName().contentEquals(id.getName()))) return new SignatureChange(false, null);
            var field = fields.get(0);
            var rebound = new TreeScanner<Boolean, Void>() {
                @Override public Boolean reduce(Boolean a, Boolean b) { return Boolean.TRUE.equals(a) || Boolean.TRUE.equals(b); }
                @Override public Boolean visitAssignment(AssignmentTree node, Void unused) {
                    var lhs = node.getVariable().toString().replaceFirst("^this\\.", "");
                    return lhs.equals(id.getName().toString()) || lhs.startsWith(id.getName() + "[") ||
                        Boolean.TRUE.equals(super.visitAssignment(node, unused));
                }
                @Override public Boolean visitVariable(VariableTree node, Void unused) {
                    return node != field && node.getName().contentEquals(id.getName()) ||
                        Boolean.TRUE.equals(super.visitVariable(node, unused));
                }
            };
            if (Boolean.TRUE.equals(rebound.scan(owner.tree(), null))) return new SignatureChange(false, null);
            value = field.getInitializer();
        }
        if (!(value instanceof NewArrayTree array) || array.getInitializers() == null || array.getInitializers().isEmpty())
            return new SignatureChange(false, null);
        var signature = new ArrayList<String>();
        for (var entry : array.getInitializers()) {
            if (!(entry instanceof MemberSelectTree member) || !member.getIdentifier().contentEquals("class"))
                return new SignatureChange(false, null);
            signature.add(owner.resolve(member.getExpression()));
        }
        return new SignatureChange(true, signature);
    }

    private boolean inheritedInterfaces(Definition owner, List<Definition> result, Set<String> seen) {
        for (var item : owner.tree().getImplementsClause()) {
            var name = owner.resolve(item);
            if (!seen.add(name) || Set.of("java.io.Serializable", "java.lang.Cloneable").contains(name)) continue;
            var parent = types.get(name);
            if (parent == null || duplicate.contains(name) || parent.wildcard() || parent.tree().getKind() != Tree.Kind.INTERFACE ||
                !inheritedInterfaces(parent, result, seen)) return false;
            result.add(parent);
        }
        return true;
    }

    private boolean report(String name) {
        var chain = classChain(name);
        if (chain.isEmpty() || chain.get(0).tree().getModifiers().getFlags().contains(Modifier.ABSTRACT)) return false;
        var signature = STOCK;
        var interfaces = new ArrayList<Definition>();
        Set<String> visited = new HashSet<>();
        for (var i = chain.size() - 1; i >= 0; i--) {
            var owner = chain.get(i);
            if (owner.methods().stream().anyMatch(method -> method.getName().contentEquals("execute") && owner.params(method).equals(STOCK)))
                return false; // An overridden entry point may not dispatch through the configured parameter.
            if (!inheritedInterfaces(owner, interfaces, visited)) return false;
            var change = signatureChange(owner);
            if (!change.resolved()) return false;
            if (change.types() != null) signature = change.types();
        }
        var methods = new TreeMap<String, Definition>();
        var declarations = new HashMap<String, MethodTree>();
        var owners = new ArrayList<>(chain);
        Collections.reverse(interfaces);
        owners.addAll(interfaces);
        for (var owner : owners) for (var method : owner.methods()) {
            if (!owner.params(method).equals(signature) || method.getReturnType() == null || method.getBody() == null ||
                !method.getModifiers().getFlags().contains(Modifier.PUBLIC) &&
                    !method.getModifiers().getFlags().contains(Modifier.DEFAULT) ||
                owner.tree().getKind() == Tree.Kind.INTERFACE && method.getModifiers().getFlags().contains(Modifier.STATIC))
                continue;
            var key = method.getName().toString();
            if (methods.putIfAbsent(key, owner) == null) declarations.put(key, method);
        }
        for (var entry : methods.entrySet()) {
            var owner = entry.getValue();
            System.out.printf("M\t%s\t%s\t%s\t%d\t%d%n", name, entry.getKey(), owner.name(), owner.file(), owner.line(declarations.get(entry.getKey())));
        }
        return !methods.isEmpty();
    }

    public static void main(String[] names) throws IOException {
        var compiler = ToolProvider.getSystemJavaCompiler();
        var diagnostics = new DiagnosticCollector<JavaFileObject>();
        var files = new ArrayList<Source>();
        try (var reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
            for (String line; (line = reader.readLine()) != null;) files.add(new Source(files.size() + 1, line));
        }
        try (var manager = compiler.getStandardFileManager(diagnostics, null, StandardCharsets.UTF_8)) {
            var task = (JavacTask) compiler.getTask(null, manager, diagnostics, List.of("-proc:none"), null, files);
            var parsed = new ArrayList<CompilationUnitTree>();
            task.parse().forEach(parsed::add);
            Set<URI> broken = new HashSet<>();
            for (var diagnostic : diagnostics.getDiagnostics()) if (diagnostic.getKind() == Diagnostic.Kind.ERROR)
                broken.add(diagnostic.getSource().toUri());
            var scanner = new StrutsDispatch();
            for (var unit : parsed) {
                var uri = unit.getSourceFile().toUri();
                if (!broken.contains(uri))
                    scanner.add(unit, Integer.parseInt(uri.getPath().replaceFirst("^/source/", "").replaceFirst("\\.java$", "")), Trees.instance(task));
            }
            for (String name : names) if (!scanner.report(name)) System.out.println("U\t" + name);
        }
    }
}
