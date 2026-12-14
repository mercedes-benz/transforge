// Checks for sensitive values in logging calls.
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

class SensitiveLogging {
    static final int SESSION = 1, CREDENTIAL = 2, PARAMETER = 4, SESSION_OBJECT = 8, LOGGER = 16;
    static final Set<String> LOG_METHODS = Set.of("trace", "debug", "info", "warn", "error", "fatal", "log", "fine", "finer",
        "finest", "warning", "severe", "printf", "print", "println", "format");
    static final Set<String> LOGGER_TYPES = Set.of("Logger", "Log", "LoggingEventBuilder", "System.Logger");
    static final Set<String> CREDENTIAL_GETTERS = Set.of("gettoken", "getjwt", "getaccesstoken", "getrefreshtoken",
        "getidtoken", "getbearertoken", "getauthorization", "getauthtoken", "getapikey", "getpassword", "getcredential");
    static final Set<String> SENSITIVE_HEADERS = Set.of("authorization", "proxy-authorization", "cookie", "set-cookie",
        "x-auth-token", "x-access-token", "x-api-key", "x-csrf-token");

    static final class Source extends SimpleJavaFileObject {
        final String contents;

        Source(int index, String line) {
            super(URI.create("mem:///source/" + index + ".java"), Kind.SOURCE);
            contents = new String(Base64.getDecoder().decode(line), StandardCharsets.UTF_8);
        }

        @Override public CharSequence getCharContent(boolean ignore) { return contents; }
    }

    static String name(Tree tree) {
        return tree instanceof IdentifierTree id ? id.getName().toString() :
            tree instanceof MemberSelectTree member ? member.getIdentifier().toString() : "";
    }

    static int named(String name) {
        String key = name.toLowerCase(Locale.ROOT).replace("_", "").replace("$", "");
        if (Set.of("sessionid", "jsessionid", "httpsessionid", "requestedSessionId".toLowerCase(Locale.ROOT)).contains(key)) return SESSION;
        if (Set.of("token", "jwt", "accesstoken", "refreshtoken", "bearertoken", "idtoken", "authtoken", "csrftoken",
            "authorization", "apikey", "password", "clientsecret").contains(key)) return CREDENTIAL;
        return 0;
    }

    static int declared(VariableTree variable) {
        if (variable.getType() != null) {
            String type = variable.getType().toString();
            String simple = type.substring(type.lastIndexOf('.') + 1);
            if (LOGGER_TYPES.contains(simple)) return LOGGER;
            if (simple.equals("HttpSession")) return SESSION_OBJECT;
        }
        if (variable.getModifiers().getAnnotations().stream().anyMatch(annotation ->
                name(annotation.getAnnotationType()).equals("RequestParam"))) return PARAMETER;
        return 0;
    }

    static final class Flow extends TreeScanner<Integer, Void> {
        final Map<String, Integer> values;

        Flow(Map<String, Integer> values) { this.values = values; }

        int flags(Tree tree) {
            return Optional.ofNullable(scan(tree, null)).orElse(0);
        }

        int lookup(String name) { return values.getOrDefault(name, 0) | named(name); }

        @Override public Integer reduce(Integer left, Integer right) {
            return (left == null ? 0 : left) | (right == null ? 0 : right);
        }

        @Override public Integer visitIdentifier(IdentifierTree tree, Void unused) { return lookup(name(tree)); }

        @Override public Integer visitMemberSelect(MemberSelectTree tree, Void unused) {
            return flags(tree.getExpression()) | lookup(name(tree));
        }

        @Override public Integer visitBinary(BinaryTree tree, Void unused) {
            return switch (tree.getKind()) {
                case EQUAL_TO, NOT_EQUAL_TO, LESS_THAN, GREATER_THAN, LESS_THAN_EQUAL, GREATER_THAN_EQUAL,
                    CONDITIONAL_AND, CONDITIONAL_OR -> 0;
                default -> super.visitBinary(tree, unused);
            };
        }

        @Override public Integer visitInstanceOf(InstanceOfTree tree, Void unused) { return 0; }

        @Override public Integer visitMethodInvocation(MethodInvocationTree tree, Void unused) {
            String method = name(tree.getMethodSelect());
            Tree receiver = tree.getMethodSelect() instanceof MemberSelectTree member ? member.getExpression() : null;
            int source = flags(receiver);
            if (method.equals("getSession")) return SESSION_OBJECT;
            if (method.equals("getRequestedSessionId") || method.equals("getSessionId") ||
                    method.equals("getId") && (source & SESSION_OBJECT) != 0) return SESSION;
            if (Set.of("getParameter", "getParameterValues", "getParameterMap", "getQueryString").contains(method)) return PARAMETER;
            if (CREDENTIAL_GETTERS.contains(method.toLowerCase(Locale.ROOT))) return CREDENTIAL;
            if ((method.equals("getHeader") || method.equals("getHeaders")) && tree.getArguments().size() == 1) {
                Tree key = tree.getArguments().get(0);
                if (key instanceof LiteralTree literal && literal.getValue() instanceof String header &&
                        SENSITIVE_HEADERS.contains(header.toLowerCase(Locale.ROOT)) ||
                    SENSITIVE_HEADERS.contains(name(key).toLowerCase(Locale.ROOT).replace('_', '-'))) return CREDENTIAL;
            }
            if (Set.of("getParameterNames", "getHeaderNames", "getKey", "keySet", "size", "length", "isEmpty", "isBlank",
                    "exists", "containsKey", "equals", "equalsIgnoreCase").contains(method)) return 0;
            return source | Optional.ofNullable(scan(tree.getArguments(), unused)).orElse(0);
        }
    }

    static void scanClass(ClassTree owner, CompilationUnitTree unit, Trees trees, int index) {
        Map<String, Integer> fields = new HashMap<>();
        for (Tree member : owner.getMembers()) if (member instanceof VariableTree field) {
            int flags = declared(field) | new Flow(fields).flags(field.getInitializer());
            fields.put(field.getName().toString(), flags);
        }
        for (Tree member : owner.getMembers()) {
            if (member instanceof MethodTree method && method.getBody() != null) {
                Map<String, Integer> values = new HashMap<>(fields);
                for (VariableTree parameter : method.getParameters())
                    values.put(parameter.getName().toString(), declared(parameter));
                scanBody(method.getBody(), unit, trees, index, values);
            } else if (member instanceof BlockTree block) scanBody(block, unit, trees, index, new HashMap<>(fields));
        }
    }

    record Binding(String name, int declared, Tree expression) {}

    static void scanBody(BlockTree body, CompilationUnitTree unit, Trees trees, int index, Map<String, Integer> values) {
        var bindings = new ArrayList<Binding>();
        var calls = new ArrayList<MethodInvocationTree>();
        new TreeScanner<Void, Void>() {
            void bind(VariableTree variable, Tree expression) {
                bindings.add(new Binding(variable.getName().toString(), declared(variable), expression));
            }

            @Override public Void visitVariable(VariableTree variable, Void unused) {
                bind(variable, variable.getInitializer());
                return super.visitVariable(variable, unused);
            }

            @Override public Void visitAssignment(AssignmentTree assignment, Void unused) {
                bindings.add(new Binding(name(assignment.getVariable()), 0, assignment.getExpression()));
                return super.visitAssignment(assignment, unused);
            }

            @Override public Void visitEnhancedForLoop(EnhancedForLoopTree loop, Void unused) {
                bind(loop.getVariable(), loop.getExpression());
                return super.visitEnhancedForLoop(loop, unused);
            }

            @Override public Void visitMethodInvocation(MethodInvocationTree call, Void unused) {
                calls.add(call);
                return super.visitMethodInvocation(call, unused);
            }

            @Override public Void visitClass(ClassTree nested, Void unused) { return null; }
        }.scan(body, null);
        var flow = new Flow(values);
        boolean changed;
        do {
            changed = false;
            for (Binding binding : bindings) {
                if (binding.name().isEmpty()) continue;
                int before = values.getOrDefault(binding.name(), 0);
                int after = before | binding.declared() | flow.flags(binding.expression());
                if (after != before) {
                    values.put(binding.name(), after);
                    changed = true;
                }
            }
        } while (changed);
        for (MethodInvocationTree call : calls) {
            if (!(call.getMethodSelect() instanceof MemberSelectTree selector)) continue;
            Tree receiver = selector.getExpression();
            String method = name(selector);
            int flags = flow.flags(receiver);
            boolean output = receiver.toString().equals("System.out") || receiver.toString().equals("System.err");
            boolean context = Set.of("MDC", "ThreadContext").contains(name(receiver)) && Set.of("put", "putCloseable", "push").contains(method);
            if (!context && (!LOG_METHODS.contains(method) || !output && (flags & LOGGER) == 0)) continue;
            for (Tree argument : call.getArguments()) flags |= flow.flags(argument);
            long start = trees.getSourcePositions().getStartPosition(unit, call);
            if (start < 0) continue;
            long line = unit.getLineMap().getLineNumber(start);
            if ((flags & (SESSION | SESSION_OBJECT)) != 0) System.out.printf("%d\t%d\tsession identifier%n", index, line);
            if ((flags & CREDENTIAL) != 0) System.out.printf("%d\t%d\tcredential%n", index, line);
            if ((flags & PARAMETER) != 0) System.out.printf("%d\t%d\trequest parameter value%n", index, line);
        }
    }

    public static void main(String[] args) throws IOException {
        var input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        var sources = new ArrayList<Source>();
        for (String line; (line = input.readLine()) != null;) sources.add(new Source(sources.size() + 1, line));
        if (sources.isEmpty()) return;
        var compiler = ToolProvider.getSystemJavaCompiler();
        try (var files = compiler.getStandardFileManager(null, null, StandardCharsets.UTF_8)) {
            var task = (JavacTask) compiler.getTask(new StringWriter(), files, diagnostic -> {}, List.of("-proc:none"), null, sources);
            var trees = Trees.instance(task);
            int index = 0;
            for (CompilationUnitTree unit : task.parse()) {
                final int current = ++index;
                new TreeScanner<Void, Void>() {
                    @Override public Void visitClass(ClassTree owner, Void unused) {
                        scanClass(owner, unit, trees, current);
                        return super.visitClass(owner, unused);
                    }
                }.scan(unit, null);
            }
        }
    }
}
