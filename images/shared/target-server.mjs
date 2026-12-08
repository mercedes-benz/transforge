// Implements target server.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readTask } from "./contract.mjs";
import { startTarget } from "./target-process.mjs";

const server = startTarget(readTask().validate, { stdio: "inherit" });
process.on("SIGTERM", () => server.kill("SIGTERM"));
server.on("error", error => { throw error; });
server.on("exit", code => process.exit(code ?? 1));
