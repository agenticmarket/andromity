import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pngBuffer, pngChunk } from "./helpers/pngFixture.js";
import { getWeekCardScript } from "../src/providers/weekCard/weekCardScript.js";
import { getChatClientScript } from "../src/providers/chatview/chatClientScript.js";

const globalSettings = new Map<string, unknown>();
const workspaceSettings = new Map<string, unknown>();
let airGap: Record<string, unknown> | undefined;
let saveTarget: unknown = { path: "/saved.png" };
let writes: Array<{ target: unknown; bytes: Buffer }> = [];
let saveDialogs: Array<{ defaultUri: { fsPath: string }; saveLabel: string }> = [];
const messages: string[] = [];
let clipboard: string | null = null;
let clipboardFails = false;

const mockVscode = {
  workspace: {
    workspaceFolders: [{ uri: { fsPath: "/project" } }],
    getConfiguration: () => ({
      inspect: (key: string) => (key === "airGap.enabled" ? airGap : undefined),
      get: (key: string, fallback: unknown) =>
        workspaceSettings.has(key) ? workspaceSettings.get(key) : globalSettings.has(key) ? globalSettings.get(key) : fallback,
      update: async (key: string, value: unknown, target: number) => { (target === 2 ? workspaceSettings : globalSettings).set(key, value); },
    }),
    fs: { writeFile: async (target: unknown, bytes: Buffer) => { writes.push({ target, bytes }); } },
  },
  window: {
    showInformationMessage: async (message: string) => { messages.push("info: " + message); },
    showWarningMessage: async (message: string) => { messages.push("warn: " + message); },
    showErrorMessage: async (message: string) => { messages.push("error: " + message); },
    showSaveDialog: async (options: { defaultUri: { fsPath: string }; saveLabel: string }) => { saveDialogs.push(options); return saveTarget; },
  },
  env: {
    clipboard: { writeText: async (text: string) => { if (clipboardFails) throw new Error("denied"); clipboard = text; } },
    machineId: "m", sessionId: "s",
  },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  Uri: { file: (fsPath: string) => ({ fsPath, path: fsPath }), joinPath: () => ({ fsPath: "icon.svg" }) },
};
const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
const originalLoad = loader._load;
loader._load = function (id, ...args) {
  return id === "vscode" ? mockVscode : originalLoad.call(this, id, ...args);
};
const { WeekCardController, WEEK_CARD_MESSAGES } = require("../src/providers/weekCard/weekCardController.js");
const { readWeek } = require("../src/providers/weekCard/weekData.js");
const { setFeatureUsageClient, setFeatureUsageGate, featureName } = require("../src/telemetry/featureUsage.js");
const { WEEK_CARD_FEEDBACK_KEY } = require("../src/engagement/weekCardFeedback.js");
const { WEEK_CARD_AUTO_OPEN_KEY } = require("../src/providers/weekCard/weekCardController.js");
const { MAX_FEEDBACK_LENGTH } = require("../src/engagement/feedbackSubmit.js");
const { shareImageName, decodeUsagePng } = require("../src/panels/usage/usageImage.js");
const { SettingsPanel } = require("../src/panels/SettingsPanel.js");
const { getWeekShareDialogHtml } = require("../src/providers/weekCard/weekCardHtml.js");
loader._load = originalLoad;

const SETTING = "home.weekCard";
const WEEK = {
  success: true, window: { start: "2026-11-18", end: "2026-11-24", days: 7 }, sessions: 3, tasks: 4, files_changed: 12, projects: 2,
  project_names: ["alpha", "beta"], lines_added: 100, lines_removed: 20, check_runs: 5, test_runs: 4, tasks_with_tests: 3,
  tasks_tests_green: 2, agent_seconds: 3600, plans_approved: 1, risky_stopped: 1, risky_examples: ["rm -rf build"], sensitive_kept: 0,
  biggest: { title: "Add sign-in", files: 6, tests: "green", seconds: 120, project: "alpha" },
  activity: { "2026-11-24": { tokens: 10, count: 1 } }, activity_days: 126, truncated: false,
};
const DOCUMENTED = [
  "week_card_shown", "week_card_slide_activity", "week_card_share_opened", "week_card_share_copied", "week_card_share_saved",
  "week_card_hidden", "week_card_enabled", "week_card_disabled", "week_card_rating_shown", "week_card_rating_off",
];

type Storage = {
  get: (key: string) => unknown;
  update: (key: string, value: unknown) => unknown;
};

function pngBytes(width = 1080, height = 1080, trailing: Buffer = Buffer.alloc(0)): Buffer {
  return Buffer.concat([pngBuffer(width, height), trailing]);
}
const dataUrl = (bytes: Buffer) => "data:image/png;base64," + bytes.toString("base64");

function setup(options: { rpc?: unknown; storage?: Record<string, unknown>; store?: Storage; week?: Record<string, unknown>; now?: () => Date } = {}) {
  const map = new Map<string, unknown>(Object.entries(options.storage ?? {}));
  const calls: Array<{ method: string; params: unknown }> = [];
  const rpc = options.rpc === undefined
    ? { call: async (method: string, params: unknown) => { calls.push({ method, params }); return structuredClone({ ...WEEK, ...(options.week ?? {}) }); } }
    : options.rpc;
  const context = {
    globalState: options.store ?? { get: (key: string) => map.get(key), update: async (key: string, value: unknown) => { map.set(key, value); } },
    extension: { packageJSON: { version: "0.2.28" } },
  };
  const controller = new WeekCardController(context, () => rpc, options.now);
  const posted: any[] = [];
  const post = (message: unknown) => posted.push(JSON.parse(JSON.stringify(message)));
  const send = (message: Record<string, unknown>) => controller.handleMessage(message, post);
  return { controller, calls, posted, post, send, map };
}

type Host = ReturnType<typeof setup>;

const asks = (t: Host) => t.posted.filter((message) => message.type === "week_card_feedback_state" && message.step === "ask").length;

/** What the page does when it has the numbers and shows the This week tab. */
async function loadAndShow(t: Host) {
  await t.send({ type: "week_card_load" });
  await t.send({ type: "week_card_week_shown" });
}

let features: string[] = [];
let feedbackSent: Array<{ url: string; body: any }> = [];
let feedbackOk = true;
const realFetch = globalThis.fetch;

beforeEach(() => {
  globalSettings.clear();
  workspaceSettings.clear();
  airGap = undefined;
  saveTarget = { path: "/saved.png" };
  writes = [];
  saveDialogs = [];
  messages.length = 0;
  clipboard = null;
  clipboardFails = false;
  features = [];
  feedbackSent = [];
  feedbackOk = true;
  setFeatureUsageClient({ call: async (_method: string, params: any) => { features.push(params.feature); return undefined; } });
  setFeatureUsageGate(() => true);
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    feedbackSent.push({ url, body: JSON.parse(init.body) });
    return { ok: feedbackOk };
  }) as unknown as typeof fetch;
});

describe("week card host adversarial: telemetry names", () => {
  for (const key of ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf"]) {
    it(`a page event named ${key} records nothing`, async () => {
      const t = setup();
      await t.send({ type: "week_card_event", event: key });
      assert.deepEqual(features, []);
    });
  }

  it("every telemetry name in the code is documented in TELEMETRY.md, and every documented name is in the code", () => {
    const ext = process.cwd().endsWith("vscode-extension") ? process.cwd() : join(process.cwd(), "vscode-extension");
    const doc = readFileSync(join(ext, "..", "TELEMETRY.md"), "utf8");
    const section = doc.slice(doc.indexOf("### Home card"), doc.indexOf("## Feedback you send"));
    const documented = [...new Set([...section.matchAll(/`(week_card_[a-z_]+)`/g)].map((m) => m[1]))].sort();
    const sources = ["src/providers/weekCard/weekCardController.ts", "src/panels/SettingsPanel.ts"].map((f) => readFileSync(join(ext, f), "utf8")).join("\n");
    const quoted = [...new Set([...sources.matchAll(/"(week_card_[a-z_]+)"/g)].map((m) => m[1]))];
    const pageTypes = new Set([...WEEK_CARD_MESSAGES, "week_card_config", "week_card_data", "week_card_feedback_state", "week_card_image_result", "week_card_caption_result"]);
    const inCode = quoted.filter((name) => !pageTypes.has(name)).sort();
    assert.deepEqual(inCode, documented);
    assert.deepEqual(documented, [...DOCUMENTED].sort());
    for (const name of DOCUMENTED) assert.equal(featureName(name), name, `${name} would be rewritten by the telemetry name filter`);
  });

  it("no usage-telemetry name or payload carries a number, project, title, command or file name from the card", async () => {
    const t = setup({ week: { project_names: ["secret-project"], risky_examples: ["rm -rf /secret"], biggest: { title: "Secret task", files: 2, tests: "green", seconds: 5, project: "secret-project" } } });
    await loadAndShow(t);
    await t.send({ type: "week_card_event", event: "slide_activity" });
    await t.send({ type: "week_card_event", event: "share_opened" });
    await t.send({ type: "week_card_save_image", image: dataUrl(pngBytes()), format: "story" });
    await t.send({ type: "week_card_copy_caption", caption: "My week with Andromity: 12 files changed" });
    await t.send({ type: "week_card_feedback_never" });
    await t.send({ type: "week_card_hide" });
    assert.ok(features.length >= 8, features.join(","));
    for (const name of ["week_card_shown", "week_card_rating_shown", "week_card_rating_off"]) assert.ok(features.includes(name), name);
    for (const name of features) assert.ok(DOCUMENTED.includes(name), name);
  });
});

describe("week card host adversarial: the setting", () => {
  it("Hide that cannot take effect (a workspace value overrides the user value) is not counted and does not claim to have hidden the card", async () => {
    workspaceSettings.set(SETTING, true);
    const t = setup();
    await t.send({ type: "week_card_hide" });
    const claimedHidden = features.includes("week_card_hidden");
    assert.equal(t.controller.enabled(), true, "the workspace value still wins");
    assert.equal(claimedHidden, false, "week_card_hidden was counted although the card is still on");
  });

  it("the engine is asked for nothing but the week, with no session, path or project in the request", async () => {
    const t = setup();
    await t.send({ type: "week_card_load" });
    assert.deepEqual(t.calls, [{ method: "usage.week", params: {} }]);
  });

  it("a card turned off while loading never reaches the page and is not counted as shown", async () => {
    let release!: (value: unknown) => void;
    const t = setup({ rpc: { call: () => new Promise((resolve) => { release = resolve; }) } });
    const loading = t.send({ type: "week_card_load" });
    globalSettings.set(SETTING, false);
    release(structuredClone(WEEK));
    await loading;
    assert.ok(t.posted.every((m) => m.type === "week_card_config"));
    await t.send({ type: "week_card_week_shown" });
    await t.send({ type: "week_card_auto_opened" });
    assert.ok(t.posted.every((m) => m.type === "week_card_config"));
    assert.ok(!features.includes("week_card_shown"));
    assert.ok(!features.includes("week_card_rating_shown"));
    assert.equal(t.map.get(WEEK_CARD_FEEDBACK_KEY), undefined);
    assert.equal(t.map.get(WEEK_CARD_AUTO_OPEN_KEY), undefined);
  });

  it("with the card off, a second page that loads later makes no engine call even after an earlier load was in flight", async () => {
    let release!: (value: unknown) => void;
    let calls = 0;
    const t = setup({ rpc: { call: () => { calls++; return new Promise((resolve) => { release = resolve; }); } } });
    const first = t.send({ type: "week_card_load" });
    globalSettings.set(SETTING, false);
    await t.send({ type: "week_card_load" });
    release(structuredClone(WEEK));
    await first;
    assert.equal(calls, 1);
  });

  it("a hung engine does not hold the card's state forever", async () => {
    let calls = 0;
    const t = setup({ rpc: { call: (_m: string, _p: unknown, timeout: number) => { calls++; return new Promise((_resolve, reject) => setTimeout(() => reject(new Error("timeout")), Math.min(timeout, 20))); } } });
    await t.send({ type: "week_card_load" });
    assert.equal(t.posted[0].ok, false);
    await t.send({ type: "week_card_load" });
    assert.equal(calls, 2);
  });

  it("hostile messages from a page never throw", async () => {
    const t = setup();
    for (const message of [
      { type: undefined }, {}, { type: {} }, { type: "week_card_event" }, { type: "week_card_event", event: null },
      { type: "week_card_rate", rating: { toString: () => "up" } }, { type: "week_card_note", message: { toString: () => "x" } },
      { type: "week_card_note", message: ["a"] }, { type: "week_card_save_image" }, { type: "week_card_save_image", image: { toString: () => "x" } },
      { type: "week_card_copy_caption" }, { type: "week_card_copy_caption", caption: 5 }, { type: "week_card_hide", extra: 1 },
      { type: "week_card_week_shown", week: 5, open: {} }, { type: "week_card_week_shown", tab: ["week"] },
      { type: "week_card_auto_opened", day: {}, signature: [] }, { type: "week_card_auto_opened", day: "1999-01-01", signature: "x", open: "week" },
    ]) {
      await assert.doesNotReject(() => t.send(message as Record<string, unknown>), JSON.stringify(message));
    }
    assert.equal(feedbackSent.length, 0);
  });
});

describe("week card host adversarial: do you like this card", () => {
  it("a storage write that fails afterwards (a rejected promise) stops the question and its telemetry at once", async () => {
    const store: Storage = { get: () => undefined, update: async () => { throw new Error("read-only"); } };
    const t = setup({ store });
    await loadAndShow(t);
    assert.equal(t.posted[0].ok, true);
    assert.equal(t.posted[0].feedback, "none");
    assert.equal(asks(t), 0);
    assert.ok(!features.includes("week_card_rating_shown"));
  });

  it("a storage write that throws at once stops the question and its telemetry", async () => {
    const store: Storage = { get: () => undefined, update: () => { throw new Error("read-only"); } };
    const t = setup({ store });
    await loadAndShow(t);
    assert.equal(t.posted[0].ok, true);
    assert.equal(t.posted[0].feedback, "none");
    assert.equal(asks(t), 0);
    assert.ok(!features.includes("week_card_rating_shown"));
  });

  it("a storage read that throws shows the card and asks nothing", async () => {
    const store: Storage = { get: () => { throw new Error("corrupt"); }, update: async () => {} };
    const t = setup({ store });
    await loadAndShow(t);
    assert.equal(t.posted[0].ok, true);
    assert.equal(t.posted[0].feedback, "none");
    assert.equal(t.posted[0].open, "recent");
    assert.equal(asks(t), 0);
  });

  it("a question that cannot be remembered is not asked in the next session either", async () => {
    let sessions = 0;
    for (let session = 0; session < 8; session++) {
      const store: Storage = { get: () => undefined, update: async () => { throw new Error("read-only"); } };
      const t = setup({ store });
      await loadAndShow(t);
      if (asks(t) > 0 || t.posted[0].feedback === "ask") sessions++;
    }
    assert.equal(sessions, 0, "asked in " + sessions + " of 8 sessions although the count could never be saved");
  });

  it("tampered stored state never throws and never makes the question more frequent", async () => {
    const shapes: unknown[] = [
      null, "never", 5, true, [], [1, 2], { views: "x" }, { views: NaN, asks: -1, answers: Infinity, status: 5 },
      { status: "NEVER" }, { status: "never", answers: -9 }, { views: 1e300, lastAnswerAtView: 1e300, answers: 1 },
      { __proto__: { status: "active" } }, JSON.parse('{"__proto__": {"status": "never"}, "views": 3}'),
      { views: 5, asks: 4.9, answers: 2.5, lastAnswerAtView: -3 },
      new Proxy({}, { get() { throw new Error("hostile"); } }),
      Object.defineProperty({}, "views", { get() { throw new Error("hostile"); } }),
    ];
    for (const shape of shapes) {
      const store: Storage = { get: () => shape, update: async () => {} };
      const t = setup({ store });
      await assert.doesNotReject(() => t.send({ type: "week_card_load" }));
      assert.equal(t.posted[0].ok, true);
      await assert.doesNotReject(() => t.send({ type: "week_card_week_shown" }));
      await assert.doesNotReject(() => t.send({ type: "week_card_auto_opened" }));
    }
  });

  it("asks in sessions 1, 11 and 21 only when each ask is answered, and never after the third answer", async () => {
    let storage: Record<string, unknown> = {};
    const askedIn: number[] = [];
    for (let session = 1; session <= 80; session++) {
      const t = setup({ storage });
      await loadAndShow(t);
      if (asks(t) > 0) {
        askedIn.push(session);
        await t.send({ type: "week_card_rate", rating: "up" });
        await t.send({ type: "week_card_note_skip" });
      }
      storage = { [WEEK_CARD_FEEDBACK_KEY]: t.map.get(WEEK_CARD_FEEDBACK_KEY) };
    }
    assert.deepEqual(askedIn, [1, 11, 21]);
    assert.equal(feedbackSent.length, 3);
    for (const sent of feedbackSent) assert.equal(sent.body.message, "[week up]");
  });

  it("Don't ask again holds for good, whatever happens afterwards", async () => {
    let storage: Record<string, unknown> = {};
    const first = setup({ storage });
    await loadAndShow(first);
    await first.send({ type: "week_card_feedback_never" });
    storage = { [WEEK_CARD_FEEDBACK_KEY]: first.map.get(WEEK_CARD_FEEDBACK_KEY) };
    for (let session = 0; session < 60; session++) {
      const t = setup({ storage });
      await loadAndShow(t);
      assert.equal(t.posted[0].feedback, "none", "asked again in session " + session);
      assert.equal(asks(t), 0, "asked again in session " + session);
      await t.send({ type: "week_card_rate", rating: "up" });
      assert.equal(feedbackSent.length, 0);
      storage = { [WEEK_CARD_FEEDBACK_KEY]: t.map.get(WEEK_CARD_FEEDBACK_KEY) };
    }
  });

  it("an answer in flight when Don't ask again is pressed does not undo it", async () => {
    const t = setup();
    await loadAndShow(t);
    let release!: (value: { ok: boolean }) => void;
    globalThis.fetch = (() => new Promise((resolve) => { release = resolve as typeof release; })) as unknown as typeof fetch;
    const rating = t.send({ type: "week_card_rate", rating: "up" });
    await t.send({ type: "week_card_feedback_never" });
    release({ ok: true });
    await rating;
    assert.equal((t.map.get(WEEK_CARD_FEEDBACK_KEY) as any).status, "never");
    const next = setup({ storage: { [WEEK_CARD_FEEDBACK_KEY]: t.map.get(WEEK_CARD_FEEDBACK_KEY) } });
    await loadAndShow(next);
    assert.equal(next.posted[0].feedback, "none");
    assert.equal(asks(next), 0);
  });

  it("two clicks at once send one answer", async () => {
    const t = setup();
    await loadAndShow(t);
    await Promise.all([t.send({ type: "week_card_rate", rating: "up" }), t.send({ type: "week_card_rate", rating: "down" }), t.send({ type: "week_card_rate", rating: "up" })]);
    assert.equal(feedbackSent.length, 1);
  });

  it("two note sends at once send one note", async () => {
    const t = setup();
    await loadAndShow(t);
    await t.send({ type: "week_card_rate", rating: "down" });
    await Promise.all([t.send({ type: "week_card_note", message: "one" }), t.send({ type: "week_card_note", message: "two" })]);
    assert.equal(feedbackSent.filter((s) => s.body.message.startsWith("[week note")).length, 1);
  });

  it("forged rating, note and Don't-ask messages before any question was shown send and change nothing", async () => {
    const t = setup();
    await t.send({ type: "week_card_rate", rating: "up" });
    await t.send({ type: "week_card_note", message: "forged" });
    await t.send({ type: "week_card_feedback_never" });
    assert.equal(feedbackSent.length, 0);
    assert.equal(t.map.get(WEEK_CARD_FEEDBACK_KEY), undefined);
    assert.ok(!features.includes("week_card_rating_off"));
  });

  it("the same forged messages after the numbers were loaded but before the This week tab was shown change nothing either", async () => {
    const t = setup();
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_rate", rating: "up" });
    await t.send({ type: "week_card_note", message: "forged" });
    await t.send({ type: "week_card_feedback_never" });
    assert.equal(feedbackSent.length, 0);
    assert.equal(t.map.get(WEEK_CARD_FEEDBACK_KEY), undefined);
    assert.ok(!features.includes("week_card_rating_off"));
    assert.ok(t.posted.every((message) => message.step !== "ask"));
  });

  it("a card with tasks but no numbers in it is not asked about", async () => {
    const t = setup({ week: { tasks: 5, files_changed: 0, lines_added: 0, lines_removed: 0, agent_seconds: 0, tasks_with_tests: 0, tasks_tests_green: 0, test_runs: 0, check_runs: 0, projects: 0, plans_approved: 0, risky_stopped: 0, risky_examples: [], sensitive_kept: 0, project_names: [], biggest: null } });
    await loadAndShow(t);
    assert.equal(t.posted[0].feedback, "none");
    assert.equal(asks(t), 0);
    assert.equal(t.posted[0].open, "recent");
    assert.equal(t.map.get(WEEK_CARD_FEEDBACK_KEY), undefined);
  });

  it("notes are sent only with the documented prefix, trimmed, and a note at the exact limit still goes", async () => {
    const t = setup();
    await loadAndShow(t);
    await t.send({ type: "week_card_rate", rating: "up" });
    const room = MAX_FEEDBACK_LENGTH - "[week note up] ".length;
    await t.send({ type: "week_card_note", message: "x".repeat(room + 1) });
    assert.match(t.posted.at(-1).error ?? "", /shorter/);
    await t.send({ type: "week_card_note", message: "  " + "y".repeat(room) + "  " });
    assert.equal(feedbackSent.at(-1)!.body.message, "[week note up] " + "y".repeat(room));
    assert.equal(feedbackSent.at(-1)!.body.message.length, MAX_FEEDBACK_LENGTH);
  });

  it("a note made of emoji is measured the way the server measures it", async () => {
    const t = setup();
    await loadAndShow(t);
    await t.send({ type: "week_card_rate", rating: "up" });
    const room = MAX_FEEDBACK_LENGTH - "[week note up] ".length;
    await t.send({ type: "week_card_note", message: "😀".repeat(Math.floor(room / 2) + 1) });
    assert.match(t.posted.at(-1).error ?? "", /shorter/);
    assert.equal(feedbackSent.filter((s) => s.body.message.startsWith("[week note")).length, 0);
  });
});

describe("week card host adversarial: the This week tab and the auto-open", () => {
  it("a flood of This week reports counts one view, asks once and records week_card_shown once", async () => {
    const t = setup();
    await t.send({ type: "week_card_load" });
    for (let i = 0; i < 200; i++) await t.send({ type: "week_card_week_shown" });
    const state = t.map.get(WEEK_CARD_FEEDBACK_KEY) as any;
    assert.equal(state.views, 1);
    assert.equal(state.asks, 1);
    assert.equal(features.filter((f) => f === "week_card_shown").length, 1);
    assert.equal(features.filter((f) => f === "week_card_rating_shown").length, 1);
    assert.equal(asks(t), 1);
  });

  it("This week reports that arrive together still count one view and one question", async () => {
    const t = setup();
    await t.send({ type: "week_card_load" });
    await Promise.all(Array.from({ length: 50 }, () => t.send({ type: "week_card_week_shown" })));
    const state = t.map.get(WEEK_CARD_FEEDBACK_KEY) as any;
    assert.equal(state.views, 1);
    assert.equal(state.asks, 1);
    assert.equal(features.filter((f) => f === "week_card_rating_shown").length, 1);
  });

  it("a flood of loads saves nothing and counts nothing, however many pages there are", async () => {
    const t = setup();
    await Promise.all(Array.from({ length: 50 }, () => t.send({ type: "week_card_load" })));
    for (let i = 0; i < 50; i++) await t.send({ type: "week_card_load" });
    assert.equal(t.map.get(WEEK_CARD_FEEDBACK_KEY), undefined);
    assert.equal(t.map.get(WEEK_CARD_AUTO_OPEN_KEY), undefined);
    assert.deepEqual(features, []);
  });

  it("the air-gap switched on after the numbers were loaded stops the question when the tab is shown", async () => {
    const t = setup();
    await t.send({ type: "week_card_load" });
    airGap = { globalValue: true };
    await t.send({ type: "week_card_week_shown" });
    assert.equal(asks(t), 0);
    assert.ok(!features.includes("week_card_rating_shown"));
    await t.send({ type: "week_card_rate", rating: "up" });
    assert.equal(feedbackSent.length, 0);
  });

  it("what is remembered about the auto-open holds only digits, dashes and colons, whatever text the week carries", async () => {
    const t = setup({
      now: () => new Date(2026, 10, 24, 12),
      week: { project_names: ["secret-project"], risky_examples: ["rm -rf /secret"], biggest: { title: "Secret task", files: 2, tests: "green", seconds: 5, project: "secret-project" } },
    });
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_auto_opened", day: "secret", signature: "secret" });
    const kept = JSON.stringify(t.map.get(WEEK_CARD_AUTO_OPEN_KEY));
    assert.match(kept, /^\{"day":"[\d-]+","signature":"[\d:-]+"\}$/);
    assert.ok(!/secret/i.test(kept));
  });

  it("the auto-open record and the question's counts never touch each other", async () => {
    const t = setup({ now: () => new Date(2026, 10, 24, 12) });
    await loadAndShow(t);
    const feedback = structuredClone(t.map.get(WEEK_CARD_FEEDBACK_KEY));
    await t.send({ type: "week_card_auto_opened" });
    assert.deepEqual(t.map.get(WEEK_CARD_FEEDBACK_KEY), feedback);
    const opened = structuredClone(t.map.get(WEEK_CARD_AUTO_OPEN_KEY));
    await t.send({ type: "week_card_feedback_never" });
    await t.send({ type: "week_card_rate", rating: "up" });
    assert.deepEqual(t.map.get(WEEK_CARD_AUTO_OPEN_KEY), opened);
  });

});

describe("week card host adversarial: what the page sends and what the chat page hands on", () => {
  const sentByPage = () => [...new Set([...getWeekCardScript().matchAll(/type: '(week_card_[a-z_]+)'/g)].map((m) => m[1]))].sort();

  it("every message the card's script sends is one the host accepts", () => {
    const sent = sentByPage();
    assert.ok(sent.length >= 10, sent.join(","));
    for (const type of sent) assert.ok(WEEK_CARD_MESSAGES.has(type), type + " is sent by the page and dropped by the host");
    for (const type of ["week_card_week_shown", "week_card_auto_opened"]) assert.ok(sent.includes(type), type);
  });

  it("every message the host sends to the card is one its script handles and the chat page hands over", () => {
    const script = getWeekCardScript();
    const chat = getChatClientScript("icon.svg", { currentSessionId: "", currentModel: "", currentProvider: "", currentMode: "safe", currentProfile: "builder", currentReasoning: "auto" } as never);
    const handled = [...script.matchAll(/msg\.type === '(week_card_[a-z_]+)'/g)].map((m) => m[1]);
    assert.deepEqual([...handled].sort(), ["week_card_caption_result", "week_card_config", "week_card_data", "week_card_feedback_state", "week_card_image_result"]);
    for (const type of handled) assert.ok(chat.includes("case '" + type + "':"), type + " is not handed to the card by the chat page");
  });

});

describe("week card host adversarial: saving and copying", () => {
  it("a page cannot steer the file name or folder through format or kind", async () => {
    for (const hostile of ["../../etc/passwd", "..\\..\\Windows\\win.ini", "story/../../x", "week\0.exe", "<script>", "", "x".repeat(10000), ["story"], { toString: () => "story" }, "__proto__", "constructor"]) {
      saveDialogs = [];
      const t = setup();
      await t.send({ type: "week_card_save_image", image: dataUrl(pngBytes()), format: hostile, kind: hostile });
      assert.equal(saveDialogs.length, 1);
      const target = saveDialogs[0].defaultUri.fsPath;
      assert.equal(dirname(target), homedir(), String(hostile));
      assert.match(target.replace(/\\/g, "/").split("/").pop() as string, /^andromity-week-(square|landscape|story)-\d{4}-\d{2}-\d{2}\.png$/);
    }
  });

  it("the Usage tab's save path is steered by nothing the page sends either", async () => {
    const panel = Object.create(SettingsPanel.prototype);
    const posts: any[] = [];
    panel._rpcClient = null;
    panel._panel = { webview: { postMessage: (message: unknown) => posts.push(message) } };
    for (const hostile of ["../../etc/passwd", "..\\x", "week/../../x", ["week"], "constructor"]) {
      saveDialogs = [];
      await panel._handleMessage({ type: "export_usage_image", image: dataUrl(pngBytes()), format: hostile, kind: hostile });
      assert.equal(dirname(saveDialogs[0].defaultUri.fsPath), homedir());
      assert.match(saveDialogs[0].defaultUri.fsPath.replace(/\\/g, "/").split("/").pop() as string, /^andromity-(recap|activity|daily|week)-(square|landscape|story)-\d{4}-\d{2}-\d{2}\.png$/);
    }
  });

  it("share image names keep the old defaults for the old cards", () => {
    const day = new Date("2026-11-24T12:00:00Z");
    assert.equal(shareImageName(undefined, undefined, day), "andromity-recap-square-2026-11-24.png");
    assert.equal(shareImageName("activity", "story", day), "andromity-activity-story-2026-11-24.png");
    assert.equal(shareImageName("daily", "landscape", day), "andromity-daily-landscape-2026-11-24.png");
    assert.equal(shareImageName("week", "square", day), "andromity-week-square-2026-11-24.png");
  });

  it("the host writes only a valid PNG: a PNG header followed by something else is refused", () => {
    for (const trailing of [Buffer.from("<script>alert(1)</script>"), Buffer.from("MZ\x90\x00\x03\x00\x00\x00"), Buffer.alloc(5_000_000, 0x41), Buffer.from("#!/bin/sh\nrm -rf ~\n")]) {
      assert.throws(() => decodeUsagePng(dataUrl(pngBytes(1080, 1080, trailing))), Error, "a PNG header with " + trailing.length + " bytes of non-PNG data was accepted");
    }
  });

  it("a PNG whose declared size and real size disagree wildly is refused", () => {
    assert.throws(() => decodeUsagePng(dataUrl(pngBytes(1, 1, Buffer.alloc(8_000_000, 7)))));
    const header = pngBuffer(1, 1).subarray(0, 33);
    const swollen = Buffer.concat([header, pngChunk("IDAT", Buffer.alloc(8_000_000, 7)), pngChunk("IEND")]);
    assert.throws(() => decodeUsagePng(dataUrl(swollen)));
    assert.throws(() => decodeUsagePng(dataUrl(pngBuffer(1080, 1080, [pngChunk("tEXt", Buffer.alloc(70_000, 65))]))));
    assert.ok(decodeUsagePng(dataUrl(pngBuffer(1080, 1080, [pngChunk("tEXt", Buffer.from("Software canvas"))]))));
  });

  it("refuses base64 that is padded or spaced oddly, and anything bigger than the bound", () => {
    const good = dataUrl(pngBytes());
    for (const image of [good + "\n", good.replace("base64,", "base64, "), good.replace(/=*$/, "===="), "data:image/png;base64," + "A".repeat(12_000_001), "DATA:image/png;base64,AAAA", good.replace("image/png", "image/PNG")]) {
      assert.throws(() => decodeUsagePng(image), Error, image.slice(0, 40));
    }
  });

  it("a caption exactly at the limit is copied and one more character is not; a failed copy is not counted", async () => {
    const t = setup();
    await t.send({ type: "week_card_copy_caption", caption: "a".repeat(2000) });
    assert.equal(clipboard?.length, 2000);
    clipboard = null;
    features.length = 0;
    const before = t.posted.length;
    await t.send({ type: "week_card_copy_caption", caption: "a".repeat(2001) });
    assert.equal(clipboard, null);
    clipboardFails = true;
    await t.send({ type: "week_card_copy_caption", caption: "hello" });
    assert.deepEqual(features, []);
    assert.deepEqual(t.posted.slice(before).filter((message) => message.type === "week_card_caption_result").map((message) => message.success), [false, false]);
  });

  it("a save that was cancelled or that failed is never counted, and a save in air-gap mode still works because nothing is sent", async () => {
    saveTarget = undefined;
    const cancelled = setup();
    await cancelled.send({ type: "week_card_save_image", image: dataUrl(pngBytes()), format: "square" });
    assert.deepEqual(features, []);
    assert.equal(cancelled.posted.at(-1).cancelled, true);
    saveTarget = { path: "/x.png" };
    airGap = { globalValue: true };
    const t = setup();
    await t.send({ type: "week_card_save_image", image: dataUrl(pngBytes()), format: "square" });
    assert.equal(writes.length, 1);
  });
});

describe("week card host adversarial: what the engine's answer may contain", () => {
  const base = () => structuredClone(WEEK);

  it("numbers are clamped, counted from finite values only, and never negative", () => {
    for (const bad of [-5, NaN, Infinity, -Infinity, "9", null, undefined, {}, [], true, 1e300]) {
      const week = readWeek({ ...base(), tasks: bad, files_changed: bad, lines_added: bad, agent_seconds: bad });
      assert.ok(week, String(bad));
      for (const key of ["tasks", "files_changed", "lines_added", "agent_seconds"]) {
        assert.ok(Number.isInteger(week[key]) && week[key] >= 0 && week[key] <= 10_000_000, key + " " + String(bad));
      }
    }
  });

  it("the number of map days is bounded, so one answer cannot make the page draw millions of squares", () => {
    for (const days of [10_000_000, 5_000_000, 100_000, 1e9]) {
      const week = readWeek({ ...base(), activity_days: days });
      assert.ok(week.activity_days <= 400, "activity_days " + week.activity_days);
    }
  });

  it("dates that are not real calendar days are refused instead of drawn as NaN", () => {
    for (const start of ["2026-13-45", "2026-00-00", "9999-99-99", "0000-00-00", "2026-02-30"]) {
      assert.equal(readWeek({ ...base(), window: { start, end: "2026-11-24", days: 7 } }), null, start);
    }
  });

  it("text loses every hidden or direction-changing character the engine might pass", () => {
    const characters = ["\u202e", "\u2066", "\u2069", "\u200b", "\ufeff", "\u061c", "\u00ad", "\u180e", "\u3164", "\u2800", "\u17b4", "\u115f", "\ufe0f", "\u202a", "\u200f", "\u2028", "\u0000", "\u001b", "\u0085", "\u{e0041}"];
    const survived: string[] = [];
    for (const char of characters) {
      const week = readWeek({ ...base(), project_names: ["a" + char + "b"], risky_examples: ["c" + char + "d"], biggest: { title: "e" + char + "f", files: 1, tests: "none", seconds: 1, project: "g" + char + "h" } });
      for (const text of [week.project_names[0], week.risky_examples[0], week.biggest.title, week.biggest.project]) {
        if (text.includes(char)) { survived.push("U+" + char.codePointAt(0)!.toString(16).toUpperCase()); break; }
      }
    }
    assert.deepEqual(survived, []);
  });

  it("a long title is cut without leaving half of an emoji", () => {
    const title = "x".repeat(78) + "😀😀";
    const shown = readWeek({ ...base(), biggest: { title, files: 1, tests: "none", seconds: 1, project: "p" } }).biggest.title as string;
    assert.ok(shown.length <= 80);
    assert.doesNotMatch(shown, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
  });

  it("lists are bounded and a hostile list cannot slow the host down", () => {
    const started = Date.now();
    const week = readWeek({ ...base(), project_names: Array.from({ length: 2_000_000 }, (_, i) => "p" + i), risky_examples: Array.from({ length: 2_000_000 }, () => "x") });
    assert.equal(week.project_names.length, 6);
    assert.equal(week.risky_examples.length, 2);
    assert.ok(Date.now() - started < 1500, "took " + (Date.now() - started) + " ms");
  });

  it("activity keys that are not days, and keys that are prototype names, are dropped", () => {
    const week = readWeek({ ...base(), activity: JSON.parse('{"__proto__": {"tokens": 5}, "constructor": {"tokens": 5}, "2026-11-24": {"tokens": 7, "count": 1}, "2026-11-24x": {"tokens": 1}}') });
    assert.deepEqual(Object.keys(week.activity), ["2026-11-24"]);
    assert.equal(({} as any).tokens, undefined);
  });

  it("a consistent card cannot be made inconsistent: green tasks never exceed tasks with tests", () => {
    const week = readWeek({ ...base(), tasks_with_tests: 2, tasks_tests_green: 50 });
    assert.equal(week.tasks_tests_green, 2);
  });

  it("anything but success: true is refused", () => {
    for (const success of [false, "true", 1, null, undefined]) assert.equal(readWeek({ ...base(), success }), null);
    for (const raw of [null, undefined, 5, "x", [], true]) assert.equal(readWeek(raw), null);
  });
});

describe("week card host adversarial: the Settings side", () => {
  it("fetch_week hands the Usage tab only what readWeek allows", async () => {
    const posts: any[] = [];
    const panel = Object.create(SettingsPanel.prototype);
    panel._rpcClient = { call: async () => ({ ...WEEK, activity_days: 9_999_999, biggest: { title: "<img src=x onerror=alert(1)>" + "\u202e", files: 3, tests: "green", seconds: 4, project: "p" } }) };
    panel._panel = { webview: { postMessage: (message: unknown) => posts.push(message) } };
    await panel._handleMessage({ type: "fetch_week" });
    assert.equal(posts.at(-1).type, "week_loaded");
    assert.ok(!posts.at(-1).week.biggest.title.includes("\u202e"));
  });

  it("fetch_week failures reach the page as a calm failure, never an error object", async () => {
    for (const call of [async () => { throw new Error("C:\\Users\\me\\x.db locked"); }, async () => ({ success: false, error: "C:\\Users\\me" }), async () => null]) {
      const posts: any[] = [];
      const panel = Object.create(SettingsPanel.prototype);
      panel._rpcClient = { call };
      panel._panel = { webview: { postMessage: (message: unknown) => posts.push(message) } };
      await panel._handleMessage({ type: "fetch_week" });
      assert.deepEqual(posts.at(-1), { type: "week_loaded", week: { success: false } });
    }
  });

  it("the Personalisation switch only ever writes a boolean, and counts the change by its own two names", async () => {
    const panel = Object.create(SettingsPanel.prototype);
    panel._rpcClient = { call: async (_m: string, params: any) => { features.push(params.feature); } };
    panel._panel = { webview: { postMessage: () => {} } };
    for (const enabled of ["false", 0, null, undefined, {}, [], "true", 1]) {
      globalSettings.clear();
      features.length = 0;
      await panel._handleMessage({ type: "update_week_card_setting", enabled });
      assert.equal(globalSettings.get(SETTING), false, String(enabled));
      assert.deepEqual(features, ["week_card_disabled"]);
    }
    await panel._handleMessage({ type: "update_week_card_setting", enabled: true });
    assert.equal(globalSettings.get(SETTING), true);
  });
});

describe("week card host adversarial: the share dialog's markup", () => {
  it("a logo that is not a PNG data URI is dropped, and one that is cannot break out of its attribute", () => {
    assert.doesNotMatch(getWeekShareDialogHtml("https://evil.example/x.png"), /evil\.example/);
    assert.doesNotMatch(getWeekShareDialogHtml('data:image/png;base64,"><script>alert(1)</script>'), /<script>/);
    assert.doesNotMatch(getWeekShareDialogHtml("javascript:alert(1)"), /javascript:/);
  });
});

process.on("exit", () => { globalThis.fetch = realFetch; });
