// Independent adversarial tests for the "Allowed commands and domains" view (Settings > Security) and the
// forget_approval / forget_approvals handlers. Written to break the view, not to pass it.
//
// Properties defended:
//   V1  entry text is always escaped and never becomes markup or an attribute
//   V2  hostile or malformed allowed_command_info never crashes rendering and never mislabels a command as a
//       domain/web entry or as harmless
//   V3  group keys never collide; a bulk removal sends exactly the entries shown in that group, one kind only
//   V4  the two-step confirm cannot be inherited by a different set of entries
//   V5  a value the user sees is the value a removal sends
//   V6  focus and keyboard restore never throw and never disturb unrelated controls
//   V7  forget_approvals can only narrow the list, whatever it is sent
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as vm from "node:vm";
import { MiniDocument, MiniElement, dangerousNodes } from "./helpers/miniDom.js";

const Module = require("module");
const originalRequire = Module.prototype.require;
const errors: string[] = [];
const mockVscode = {
  workspace: { isTrusted: true, workspaceFolders: [{ uri: { fsPath: "D:/test/workspace" } }], getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) },
  window: { showErrorMessage: (m: string) => { errors.push(m); }, showInformationMessage: async () => undefined, showWarningMessage: async () => undefined },
  Uri: { joinPath: () => ({ fsPath: "icon.svg" }), parse: (value: string) => ({ toString: () => value }) },
};
Module.prototype.require = function (name: string) {
  return name === "vscode" ? mockVscode : originalRequire.apply(this, arguments);
};
const { SettingsPanel } = require("../src/panels/SettingsPanel.js");
Module.prototype.require = originalRequire;

const source = readFileSync("src/panels/SettingsPanel.ts", "utf8");
const escapeSource = source.slice(source.indexOf("    function escapeHtml(str) {"), source.indexOf("    function formatTokens(n) {"));
const viewSource = source.slice(source.indexOf("    const approvalsView = "), source.indexOf("    function renderTrust() {"));
const handlersSource = source.slice(source.indexOf('    document.addEventListener("input", (e) => {'), source.indexOf('    window.addEventListener("focus"'));

assert.ok(escapeSource.length > 50 && viewSource.length > 500 && handlersSource.length > 500, "the webview source slices were found");

// ---- the parts of a browser that MiniDom does not model -------------------------------------------------------
const TEXT_TYPES = new Set(["text", "search", "url", "tel", "password"]);
const proto = MiniElement.prototype as any;
Object.defineProperty(proto, "dataset", {
  configurable: true,
  get(this: MiniElement) {
    const el = this;
    return new Proxy({}, {
      get: (_t, key) => (typeof key === "string" ? el.getAttribute("data-" + key.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())) ?? undefined : undefined),
    });
  },
});
proto.focus = function (this: MiniElement) { this.ownerDocument.activeElement = this; };
for (const name of ["selectionStart", "selectionEnd"]) {
  Object.defineProperty(proto, name, {
    configurable: true,
    get(this: any) {
      if (this.tagName !== "INPUT" && this.tagName !== "TEXTAREA") return undefined;
      if (this.tagName === "INPUT" && !TEXT_TYPES.has(this.type)) return null;
      return this["_" + name] ?? this.value.length;
    },
  });
}
proto.setSelectionRange = function (this: any, start: number, end: number) {
  if (this.tagName === "INPUT" && !TEXT_TYPES.has(this.type)) throw new Error("InvalidStateError: this input type has no selection");
  this._selectionStart = start;
  this._selectionEnd = end;
};

interface BuildOptions { browserParse?: boolean; body?: string }

function build(config: unknown, options: BuildOptions = {}) {
  const posted: any[] = [];
  const raw: string[] = [];
  const doc = new MiniDocument((options.body ?? "") + '<div id="remembered-approvals-list"></div>');
  doc.activeElement = doc.body;
  const list = doc.getElementById("remembered-approvals-list")!;
  const attached = (el: MiniElement | null): boolean => { for (let e = el; e; e = e.parent) if (e === doc.documentElement) return true; return false; };
  const inner = Object.getOwnPropertyDescriptor(MiniElement.prototype, "innerHTML")!;
  Object.defineProperty(list, "innerHTML", {
    configurable: true,
    get: () => inner.get!.call(list),
    set: (html: string) => {
      raw.push(html);
      inner.set!.call(list, options.browserParse ? html.replace(/\r\n?/g, "\n").replace(/\0/g, "\uFFFD") : html);
      if (doc.activeElement && !attached(doc.activeElement)) doc.activeElement = doc.body;
    },
  });
  const documentShim = {
    getElementById: (id: string) => doc.getElementById(id),
    querySelector: (s: string) => doc.querySelector(s),
    querySelectorAll: (s: string) => doc.querySelectorAll(s),
    addEventListener: (type: string, fn: (e: unknown) => void) => doc.documentElement.addEventListener(type, fn),
    get activeElement() { return doc.activeElement; },
  };
  const context: any = vm.createContext({ document: documentShim, currentConfig: config, vscode: { postMessage: (m: unknown) => posted.push(JSON.parse(JSON.stringify(m))) } });
  vm.runInContext(escapeSource + viewSource + handlersSource + "\nrenderRememberedApprovals();", context, { timeout: 30000 });

  const render = (next?: unknown) => {
    if (next !== undefined) context.currentConfig = next;
    vm.runInContext("renderRememberedApprovals()", context, { timeout: 30000 });
  };
  const setView = (patch: { tab?: string; groupBy?: string; q?: string }) => {
    Object.assign(context, { __patch: patch });
    vm.runInContext("Object.assign(approvalsView, __patch); approvalsView.open = new Map(); approvalsView.confirm = '';", context);
    render();
  };
  const all = (selector: string) => list.querySelectorAll(selector);
  const byAction = (action: string) => all("[data-action]").filter((el) => el.getAttribute("data-action") === action);
  const groups = () => all(".ap-group").map((g) => ({
    el: g,
    title: g.querySelector(".ap-gname")!.textContent,
    gid: g.querySelector('[data-action="approvals-toggle"]')!.getAttribute("data-gid")!,
    removeAll: g.querySelector('[data-action="forget-group"]')!,
    rows: g.querySelectorAll("tbody tr").map((r) => r.querySelector("code")!.textContent),
  }));
  const rows = () => all("tbody tr").map((r) => r.querySelector("code")!.textContent);
  const search = () => list.querySelector("#approvals-search")!;
  const confirmState = () => vm.runInContext("approvalsView.confirm", context) as string;
  return { doc, list, posted, raw, context, render, setView, all, byAction, groups, rows, search, confirmState };
}

const WHITELIST = new Set(["class", "data-action", "data-kind", "data-value", "data-gid", "data-tab", "data-gb", "data-open", "aria-expanded", "aria-label", "id", "type", "placeholder", "value"]);
const TAGS = new Set(["DIV", "SPAN", "BUTTON", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "CODE", "INPUT", "I"]);

function assertInert(v: ReturnType<typeof build>, note = "") {
  assert.deepEqual(dangerousNodes(v.doc), [], note);
  for (const el of v.list.descendants()) {
    assert.ok(TAGS.has(el.tagName), `${note} unexpected element <${el.tagName}>`);
    for (const name of el.attributes.keys()) assert.ok(WHITELIST.has(name), `${note} unexpected attribute ${name} on <${el.tagName}>`);
  }
}

const PAYLOADS = [
  '"><img src=x onerror=alert(1)>', "'><script>alert(1)</script>", '" onmouseover="alert(1)', "' onfocus='alert(1)' autofocus='",
  "</code></td></tr></tbody></table></div><img src=x onerror=1>", "<!--", "-->", "<![CDATA[", "&lt;img src=x&gt;", "&#x22;&#34;&quot;", "&amp;amp;",
  "javascript:alert(1)", "data:text/html,<script>1</script>", "`${1+1}`", "{{constructor.constructor('alert(1)')()}}", "\\", '\\"', "%22%3E",
  "\u2028", "\u202e", "a  b", "  lead", "trail  ", "\t", "<svg onload=1>", "<a href=javascript:1>x</a>", "</div></div></div>", "<style>*{display:none}</style>",
  "\"'`<>&", "__proto__", "constructor", "toString", "hasOwnProperty", "0", "false", "null", "undefined", "NaN",
];

// ===========================================================================================================
describe("V1: every rendered attribute and text node is inert", () => {
  const modes: Array<{ tab: string; groupBy: string }> = [];
  for (const tab of ["all", "commands", "domains"]) for (const groupBy of ["tool", "risk", "none"]) modes.push({ tab, groupBy });

  it("keeps hostile entry text, tool names and domains out of the markup in every tab and grouping", () => {
    for (const payload of PAYLOADS) {
      const config = {
        allowed_commands: [payload, "ok"],
        allowed_domains: [payload],
        allowed_command_info: [{ value: payload, risk: "reads", tool: payload, exact: true }, { value: "ok", risk: "code", tool: payload, exact: false }],
      };
      const v = build(config);
      for (const mode of modes) {
        v.setView(mode);
        assertInert(v, `${JSON.stringify(payload)} ${mode.tab}/${mode.groupBy}`);
      }
    }
  });

  it("round-trips the value in data-value and aria-label exactly", () => {
    for (const payload of PAYLOADS) {
      const v = build({ allowed_commands: [payload], allowed_domains: [payload] });
      for (const el of v.byAction("forget-approval")) {
        assert.equal(el.getAttribute("data-value"), payload);
        assert.equal(el.getAttribute("aria-label"), "Stop always allowing " + payload);
      }
      assert.deepEqual(v.rows(), [payload, payload]);
    }
  });

  it("puts the filter text in the search box as a value, never as markup", () => {
    const v = build({ allowed_commands: ["a"], allowed_domains: ["b"] });
    for (const payload of PAYLOADS) {
      v.setView({ q: payload });
      assertInert(v, JSON.stringify(payload));
      assert.equal(v.search().getAttribute("value"), payload);
      assert.equal(v.search().value, payload);
    }
  });

  it("keeps group ids with quotes and angle brackets inside data-gid", () => {
    const v = build({ allowed_commands: ['x"><b>', "y"], allowed_command_info: [{ value: 'x"><b>', risk: "reads", tool: '"><img src=x onerror=1>' }, { value: "y", risk: "reads", tool: "y" }] });
    assertInert(v);
    assert.ok(v.groups().some((g) => g.gid === 'command:"><img src=x onerror=1>'));
  });

  it("renders a one-megabyte entry and a thousand-character tool without throwing", () => {
    const big = "a".repeat(1_000_000);
    const v = build({ allowed_commands: [big, "ls"], allowed_command_info: [{ value: "ls", risk: "reads", tool: "t".repeat(1000) }] });
    assert.equal(v.rows().length, 2);
    assert.equal(v.rows()[0].length, 1_000_000);
  });
});

// ===========================================================================================================
describe("V5: the value the user sees is the value a removal sends", () => {
  const parse = { browserParse: true };

  for (const [name, value] of [
    ["a quote and angle brackets", '<b onclick="x">&amp;'], ["a tab", "ls\t-la"], ["leading and trailing spaces", "  ls  "], ["U+2028", "ls\u2028x"], ["emoji", "echo \u{1F600}"],
  ] as Array<[string, string]>) {
    it(`single Remove sends ${name} unchanged`, () => {
      const v = build({ allowed_commands: [value] }, parse);
      v.byAction("forget-approval")[0].click();
      assert.deepEqual(v.posted, [{ type: "forget_approval", kind: "command", value }]);
    });
  }

  for (const [name, value] of [["a carriage return", "git add .\rgit commit"], ["CRLF", "git add .\r\ngit commit -m x"], ["a NUL", "ls\u0000-la"], ["a lone CR at the end of a line", "a\r"]] as Array<[string, string]>) {
    it(`single Remove sends ${name} unchanged (an HTML parser rewrites CR to LF and NUL to U+FFFD inside attributes)`, () => {
      const v = build({ allowed_commands: [value, "keep"] }, parse);
      const button = v.byAction("forget-approval").find((b) => b.getAttribute("data-value") !== "keep")!;
      button.click();
      assert.equal(v.posted.length, 1);
      assert.equal(v.posted[0].value, value, "the stored entry could never be removed with this value");
    });
  }

  it("bulk removal never depends on the DOM, so it carries CR and NUL exactly", () => {
    const values = ["a\r\nb", "c\u0000d", "e"];
    const v = build({ allowed_commands: values }, parse);
    v.setView({ groupBy: "risk" });
    const g = v.groups()[0];
    g.removeAll.click();
    v.groups()[0].removeAll.click();
    assert.deepEqual(v.posted, [{ type: "forget_approvals", kind: "command", values }]);
  });
});

// ===========================================================================================================
describe("V2: hostile or malformed allowed_command_info", () => {
  const labelOf = (v: ReturnType<typeof build>, value: string): string => {
    const row = v.all("tbody tr").find((r) => r.querySelector("code")!.textContent === value)!;
    assert.ok(row, `row for ${value}`);
    const pill = row.querySelector(".ap-pill");
    return pill ? pill.textContent : "";
  };

  it("survives info that is not an array of objects", () => {
    for (const info of [null, undefined, 5, "reads", true, {}, { length: 2, 0: { value: "ls", risk: "reads" } }, [[]], [null, undefined, 5, "x", []], [{ value: { toString: () => "ls" }, risk: "reads" }]]) {
      const v = build({ allowed_commands: ["ls", "rm -rf x"], allowed_command_info: info });
      assert.deepEqual(v.rows().sort(), ["ls", "rm -rf x"]);
      assert.doesNotMatch(v.list.textContent, /Read-only/);
    }
  });

  it("survives an own __proto__ key and prototype-named values in the engine's JSON", () => {
    const info = JSON.parse('[{"value":"__proto__","risk":"reads","tool":"__proto__"},{"__proto__":{"risk":"reads"},"value":"constructor"},{"value":"toString","risk":"toString"},{"value":"hasOwnProperty","risk":"hasOwnProperty","tool":"constructor"}]');
    const v = build({ allowed_commands: ["__proto__", "constructor", "toString", "hasOwnProperty"], allowed_command_info: info });
    assert.deepEqual(v.rows().sort(), ["__proto__", "constructor", "hasOwnProperty", "toString"]);
    assert.equal(labelOf(v, "constructor"), "Not classified");
    assert.equal(labelOf(v, "toString"), "Not classified");
    assert.equal(labelOf(v, "hasOwnProperty"), "Not classified");
    assert.equal(({} as any).risk, undefined, "no prototype pollution");
  });

  it("never lets a command take the Web label or a domain group, whatever risk or tool it claims", () => {
    for (const risk of ["web", "Web", "WEB", " web", "web ", "domain", "domains"]) {
      for (const tool of ["web", "Web domains", "domain:", ""]) {
        const v = build({ allowed_commands: ["x"], allowed_command_info: [{ value: "x", risk, tool, exact: false }] });
        assert.ok(!/(^|\s)Web(\s|$)/.test(labelOf(v, "x")), `${risk}/${tool}`);
        for (const g of v.groups()) assert.ok(g.gid.startsWith("command:"), g.gid);
        v.setView({ groupBy: "risk" });
        for (const g of v.groups()) assert.ok(g.gid.startsWith("command:"), g.gid);
      }
    }
  });

  it("does not trust a case or whitespace variant of a risk name", () => {
    for (const risk of ["READS", "Reads", " reads", "reads ", "reads\u0000", "re\u0061ds\u200b", "\u0072eads", "reads;"]) {
      const v = build({ allowed_commands: ["x"], allowed_command_info: [{ value: "x", risk }] });
      const text = labelOf(v, "x");
      if (risk === "\u0072eads") assert.equal(text, "Read-only", "that is the plain word");
      else assert.equal(text, "Not classified", JSON.stringify(risk));
    }
  });

  it("labels nothing Read-only when the info for a value conflicts with itself (a duplicate that claims something riskier)", () => {
    const v = build({
      allowed_commands: ["rm -rf build"],
      allowed_command_info: [{ value: "rm -rf build", risk: "reads", tool: "rm" }, { value: "rm -rf build", risk: "code", tool: "rm" }],
    });
    assert.notEqual(labelOf(v, "rm -rf build"), "Read-only", "the first claim wins, the riskier one is ignored");
  });

  it("labels nothing Read-only when two different tools are claimed for the same value", () => {
    const v = build({
      allowed_commands: ["x"],
      allowed_command_info: [{ value: "x", risk: "reads", tool: "ls" }, { value: "x", risk: "changes", tool: "rm" }],
    });
    assert.notEqual(labelOf(v, "x"), "Read-only");
  });

  it("does not match info to an entry that differs by whitespace, case or Unicode form", () => {
    const v = build({
      allowed_commands: ["ls", "ls ", " ls", "LS", "l\u0073", "ｌｓ"],
      allowed_command_info: [{ value: "ls\t", risk: "reads", tool: "ls" }, { value: "ls\u00a0", risk: "reads", tool: "ls" }],
    });
    assert.equal(v.all("tbody tr").filter((r) => r.querySelector(".ap-pill")!.textContent === "Read-only").length, 0);
  });

  it("only shows 'Exact text only' for the two risks the engine gives it to (code, and a lone version flag)", () => {
    for (const risk of ["scripts", "changes"]) {
      const v = build({ allowed_commands: ["x"], allowed_command_info: [{ value: "x", risk, tool: "x", exact: true }] });
      const match = v.all("td").filter((td) => td.getAttribute("class") === "ap-match").map((td) => td.textContent);
      assert.deepEqual(match.filter((m) => m === "Exact text only"), [], `${risk} + exact:true is a claim the enforcement never makes`);
    }
  });

  it("never reports a command as exact when exact is anything but the boolean true", () => {
    for (const exact of ["true", 1, "yes", [true], { a: 1 }, null]) {
      const v = build({ allowed_commands: ["py x.py"], allowed_command_info: [{ value: "py x.py", risk: "code", tool: "python", exact }] });
      assert.doesNotMatch(v.list.textContent, /Exact text only/);
    }
  });

  it("counts every command once in the summary even when the info list is huge and repeats values", () => {
    const info = Array.from({ length: 100_000 }, (_, i) => ({ value: i % 2 ? "a" : "b", risk: "reads", tool: "t" }));
    const v = build({ allowed_commands: ["a", "b", "c"], allowed_command_info: info });
    assert.match(v.list.querySelector(".ap-summary")!.textContent, /2 read-only/);
    assert.match(v.list.querySelector(".ap-summary")!.textContent, /1 not classified/);
  });

  it("does not let a tool name rename or merge the domain group in any grouping", () => {
    for (const tool of ["Web domains", "domain:", "~domains", "web", "domains"]) {
      const v = build({ allowed_commands: ["x"], allowed_domains: ["a.com"], allowed_command_info: [{ value: "x", risk: "reads", tool }] });
      const keys = v.groups().map((g) => g.gid);
      assert.equal(new Set(keys).size, keys.length, "group ids are unique");
      assert.equal(keys.filter((k) => k.startsWith("domain:")).length, 1);
      assert.ok(v.groups().find((g) => g.gid.startsWith("domain:"))!.rows.join() === "a.com");
    }
  });
});

// ===========================================================================================================
describe("V3: group ids and bulk removal", () => {
  const TOOLS = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "domain:", "command:", "command:git", "domain:command:x", "Web domains", "reads", "web", "git", "Git", "git ", "x y", "<b>", '"', "\u00a0", "0", "null", "undefined"];

  it("uses a distinct group for every distinct tool name, including names that look like keys or like the domain group", () => {
    const commands = TOOLS.map((_, i) => `cmd-${i}`);
    const v = build({
      allowed_commands: commands, allowed_domains: ["a.com", "b.com"],
      allowed_command_info: commands.map((value, i) => ({ value, risk: "reads", tool: TOOLS[i] })),
    });
    const groups = v.groups();
    assert.equal(groups.length, TOOLS.length + 1);
    assert.equal(new Set(groups.map((g) => g.gid)).size, groups.length);
    assert.equal(groups.reduce((n, g) => n + g.rows.length, 0), commands.length + 2);
    for (const g of groups) {
      v.byAction("forget-group").find((b) => b.getAttribute("data-gid") === g.gid)!.click();
      v.byAction("forget-group").find((b) => b.getAttribute("data-gid") === g.gid)!.click();
    }
    assert.equal(v.posted.length, groups.length);
    const sent = new Map<string, string[]>();
    for (const m of v.posted) sent.set(m.kind + ":" + m.values.join("|"), m.values);
    for (const g of groups) {
      const kind = g.gid.startsWith("domain:") ? "domain" : "command";
      assert.ok(v.posted.some((m) => m.kind === kind && JSON.stringify(m.values) === JSON.stringify([...new Set(g.rows)])), `group ${g.gid} sent its own rows only`);
    }
    const domainMessages = v.posted.filter((m) => m.kind === "domain");
    assert.equal(domainMessages.length, 1);
    assert.deepEqual(domainMessages[0].values, ["a.com", "b.com"]);
  });

  it("sends exactly what each group shows, for random configurations, tabs, groupings and filters", () => {
    let seed = 7;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const pick = <T,>(items: T[]): T => items[Math.floor(rand() * items.length)];
    const RISKS = ["code", "scripts", "changes", "reads", "inactive", "unknown", "web", "bogus", 5, null];
    for (let round = 0; round < 150; round++) {
      const commands = Array.from({ length: 1 + Math.floor(rand() * 30) }, (_, i) => pick(["git ", "npm ", "x", "Y", "run ", "a b "]) + i % 7);
      const domains = Array.from({ length: Math.floor(rand() * 5) }, () => pick(["a.com", "b.org", "x", "git 1", "A.COM"]));
      const info = commands.map((value) => ({ value, risk: pick(RISKS), tool: pick(TOOLS), exact: rand() > 0.5 }));
      const v = build({ allowed_commands: commands, allowed_domains: domains, allowed_command_info: info });
      const q = pick(["", "", "git", "1", "x", "A.", "zzz"]);
      v.setView({ tab: pick(["all", "commands", "domains"]), groupBy: pick(["tool", "risk", "none"]), q });
      const needle = q.trim().toLowerCase();
      const visibleCommands = v.context && (JSON.parse(JSON.stringify(v.all("tbody tr").map((r) => r.querySelector("code")!.textContent))) as string[]);
      const before = v.groups();
      for (const g of before) {
        for (const row of g.rows) if (needle) assert.ok(row.toLowerCase().includes(needle), `${row} is shown although the filter is ${q}`);
        const start = v.posted.length;
        v.byAction("forget-group").find((b) => b.getAttribute("data-gid") === g.gid)!.click();
        v.byAction("forget-group").find((b) => b.getAttribute("data-gid") === g.gid)!.click();
        assert.equal(v.posted.length, start + 1, `${g.gid} sends one message`);
        const message = v.posted[start];
        assert.equal(message.type, "forget_approvals");
        assert.equal(message.kind, g.gid.startsWith("domain:") ? "domain" : "command", "one kind only");
        assert.deepEqual([...message.values].sort(), [...new Set(g.rows)].sort(), `${g.gid} sends what it shows`);
      }
      assert.ok(visibleCommands !== undefined);
    }
  });

  it("every visible entry belongs to exactly one group", () => {
    const commands = ["a 1", "a 2", "b 1", "b 2", "c"];
    const v = build({ allowed_commands: commands, allowed_domains: ["a.com"], allowed_command_info: commands.map((value) => ({ value, risk: "reads", tool: value.split(" ")[0] })) });
    for (const groupBy of ["tool", "risk"]) {
      v.setView({ groupBy });
      assert.deepEqual(v.groups().flatMap((g) => g.rows).sort(), [...commands, "a.com"].sort());
    }
  });

  it("sends a duplicated entry once, and removes every copy because the panel matches by value", () => {
    const v = build({ allowed_commands: ["ls", "ls", "ls"], allowed_command_info: [{ value: "ls", risk: "reads", tool: "ls" }] });
    v.byAction("forget-group")[0].click();
    v.byAction("forget-group")[0].click();
    assert.deepEqual(v.posted, [{ type: "forget_approvals", kind: "command", values: ["ls"] }]);
  });

  it("a filtered group's confirm button says how many it will remove, not how many exist", () => {
    const v = build({ allowed_commands: ["npm a", "npm b", "npm c"], allowed_command_info: ["a", "b", "c"].map((s) => ({ value: "npm " + s, risk: "scripts", tool: "npm" })) });
    v.setView({ q: "npm a" });
    assert.match(v.byAction("forget-group")[0].textContent, /Remove all 1$/);
  });

  it("ignores a stale or invented group id without throwing or sending anything", () => {
    const v = build({ allowed_commands: ["ls"], allowed_command_info: [{ value: "ls", risk: "reads", tool: "ls" }] });
    for (const gid of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "", "command:", "domain:", "command:gone", "command:ls\u0000"]) {
      const stale = v.doc.createElement("button");
      stale.setAttribute("data-action", "forget-group");
      stale.setAttribute("data-gid", gid);
      assert.doesNotThrow(() => {
        vm.runInContext("handleApprovalsAction('forget-group', __el)", Object.assign(v.context, { __el: stale }));
        vm.runInContext("handleApprovalsAction('forget-group', __el)", v.context);
      }, `gid ${JSON.stringify(gid)}`);
      assert.equal(v.posted.length, 0, `gid ${JSON.stringify(gid)}`);
      assert.equal(v.confirmState(), "", `gid ${JSON.stringify(gid)} must not arm a confirmation`);
    }
  });

  it("toggling or expanding a stale group id does not throw", () => {
    const v = build({ allowed_commands: ["ls"] });
    for (const action of ["approvals-toggle", "approvals-expand", "approvals-tab", "approvals-group", "approvals-unknown", "forget-approval"]) {
      for (const gid of ["__proto__", "constructor", "", "nope"]) {
        const el = v.doc.createElement("button");
        el.setAttribute("data-gid", gid);
        el.setAttribute("data-tab", gid);
        el.setAttribute("data-gb", gid);
        el.setAttribute("data-open", gid);
        if (action === "forget-approval") continue;
        assert.doesNotThrow(() => vm.runInContext(`handleApprovalsAction(${JSON.stringify(action)}, __el)`, Object.assign(v.context, { __el: el })), `${action} ${gid}`);
      }
    }
    const view = JSON.parse(vm.runInContext("JSON.stringify({tab: approvalsView.tab, groupBy: approvalsView.groupBy})", v.context));
    assert.deepEqual(view, { tab: "all", groupBy: "tool" }, "an invalid tab or grouping is ignored");
  });
});

// ===========================================================================================================
describe("V4: the two-step confirm", () => {
  const config = (extra: string[] = []) => ({
    allowed_commands: ["npm a", "npm b", ...extra, "ls"],
    allowed_command_info: [...["npm a", "npm b", ...extra].map((value) => ({ value, risk: "scripts", tool: "npm" })), { value: "ls", risk: "reads", tool: "ls" }],
  });
  const gidButton = (v: ReturnType<typeof build>, gid: string) => v.byAction("forget-group").find((b) => b.getAttribute("data-gid") === gid)!;

  it("needs two clicks, and one click on another group does not confirm the first", () => {
    const v = build(config());
    gidButton(v, "command:npm").click();
    gidButton(v, "command:ls").click();
    assert.equal(v.posted.length, 0);
    assert.equal(v.confirmState(), "command:ls");
    assert.match(gidButton(v, "command:npm").textContent, /^Remove all 2$/);
    gidButton(v, "command:ls").click();
    assert.deepEqual(v.posted, [{ type: "forget_approvals", kind: "command", values: ["ls"] }]);
  });

  it("is dropped by typing in the filter, a tab, a grouping, a toggle, Expand all and a single Remove (through the real handlers)", () => {
    const actions: Array<(v: ReturnType<typeof build>) => void> = [
      (v) => v.search().type_("n"),
      (v) => v.byAction("approvals-tab")[1].click(),
      (v) => v.byAction("approvals-group")[1].click(),
      (v) => v.byAction("approvals-toggle")[0].click(),
      (v) => v.byAction("approvals-expand")[0].click(),
      (v) => v.byAction("forget-approval")[0].click(),
    ];
    actions.forEach((act, i) => {
      const v = build(config());
      gidButton(v, "command:npm").click();
      assert.equal(v.confirmState(), "command:npm");
      act(v);
      assert.equal(v.confirmState(), "", `action ${i}`);
      assert.doesNotMatch(v.list.textContent, /Confirm: remove/, `action ${i}`);
    });
  });

  it("is not inherited by a group whose entries changed while it was armed", () => {
    const v = build(config());
    gidButton(v, "command:npm").click();
    assert.match(gidButton(v, "command:npm").textContent, /Confirm: remove 2/);
    v.render(config(["npm publish"]));
    assert.doesNotMatch(v.list.textContent, /Confirm: remove/, "an engine refresh added an entry the user never saw when they armed the button");
  });

  it("is not inherited by a group that disappeared and came back", () => {
    const v = build(config());
    gidButton(v, "command:npm").click();
    v.render({ allowed_commands: ["ls"], allowed_command_info: [{ value: "ls", risk: "reads", tool: "ls" }] });
    v.render(config(["npm publish"]));
    assert.doesNotMatch(v.list.textContent, /Confirm: remove/, "a brand new group must start un-armed");
  });

  it("posts once however many times the confirmed button is clicked before the page refreshes", () => {
    const v = build(config());
    const first = gidButton(v, "command:npm");
    first.click();
    const second = gidButton(v, "command:npm");
    second.click();
    for (let i = 0; i < 5; i++) second.click();
    assert.equal(v.posted.length, 1);
  });

  it("re-arms rather than removing when a refresh re-creates the button after the confirm was sent", () => {
    const v = build(config());
    gidButton(v, "command:npm").click();
    gidButton(v, "command:npm").click();
    assert.equal(v.posted.length, 1);
    v.render();
    gidButton(v, "command:npm").click();
    assert.equal(v.posted.length, 1, "the next click only arms");
    assert.equal(v.confirmState(), "command:npm");
  });

  it("an armed confirmation on one tab is not carried over to the same group name on another tab", () => {
    const v = build({ allowed_commands: ["x"], allowed_domains: ["x"], allowed_command_info: [{ value: "x", risk: "reads", tool: "" }] });
    const gid = v.groups()[0].gid;
    gidButton(v, gid).click();
    v.byAction("approvals-tab").find((b) => b.getAttribute("data-tab") === "domains")!.click();
    v.byAction("approvals-tab").find((b) => b.getAttribute("data-tab") === "all")!.click();
    assert.equal(v.posted.length, 0);
    assert.doesNotMatch(v.list.textContent, /Confirm: remove/);
  });
});

// ===========================================================================================================
describe("V6: focus and keyboard", () => {
  const config = { allowed_commands: ["npm a", "ls"], allowed_command_info: [{ value: "npm a", risk: "scripts", tool: "npm" }, { value: "ls", risk: "reads", tool: "ls" }] };
  const gidButton = (v: ReturnType<typeof build>, gid: string) => v.byAction("forget-group").find((b) => b.getAttribute("data-gid") === gid)!;

  it("puts focus back on the same group button after arming it", () => {
    const v = build(config);
    const button = gidButton(v, "command:ls");
    (button as any).focus();
    button.click();
    assert.equal(v.doc.activeElement, gidButton(v, "command:ls"));
    assert.notEqual(v.doc.activeElement, button, "the old node was replaced");
  });

  it("puts focus back on a tab and a grouping button", () => {
    const v = build(config);
    const tab = v.byAction("approvals-tab")[1];
    (tab as any).focus();
    tab.click();
    assert.equal(v.doc.activeElement!.getAttribute("data-tab"), "commands");
    const by = v.byAction("approvals-group")[2];
    (by as any).focus();
    by.click();
    assert.equal(v.doc.activeElement!.getAttribute("data-gb"), "none");
  });

  it("does not throw when the focused row disappears, and focus stays in the list on the filter box", () => {
    const v = build(config);
    v.setView({ groupBy: "none" });
    const remove = v.byAction("forget-approval")[0];
    (remove as any).focus();
    assert.doesNotThrow(() => v.render({ allowed_commands: [] }));
    assert.equal(v.doc.activeElement, v.search());
  });

  it("does not throw when the focused group vanishes behind a filter", () => {
    const v = build(config);
    const button = gidButton(v, "command:npm");
    (button as any).focus();
    assert.doesNotThrow(() => v.setView({ q: "ls" }));
    assert.equal(v.doc.activeElement, v.doc.body);
  });

  it("does not throw when document.activeElement is null or something without attributes", () => {
    const v = build(config);
    for (const active of [null, {}, { id: "x" }, { getAttribute: () => null }, v.doc.body]) {
      (v.doc as any).activeElement = active;
      assert.doesNotThrow(() => v.render(), String(active));
    }
  });

  it("keeps the caret in the filter box and the same text", () => {
    const v = build(config);
    const input = v.search();
    (input as any).focus();
    input.type_("np");
    const typed = v.search();
    assert.equal(typed.value, "np");
    assert.equal(v.doc.activeElement, typed, "focus follows the new input");
    assert.equal((typed as any).selectionStart, 2);
  });

  it("does not replace the filter box while the user types (an IME composition ends when its input is replaced)", () => {
    const v = build(config);
    const input = v.search();
    (input as any).focus();
    input.type_("n");
    assert.equal(v.search(), input, "the same input node must survive a keystroke");
  });

  it("does not disturb an unrelated input that has focus, its selection, or a field that cannot hold a selection", () => {
    const v = build(config, { body: '<input id="other" type="text"><input id="count" type="number"><div id="sel"></div>' });
    const other = v.doc.getElementById("other")!;
    other.value = "0123456789";
    (other as any).focus();
    (other as any).setSelectionRange(2, 6);
    v.render();
    assert.equal(v.doc.activeElement, other);
    assert.equal((other as any).selectionStart, 2);
    assert.equal((other as any).selectionEnd, 6, "a render triggered by a config refresh must not collapse the user's selection in another field");

    const count = v.doc.getElementById("count")!;
    (count as any).focus();
    assert.doesNotThrow(() => v.render());
    assert.equal(v.doc.activeElement, count);
  });

  it("keeps the keyboard path complete: every control is a real button or the filter input", () => {
    const v = build(config);
    for (const el of v.all("[data-action]")) assert.equal(el.tagName, "BUTTON", el.getAttribute("data-action")!);
    assert.equal(v.search().tagName, "INPUT");
    assert.equal(v.search().getAttribute("type"), "text");
    assert.ok(v.search().getAttribute("aria-label"));
    for (const el of v.all('[data-action="forget-approval"]')) assert.ok(el.getAttribute("aria-label"));
    for (const el of v.all('[data-action="approvals-toggle"]')) assert.ok(["true", "false"].includes(el.getAttribute("aria-expanded")!));
  });
});

// ===========================================================================================================
describe("performance", () => {
  function stub(config: unknown) {
    let html = "";
    const list = { get innerHTML() { return html; }, set innerHTML(v: string) { html = v; }, querySelectorAll: () => [] as unknown[] };
    const document = { getElementById: (id: string) => (id === "remembered-approvals-list" ? list : null), activeElement: null, addEventListener() {} };
    const context: any = vm.createContext({ document, currentConfig: config, vscode: { postMessage() {} } });
    vm.runInContext(escapeSource + viewSource, context);
    return { context, size: () => html.length, render: () => vm.runInContext("renderRememberedApprovals()", context, { timeout: 30000 }) };
  }
  const big = (n: number, tools: number) => {
    const commands = Array.from({ length: n }, (_, i) => `tool${i % tools} --flag ${i}`);
    return {
      allowed_commands: commands,
      allowed_domains: Array.from({ length: Math.min(500, n) }, (_, i) => `d${i}.example.com`),
      allowed_command_info: commands.map((value, i) => ({ value, risk: ["code", "scripts", "changes", "reads", "inactive"][i % 5], tool: `tool${i % tools}`, exact: i % 5 === 0 })),
    };
  };
  const time = (fn: () => void) => { const t = process.hrtime.bigint(); fn(); return Number(process.hrtime.bigint() - t) / 1e6; };

  it("renders 5000 entries in every grouping, with and without a filter, well inside a frame budget of seconds", () => {
    for (const tools of [1, 40, 5000]) {
      const v = stub(big(5000, tools));
      for (const groupBy of ["tool", "risk", "none"]) {
        for (const q of ["", "flag 4", "zzz"]) {
          Object.assign(v.context, { __patch: { groupBy, q } });
          vm.runInContext("Object.assign(approvalsView, __patch)", v.context);
          const ms = time(() => v.render());
          assert.ok(ms < 2500, `tools=${tools} groupBy=${groupBy} q=${JSON.stringify(q)} took ${ms.toFixed(0)}ms`);
        }
      }
    }
  });

  it("grows about linearly: eight times the entries costs far less than sixty-four times", () => {
    const sample = (n: number) => { const v = stub(big(n, n)); v.render(); return Math.min(...[0, 1, 2].map(() => time(() => v.render()))); };
    const small = Math.max(sample(500), 1);
    const large = sample(4000);
    assert.ok(large / small < 40, `500 -> ${small.toFixed(1)}ms, 4000 -> ${large.toFixed(1)}ms`);
  });

  it("produces output proportional to the entries (no quadratic markup)", () => {
    const a = stub(big(1000, 10)); a.render();
    const b = stub(big(8000, 10)); b.render();
    assert.ok(b.size() / a.size() < 12, `${a.size()} -> ${b.size()}`);
  });

  it("typing into the filter with 5000 entries stays responsive", () => {
    const v = stub(big(5000, 50));
    let worst = 0;
    for (const q of ["f", "fl", "fla", "flag", "flag ", "flag 1", "flag 12", "flag 123"]) {
      Object.assign(v.context, { __q: q });
      vm.runInContext("approvalsView.q = __q", v.context);
      worst = Math.max(worst, time(() => v.render()));
    }
    assert.ok(worst < 1500, `${worst.toFixed(0)}ms`);
  });
});

// ===========================================================================================================
function harness(initial: { allowed_commands?: unknown; allowed_domains?: unknown }, options: { failGet?: number; throwSync?: boolean; loadDataRejects?: boolean } = {}) {
  const lists: any = JSON.parse(JSON.stringify(initial));
  const calls: Array<{ method: string; params: any }> = [];
  let refreshes = 0;
  let gets = 0;
  const panel = Object.create(SettingsPanel.prototype);
  panel._rpcClient = {
    call: (method: string, params: any) => {
      calls.push({ method, params });
      if (options.throwSync && method === "config.get" && gets === 0) { gets++; throw new Error("sync failure"); }
      return (async () => {
        if (method === "config.get") {
          gets++;
          if (options.failGet && gets <= options.failGet) throw new Error("engine restarting");
          await Promise.resolve();
          return JSON.parse(JSON.stringify({ config: {}, ...lists }));
        }
        if (method === "config.set") { await Promise.resolve(); lists[params.key] = params.value; }
        return { success: true };
      })();
    },
  };
  panel._panel = { webview: { postMessage: () => {} } };
  panel.loadData = async () => { refreshes++; if (options.loadDataRejects) throw new Error("reload failed"); };
  return { panel, lists, calls, sets: () => calls.filter((c) => c.method === "config.set"), refreshes: () => refreshes };
}

describe("V7: forget_approvals", () => {
  const bulk = (kind: unknown, values: unknown) => ({ type: "forget_approvals", kind, values });

  it("removes entries whose text is an Object.prototype key, and only those", async () => {
    const names = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "isPrototypeOf"];
    const h = harness({ allowed_commands: [...names, "a"], allowed_domains: [...names] });
    await h.panel._handleMessage(bulk("command", ["constructor", "__proto__"]));
    assert.deepEqual(h.lists.allowed_commands, ["toString", "hasOwnProperty", "valueOf", "isPrototypeOf", "a"]);
    assert.deepEqual(h.lists.allowed_domains, names, "the other list is untouched");
  });

  it("matches NUL, CR, LF and Unicode exactly, never by normalisation or prefix", async () => {
    const list = ["a\u0000b", "a", "a\r\nb", "a\nb", "e\u0301", "\u00e9", "ls ", "ls", "LS"];
    const h = harness({ allowed_commands: list });
    await h.panel._handleMessage(bulk("command", ["a\u0000b", "a\r\nb", "e\u0301", "ls "]));
    assert.deepEqual(h.lists.allowed_commands, ["a", "a\nb", "\u00e9", "ls", "LS"]);
  });

  it("handles a payload of 200000 values against a list of 400000 in well under a few seconds", async () => {
    const list = Array.from({ length: 400_000 }, (_, i) => `cmd ${i}`);
    const h = harness({ allowed_commands: list });
    const values = list.slice(0, 400_000).filter((_, i) => i % 2 === 0);
    const started = Date.now();
    await h.panel._handleMessage(bulk("command", values));
    assert.ok(Date.now() - started < 5000);
    assert.equal(h.lists.allowed_commands.length, 200_000);
    assert.equal(h.lists.allowed_commands[0], "cmd 1");
  });

  it("never grows the list, however many unknown values it names", async () => {
    const h = harness({ allowed_commands: ["a"] });
    await h.panel._handleMessage(bulk("command", Array.from({ length: 1000 }, (_, i) => `new ${i}`)));
    assert.deepEqual(h.lists.allowed_commands, ["a"]);
  });

  it("serialises overlapping removals so none is lost, in any arrival order", async () => {
    for (const order of [[0, 1, 2, 3], [3, 2, 1, 0], [1, 3, 0, 2]]) {
      const h = harness({ allowed_commands: ["a", "b", "c", "d", "e", "f"] });
      const messages = [
        { type: "forget_approval", kind: "command", value: "a" },
        bulk("command", ["b", "c"]),
        bulk("command", ["c", "d"]),
        { type: "forget_approval", kind: "command", value: "f" },
      ];
      await Promise.all(order.map((i) => h.panel._handleMessage(messages[i])));
      assert.deepEqual(h.lists.allowed_commands, ["e"], JSON.stringify(order));
      assert.equal(h.sets().length, 4);
    }
  });

  it("a removal that fails does not block the ones queued behind it", async () => {
    errors.length = 0;
    const h = harness({ allowed_commands: ["a", "b", "c"] }, { failGet: 1 });
    const first = h.panel._handleMessage(bulk("command", ["a"]));
    const second = h.panel._handleMessage(bulk("command", ["b"]));
    await Promise.all([first, second]);
    assert.deepEqual(h.lists.allowed_commands, ["a", "c"], "the first failed, the second still ran");
    assert.match(errors[0], /Could not remove the remembered approval: engine restarting/);
  });

  it("a removal whose rpc call throws synchronously does not block the ones queued behind it", async () => {
    errors.length = 0;
    const h = harness({ allowed_commands: ["a", "b"] }, { throwSync: true });
    await Promise.all([h.panel._handleMessage(bulk("command", ["a"])), h.panel._handleMessage(bulk("command", ["b"]))]);
    assert.deepEqual(h.lists.allowed_commands, ["a"]);
    assert.match(errors[0], /sync failure/);
  });

  it("a reload that fails after a removal does not wedge the queue", async () => {
    errors.length = 0;
    const h = harness({ allowed_commands: ["a", "b", "c"] }, { loadDataRejects: true });
    await Promise.all([h.panel._handleMessage(bulk("command", ["a"])).catch(() => undefined), h.panel._handleMessage(bulk("command", ["b"])).catch(() => undefined)]);
    const third = await Promise.race([
      h.panel._handleMessage(bulk("command", ["c"])).catch(() => undefined).then(() => "done"),
      new Promise((resolve) => setTimeout(() => resolve("stuck"), 1500)),
    ]);
    assert.equal(third, "done");
    assert.deepEqual(h.lists.allowed_commands, []);
  });

  it("does nothing for a mixture message: a single type with values, a bulk type with value, a values array with a non-string", async () => {
    for (const message of [
      { type: "forget_approval", kind: "command", values: ["a"] },
      { type: "forget_approvals", kind: "command", value: "a" },
      { type: "forget_approvals", kind: "command", values: ["a", null] },
      { type: "forget_approvals", kind: "command", values: ["a", undefined] },
      { type: "forget_approvals", kind: "command", values: ["a", 1] },
      { type: "forget_approvals", kind: "command", values: new Set(["a"]) },
      { type: "forget_approvals", kind: "command", values: "a" },
      { type: "forget_approvals", kind: "Command", values: ["a"] },
      { type: "forget_approvals", kind: "command ", values: ["a"] },
      { type: "forget_approvals", kind: "domains", values: ["a"] },
      { type: "forget_approvals", kind: "", values: ["a"] },
      { type: "forget_approvals", kind: 0, values: ["a"] },
    ]) {
      const h = harness({ allowed_commands: ["a", "b"], allowed_domains: ["a"] });
      await h.panel._handleMessage(message);
      assert.equal(h.calls.length, 0, JSON.stringify(message));
    }
  });

  it("does not read the list twice or write when the engine answers with a shape it cannot use", async () => {
    for (const bad of [undefined, null, "a", 5, { a: 1 }, [["a"]].length]) {
      const h = harness({});
      h.panel._rpcClient.call = async (method: string) => (method === "config.get" ? { allowed_commands: bad } : { success: true });
      const writes: unknown[] = [];
      const original = h.panel._rpcClient.call;
      h.panel._rpcClient.call = async (method: string, params: unknown) => { if (method === "config.set") writes.push(params); return original(method, params); };
      await h.panel._handleMessage(bulk("command", ["a"]));
      assert.equal(writes.length, 0, JSON.stringify(bad));
    }
  });

  it("keeps a list it cannot read, even when the engine answers with an array-like object", async () => {
    const writes: unknown[] = [];
    const h = harness({});
    h.panel._rpcClient.call = async (method: string, params: unknown) => {
      if (method === "config.set") writes.push(params);
      return method === "config.get" ? { allowed_commands: { length: 1, 0: "a", filter: () => [] } } : { success: true };
    };
    await h.panel._handleMessage(bulk("command", ["a"]));
    assert.equal(writes.length, 0);
  });
});
