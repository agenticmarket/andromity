import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { pngDataUrl } from "./helpers/pngFixture.js";

const settings = new Map<string, unknown>();
let failSettingUpdate = false;
let airGap: Record<string, unknown> | undefined;
let saveTarget: unknown = { path: "/saved.png" };
let writes: Array<{ target: unknown; bytes: Buffer }> = [];
let saveDialogs: Array<{ defaultUri: { fsPath: string }; saveLabel: string }> = [];
const messages: string[] = [];
let clipboard = "";
let failWrite = false;

const mockVscode = {
  workspace: {
    getConfiguration: () => ({
      inspect: (key: string) => (key === "airGap.enabled" ? airGap : undefined),
      get: (key: string, fallback: unknown) => (settings.has(key) ? settings.get(key) : fallback),
      update: async (key: string, value: unknown) => {
        if (failSettingUpdate) throw new Error("read-only settings");
        settings.set(key, value);
      },
    }),
    fs: { writeFile: async (target: unknown, bytes: Buffer) => { if (failWrite) throw new Error("disk full"); writes.push({ target, bytes }); } },
  },
  window: {
    showInformationMessage: async (message: string) => { messages.push("info: " + message); },
    showWarningMessage: async (message: string) => { messages.push("warn: " + message); },
    showErrorMessage: async (message: string) => { messages.push("error: " + message); },
    showSaveDialog: async (options: { defaultUri: { fsPath: string }; saveLabel: string }) => { saveDialogs.push(options); return saveTarget; },
  },
  env: { clipboard: { writeText: async (text: string) => { clipboard = text; } }, machineId: "m", sessionId: "s" },
  ConfigurationTarget: { Global: 1 },
  Uri: { file: (fsPath: string) => ({ fsPath }) },
};
const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
const originalLoad = loader._load;
loader._load = function (id, ...args) {
  return id === "vscode" ? mockVscode : originalLoad.call(this, id, ...args);
};
const { WeekCardController, WEEK_CARD_MESSAGES } = require("../src/providers/weekCard/weekCardController.js");
const { readWeek } = require("../src/providers/weekCard/weekData.js");
const { setFeatureUsageClient, setFeatureUsageGate } = require("../src/telemetry/featureUsage.js");
const { WEEK_CARD_AUTO_OPEN_KEY } = require("../src/providers/weekCard/weekCardController.js");
const { WEEK_CARD_FEEDBACK_KEY } = require("../src/engagement/weekCardFeedback.js");
const { FEEDBACK_ENDPOINT } = require("../src/engagement/feedbackSubmit.js");
const { shareImageName, decodeUsagePng } = require("../src/panels/usage/usageImage.js");
loader._load = originalLoad;

const SETTING = "home.weekCard";
const WEEK = {
  success: true, window: { start: "2026-11-18", end: "2026-11-24", days: 7 }, sessions: 3, tasks: 4, files_changed: 12, projects: 2,
  project_names: ["alpha", "beta"], lines_added: 100, lines_removed: 20, check_runs: 5, test_runs: 4, tasks_with_tests: 3,
  tasks_tests_green: 2, agent_seconds: 3600, plans_approved: 1, risky_stopped: 1, risky_examples: ["rm -rf build"], sensitive_kept: 0,
  biggest: { title: "Add sign-in", files: 6, tests: "green", seconds: 120, project: "alpha" },
  activity: { "2026-11-24": { tokens: 10, count: 1 } }, activity_days: 126, truncated: false,
};

function png(width = 1080, height = 1080): string {
  return pngDataUrl(width, height);
}

function setup(options: { rpc?: unknown; storage?: Record<string, unknown>; failUpdate?: boolean; week?: Record<string, unknown>; now?: () => Date } = {}) {
  const store = new Map<string, unknown>(Object.entries(options.storage ?? {}));
  const calls: Array<{ method: string; params: unknown }> = [];
  const rpc = options.rpc === undefined
    ? { call: async (method: string, params: unknown) => { calls.push({ method, params }); return structuredClone({ ...WEEK, ...(options.week ?? {}) }); } }
    : options.rpc;
  const writes: Array<{ key: string; value: unknown }> = [];
  const context = {
    globalState: {
      get: (key: string) => store.get(key),
      update: async (key: string, value: unknown) => { if (options.failUpdate) throw new Error("read-only"); writes.push({ key, value }); store.set(key, value); },
    },
    extension: { packageJSON: { version: "0.2.28" } },
  };
  const controller = new WeekCardController(context, () => rpc, options.now);
  const posted: any[] = [];
  const post = (message: unknown) => posted.push(JSON.parse(JSON.stringify(message)));
  const send = (message: Record<string, unknown>) => controller.handleMessage(message, post);
  return { controller, calls, posted, post, send, store, writes };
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
  settings.clear();
  failSettingUpdate = false;
  airGap = undefined;
  saveTarget = { path: "/saved.png" };
  writes = [];
  saveDialogs = [];
  messages.length = 0;
  clipboard = "";
  failWrite = false;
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

describe("week card host: the setting", () => {
  it("is on by default and never calls the engine when it is off", async () => {
    const on = setup();
    assert.equal(on.controller.enabled(), true);
    settings.set(SETTING, false);
    assert.equal(on.controller.enabled(), false);
    await on.send({ type: "week_card_load" });
    assert.equal(on.calls.length, 0);
    assert.deepEqual(on.posted, [{ type: "week_card_config", enabled: false }]);
    assert.deepEqual(features, []);
  });

  it("loads the week when on, and tells the page everything it needs", async () => {
    const t = setup();
    await t.send({ type: "week_card_load" });
    assert.deepEqual(t.calls, [{ method: "usage.week", params: {} }]);
    assert.equal(t.posted.length, 1);
    assert.equal(t.posted[0].type, "week_card_data");
    assert.equal(t.posted[0].ok, true);
    assert.equal(t.posted[0].week.files_changed, 12);
    assert.equal(t.posted[0].feedback, "none");
    assert.equal(t.posted[0].open, "week");
    assert.deepEqual(features, []);
    await t.send({ type: "week_card_week_shown" });
    assert.deepEqual(features, ["week_card_shown", "week_card_rating_shown"]);
    assert.deepEqual(t.posted.at(-1), { type: "week_card_feedback_state", step: "ask", busy: false });
  });

  it("shares one engine call between pages that load together, and does not repeat week_card_shown", async () => {
    const t = setup();
    await Promise.all([t.send({ type: "week_card_load" }), t.send({ type: "week_card_load" })]);
    assert.equal(t.calls.length, 1);
    assert.equal(t.posted.length, 2);
    assert.deepEqual(features, []);
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_week_shown" });
    await t.send({ type: "week_card_week_shown" });
    assert.equal(features.filter((f) => f === "week_card_shown").length, 1);
  });

  it("answers a failed, empty or malformed engine reply with a calm error, never a raw one", async () => {
    for (const rpc of [
      null,
      { call: async () => { throw new Error("C:\\Users\\me\\andromity.db is locked"); } },
      { call: async () => ({ success: false, error: "boom" }) },
      { call: async () => "nonsense" },
    ]) {
      const t = setup({ rpc });
      await t.send({ type: "week_card_load" });
      assert.equal(t.posted[0].ok, false);
      assert.ok(!/Users|locked|boom/.test(JSON.stringify(t.posted)));
      assert.equal(t.posted[0].feedback, "none");
    }
  });

  it("drops the answer when the card was turned off while the engine was working", async () => {
    let release!: (value: unknown) => void;
    const t = setup({ rpc: { call: () => new Promise((resolve) => { release = resolve; }) } });
    const loading = t.send({ type: "week_card_load" });
    settings.set(SETTING, false);
    release(structuredClone(WEEK));
    await loading;
    assert.deepEqual(t.posted, [{ type: "week_card_config", enabled: false }]);
  });

  it("Hide turns the setting off for good and says so", async () => {
    const t = setup();
    await t.send({ type: "week_card_hide" });
    assert.equal(settings.get(SETTING), false);
    assert.deepEqual(t.posted, [{ type: "week_card_config", enabled: false }]);
    assert.deepEqual(features, ["week_card_hidden"]);
  });

  it("a setting that can't be written leaves the card on and says how to turn it off", async () => {
    failSettingUpdate = true;
    const t = setup();
    await t.send({ type: "week_card_hide" });
    assert.equal(t.posted.length, 0);
    assert.match(messages.join("\n"), /Personalisation/);
    assert.deepEqual(features, []);
  });

  it("only handles its own messages", async () => {
    const t = setup();
    assert.equal(await t.send({ type: "waitlist_open" }), false);
    assert.equal(await t.send({ type: "week_card_sync_unknown" }), false);
    for (const type of WEEK_CARD_MESSAGES) assert.equal(await t.controller.handleMessage({ type }, () => {}).catch(() => true), true);
  });

  it("records only fixed feature names for what the page reports", async () => {
    const t = setup();
    await t.send({ type: "week_card_event", event: "slide_activity" });
    await t.send({ type: "week_card_event", event: "share_opened" });
    await t.send({ type: "week_card_event", event: "share_copied" });
    await t.send({ type: "week_card_event", event: "my secret prompt" });
    await t.send({ type: "week_card_event", event: { toString: () => "slide_activity" } });
    assert.deepEqual(features, ["week_card_slide_activity", "week_card_share_opened", "week_card_share_copied"]);
  });
});

describe("week card host: do you like this card", () => {
  async function asked() {
    const t = setup();
    await t.send({ type: "week_card_load" });
    assert.equal(t.posted[0].feedback, "none");
    await t.send({ type: "week_card_week_shown" });
    assert.deepEqual(t.posted.at(-1), { type: "week_card_feedback_state", step: "ask", busy: false });
    return t;
  }

  it("sends [week up] only when the person clicks, then a note behind its own prefix", async () => {
    const t = await asked();
    assert.equal(feedbackSent.length, 0);
    await t.send({ type: "week_card_rate", rating: "up" });
    assert.equal(feedbackSent.length, 1);
    assert.equal(feedbackSent[0].url, FEEDBACK_ENDPOINT);
    assert.equal(feedbackSent[0].body.message, "[week up]");
    assert.equal(feedbackSent[0].body.version, "0.2.28");
    assert.deepEqual(Object.keys(feedbackSent[0].body).sort(), ["client", "message", "os", "version"]);
    assert.equal(t.posted.at(-1).step, "note-up");
    await t.send({ type: "week_card_note", message: "  clearer please " });
    assert.equal(feedbackSent[1].body.message, "[week note up] clearer please");
    assert.equal(t.posted.at(-1).step, "none");
    assert.equal(t.posted.at(-1).notice, "Thanks, your note was sent.");
    assert.equal((t.store.get(WEEK_CARD_FEEDBACK_KEY) as any).answers, 1);
  });

  it("[week down] works the same way, and Skip sends nothing more", async () => {
    const t = await asked();
    await t.send({ type: "week_card_rate", rating: "down" });
    assert.equal(feedbackSent[0].body.message, "[week down]");
    await t.send({ type: "week_card_note_skip" });
    assert.equal(feedbackSent.length, 1);
    assert.equal(t.posted.at(-1).step, "none");
  });

  it("counts an answer only once it was sent, so a failed send can be tried again", async () => {
    const t = await asked();
    feedbackOk = false;
    await t.send({ type: "week_card_rate", rating: "up" });
    assert.equal(t.posted.at(-1).step, "ask");
    assert.match(t.posted.at(-1).error, /couldn't be sent/);
    assert.equal((t.store.get(WEEK_CARD_FEEDBACK_KEY) as any).answers, 0);
    feedbackOk = true;
    await t.send({ type: "week_card_rate", rating: "up" });
    assert.equal(t.posted.at(-1).step, "note-up");
  });

  it("ignores ratings that aren't up or down, and ratings when no question is showing", async () => {
    const t = await asked();
    await t.send({ type: "week_card_rate", rating: "meh" });
    await t.send({ type: "week_card_rate" });
    assert.equal(feedbackSent.length, 0);
    await t.send({ type: "week_card_note", message: "no question yet" });
    assert.equal(feedbackSent.length, 0);
    await t.send({ type: "week_card_rate", rating: "up" });
    await t.send({ type: "week_card_rate", rating: "up" });
    assert.equal(feedbackSent.length, 1);
  });

  it("rejects an empty or oversized note without sending it", async () => {
    const t = await asked();
    await t.send({ type: "week_card_rate", rating: "up" });
    await t.send({ type: "week_card_note", message: "   " });
    assert.match(t.posted.at(-1).error, /Write a note/);
    await t.send({ type: "week_card_note", message: "x".repeat(2100) });
    assert.match(t.posted.at(-1).error, /shorter/);
    assert.equal(feedbackSent.length, 1);
    assert.equal(t.posted.at(-1).step, "note-up");
  });

  it("never asks and never sends in air-gap mode", async () => {
    airGap = { globalValue: true };
    const t = setup();
    await loadAndShow(t);
    assert.equal(t.posted[0].feedback, "none");
    assert.equal(asks(t), 0);
    assert.ok(!features.includes("week_card_rating_shown"));
    await t.send({ type: "week_card_rate", rating: "up" });
    assert.equal(feedbackSent.length, 0);
  });

  it("an air-gap switch after the question is shown stops the answer", async () => {
    const t = await asked();
    airGap = { globalValue: true };
    await t.send({ type: "week_card_rate", rating: "up" });
    assert.equal(feedbackSent.length, 0);
    assert.equal(t.posted.at(-1).step, "none");
    assert.match(t.posted.at(-1).error, /Air-gap/i);
  });

  it("Don't ask again is kept and counted, and the question is not asked again", async () => {
    const t = await asked();
    await t.send({ type: "week_card_feedback_never" });
    assert.equal(t.posted.at(-1).step, "none");
    assert.equal((t.store.get(WEEK_CARD_FEEDBACK_KEY) as any).status, "never");
    assert.ok(features.includes("week_card_rating_off"));
    const next = setup({ storage: { [WEEK_CARD_FEEDBACK_KEY]: t.store.get(WEEK_CARD_FEEDBACK_KEY) } });
    await loadAndShow(next);
    assert.equal(next.posted[0].feedback, "none");
    assert.equal(asks(next), 0);
  });

  it("does not ask while its limits can't be kept, and does not ask a card with nothing in it", async () => {
    const broken = setup({ failUpdate: true });
    await loadAndShow(broken);
    assert.equal(broken.posted[0].ok, true);
    assert.equal(asks(broken), 0);
    assert.ok(!features.includes("week_card_rating_shown"));
    const empty = setup({ rpc: { call: async () => ({ ...structuredClone(WEEK), tasks: 0, files_changed: 0, biggest: null }) } });
    await loadAndShow(empty);
    assert.equal(empty.posted[0].feedback, "none");
    assert.equal(asks(empty), 0);
    assert.ok(!(empty.store.get(WEEK_CARD_FEEDBACK_KEY) as any));
  });

  it("asks at most five times without an answer across sessions", async () => {
    let store: Record<string, unknown> = {};
    const asked: string[] = [];
    for (let session = 0; session < 7; session++) {
      const t = setup({ storage: store });
      await loadAndShow(t);
      asked.push(asks(t) ? "ask" : "none");
      store = { [WEEK_CARD_FEEDBACK_KEY]: t.store.get(WEEK_CARD_FEEDBACK_KEY) };
    }
    assert.deepEqual(asked, ["ask", "ask", "ask", "ask", "ask", "none", "none"]);
  });
});

describe("week card host: what is counted, and when the question may be asked", () => {
  it("counts nothing and saves nothing for a card that was only loaded", async () => {
    const t = setup();
    await Promise.all([t.send({ type: "week_card_load" }), t.send({ type: "week_card_load" })]);
    await t.send({ type: "week_card_load" });
    assert.deepEqual(features, []);
    assert.deepEqual(t.writes, []);
    assert.ok(t.posted.every((message) => message.type === "week_card_data" && message.feedback === "none"));
  });

  it("counts one view and asks once, when the This week tab is shown, however often it is reported", async () => {
    const t = setup();
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_week_shown" });
    await t.send({ type: "week_card_week_shown" });
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_week_shown" });
    const state = t.store.get(WEEK_CARD_FEEDBACK_KEY) as any;
    assert.equal(state.views, 1);
    assert.equal(state.asks, 1);
    assert.equal(features.filter((f) => f === "week_card_rating_shown").length, 1);
    assert.equal(asks(t), 1);
  });

  it("a load after the question was decided carries it, so a page that opens late shows it too", async () => {
    const t = setup();
    await loadAndShow(t);
    await t.send({ type: "week_card_load" });
    assert.equal(t.posted.filter((message) => message.type === "week_card_data").at(-1).feedback, "ask");
  });

  it("a week without results is shown but never asked about, and the view is not counted toward the question", async () => {
    const t = setup({ week: { files_changed: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0, biggest: null } });
    await loadAndShow(t);
    assert.equal(t.posted[0].feedback, "none");
    assert.equal(asks(t), 0);
    assert.deepEqual(features, ["week_card_shown"]);
    assert.equal(t.store.get(WEEK_CARD_FEEDBACK_KEY), undefined);
  });

  it("each of files changed, checks run, risky commands stopped and sensitive files kept is a result, and nothing else is", async () => {
    const none = { files_changed: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0 };
    for (const key of Object.keys(none)) {
      const t = setup({ week: { ...none, [key]: 2 } });
      await t.send({ type: "week_card_load" });
      assert.equal(t.posted[0].open, "week", key);
      await t.send({ type: "week_card_week_shown" });
      assert.equal(asks(t), 1, key);
    }
    for (const key of ["lines_added", "lines_removed", "test_runs", "agent_seconds", "plans_approved", "projects", "sessions"]) {
      const t = setup({ week: { ...none, [key]: 50 } });
      await loadAndShow(t);
      assert.equal(t.posted[0].open, "recent", key);
      assert.equal(asks(t), 0, key);
    }
  });

  it("nothing is counted or asked for a This week tab reported before any numbers were loaded, or with the card off", async () => {
    const early = setup();
    await early.send({ type: "week_card_week_shown" });
    assert.deepEqual(features, []);
    assert.deepEqual(early.posted, []);
    const off = setup();
    await off.send({ type: "week_card_load" });
    settings.set(SETTING, false);
    await off.send({ type: "week_card_week_shown" });
    assert.deepEqual(features, []);
    assert.deepEqual(off.writes, []);
  });

  it("the question is gone from the data once the numbers have no results", async () => {
    let results = true;
    const t = setup({ rpc: { call: async () => ({ ...structuredClone(WEEK), ...(results ? {} : { files_changed: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0 }) }) } });
    await loadAndShow(t);
    results = false;
    await t.send({ type: "week_card_load" });
    assert.equal(t.posted.filter((message) => message.type === "week_card_data").at(-1).feedback, "none");
  });
});

describe("week card host: when the card opens on This week", () => {
  const at = (month: number, day: number, hour = 12, minute = 0) => new Date(2026, month - 1, day, hour, minute, 0);
  const opened = (t: Host) => t.posted.filter((message) => message.type === "week_card_data").map((message) => message.open);

  it("answers This week for a week with results on a first view, and Recent for a week without", async () => {
    const first = setup({ now: () => at(11, 24) });
    await first.send({ type: "week_card_load" });
    assert.deepEqual(opened(first), ["week"]);
    const empty = setup({ now: () => at(11, 24), week: { files_changed: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0 } });
    await empty.send({ type: "week_card_load" });
    assert.deepEqual(opened(empty), ["recent"]);
  });

  it("remembers the day and the results only once the page says it opened on This week, not when it only loaded", async () => {
    const t = setup({ now: () => at(11, 24) });
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_load" });
    assert.equal(t.store.get(WEEK_CARD_AUTO_OPEN_KEY), undefined);
    assert.deepEqual(opened(t), ["week", "recent"], "offered once per session and day, even before it is saved");
    const next = setup({ now: () => at(11, 24) });
    await next.send({ type: "week_card_load" });
    assert.deepEqual(opened(next), ["week"], "a new session that day may offer it again while nothing was saved");
    await t.send({ type: "week_card_auto_opened" });
    const kept = t.store.get(WEEK_CARD_AUTO_OPEN_KEY) as any;
    assert.deepEqual(Object.keys(kept).sort(), ["day", "signature"]);
    assert.equal(kept.day, "2026-11-24");
    assert.match(kept.signature, /^[\d:-]+$/);
  });

  it("opens on This week at most once a day: the same day answers Recent even when the results changed", async () => {
    let week: Record<string, unknown> = {};
    const t = setup({ now: () => at(11, 24, 9), rpc: { call: async () => ({ ...structuredClone(WEEK), ...week }) } });
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_auto_opened" });
    week = { files_changed: 40, lines_added: 900 };
    await t.send({ type: "week_card_load" });
    assert.deepEqual(opened(t), ["week", "recent"]);
  });

  it("the next day: the same results answer Recent, and new results answer This week", async () => {
    let now = at(11, 24);
    let week: Record<string, unknown> = {};
    const rpc = { call: async () => ({ ...structuredClone(WEEK), ...week }) };
    const t = setup({ now: () => now, rpc });
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_auto_opened" });
    now = at(11, 25);
    await t.send({ type: "week_card_load" });
    week = { files_changed: 13 };
    await t.send({ type: "week_card_load" });
    assert.deepEqual(opened(t), ["week", "recent", "week"]);
  });

  it("a new day with the same counts is not new results, even though the week's window moved", async () => {
    let now = at(11, 24);
    let week: Record<string, unknown> = {};
    const t = setup({ now: () => now, rpc: { call: async () => ({ ...structuredClone(WEEK), ...week }) } });
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_auto_opened" });
    now = at(11, 25);
    week = { window: { start: "2026-11-19", end: "2026-11-25", days: 7 } };
    await t.send({ type: "week_card_load" });
    assert.equal(opened(t).at(-1), "recent");
  });

  it("each result that changes makes the results new: files, lines, checks, risky commands, sensitive files and tasks", async () => {
    const changes: Array<Record<string, unknown>> = [
      { files_changed: 13 }, { lines_added: 101 }, { lines_removed: 21 }, { check_runs: 6 }, { risky_stopped: 2 }, { sensitive_kept: 1 },
      { tasks: 5 },
    ];
    for (const change of changes) {
      let now = at(11, 24);
      let week: Record<string, unknown> = {};
      const t = setup({ now: () => now, rpc: { call: async () => ({ ...structuredClone(WEEK), ...week }) } });
      await t.send({ type: "week_card_load" });
      await t.send({ type: "week_card_auto_opened" });
      now = at(11, 25);
      week = change;
      await t.send({ type: "week_card_load" });
      assert.equal(opened(t).at(-1), "week", JSON.stringify(change));
    }
  });

  it("a number that does not make a result, and a different project list, do not make the results new", async () => {
    const quiet: Array<Record<string, unknown>> = [
      { sessions: 9 }, { agent_seconds: 1 }, { plans_approved: 7 }, { test_runs: 1 }, { project_names: ["x"] },
      { biggest: null }, { activity: {} }, { truncated: true },
    ];
    for (const change of quiet) {
      let now = at(11, 24);
      let week: Record<string, unknown> = {};
      const t = setup({ now: () => now, rpc: { call: async () => ({ ...structuredClone(WEEK), ...week }) } });
      await t.send({ type: "week_card_load" });
      await t.send({ type: "week_card_auto_opened" });
      now = at(11, 25);
      week = change;
      await t.send({ type: "week_card_load" });
      assert.equal(opened(t).at(-1), "recent", JSON.stringify(change));
    }
  });

  it("a week without results is never remembered as opened, so the first week with results still opens on This week", async () => {
    let week: Record<string, unknown> = { files_changed: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0 };
    const t = setup({ now: () => at(11, 24), rpc: { call: async () => ({ ...structuredClone(WEEK), ...week }) } });
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_auto_opened" });
    assert.equal(t.store.get(WEEK_CARD_AUTO_OPEN_KEY), undefined);
    week = {};
    await t.send({ type: "week_card_load" });
    assert.deepEqual(opened(t), ["recent", "week"]);
  });

  it("is remembered across VS Code sessions, so a restart on the same day does not open it again", async () => {
    const first = setup({ now: () => at(11, 24, 8) });
    await first.send({ type: "week_card_load" });
    await first.send({ type: "week_card_auto_opened" });
    const second = setup({ now: () => at(11, 24, 17), storage: { [WEEK_CARD_AUTO_OPEN_KEY]: first.store.get(WEEK_CARD_AUTO_OPEN_KEY) } });
    await second.send({ type: "week_card_load" });
    assert.deepEqual(opened(second), ["recent"]);
  });

  it("a day is the person's local day, in the morning and at night", async () => {
    for (const [now, day] of [[at(11, 25, 0, 30), "2026-11-25"], [at(11, 24, 23, 30), "2026-11-24"], [at(1, 1, 0, 5), "2026-01-01"], [at(12, 31, 23, 59), "2026-12-31"]] as const) {
      const t = setup({ now: () => now });
      await t.send({ type: "week_card_load" });
      await t.send({ type: "week_card_auto_opened" });
      assert.equal((t.store.get(WEEK_CARD_AUTO_OPEN_KEY) as any).day, day);
    }
    const t = setup({ now: () => at(11, 24, 23, 59) });
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_auto_opened" });
    const next = setup({ now: () => at(11, 25, 0, 1), week: { files_changed: 13 }, storage: { [WEEK_CARD_AUTO_OPEN_KEY]: t.store.get(WEEK_CARD_AUTO_OPEN_KEY) } });
    await next.send({ type: "week_card_load" });
    assert.deepEqual(opened(next), ["week"]);
  });

  it("the page cannot choose what is remembered, and repeated reports write it once", async () => {
    const t = setup({ now: () => at(11, 24) });
    await t.send({ type: "week_card_load" });
    for (let i = 0; i < 5; i++) await t.send({ type: "week_card_auto_opened", day: "1999-01-01", signature: "forged", open: "week" });
    assert.equal(t.writes.filter((write) => write.key === WEEK_CARD_AUTO_OPEN_KEY).length, 1);
    const kept = t.store.get(WEEK_CARD_AUTO_OPEN_KEY) as any;
    assert.equal(kept.day, "2026-11-24");
    assert.notEqual(kept.signature, "forged");
  });

  it("an auto-open report with no numbers loaded, or with the card off, remembers nothing", async () => {
    const early = setup();
    await early.send({ type: "week_card_auto_opened" });
    assert.deepEqual(early.writes, []);
    const off = setup();
    await off.send({ type: "week_card_load" });
    settings.set(SETTING, false);
    await off.send({ type: "week_card_auto_opened" });
    assert.deepEqual(off.writes, []);
  });

  it("an auto-open report for a day that was already used does not overwrite what is remembered", async () => {
    let now = at(11, 24);
    const t = setup({ now: () => now });
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_auto_opened" });
    const first = structuredClone(t.store.get(WEEK_CARD_AUTO_OPEN_KEY));
    now = at(11, 24, 18);
    await t.send({ type: "week_card_load" });
    await t.send({ type: "week_card_auto_opened" });
    assert.deepEqual(t.store.get(WEEK_CARD_AUTO_OPEN_KEY), first);
  });

  it("stored state that is not what was written never opens it more often, and never throws", async () => {
    const today = { day: "2026-11-24" };
    const reference = setup({ now: () => at(11, 24) });
    await reference.send({ type: "week_card_load" });
    await reference.send({ type: "week_card_auto_opened" });
    const signature = (reference.store.get(WEEK_CARD_AUTO_OPEN_KEY) as any).signature as string;
    const shapes: Array<[unknown, "week" | "recent"]> = [
      [undefined, "week"], [null, "week"], ["2026-11-24", "week"], [5, "week"], [true, "week"], [[], "week"], [[today], "week"],
      [{ day: 5, signature: {} }, "week"], [{ day: null }, "week"], [JSON.parse('{"__proto__": {"day": "2026-11-24"}}'), "week"],
      [today, "recent"], [{ day: "2026-11-24", signature: 7 }, "recent"], [{ day: "2026-11-24", signature: null }, "recent"],
      [{ day: "2026-11-24", signature }, "recent"], [{ day: "2026-11-24", signature: "something else" }, "recent"],
      [{ day: "2026-11-23", signature }, "recent"], [{ signature }, "recent"], [{ day: "2026-11-23", signature: "something else" }, "week"],
    ];
    for (const [stored, expected] of shapes) {
      const t = setup({ now: () => at(11, 24), storage: { [WEEK_CARD_AUTO_OPEN_KEY]: stored } });
      await assert.doesNotReject(() => t.send({ type: "week_card_load" }), JSON.stringify(stored));
      assert.equal(t.posted[0].ok, true, JSON.stringify(stored));
      assert.equal(opened(t)[0], expected, JSON.stringify(stored));
      await assert.doesNotReject(() => t.send({ type: "week_card_auto_opened" }), JSON.stringify(stored));
    }
  });

  it("storage that cannot be read answers Recent and still shows the card", async () => {
    const t = setup({ now: () => at(11, 24) });
    const context = (t.controller as any)._context;
    context.globalState.get = (key: string) => { if (key === WEEK_CARD_AUTO_OPEN_KEY) throw new Error("corrupt"); return undefined; };
    await assert.doesNotReject(() => t.send({ type: "week_card_load" }));
    assert.equal(t.posted[0].ok, true);
    assert.equal(t.posted[0].open, "recent");
    await assert.doesNotReject(() => t.send({ type: "week_card_auto_opened" }));
    assert.deepEqual(t.writes, []);
  });

  it("storage that cannot be written, by rejecting or by throwing, never breaks the card or the question", async () => {
    for (const fail of [async () => { throw new Error("read-only"); }, () => { throw new Error("read-only"); }]) {
      const t = setup({ now: () => at(11, 24) });
      (t.controller as any)._context.globalState.update = fail;
      await t.send({ type: "week_card_load" });
      await assert.doesNotReject(() => t.send({ type: "week_card_auto_opened" }));
      await assert.doesNotReject(() => t.send({ type: "week_card_week_shown" }));
      assert.equal(t.posted[0].open, "week");
      assert.equal(asks(t), 0);
    }
  });
});

describe("week card host: saving and copying", () => {
  it("saves a valid PNG through the host and counts it only on success", async () => {
    const t = setup();
    await t.send({ type: "week_card_save_image", image: png(), format: "story" });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].bytes.length, Buffer.from(png().split(",")[1], "base64").length);
    assert.match(saveDialogs[0].defaultUri.fsPath.replace(/\\/g, "/"), /andromity-week-story-\d{4}-\d{2}-\d{2}\.png$/);
    assert.deepEqual(t.posted.at(-1), { type: "week_card_image_result", success: true, cancelled: false });
    assert.deepEqual(features, ["week_card_share_saved"]);
  });

  it("refuses anything that isn't a bounded PNG and writes nothing", async () => {
    const t = setup();
    const huge = "data:image/png;base64," + "A".repeat(12_000_001);
    const oversized = png(4000, 4000);
    const svg = "data:image/svg+xml;base64," + Buffer.from("<svg onload=alert(1)/>").toString("base64");
    for (const image of [undefined, null, 42, "", "not an image", svg, huge, oversized, png(0, 10), "data:image/png;base64,AAAA", { toString: () => png() }]) {
      await t.send({ type: "week_card_save_image", image, format: "square" });
      assert.equal(t.posted.at(-1).success, false);
    }
    assert.equal(writes.length, 0);
    assert.deepEqual(features, []);
    assert.ok(messages.every((m) => m.startsWith("error: Could not save the weekly card")));
  });

  it("a cancelled dialog writes nothing and a failed write says so calmly", async () => {
    const t = setup();
    saveTarget = undefined;
    await t.send({ type: "week_card_save_image", image: png() });
    assert.deepEqual(t.posted.at(-1), { type: "week_card_image_result", success: false, cancelled: true });
    assert.equal(writes.length, 0);
    saveTarget = { path: "/x.png" };
    failWrite = true;
    await t.send({ type: "week_card_save_image", image: png() });
    assert.equal(t.posted.at(-1).success, false);
    assert.ok(!messages.join(" ").includes("disk full"));
    assert.deepEqual(features, []);
  });

  it("falls back to a safe file name for any unknown format or card", () => {
    const day = new Date("2026-11-24T10:00:00Z");
    assert.equal(shareImageName("week", "story", day), "andromity-week-story-2026-11-24.png");
    assert.equal(shareImageName("../../etc", "../x", day), "andromity-recap-square-2026-11-24.png");
    assert.equal(shareImageName(undefined, undefined, day), "andromity-recap-square-2026-11-24.png");
    assert.equal(decodeUsagePng(png()).length, Buffer.from(png().split(",")[1], "base64").length);
  });

  it("copies a caption only when it is text of a sensible size", async () => {
    const t = setup();
    await t.send({ type: "week_card_copy_caption", caption: "My week" });
    assert.equal(clipboard, "My week");
    await t.send({ type: "week_card_copy_caption", caption: "x".repeat(2001) });
    await t.send({ type: "week_card_copy_caption", caption: 5 });
    assert.equal(clipboard, "My week");
    assert.deepEqual(features, ["week_card_share_copied"]);
  });
});

describe("week data from the engine", () => {
  it("is checked field by field before the page sees it", () => {
    const week = readWeek({
      ...WEEK, files_changed: -5, lines_added: "many", projects: 1e99, tasks_tests_green: 50, tasks_with_tests: 3,
      project_names: ["<b>ok</b>", 5, "x".repeat(200), "", "d", "e", "f", "g", "h"],
      risky_examples: ["a\u202e\u0000b", "b", "c"],
      biggest: { title: "t".repeat(300), files: 4, tests: "weird", seconds: 0, project: "p" },
      activity: { "2026-11-24": { tokens: 5, count: -1 }, "garbage": { tokens: 1, count: 1 }, "2026-11-25": "no" },
    });
    assert.equal(week.files_changed, 0);
    assert.equal(week.lines_added, 0);
    assert.ok(week.projects <= 10_000_000);
    assert.equal(week.tasks_tests_green, 3);
    assert.ok(week.project_names.length <= 6 && week.project_names.every((n: string) => n.length <= 40));
    assert.equal(week.project_names[0], "<b>ok</b>");
    assert.deepEqual(week.risky_examples, ["a b", "b"]);
    assert.equal(week.biggest.title.length, 80);
    assert.equal(week.biggest.tests, "none");
    assert.equal(week.biggest.seconds, null);
    assert.deepEqual(week.activity, { "2026-11-24": { tokens: 5, count: 0 } });
  });

  it("is refused when it isn't a week at all", () => {
    for (const raw of [null, undefined, 3, "x", {}, { success: false }, { success: true }, { success: true, window: { start: "x", end: "y" } }]) {
      assert.equal(readWeek(raw), null);
    }
  });
});

process.on("exit", () => {
  globalThis.fetch = realFetch;
});
