// Adapts decoded source files to the Java parser.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import java.net.URI;
import javax.tools.*;

record WriteSiteSource(int index, String text) {
    JavaFileObject unit() {
        return new SimpleJavaFileObject(URI.create("string:///Source" + index + ".java"), JavaFileObject.Kind.SOURCE) {
            @Override public CharSequence getCharContent(boolean ignoreEncodingErrors) { return text; }
        };
    }
}
