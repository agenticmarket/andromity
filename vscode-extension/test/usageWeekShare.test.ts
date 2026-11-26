import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as vm from "node:vm";
import { getUsageScript } from "../src/panels/usage/usageScript.js";
import { getChatClientScript } from "../src/providers/chatview/chatClientScript.js";
import { getShareCanvasScript } from "../src/shareImage/shareCanvasScript.js";
import { weekFixture } from "./helpers/weekCardPage.js";
import { pngDataUrl } from "./helpers/pngFixture.js";

const Module = require("module");
const originalRequire = Module.prototype.require;
let saveTarget: unknown = { path: "/week.png" };
let savedAs = "";
let saved: Buffer | undefined;
const features: string[] = [];
const mockVscode = {
  Uri: { file: (path: string) => ({ path }), joinPath: () => ({ fsPath: "icon.svg" }) },
  workspace: { workspaceFolders: [{ uri: { fsPath: "/project" } }], fs: { writeFile: async (_uri: unknown, bytes: Buffer) => { saved = bytes; } } },
  window: { showSaveDialog: async (options: { defaultUri: { path: string } }) => { savedAs = options.defaultUri.path; return saveTarget; }, showErrorMessage: () => {}, showInformationMessage: () => {} },
  env: { clipboard: { writeText: async () => {} } },
};
Module.prototype.require = function (name: string) {
  return name === "vscode" ? mockVscode : originalRequire.apply(this, arguments);
};
const { SettingsPanel } = require("../src/panels/SettingsPanel.js");
const { setFeatureUsageClient, setFeatureUsageGate } = require("../src/telemetry/featureUsage.js");
Module.prototype.require = originalRequire;

function harness(data: Record<string, unknown> = {}) {
  const elements: Record<string, any> = {};
  const texts: string[] = [];
  const posts: any[] = [];
  const canvases: any[] = [];
  const context = {
    fillText: (value: string) => texts.push(value), fillRect: () => {}, drawImage: () => texts.push("LOGO DRAWN"),
    createLinearGradient: () => ({ addColorStop: () => {} }),
  };
  const element = (id: string) => elements[id] ||= {
    value: id === "usage-share-format" ? "square" : "week", checked: false, hidden: false,
    addEventListener: () => {}, innerHTML: "", textContent: "", disabled: false, complete: true, naturalWidth: 128,
    querySelector: () => null, querySelectorAll: () => [],
  };
  const sandbox = vm.createContext({
    usageData: data, currentUsageRange: "all", currentUsageScope: "global",
    formatTokens: (n: number) => String(n),
    vscode: { postMessage: (message: unknown) => posts.push(JSON.parse(JSON.stringify(message))) },
    document: {
      getElementById: element,
      createElement: () => { const canvas = { width: 0, height: 0, getContext: () => context, toDataURL: () => "data:image/png;base64,test" }; canvases.push(canvas); return canvas; },
    },
  });
  vm.runInContext(getUsageScript(), sandbox);
  return { sandbox, elements, texts, posts, element, canvases };
}

describe("Usage tab: This week's work card", () => {
  it("is offered in the share dialog, with a project-names box and a button on the tab", () => {
    const panel = Object.create(SettingsPanel.prototype);
    panel._panel = { webview: { cspSource: "vscode-webview:", asWebviewUri: () => "icon.svg" } };
    panel._extensionUri = { fsPath: "/extension" };
    panel._getNonce = () => "test";
    const html = panel._getHtmlForWebview();
    assert.ok(html.includes('<option value="week">This week\'s work</option>'));
    assert.ok(html.includes('id="usage-share-projects"'));
    assert.ok(html.includes('data-usage-share-kind="week"'));
    assert.ok(html.includes('id="setting-week-card-enabled"'));
    assert.ok(html.includes('update_week_card_setting'));
    for (const match of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) new vm.Script(match[1]);
  });

  it("asks the host for the week the first time it is chosen, and draws it when it arrives", async () => {
    const { sandbox, element, posts, texts } = harness();
    element("usage-share-kind").value = "week";
    await vm.runInContext("updateUsageSharePreview()", sandbox);
    assert.deepEqual(posts, [{ type: "fetch_week" }]);
    assert.equal(element("usage-share-save").disabled, true);
    assert.equal(element("usage-share-status").textContent, "Loading your week…");
    vm.runInContext("consumeUsageWeek(" + JSON.stringify({ success: true, ...weekFixture() }) + ")", sandbox);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(element("usage-share-save").disabled, false);
    assert.ok(texts.includes("This week's work."));
    assert.ok(texts.includes("19 of 21"));
    assert.ok(vm.runInContext("usageShareCaption", sandbox).startsWith("My week with Andromity (18–24 Nov 2026): 48 files changed"));
  });

  it("draws every format at its exact size and keeps names, titles and commands off the image", () => {
    const { sandbox, element, texts, canvases } = harness();
    vm.runInContext("usageWeek = " + JSON.stringify({ success: true, ...weekFixture({ biggest: { title: "LEAKED TITLE", files: 2, tests: "green", seconds: 5, project: "LEAKED PROJECT" }, risky_examples: ["LEAKED COMMAND"] }) }), sandbox);
    for (const format of ["square", "landscape", "story"]) {
      element("usage-share-format").value = format;
      const result = vm.runInContext("usageShareCanvas()", sandbox);
      assert.deepEqual([result.canvas.width, result.canvas.height], format === "story" ? [1080, 1920] : format === "landscape" ? [1200, 675] : [1080, 1080]);
    }
    assert.equal(canvases.length, 3);
    assert.equal(texts.filter((text) => text === "LOGO DRAWN").length, 3);
    assert.ok(texts.includes("github.com/agenticmarket/andromity"));
    assert.ok(texts.includes("Build your next idea with Andromity."));
    assert.ok(texts.includes("Numbers from receipts written by code, not by the AI."));
    assert.ok(!texts.join(" ").includes("LEAKED"));
    assert.ok(!texts.join(" ").includes("andromity-site"));
    element("usage-share-projects").checked = true;
    element("usage-share-format").value = "square";
    vm.runInContext("usageShareCanvas()", sandbox);
    assert.ok(texts.includes("agenticmarket-web  ·  andromity-site  ·  gateway"));
  });

  it("says there is nothing to share when the week has no receipts, instead of drawing zeros", async () => {
    const { sandbox, element, canvases } = harness();
    vm.runInContext("usageWeek = " + JSON.stringify({ success: true, ...weekFixture({ tasks: 0, files_changed: 0 }) }), sandbox);
    element("usage-share-kind").value = "week";
    await vm.runInContext("updateUsageSharePreview()", sandbox);
    assert.equal(canvases.length, 0);
    assert.equal(element("usage-share-save").disabled, true);
    assert.match(element("usage-share-status").textContent, /nothing to share/);
  });

  it("uses the same grid colours, levels and day counting as the home card", () => {
    const usage = vm.createContext({
      usageData: { daily_activity: { "2026-11-24": { tokens: 9, count: 1 } } },
      document: { getElementById: () => ({ addEventListener: () => {} }) }, vscode: {},
    });
    vm.runInContext(getUsageScript(), usage);
    const home = vm.createContext({});
    vm.runInContext(getShareCanvasScript(), home);
    assert.equal(vm.runInContext("JSON.stringify(usageColors)", usage), vm.runInContext("JSON.stringify(usageColors)", home));
    for (const [tokens, max] of [[0, 5], [1, 100], [50, 100], [100, 100]]) {
      assert.equal(vm.runInContext(`usageLevel(${tokens}, ${max})`, usage), vm.runInContext(`usageLevel(${tokens}, ${max})`, home));
    }
    const fromUsage = vm.runInContext("usageDays('week', new Date('2026-11-24T10:00:00Z')).map(d => d.key + ':' + d.tokens).join()", usage);
    const fromHome = vm.runInContext("shareDays({'2026-11-24': {tokens: 9, count: 1}}, 7, new Date('2026-11-24T10:00:00Z')).map(d => d.key + ':' + d.tokens).join()", home);
    assert.equal(fromUsage, fromHome);
  });

  it("the chat page and the Usage tab load the one shared module and never define it twice", () => {
    const chat = getChatClientScript("icon.svg", { currentSessionId: "", currentModel: "", currentProvider: "", currentMode: "safe", currentProfile: "builder", currentReasoning: "auto" });
    const usage = getUsageScript();
    for (const script of [chat, usage]) {
      assert.equal(script.split("function shareWeekCanvas(").length - 1, 1);
      assert.equal(script.split("const usageColors =").length - 1, 1);
      assert.equal(script.split("function usageGridSvg(").length - 1, 1);
    }
    assert.equal(usage.split("function usageShareCanvas(").length - 1, 1);
  });

  it("saves under a week file name through the same checked path, and counts it only when it was saved", async () => {
    const calls: string[] = [];
    setFeatureUsageClient({ call: async (_method: string, params: { feature: string }) => { calls.push(params.feature); } });
    setFeatureUsageGate(() => true);
    const image = pngDataUrl(1080, 1080);
    const panel = Object.create(SettingsPanel.prototype);
    const posts: any[] = [];
    panel._rpcClient = null;
    panel._panel = { webview: { postMessage: (message: unknown) => posts.push(message) } };
    await panel._handleMessage({ type: "export_usage_image", image, format: "story", kind: "week" });
    assert.match(savedAs, /andromity-week-story-\d{4}-\d{2}-\d{2}\.png$/);
    assert.ok(saved);
    assert.deepEqual(calls, ["week_card_share_saved"]);
    assert.equal(posts.at(-1).success, true);
    saved = undefined; saveTarget = undefined;
    await panel._handleMessage({ type: "export_usage_image", image, kind: "week" });
    assert.equal(saved, undefined);
    assert.equal(posts.at(-1).cancelled, true);
    assert.deepEqual(calls, ["week_card_share_saved"]);
    await panel._handleMessage({ type: "export_usage_image", image: "data:image/png;base64,AAAA", kind: "week" });
    assert.equal(posts.at(-1).success, false);
  });
});
