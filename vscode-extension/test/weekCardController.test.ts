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

function setup(options: { rpc?: unknown; storage?: Record<string, unknown>; failUpdate?: boolean } = {}) {
  const store = new Map<string, unknown>(Object.entries(options.storage ?? {}));
  const calls: Array<{ method: string; params: unknown }> = [];
  const rpc = options.rpc === undefined
    ? { call: async (method: string, params: unknown) => { calls.push({ method, params }); return structuredClone(WEEK); } }
    : options.rpc;
  const context = {
    globalState: {
      get: (key: string) => store.get(key),
      update: async (key: string, value: unknown) => { if (options.failUpdate) throw new Error("read-only"); store.set(key, value); },
    },
    extension: { packageJSON: { version: "0.2.28" } },
  };
  const controller = new WeekCardController(context, () => rpc);
  const posted: any[] = [];
  const post = (message: unknown) => posted.push(JSON.parse(JSON.stringify(message)));
  const send = (message: Record<string, unknown>) => controller.handleMessage(message, post);
  return { controller, calls, posted, post, send, store };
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
    assert.deepEqual(features, ["week_card_shown", "week_card_rating_shown"]);
  });

  it("shares one engine call between pages that load together, and does not repeat week_card_shown", async () => {
    const t = setup();
    await Promise.all([t.send({ type: "week_card_load" }), t.send({ type: "week_card_load" })]);
    assert.equal(t.calls.length, 1);
    assert.equal(t.posted.length, 2);
    await t.send({ type: "week_card_load" });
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
    assert.equal(t.posted[0].feedback, "ask");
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
    await t.send({ type: "week_card_load" });
    assert.equal(t.posted[0].feedback, "none");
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
    await next.send({ type: "week_card_load" });
    assert.equal(next.posted[0].feedback, "none");
  });

  it("does not ask while its limits can't be kept, and does not ask a card with nothing in it", async () => {
    const broken = setup({ failUpdate: true });
    await broken.send({ type: "week_card_load" });
    assert.equal(broken.posted[0].ok, true);
    const empty = setup({ rpc: { call: async () => ({ ...structuredClone(WEEK), tasks: 0, files_changed: 0, biggest: null }) } });
    await empty.send({ type: "week_card_load" });
    assert.equal(empty.posted[0].feedback, "none");
    assert.ok(!(empty.store.get(WEEK_CARD_FEEDBACK_KEY) as any));
  });

  it("asks at most five times without an answer across sessions", async () => {
    let store: Record<string, unknown> = {};
    const asks: string[] = [];
    for (let session = 0; session < 7; session++) {
      const t = setup({ storage: store });
      await t.send({ type: "week_card_load" });
      asks.push(t.posted[0].feedback);
      store = { [WEEK_CARD_FEEDBACK_KEY]: t.store.get(WEEK_CARD_FEEDBACK_KEY) };
    }
    assert.deepEqual(asks, ["ask", "ask", "ask", "ask", "ask", "none", "none"]);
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
