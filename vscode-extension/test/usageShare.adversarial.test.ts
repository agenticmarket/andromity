import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as vm from "node:vm";
import { createHash } from "node:crypto";
import { getUsageScript } from "../src/panels/usage/usageScript.js";
import { weekFixture } from "./helpers/weekCardPage.js";

// Recorded by running the Usage tab's script as it was before the share canvas moved into shareImage/shareCanvasScript.ts.
const BEFORE_REFACTOR_CARDS: Record<string, string> = {
  "recap|square": "d4c80c08f600962fd83776ed",
  "recap|landscape": "3a9882e3f41fb126effd04ed",
  "recap|story": "10b56f713056e5cf5a228a5d",
  "activity|square": "5216ba2c107af9b81ae3cebc",
  "activity|landscape": "179c8efd0ec547490776969a",
  "activity|story": "fa053980c9efcf037d1dd053",
  "daily|square": "0fab34bb7522e4b204756e3f",
  "daily|landscape": "e50cad2c3dc3c82569edf8d6",
  "daily|story": "02c2c2820732dbf2bb525acb",
};
const BEFORE_REFACTOR_GRID = "98c69d5c6257bc41b3b224ca";
const FIXED = Date.parse("2026-11-24T10:00:00Z");

function drawCard(kind: string, format: string, range: string, scope: string, cost: boolean) {
  const ops: unknown[][] = [];
  class FakeDate extends Date {
    constructor(...args: any[]) {
      if (args.length === 0) super(FIXED);
      else super(...(args as [any]));
    }
    static now() { return FIXED; }
  }
  const state: Record<string, unknown> = {};
  const ctx: any = new Proxy(state, {
    get(target, prop) {
      if (prop === "fillText") return (...a: unknown[]) => ops.push(["fillText", ...a]);
      if (prop === "fillRect") return (...a: unknown[]) => ops.push(["fillRect", ...a, state.fillStyle]);
      if (prop === "drawImage") return (...a: unknown[]) => ops.push(["drawImage", a.slice(1)]);
      if (prop === "createLinearGradient") return (...a: unknown[]) => { ops.push(["grad", ...a]); return { addColorStop: (...b: unknown[]) => ops.push(["stop", ...b]) }; };
      return target[prop as string];
    },
    set(target, prop, value) { target[prop as string] = value; if (prop === "font") ops.push(["font", value]); return true; },
  });
  const elements: Record<string, any> = {};
  const el = (id: string) => (elements[id] ||= { value: "", checked: false, hidden: false, addEventListener() {}, complete: true, naturalWidth: 128, textContent: "", innerHTML: "" });
  el("usage-share-format").value = format;
  el("usage-share-kind").value = kind;
  el("usage-share-cost").checked = cost;
  const daily: Record<string, unknown> = {};
  for (let i = 0; i < 400; i++) {
    const day = new Date(FIXED - i * 86400000).toISOString().slice(0, 10);
    if (i % 3 !== 1) daily[day] = { tokens: (i * 7919) % 100000, count: 1 + (i % 4), cost: 0.01 * i };
  }
  const hourly = { "2026-11-24T04:00": { tokens: 5000, cost: 0.1, count: 2 }, "2026-11-24T09:00": { tokens: 12000, cost: 0.3, count: 1 } };
  const sandbox = vm.createContext({
    usageData: { daily_activity: daily, hourly_activity: hourly, total_tokens: 1234567, total_sessions: 321, total_cost_usd: 12.3456, sessions: [] },
    currentUsageRange: range, currentUsageScope: scope, formatTokens: (n: number) => String(n), Date: FakeDate,
    vscode: { postMessage() {} },
    document: { getElementById: el, createElement: () => ({ width: 0, height: 0, getContext: () => ctx, toDataURL: () => "x" }) },
  });
  vm.runInContext(getUsageScript(), sandbox);
  const result = vm.runInContext("usageShareCanvas()", sandbox);
  return { ops, size: [result.canvas.width, result.canvas.height], range: result.range, active: result.stats && result.stats.active };
}

describe("Usage tab adversarial: the existing share cards are drawn exactly as before the refactor", () => {
  it("recap, activity and daily cards in every format, range, scope and cost setting draw the same operations", () => {
    const hashes: Record<string, ReturnType<typeof createHash>> = {};
    for (const kind of ["recap", "activity", "daily"]) {
      for (const format of ["square", "landscape", "story"]) {
        for (const range of ["today", "week", "month", "all"]) {
          for (const scope of ["global", "project"]) {
            for (const cost of [false, true]) {
              (hashes[kind + "|" + format] ||= createHash("sha256")).update(JSON.stringify(drawCard(kind, format, range, scope, cost)));
            }
          }
        }
      }
    }
    const actual = Object.fromEntries(Object.entries(hashes).map(([key, hash]) => [key, hash.digest("hex").slice(0, 24)]));
    assert.deepEqual(actual, BEFORE_REFACTOR_CARDS);
  });

  it("the activity grid, its streak statistics and the daily bars are unchanged", () => {
    const daily: Record<string, unknown> = {};
    for (let i = 0; i < 400; i++) daily[new Date(FIXED - i * 86400000).toISOString().slice(0, 10)] = { tokens: (i * 7919) % 100000, count: i % 4, cost: i };
    const sandbox = vm.createContext({ usageData: { daily_activity: daily }, document: { getElementById: () => ({ addEventListener() {} }) }, vscode: {} });
    vm.runInContext(getUsageScript(), sandbox);
    const now = "new Date('2026-11-24T10:00:00Z')";
    const text = ["today", "week", "month", "all"].map((range) =>
      vm.runInContext(`usageGridSvg(usageDays('${range}', ${now}))`, sandbox) +
      vm.runInContext(`JSON.stringify(usageActivityStats(usageDays('${range}', ${now})))`, sandbox) +
      vm.runInContext(`JSON.stringify(usageBarSlots([], '${range}', ${now}).map(s=>[s.label,s.tokens,s.fullDate]))`, sandbox)).join("\n");
    assert.equal(createHash("sha256").update(text).digest("hex").slice(0, 24), BEFORE_REFACTOR_GRID);
  });
});

function usagePage() {
  const listeners: Record<string, Record<string, Array<(event: unknown) => void>>> = {};
  const elements: Record<string, any> = {};
  const posts: any[] = [];
  const element = (id: string) => (elements[id] ||= {
    id, value: id === "usage-share-format" ? "square" : "recap", checked: false, hidden: false, disabled: false, complete: true,
    naturalWidth: 128, textContent: "", innerHTML: "", src: "", dataset: {}, open: false,
    addEventListener(type: string, fn: (event: unknown) => void) { ((listeners[id] ||= {})[type] ||= []).push(fn); },
    showModal() { this.open = true; }, close() { this.open = false; }, querySelector: () => null, querySelectorAll: () => [],
  });
  const context = {
    fillText: () => {}, fillRect: () => {}, drawImage: () => {}, createLinearGradient: () => ({ addColorStop: () => {} }),
  };
  const sandbox = vm.createContext({
    usageData: {}, currentUsageRange: "all", currentUsageScope: "global", formatTokens: (n: number) => String(n),
    vscode: { postMessage: (message: unknown) => posts.push(JSON.parse(JSON.stringify(message))) },
    document: { getElementById: element, createElement: () => ({ width: 0, height: 0, getContext: () => context, toDataURL: () => "data:image/png;base64,test" }) },
  });
  vm.runInContext(getUsageScript(), sandbox);
  const openWeek = () => listeners["pane-usage"].click[0]({
    target: { closest: (selector: string) => (selector === "[data-usage-share-kind]" ? { dataset: { usageShareKind: "week" } } : null) },
  });
  const deliver = async (week: unknown) => { vm.runInContext("consumeUsageWeek(" + JSON.stringify(week) + ")", sandbox); await new Promise((resolve) => setImmediate(resolve)); };
  const fire = (id: string, type: string) => listeners[id][type][0]({});
  return { sandbox, element, posts, openWeek, deliver, fire, fetches: () => posts.filter((post) => post.type === "fetch_week").length };
}

describe("Usage tab adversarial: This week's work", () => {
  it("asks for the numbers again each time the dialog is opened, so a panel left open does not share an old week", async () => {
    const page = usagePage();
    page.openWeek();
    assert.equal(page.fetches(), 1);
    await page.deliver({ success: true, ...weekFixture() });
    page.element("usage-share-dialog").close();
    page.openWeek();
    assert.equal(page.fetches(), 2, "the second opening drew the week it fetched the first time");
  });

  it("a failed load is retried the next time, and a good one then draws", async () => {
    const page = usagePage();
    page.openWeek();
    await page.deliver({ success: false });
    assert.match(page.element("usage-share-status").textContent, /could not be loaded/);
    assert.equal(page.element("usage-share-save").disabled, true);
    page.openWeek();
    assert.equal(page.fetches(), 2);
    await page.deliver({ success: true, ...weekFixture() });
    assert.equal(page.element("usage-share-save").disabled, false);
    assert.equal(page.element("usage-share-status").textContent, "");
  });

  it("a week that arrives after the person switched to another card does not replace that card's preview", async () => {
    const page = usagePage();
    page.openWeek();
    page.element("usage-share-kind").value = "recap";
    const before = page.element("usage-share-preview").src;
    await page.deliver({ success: true, ...weekFixture() });
    assert.equal(page.element("usage-share-preview").src, before);
  });

  it("the project-names box and the cost box never both apply", async () => {
    const page = usagePage();
    page.openWeek();
    await page.deliver({ success: true, ...weekFixture() });
    assert.equal(page.element("usage-share-projects-label").hidden, false);
    assert.equal(page.element("usage-share-cost-label").hidden, true);
    page.element("usage-share-kind").value = "recap";
    await vm.runInContext("updateUsageSharePreview()", page.sandbox);
    assert.equal(page.element("usage-share-projects-label").hidden, true);
    assert.equal(page.element("usage-share-cost-label").hidden, false);
  });

  it("saving sends only the image, the format and the card kind, with no name or title in it", async () => {
    const page = usagePage();
    page.openWeek();
    await page.deliver({ success: true, ...weekFixture({ project_names: ["SECRET"], biggest: { title: "SECRET", files: 1, tests: "none", seconds: 1, project: "SECRET" } }) });
    page.fire("usage-share-save", "click");
    const saves = page.posts.filter((post) => post.type === "export_usage_image");
    assert.equal(saves.length, 1);
    assert.deepEqual(Object.keys(saves[0]).sort(), ["format", "image", "kind", "type"]);
    assert.equal(saves[0].kind, "week");
    assert.ok(!JSON.stringify(page.posts).includes("SECRET"));
  });
});
