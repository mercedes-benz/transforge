// Checks source wiring for SVF forms.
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
import javax.tools.*;

class SvfForms {
    static class Source extends SimpleJavaFileObject {
        final String source;
        Source(int index, String encoded) {
            super(URI.create("mem:///" + index + ".java"), Kind.SOURCE);
            source = new String(Base64.getDecoder().decode(encoded), StandardCharsets.UTF_8);
        }
        @Override public CharSequence getCharContent(boolean ignored) { return source; }
    }

    static String literal(ExpressionTree tree) {
        if (tree instanceof LiteralTree value && value.getValue() instanceof String text) return text;
        if (tree instanceof ParenthesizedTree group) return literal(group.getExpression());
        if (tree instanceof BinaryTree binary && binary.getKind() == Tree.Kind.PLUS) {
            String left = literal(binary.getLeftOperand()), right = literal(binary.getRightOperand());
            if (left != null && right != null) return left + right;
        }
        return null;
    }

    public static void main(String[] args) throws IOException {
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
            for (var error : diagnostics.getDiagnostics())
                if (error.getKind() == Diagnostic.Kind.ERROR && error.getSource() != null) broken.add(error.getSource().toUri());
            var positions = Trees.instance(task).getSourcePositions();
            for (var unit : parsed) {
                var file = unit.getSourceFile().toUri();
                var index = file.getPath().substring(1).replaceFirst("\\.java$", "");
                if (broken.contains(file)) {
                    System.out.printf("%s\t1\t?%n", index);
                    continue;
                }
                new TreeScanner<Void, Void>() {
                    @Override public Void visitMethodInvocation(MethodInvocationTree call, Void unused) {
                        var params = call.getArguments();
                        if (call.getMethodSelect() instanceof MemberSelectTree select && select.getIdentifier().contentEquals("init") &&
                            params.size() == 5 && params.get(0) instanceof MemberSelectTree mode &&
                            mode.getIdentifier().contentEquals("PRINT_PDF") &&
                            mode.getExpression().toString().matches("(?:[\\w$]+\\.)*PrintSVF")) {
                            String form = literal(params.get(2));
                            long line = unit.getLineMap().getLineNumber(positions.getStartPosition(unit, call));
                            System.out.printf("%s\t%d\t%s%n", index, line,
                                form != null && form.matches("[a-zA-Z0-9_-]{1,96}\\.[xX][mM][lL]") ? form : "?");
                        }
                        return super.visitMethodInvocation(call, unused);
                    }
                }.scan(unit, null);
            }
        }
    }
}
