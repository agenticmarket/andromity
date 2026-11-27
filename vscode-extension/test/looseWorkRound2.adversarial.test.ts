// Round 2 independent adversarial tests for the "Allowed commands and domains" view, the forget_approval(s) host
// handler and the missing-repository prompt. Written to break them, not to confirm them.
//
// Properties defended
//   W1  A two-step confirmation cannot be completed by one double-click or by a held key: the second step needs a
//       deliberate second action on a button the person has had the chance to read.
//   W2  Re-rendering the list (a config refresh, a filter keystroke) never throws away where the keyboard was: focus
//       goes back to the same control, including the single Remove button.
//   W3  A Remove button always removes the row it sits in, whatever the filter, grouping or focus did to the markup.
//   W4  A removal that the engine refuses leaves the list as it was, says so, and does not block later removals.
//   W5  The prompt never tells the person to do something that collides with what the engine is still doing.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import * as vm from "node:vm";
import { MiniDocument, MiniElement, MiniEvent } from "./helpers/miniDom.js";

// ---- one vscode stub for both modules under test ---------------------------------------------------------------
interface Shown { text: string; args: unknown[] }
const rec = { info: [] as Shown[], warn: [] as Shown[], errors: [] as string[], choice: (): unknown => undefined };
const stub = {
  workspace: { isTrusted: true, workspaceFolders: [{ uri: { fsPath: "D:/test/workspace" } }], getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) },
  window: {
    showErrorMessage: (m: string) => { rec.errors.push(m); },
    showInformationMessage: (text: string, ...args: unknown[]) => { rec.info.push({ text, args }); return args.includes("Create repository") ? rec.choice() : undefined; },
    showWarningMessage: (text: string, ...args: unknown[]) => { rec.warn.push({ text, args }); return undefined; },
  },
  Uri: { joinPath: () => ({ fsPath: "icon.svg" }), parse: (value: string) => ({ toString: () => value }) },
};
const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
const originalLoad = loader._load;
loader._load = function (id, ...args) {
  return id === "vscode" ? stub : originalLoad.call(this, id, ...args);
};
const { SettingsPanel } = require("../src/panels/SettingsPanel.js");
const promptPath = require.resolve("../src/integrations/missingRepositoryPrompt.js");
function freshPrompt(): typeof import("../src/integrations/missingRepositoryPrompt.js") {
  delete require.cache[promptPath];
  return require(promptPath);
}

// ---- the webview script, run in a vm against MiniDom ----------------------------------------------------------
const source = readFileSync("src/panels/SettingsPanel.ts", "utf8");
const escapeSource = source.slice(source.indexOf("    function escapeHtml(str) {"), source.indexOf("    function formatTokens(n) {"));
const viewSource = source.slice(source.indexOf("    const approvalsView = "), source.indexOf("    function renderTrust() {"));
const handlersSource = source.slice(source.indexOf('    document.addEventListener("input", (e) => {'), source.indexOf('    window.addEventListener("focus"'));
assert.ok(escapeSource.length > 50 && viewSource.length > 500 && handlersSource.length > 500, "the webview source slices were found");

const TEXT_TYPES = new Set(["text", "search", "url", "tel", "password"]);
const proto = MiniElement.prototype as any;
Object.defineProperty(proto, "dataset", {
  configurable: true,
  get(this: MiniElement) {
    const el = this;
    return new Proxy({}, { get: (_t, key) => (typeof key === "string" ? el.getAttribute("data-" + key.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())) ?? undefined : undefined) });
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
proto.setSelectionRange = function (this: any, start: number, end: number) { this._selectionStart = start; this._selectionEnd = end; };

function build(config: unknown) {
  const posted: any[] = [];
  const doc = new MiniDocument('<div id="remembered-approvals-list"></div>');
  doc.activeElement = doc.body;
  const list = doc.getElementById("remembered-approvals-list")!;
  const attached = (el: MiniElement | null): boolean => { for (let e = el; e; e = e.parent) if (e === doc.documentElement) return true; return false; };
  const inner = Object.getOwnPropertyDescriptor(MiniElement.prototype, "innerHTML")!;
  Object.defineProperty(list, "innerHTML", {
    configurable: true,
    get: () => inner.get!.call(list),
    set: (html: string) => {
      inner.set!.call(list, html);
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
  const rows = () => all("tbody tr").map((r) => r.querySelector("code")!.textContent);
  const search = () => list.querySelector("#approvals-search")!;
  return { doc, list, posted, context, render, setView, all, byAction, rows, search };
}

const config = {
  allowed_commands: ["npm a", "npm b", "ls"],
  allowed_command_info: [{ value: "npm a", risk: "scripts", tool: "npm" }, { value: "npm b", risk: "scripts", tool: "npm" }, { value: "ls", risk: "reads", tool: "ls" }],
};
const groupButton = (v: ReturnType<typeof build>, gid: string) => v.byAction("forget-group").find((b) => b.getAttribute("data-gid") === gid)!;
/** What a browser sends for the second click of a double-click: a click whose detail is 2. */
function secondClickOfADoubleClick(el: MiniElement) { el.dispatchEvent(new MiniEvent("click", { detail: 2 })); }

// ======================================================================================================================
describe("W1: the two-step confirmation is a deliberate act", () => {
  it("is not completed by the second click of a double-click on 'Remove all'", () => {
    const v = build(config);
    groupButton(v, "command:npm").click();
    assert.match(groupButton(v, "command:npm").textContent, /Confirm: remove 2/, "premise: the first click armed the button");
    secondClickOfADoubleClick(groupButton(v, "command:npm"));
    assert.deepEqual(v.posted, [], "a double-click removed two approvals without the person ever reading the confirmation");
  });

  it("is not completed by a double-click on a group of domains either", () => {
    const v = build({ allowed_commands: [], allowed_domains: ["a.example", "b.example", "c.example"] });
    const gid = v.byAction("forget-group")[0].getAttribute("data-gid")!;
    groupButton(v, gid).click();
    secondClickOfADoubleClick(groupButton(v, gid));
    assert.deepEqual(v.posted, []);
  });

  it("is not completed by a triple-click (clicks with detail 2 and 3) either", () => {
    const v = build(config);
    groupButton(v, "command:ls").click();
    for (const detail of [2, 3]) groupButton(v, "command:ls").dispatchEvent(new MiniEvent("click", { detail }));
    assert.deepEqual(v.posted, []);
  });
});

// ======================================================================================================================
describe("W2: focus survives a refresh of the list", () => {
  it("keeps the keyboard on the same single Remove button when the list is refreshed", () => {
    const v = build(config);
    v.setView({ groupBy: "none" });
    const target = v.byAction("forget-approval")[1];
    const value = target.getAttribute("data-value");
    (target as any).focus();
    v.render();
    const active = v.doc.activeElement as MiniElement;
    assert.equal(active.getAttribute("data-action"), "forget-approval", "focus fell back to the page");
    assert.equal(active.getAttribute("data-value"), value);
  });

  it("keeps the keyboard inside the list after a removal arrives, so the next entry can be removed without tabbing from the top", () => {
    const v = build(config);
    v.setView({ groupBy: "none" });
    const first = v.byAction("forget-approval")[0];
    (first as any).focus();
    first.click();
    v.render({ allowed_commands: ["npm b", "ls"], allowed_command_info: config.allowed_command_info.slice(1) });
    assert.ok(v.list.contains(v.doc.activeElement), "focus is on the page again, the person starts over from the top");
  });

  it("keeps the keyboard on the group's own Remove all after it is armed and the list is refreshed", () => {
    const v = build(config);
    (groupButton(v, "command:npm") as any).focus();
    groupButton(v, "command:npm").click();
    v.render();
    assert.equal((v.doc.activeElement as MiniElement).getAttribute("data-gid"), "command:npm");
  });
});

// ======================================================================================================================
describe("W3: a Remove button removes its own row", () => {
  it("sends the row's own entry after typing in the filter box, in every grouping and tab", () => {
    let seed = 20260512;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const pick = <T,>(items: T[]): T => items[Math.floor(rand() * items.length)];
    for (let round = 0; round < 120; round++) {
      const commands = Array.from({ length: 2 + Math.floor(rand() * 14) }, (_, i) => `${pick(["git", "npm", "ls", "make"])} ${pick(["a", "b", "run", "x y"])} ${i}`);
      const domains = Array.from({ length: Math.floor(rand() * 4) }, (_, i) => `${pick(["a", "b"])}${i}.example`);
      const v = build({
        allowed_commands: commands, allowed_domains: domains,
        allowed_command_info: commands.map((value) => ({ value, risk: pick(["code", "scripts", "changes", "reads"]), tool: value.split(" ")[0] })),
      });
      v.setView({ tab: pick(["all", "commands", "domains"]), groupBy: pick(["tool", "risk", "none"]) });
      const filter = pick(["", "git", "a", "1", "x", "run", "example"]);
      (v.search() as any).focus();
      for (let n = 1; n <= filter.length; n++) v.search().type_(filter.slice(0, n));
      const shown = v.rows();
      const buttons = v.byAction("forget-approval");
      assert.equal(buttons.length, shown.length);
      buttons.forEach((button, i) => button.click());
      assert.deepEqual(v.posted.map((m) => m.value), shown, `filter ${JSON.stringify(filter)}`);
    }
  });

  it("keeps a row's button tied to the row after the filter box was focused and a refresh arrived mid-typing", () => {
    const v = build({ allowed_commands: ["git a", "git b", "ls"], allowed_command_info: [] });
    (v.search() as any).focus();
    v.search().type_("git");
    v.render({ allowed_commands: ["ls", "git a", "git b", "git c"], allowed_command_info: [] });
    const shown = v.rows();
    assert.deepEqual(shown, ["git a", "git b", "git c"]);
    v.byAction("forget-approval")[2].click();
    assert.deepEqual(v.posted, [{ type: "forget_approval", kind: "command", value: "git c" }]);
  });
});

// ======================================================================================================================
function hostHarness(initial: { allowed_commands: string[] }, options: { failSet?: number } = {}) {
  const lists: any = JSON.parse(JSON.stringify(initial));
  const calls: Array<{ method: string; params: any }> = [];
  let sets = 0;
  let refreshes = 0;
  const panel = Object.create(SettingsPanel.prototype);
  panel._rpcClient = {
    call: (method: string, params: any) => {
      calls.push({ method, params });
      return (async () => {
        await Promise.resolve();
        if (method === "config.get") return JSON.parse(JSON.stringify({ config: {}, ...lists }));
        if (method === "config.set") {
          sets++;
          if (options.failSet && sets <= options.failSet) throw new Error("config could not be written");
          lists[params.key] = params.value;
        }
        return { success: true };
      })();
    },
  };
  panel._panel = { webview: { postMessage: () => {} } };
  panel.loadData = async () => { refreshes++; };
  return { panel, lists, calls, refreshes: () => refreshes };
}

describe("W4: a refused removal", () => {
  it("leaves the list untouched, tells the person, reloads the view and does not block the next removal", async () => {
    rec.errors.length = 0;
    const h = hostHarness({ allowed_commands: ["a", "b", "c"] }, { failSet: 1 });
    await h.panel._handleMessage({ type: "forget_approval", kind: "command", value: "a" });
    assert.deepEqual(h.lists.allowed_commands, ["a", "b", "c"]);
    assert.match(rec.errors.join("\n"), /Could not remove the remembered approval: config could not be written/);
    assert.ok(h.refreshes() >= 1, "the view must be reloaded so it shows the list as it really is");
    await h.panel._handleMessage({ type: "forget_approval", kind: "command", value: "b" });
    assert.deepEqual(h.lists.allowed_commands, ["a", "c"]);
  });

  it("serialises a failing bulk removal and a single one that were sent together", async () => {
    rec.errors.length = 0;
    const h = hostHarness({ allowed_commands: ["a", "b", "c", "d"] }, { failSet: 1 });
    await Promise.all([
      h.panel._handleMessage({ type: "forget_approvals", kind: "command", values: ["a", "b"] }),
      h.panel._handleMessage({ type: "forget_approval", kind: "command", value: "c" }),
    ]);
    assert.deepEqual(h.lists.allowed_commands, ["a", "b", "d"], "the first removal failed, the second must still have run on the list as it was");
  });
});

// ======================================================================================================================
describe("W5: the repository prompt does not send the person into a collision", () => {
  const FOLDER = process.platform === "win32" ? "D:\\work\\round2-project" : "/work/round2-project";
  const state = () => {
    const store = new Map<string, unknown>();
    return { get: (key: string, fallback?: unknown) => (store.has(key) ? store.get(key) : fallback), update: async (key: string, value: unknown) => { store.set(key, value); } } as any;
  };

  it("does not tell the person to run git init when the engine call timed out, because the engine may still be creating the repository", async () => {
    rec.info.length = 0;
    rec.warn.length = 0;
    const { offerRepository, CREATE } = freshPrompt();
    rec.choice = () => CREATE;
    const client = { call: async () => { throw new Error("RPC timeout (120000ms) for method: git.init_repository"); } };
    await offerRepository(client as any, FOLDER, state());
    assert.equal(rec.warn.length, 1);
    assert.doesNotMatch(rec.warn[0].text, /run git init/i,
      "the engine keeps staging the folder after the client gave up; a second git init by hand races it, and the engine's failure cleanup deletes the whole .git directory");
  });

  it("gives a refusal by the engine as it is worded, not the generic text that blames Git", async () => {
    rec.warn.length = 0;
    const { offerRepository, CREATE } = freshPrompt();
    rec.choice = () => CREATE;
    const client = { call: async () => ({ success: false, error: "Andromity won't create a repository in your home folder or a drive root. Open a project folder instead." }) };
    await offerRepository(client as any, FOLDER, state());
    assert.match(rec.warn[0].text, /home folder or a drive root/);
  });
});
