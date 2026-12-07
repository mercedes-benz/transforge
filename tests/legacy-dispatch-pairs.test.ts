// Tests legacy dispatch pairs.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { frozenDispatchProofs, frozenSvfForms } from "../src/checks/legacy-dispatch-pairs.ts";
import { bindJavaObligations, javaProofDiagnostic, svfFidelityReport, writeSvfFidelityReport } from "../src/engine/legacy-dispatch-revision.ts";
import { tempDir } from "./helpers.ts";

test("specialized obligations use the exact frozen selector and inherited dispatch guard", async () => {
  const root = tempDir("frozen-dispatch-proofs");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const file = "Actions.java";
  await writeFile(path.join(root, file), `package sample;
class Entry extends Base {
    public String first(Form form) { Runner.get().perform(new Page(), form); return "ok"; }
    public String print(Form form) { Runner.get().perform(new Print(), form); return "ok"; }
    public String edit(Form form) { Runner.get().perform(new Edit(), form); return "ok"; }
    public String start(Form form) { Runner.get().perform(new Start(), form); return "ok"; }
}
class Base {
    String dispatchMethod() {
        try { if (!Schedule.online()) return "closed"; return method.invoke(); } catch (Exception e) { return "fail"; }
    }
}
class Schedule {
    private static final Map<String,String> state = new HashMap<>();
    static boolean online() {
        Map<String,String> refreshed = null;
        refreshed = load();
        if (refreshed != null) { state.clear(); state.putAll(refreshed); }
        String status = state.get("R");
        return "1".equals(status);
    }
    static Map<String,String> load() {
        Map<String,String> values = new HashMap<>();
        Criteria criteria = new Criteria();
        List<State> states = StatePeer.doSelect(criteria, conn);
        for (State row : states) { values.put(row.getSystemId(), row.getEnabled()); }
        return values;
    }
}
class StatePeer extends BaseStatePeer {}
class BaseStatePeer {
    static final String TABLE_NAME = "ONLINE_STATUS", SYSTEM_ID = "ONLINE_STATUS.SYSTEM_ID", ENABLED = "ONLINE_STATUS.ENABLED";
    static List<State> doSelect(Criteria criteria, Connection connection) {
        return populateObjects(doSelectVillageRecords(criteria, connection));
    }
    static List doSelectVillageRecords(Criteria criteria, Connection connection) {
        addSelectColumns(criteria);
        return BasePeer.doSelect(criteria, connection);
    }
    static void addSelectColumns(Criteria criteria) {
        criteria.addSelectColumn(SYSTEM_ID);
        criteria.addSelectColumn(ENABLED);
    }
    static void populateObject(Record row, int offset, State state) {
        state.setSystemId(row.getValue(offset + 0).asString());
        state.setEnabled(row.getValue(offset + 1).asString());
    }
}
class State {
    private String systemId, enabled;
    String getSystemId() { return systemId; }
    String getEnabled() { return enabled; }
    void setSystemId(String value) { this.systemId = value; }
    void setEnabled(String value) { this.enabled = value; }
}
class Page { void perform(Form form) { form.setPage(1); } }
class Print { void perform(Form form) { printer.init(Mode.PRINT_PDF, "Report.xml"); } }
class Edit extends Command { void perform(Form form) {
    String[] sales = null;
    String company = form.getCompany();
    if (company.compareToIgnoreCase("ACME") == 0) {
        String[] key = {"3", form.getHiddenDate()};
        sales = key;
    } else {
        String[] key = {"4", form.getHiddenDate()};
        sales = key;
    }
    String[] first = {"1", form.getHiddenDate()};
    String[] second = {"2", form.getHiddenDate()};
    if (canModification(form, MasterPeer.TABLE_NAME, first)) {
        if (canModification(form, MasterPeer.TABLE_NAME, second)) {
            if (canModification(form, MasterPeer.TABLE_NAME, sales)) form.update();
        }
    }
} }
class Command { boolean canModification(Form form, String table, String[] keys) {
    String joined = "";
    for (int i = 0; i < keys.length; i++) joined = joined + keys[i] + "~";
    return LockPeer.doSelect().size() > 0;
} }
class MasterPeer extends MasterBasePeer {}
class MasterBasePeer { static final String TABLE_NAME = "MASTER"; }
class LockPeer { static final String TABLE_NAME = "LOCKS"; }
class Start { void perform(Form form) { form.setPage(StatePeer.doSelect().size()); } }
`);
  git("init", "-q");
  git("add", "--", file);
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "freeze");
  const commit = git("rev-parse", "HEAD"), blob = git("rev-parse", "HEAD:" + file);
  const pairs = ["first", "print", "edit", "start"].map((method, i) => ({
    id: String(i + 1).repeat(64), action: "sample.Entry", owner: "sample.Entry", method, source: { path: file, blob, line: 3 + i },
  }));
  await writeFile(path.join(root, file), "// working tree must not change proof selection");
  const result = await frozenDispatchProofs(root, commit, pairs, {
    dispatchMethod: "dispatchMethod", commandExecutor: "Runner", commandMethod: "perform",
    pdfMode: "PRINT_PDF", lockMethod: "canModification", tableRead: "doSelect",
  });
  assert.deepEqual([...result.values()].map(({ proof, prerequisites }) =>
    [proof?.kind, proof?.table, prerequisites.map(row => row.table)]), [
    ["session-only", undefined, ["ONLINE_STATUS"]], ["svf-pdf", undefined, ["ONLINE_STATUS"]],
    ["conditional-lock", "LOCKS", ["ONLINE_STATUS"]], ["void-form", undefined, ["ONLINE_STATUS"]],
  ]);
  assert.equal(result.get(pairs[0]!.id)?.prerequisites[0]?.source.line, 10);
  assert.deepEqual(result.get(pairs[0]!.id)?.prerequisites[0]?.predicate,
    { keyColumn: "SYSTEM_ID", keyValue: "R", valueColumn: "ENABLED", value: "1" });
  const claim = result.get(pairs[2]!.id)?.proof?.claim;
  assert.ok(claim);
  assert.equal(claim.path, file);
  assert.equal(claim.blob, blob);
  const actions = pairs.map(pair => ({ unit: pair.id, java: { key: pair.method, file }, api: { file: "client.ts", exportName: "run", route: "/route" } }));
  const review = { units: new Set([pairs[3]!.id]), warnings: [], invoked: new Map([[pairs[0]!.id, ["(/page, first) at Actions.java:3"]]]),
    obligations: new Map([...result].slice(0, 3)) };
  assert.ok(javaProofDiagnostic(actions[2], review, "conditional-lock").includes(`${file}:${claim.line}–${claim.endLine}`));
  const keys = result.get(pairs[2]!.id)?.proof?.keys;
  assert.ok(keys);
  assert.match(javaProofDiagnostic(actions[2], review, "conditional-lock"), /three claims on MASTER.*Categories: 1, 2, and 3.*ACME.*else 4/);
  assert.match(javaProofDiagnostic(actions[2], review, "conditional-lock"),
    /short-circuit claim calls.*queryForList\(sql, String\.class, tableId, key\).*owner\.equalsIgnoreCase/);
  assert.deepEqual(bindJavaObligations(actions, review, { pdf: "/v1/render" }).proofs, {
    first: "session-only", print: { kind: "svf-pdf", endpoint: "/v1/render" },
    edit: { kind: "conditional-lock", table: "LOCKS", keys: {
      tableId: "MASTER", dateGetter: "getHiddenDate", companyGetter: "getCompany", company: "ACME",
      categories: ["1", "2", "3", "4"], separator: "~", line: keys.line, endLine: keys.endLine,
    } },
  });
  assert.equal(bindJavaObligations(actions, { ...review, obligations: result }, {}).proofs.start, "void-form");
  assert.match(javaProofDiagnostic(actions[0], review, "prerequisite"), /ONLINE_STATUS \(Actions\.java:10\).*\(\/page, first\) at Actions\.java:3/);
});

test("SVF fidelity inventory uses frozen form callsites and never credits a template as passed", async () => {
  const run = tempDir("svf-forms");
  const root = path.join(run, "source");
  await mkdir(root);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  await writeFile(path.join(root, "Report.java"), `class Report {
    void render(PrintSVF report, String form) {
      // report.init(PrintSVF.PRINT_PDF, "", "Comment.xml", 1, "");
      report.init(PrintSVF.PRINT_PDF, "", "Missing" + ".xml", 1, "");
      report.init(PrintSVF.PRINT_PDF, "", "Tracked.xml", 1, "");
      report.init(PrintSVF.PRINT_PDF, "", form, 1, "");
    }
  }`);
  await writeFile(path.join(root, "Tracked.xml"), "<template/>");
  git("init", "--quiet");
  git("add", "--", "Report.java", "Tracked.xml");
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.test", "commit", "--quiet", "-m", "fixture");
  const commit = git("rev-parse", "HEAD");
  await writeFile(path.join(root, "Missing.xml"), "<not-frozen/>");
  const { forms, reviewRequired } = await frozenSvfForms(root, commit);
  assert.deepEqual(forms.map(({ id, template, sites }) => [id, template, sites[0]!.line]),
    [["Missing.xml", "not-tracked", 4], ["Tracked.xml", "tracked", 5]]);
  assert.deepEqual(reviewRequired.map(site => site.line), [6]);
  await writeSvfFidelityReport(run, commit, "e".repeat(64));
  const report = await readFile(path.join(run, svfFidelityReport), "utf8");
  assert.match(report, /Missing\.xml — DEFERRED/);
  assert.match(report, /Tracked\.xml — DEFERRED/);
  assert.doesNotMatch(report, /passed|Comment\.xml/i);
});
