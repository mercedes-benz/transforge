// Implements openmrs kind relay.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createConnection, createServer } from "node:net";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { z } from "/opt/agent/node_modules/zod/index.js";

const endpoint = z.object({ host: z.ipv4(), port: z.number().int().min(1).max(65535) });
const routes = z.object({ legacy: endpoint, issuer: endpoint, target: endpoint })
  .parse(JSON.parse(readFileSync(new URL("./routes.json", import.meta.url), "utf8")));
for (const [port, destination] of [[18300, routes.legacy], [18301, routes.issuer], [18302, routes.target]]) {
  createServer(client => {
    const remote = createConnection(destination);
    client.on("error", () => remote.destroy());
    remote.on("error", () => client.destroy());
    client.pipe(remote).pipe(client);
  }).listen(port, "127.0.0.1");
}
