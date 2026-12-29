// Independent adversarial tests for the home view's tab card (Recent, This week, Activity). Every expectation is taken from
// TELEMETRY.md, the newest changelog section, package.json and the Personalisation text, not from the code. A
// failing test here is a finding; none of them was written to pass.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MiniEvent } from "./helpers/miniDom.js";
import { bootTabsPage, weekData, emptyWeek, brandNewWeek, SESSIONS, type TabsPage } from "./helpers/weekTabsPage.js";
import { getWeekCardScript } from "../src/providers/weekCard/weekCardScript.js";
import { getWeekCardStyles } from "../src/providers/weekCard/weekCardStyles.js";
import { getWeekCardHtml } from "../src/providers/weekCard/weekCardHtml.js";

const settings = new Map<string, unknown>();
let airGap: Record<string, unknown> | undefined;
const mockVscode = {
  workspace: {
    workspaceFolders: [{ uri: { fsPath: "/project" } }],
    getConfiguration: () => ({
      inspect: (key: string) => (key === "airGap.enabled" ? airGap : undefined),
      get: (key: string, fallback: unknown) => (settings.has(key) ? settings.get(key) : fallback),
      update: async (key: string, value: unknown) => { settings.set(key, value); },
    }),
    fs: { writeFile: async () => {} },
  },
  window: {
    showInformationMessage: async () => undefined, showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined, showSaveDialog: async () => undefined,
  },
  env: { clipboard: { writeText: async () => {} }, machineId: "m", sessionId: "s" },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  Uri: { file: (fsPath: string) => ({ fsPath, path: fsPath }), joinPath: () => ({ fsPath: "icon.svg" }) },
};
const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
const originalLoad = loader._load;
loader._load = function (id, ...args) {
  return id === "vscode" ? mockVscode : originalLoad.call(this, id, ...args);
};
const { WeekCardController, WEEK_CARD_MESSAGES, WEEK_CARD_AUTO_OPEN_KEY } = require("../src/providers/weekCard/weekCardController.js");
const { setFeatureUsageClient, setFeatureUsageGate } = require("../src/telemetry/featureUsage.js");
const { WEEK_CARD_FEEDBACK_KEY } = require("../src/engagement/weekCardFeedback.js");
loader._load = originalLoad;

const DOCUMENTED = [
  "week_card_shown", "week_card_slide_activity", "week_card_share_opened", "week_card_share_copied", "week_card_share_saved",
  "week_card_hidden", "week_card_enabled", "week_card_disabled", "week_card_rating_shown", "week_card_rating_off",
];
const IDS = SESSIONS.map((s) => s.id);
const realFetch = globalThis.fetch;
let features: string[] = [];
let feedbackSent: Array<{ message: string }> = [];

beforeEach(() => {
  settings.clear();
  airGap = undefined;
  features = [];
  feedbackSent = [];
  setFeatureUsageClient({ call: async (_method: string, params: any) => { features.push(params.feature); return undefined; } });
  setFeatureUsageGate(() => true);
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    feedbackSent.push(JSON.parse(init.body));
    return { ok: true };
  }) as unknown as typeof fetch;
});

const rawWeek = (overrides: Record<string, unknown> = {}) => ({ success: true, ...weekData(overrides) });

function makeHost(options: { week?: () => Record<string, unknown>; now?: () => Date; get?: (key: string) => unknown; failUpdate?: boolean; store?: Map<string, unknown> } = {}) {
  const store = options.store ?? new Map<string, unknown>();
  const writes: Array<[string, unknown]> = [];
  let current = options.week ?? (() => rawWeek());
  const clock = { now: new Date("2026-11-27T09:00:00") };
  const context = {
    globalState: {
      get: (key: string) => (options.get ? options.get(key) : store.get(key)),
      update: async (key: string, value: unknown) => {
        if (options.failUpdate) throw new Error("storage is read only");
        writes.push([key, structuredClone(value)]);
        store.set(key, value);
      },
    },
    extension: { packageJSON: { version: "0.2.28" } },
  };
  const controller = new WeekCardController(context, () => ({ call: async () => structuredClone(current()) }), options.now ?? (() => clock.now));
  const posted: any[] = [];
  const post = (message: unknown) => posted.push(JSON.parse(JSON.stringify(message)));
  return {
    controller, store, writes, posted, clock, post,
    send: (message: Record<string, unknown>) => controller.handleMessage(message, post),
    setWeek(next: () => Record<string, unknown>) { current = next; },
    lastData: () => [...posted].reverse().find((m) => m.type === "week_card_data"),
    writesTo: (key: string) => writes.filter(([k]) => k === key),
  };
}

/** Connects a page to a controller the way ChatViewProvider does: page messages go in, replies come back. */
function link(page: TabsPage, controller: any) {
  let cursor = 0;
  return {
    async pump() {
      for (let guard = 0; guard < 200 && cursor < page.sent.length; guard++) {
        const message = page.sent[cursor++];
        if (WEEK_CARD_MESSAGES.has(message.type)) await controller.handleMessage(message, (reply: unknown) => page.post(reply));
      }
    },
  };
}

const text = (page: TabsPage, id: string) => page.el(id).textContent;

describe("host: when the card opens on This week by itself", () => {
  it("the same results on the next day open on Recent, not on This week again (TELEMETRY: only for new results)", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_load" });
    assert.equal(host.lastData().open, "week");
    await host.send({ type: "week_card_auto_opened" });
    host.clock.now = new Date("2026-11-28T09:00:00");
    host.setWeek(() => rawWeek({ window: { start: "2026-11-22", end: "2026-11-28", days: 7 } }));
    await host.send({ type: "week_card_load" });
    assert.equal(host.lastData().open, "recent", "identical counts one day later still opened on This week: the window's end date is part of the results signature, so results always differ on a new day");
  });

  it("a day whose results really changed does open on This week (control)", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_load" });
    await host.send({ type: "week_card_auto_opened" });
    host.clock.now = new Date("2026-11-28T09:00:00");
    host.setWeek(() => rawWeek({ window: { start: "2026-11-22", end: "2026-11-28", days: 7 }, files_changed: 60 }));
    await host.send({ type: "week_card_load" });
    assert.equal(host.lastData().open, "week");
  });

  it("new results later on the same day never open This week again", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_load" });
    await host.send({ type: "week_card_auto_opened" });
    host.setWeek(() => rawWeek({ files_changed: 99, lines_added: 5 }));
    await host.send({ type: "week_card_load" });
    assert.equal(host.lastData().open, "recent");
  });

  it("when the open-day memory cannot be saved, the next page of the same day still opens on Recent", async () => {
    const host = makeHost({ failUpdate: true });
    await host.send({ type: "week_card_load" });
    assert.equal(host.lastData().open, "week");
    await host.send({ type: "week_card_auto_opened" });
    await host.send({ type: "week_card_load" });
    assert.equal(host.lastData().open, "recent", "with a failing write every page load opens on This week: not 'the first view of a day'");
  });

  it("two pages loading together are not both told to open on This week", async () => {
    const host = makeHost();
    await Promise.all([host.send({ type: "week_card_load" }), host.send({ type: "week_card_load" })]);
    const opens = host.posted.filter((m) => m.type === "week_card_data").map((m) => m.open);
    assert.deepEqual(opens.sort(), ["recent", "week"], "both panels got open:week before either could report that it had opened");
  });

  for (const [name, stored] of [
    ["a string", "yesterday"], ["a number", 5], ["null", null], ["an array", []], ["nested objects", { day: {}, signature: {} }],
    ["an object with an inherited day", Object.create({ day: "2026-11-27" })],
  ] as Array<[string, unknown]>) {
    it(`tampered open-day memory (${name}) never throws and yields a valid answer`, async () => {
      const host = makeHost({ get: (key) => (key === WEEK_CARD_AUTO_OPEN_KEY ? stored : undefined) });
      await host.send({ type: "week_card_load" });
      assert.ok(["week", "recent"].includes(host.lastData().open));
      await host.send({ type: "week_card_auto_opened" });
    });
  }

  it("a storage read that throws means Recent, and a later write is not attempted from garbage", async () => {
    const host = makeHost({ get: () => { throw new Error("corrupt"); } });
    await host.send({ type: "week_card_load" });
    assert.equal(host.lastData().open, "recent");
    await host.send({ type: "week_card_auto_opened" });
    assert.equal(host.writesTo(WEEK_CARD_AUTO_OPEN_KEY).length, 0);
  });

  it("a week without results never opens on This week", async () => {
    const host = makeHost({ week: () => rawWeek({ tasks: 3, files_changed: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0 }) });
    await host.send({ type: "week_card_load" });
    assert.equal(host.lastData().open, "recent");
  });

  it("a forged week_card_auto_opened writes nothing before any load, when disabled, after a week without results, or after Recent was the answer", async () => {
    const early = makeHost();
    await early.send({ type: "week_card_auto_opened" });
    assert.equal(early.writes.length, 0, "before any load");

    const off = makeHost();
    await off.send({ type: "week_card_load" });
    settings.set("home.weekCard", false);
    await off.send({ type: "week_card_auto_opened" });
    assert.equal(off.writesTo(WEEK_CARD_AUTO_OPEN_KEY).length, 0, "while disabled");
    settings.clear();

    const empty = makeHost({ week: () => rawWeek({ files_changed: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0 }) });
    await empty.send({ type: "week_card_load" });
    await empty.send({ type: "week_card_auto_opened" });
    assert.equal(empty.writes.length, 0, "no results");

    const done = makeHost();
    await done.send({ type: "week_card_load" });
    for (let i = 0; i < 200; i++) await done.send({ type: "week_card_auto_opened" });
    assert.equal(done.writesTo(WEEK_CARD_AUTO_OPEN_KEY).length, 1, "a flood of forged reports writes once");
    await done.send({ type: "week_card_load" });
    assert.equal(done.lastData().open, "recent");
  });

  it("opening on This week is never reported to usage telemetry", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_load" });
    await host.send({ type: "week_card_auto_opened" });
    assert.deepEqual(features, []);
  });
});

describe("host: the question and its counts", () => {
  const feedbackState = (host: ReturnType<typeof makeHost>) => host.store.get(WEEK_CARD_FEEDBACK_KEY) as any;

  it("loading the card never counts a view or an ask: only seeing This week does", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_load" });
    assert.equal(feedbackState(host), undefined);
    assert.equal(host.lastData().feedback, "none");
    assert.ok(!features.includes("week_card_rating_shown"));
    assert.ok(!features.includes("week_card_shown"));
  });

  it("a hundred reports that This week was shown count one view, one ask and one week_card_shown", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_load" });
    await Promise.all(Array.from({ length: 100 }, () => host.send({ type: "week_card_week_shown" })));
    assert.deepEqual(features.filter((f) => f === "week_card_shown"), ["week_card_shown"]);
    assert.deepEqual(features.filter((f) => f === "week_card_rating_shown"), ["week_card_rating_shown"]);
    assert.equal(feedbackState(host).views, 1);
    assert.equal(feedbackState(host).asks, 1);
  });

  it("a week without results counts This week as shown once but never a view or an ask", async () => {
    const host = makeHost({ week: () => rawWeek({ files_changed: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0 }) });
    await host.send({ type: "week_card_load" });
    await host.send({ type: "week_card_week_shown" });
    assert.equal(feedbackState(host), undefined);
    assert.ok(!features.includes("week_card_rating_shown"));
    assert.deepEqual(host.posted.filter((m) => m.type === "week_card_feedback_state"), []);
  });

  it("a disabled card ignores week_card_week_shown entirely", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_load" });
    settings.set("home.weekCard", false);
    await host.send({ type: "week_card_week_shown" });
    assert.deepEqual(features, []);
    assert.equal(feedbackState(host), undefined);
  });

  it("week_card_week_shown before any week was loaded does nothing", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_week_shown" });
    assert.deepEqual(features, []);
    assert.equal(feedbackState(host), undefined);
  });

  it("storage that cannot be written means no question (TELEMETRY: not asked if Andromity can't save how often)", async () => {
    const host = makeHost({ failUpdate: true });
    await host.send({ type: "week_card_load" });
    await host.send({ type: "week_card_week_shown" });
    assert.ok(!features.includes("week_card_rating_shown"));
    assert.deepEqual(host.posted.filter((m) => m.type === "week_card_feedback_state" && m.step === "ask"), []);
  });

  it("storage that cannot be read means no question", async () => {
    const host = makeHost({ get: () => { throw new Error("corrupt"); } });
    await host.send({ type: "week_card_load" });
    await host.send({ type: "week_card_week_shown" });
    assert.ok(!features.includes("week_card_rating_shown"));
  });

  for (const [name, stored, asked] of [
    ["tampered numbers are repaired and the question is allowed", { status: "active", views: "x", asks: -5, answers: NaN, lastAnswerAtView: Infinity }, true],
    ["a stored 'never' stays never", { status: "never", views: 0, asks: 0, answers: 0, lastAnswerAtView: 0 }, false],
    ["five asks without an answer end the question", { status: "active", views: 9, asks: 5, answers: 0, lastAnswerAtView: 0 }, false],
    ["three answers end the question for good", { status: "active", views: 500, asks: 0, answers: 3, lastAnswerAtView: 0 }, false],
    ["fewer than ten sessions after an answer: not yet", { status: "active", views: 12, asks: 0, answers: 1, lastAnswerAtView: 4 }, false],
    ["ten sessions after an answer: asked again", { status: "active", views: 12, asks: 0, answers: 1, lastAnswerAtView: 3 }, true],
    ["an answer 'from the future' cannot be repaired into a quick re-ask", { status: "active", views: 2, asks: 0, answers: 1, lastAnswerAtView: 9999 }, false],
  ] as Array<[string, unknown, boolean]>) {
    it(`stored state: ${name}`, async () => {
      const host = makeHost();
      host.store.set(WEEK_CARD_FEEDBACK_KEY, stored);
      await host.send({ type: "week_card_load" });
      await host.send({ type: "week_card_week_shown" });
      assert.equal(features.includes("week_card_rating_shown"), asked);
    });
  }

  it("a question decided before air-gap mode was switched on is not handed to a page afterwards", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_load" });
    await host.send({ type: "week_card_week_shown" });
    assert.ok(features.includes("week_card_rating_shown"));
    airGap = { globalValue: true };
    await host.send({ type: "week_card_load" });
    assert.equal(host.lastData().feedback, "none", "CHANGELOG: never in air-gap mode, yet the page was told to show the question");
  });

  it("the card's data message never carries a question for a week without results", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_load" });
    await host.send({ type: "week_card_week_shown" });
    host.setWeek(() => rawWeek({ files_changed: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0 }));
    await host.send({ type: "week_card_load" });
    assert.equal(host.lastData().feedback, "none");
  });

  it("a rating sends only the documented text and counts only after it was sent", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_load" });
    await host.send({ type: "week_card_week_shown" });
    await host.send({ type: "week_card_rate", rating: "up" });
    assert.deepEqual(feedbackSent.map((f) => f.message), ["[week up]"]);
    assert.equal(feedbackState(host).answers, 1);
    assert.deepEqual(features.filter((f) => !DOCUMENTED.includes(f)), []);
  });
});

describe("page and host together", () => {
  it("day one: opens on This week, asks once, moves to Activity by itself, and reports none of the moves", async () => {
    const host = makeHost();
    const page = bootTabsPage();
    const wire = link(page, host.controller);
    page.config(true);
    await wire.pump();
    assert.deepEqual(page.selectedTabs(), ["week"]);
    assert.equal(page.sentOf("week_card_auto_opened").length, 1);
    assert.deepEqual(features.sort(), ["week_card_rating_shown", "week_card_shown"]);
    page.advance(60_000);
    assert.deepEqual(page.selectedTabs(), ["activity"]);
    await wire.pump();
    assert.deepEqual(features.sort(), ["week_card_rating_shown", "week_card_shown"], "the automatic move reached telemetry");
    assert.equal(page.sentOf("week_card_event").length, 0);
  });

  it("the question counted as shown is not taken away by the automatic move 8 seconds later", async () => {
    const host = makeHost();
    const page = bootTabsPage();
    const wire = link(page, host.controller);
    page.config(true);
    await wire.pump();
    assert.equal(page.el("week-card-feedback").hidden, false, "the question is on screen when it is counted");
    page.advance(60_000);
    const asks = (host.store.get(WEEK_CARD_FEEDBACK_KEY) as any).asks;
    const stillVisible = !page.el("week-card-feedback").hidden;
    assert.ok(stillVisible, "the question was counted as shown (asks=" + asks + ") but the card moved to Activity and hid it after a few seconds, unanswered");
  });

  it("the next page of the same day opens on Recent and never moves", async () => {
    const host = makeHost();
    const first = bootTabsPage();
    const firstWire = link(first, host.controller);
    first.config(true);
    await firstWire.pump();
    const second = bootTabsPage();
    const secondWire = link(second, host.controller);
    second.config(true);
    await secondWire.pump();
    assert.deepEqual(second.selectedTabs(), ["recent"]);
    assert.equal(second.sentOf("week_card_week_shown").length, 0);
    assert.equal(second.sentOf("week_card_auto_opened").length, 0);
    second.advance(10 * 60_000);
    assert.deepEqual(second.selectedTabs(), ["recent"]);
  });

  it("three pages, one controller: one week_card_shown, one ask counted, and only documented names", async () => {
    const host = makeHost();
    const pages = [0, 1, 2].map(() => bootTabsPage());
    const wires = pages.map((p) => link(p, host.controller));
    pages.forEach((p) => p.config(true));
    await Promise.all(wires.map((w) => w.pump()));
    assert.equal(features.filter((f) => f === "week_card_shown").length, 1);
    assert.equal(features.filter((f) => f === "week_card_rating_shown").length, 1);
    assert.equal((host.store.get(WEEK_CARD_FEEDBACK_KEY) as any).asks, 1);
    assert.deepEqual(features.filter((f) => !DOCUMENTED.includes(f)), []);
  });

  it("a disabled card makes no request and its forged reports are ignored", async () => {
    const host = makeHost();
    const page = bootTabsPage();
    const wire = link(page, host.controller);
    page.config(false);
    await wire.pump();
    assert.equal(page.sentOf("week_card_load").length, 0);
    settings.set("home.weekCard", false);
    for (const type of ["week_card_week_shown", "week_card_auto_opened", "week_card_event"]) await host.send({ type, event: "slide_activity" });
    assert.deepEqual(features, []);
  });

  it("every message the page script can post is a message the host handles, and nothing else is posted under a week_card_ name", () => {
    const source = getWeekCardScript();
    const posted = [...source.matchAll(/type: '(week_card_[a-z_]+)'/g)].map((m) => m[1]);
    const incoming = new Set(["week_card_config", "week_card_data", "week_card_feedback_state", "week_card_image_result", "week_card_caption_result"]);
    assert.ok(posted.length >= 8);
    for (const name of posted) assert.ok(WEEK_CARD_MESSAGES.has(name), name + " is posted by the page but the host does not handle it");
    for (const name of WEEK_CARD_MESSAGES) {
      if (!posted.includes(name) && !incoming.has(name as string)) {
        assert.ok(["week_card_feedback_sync"].includes(name as string), name + " is handled by the host but the page never sends it");
      }
    }
  });

  it("telemetry names stay the documented set across the whole day-one flow including hide", async () => {
    const host = makeHost();
    const page = bootTabsPage();
    const wire = link(page, host.controller);
    page.config(true);
    await wire.pump();
    page.click("week-tab-activity");
    page.click("week-share-open");
    await wire.pump();
    page.click("week-card-hide");
    await wire.pump();
    assert.deepEqual(features.filter((f) => !DOCUMENTED.includes(f)), []);
    for (const name of features) assert.ok(!/\d/.test(name.replace("week_card", "")), name);
  });
});

describe("page: it opens on Recent and Recent never moves under the cursor", () => {
  it("opens on Recent, and ten minutes of refreshes that keep saying Recent never move it", () => {
    const page = bootTabsPage();
    page.config(true);
    for (let minute = 0; minute < 10; minute++) {
      page.data(weekData(), { open: "recent" });
      page.advance(60_000);
      assert.deepEqual(page.selectedTabs(), ["recent"], "minute " + minute);
    }
    assert.equal(page.sentOf("week_card_auto_opened").length, 0);
    assert.equal(page.sentOf("week_card_week_shown").length, 0);
    assert.deepEqual(page.violations(IDS), []);
  });

  it("the card opens on Recent when its data arrives before the session list does, and stays on Recent once the list arrives", () => {
    const page = bootTabsPage({ sessions: "skeleton" });
    page.config(true);
    page.data(weekData(), { open: "recent" });
    page.renderRecent(SESSIONS);
    assert.deepEqual(page.selectedTabs(), ["recent"], "the skeleton rows made Recent look unavailable, so the card fell back to This week and never returned");
  });

  it("a later answer of 'week' does not swap the tab under a hovering pointer", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    page.hover(true);
    page.data(weekData({ window: { start: "2026-11-22", end: "2026-11-28", days: 7 } }), { open: "week" });
    assert.deepEqual(page.selectedTabs(), ["recent"], "Recent moved under the cursor");
  });

  it("a later answer of 'week' does not swap the tab under keyboard focus inside the card", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    page.focusIn("week-tab-recent");
    page.data(weekData({ window: { start: "2026-11-22", end: "2026-11-28", days: 7 } }), { open: "week" });
    assert.deepEqual(page.selectedTabs(), ["recent"], "the tab with keyboard focus was swapped away");
  });

  it("the session list emptying and refilling while the person is on Recent does not leave them on This week", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    page.renderRecent([]);
    page.renderRecent(SESSIONS);
    assert.deepEqual(page.selectedTabs(), ["recent"], "Recent went away for a moment and the card never came back to it");
    assert.deepEqual(page.violations(IDS), []);
  });

  it("only exactly 'week' opens This week: other values, types and spellings never do and never report an open", () => {
    for (const open of [undefined, null, "recent", "Week", "WEEK", " week", "week ", "weeks", ["week"], { toString: () => "week" }, true, 1, {}, ""]) {
      const page = bootTabsPage();
      page.config(true);
      page.data(weekData(), { open });
      assert.deepEqual(page.selectedTabs(), ["recent"], JSON.stringify(open));
      assert.equal(page.sentOf("week_card_auto_opened").length, 0, JSON.stringify(open));
      page.advance(30_000);
      assert.deepEqual(page.selectedTabs(), ["recent"], JSON.stringify(open) + " moved later");
    }
  });

  it("the page does not claim an automatic open for a week without results, even when the host says week", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(emptyWeek(), { open: "week" });
    assert.equal(page.sentOf("week_card_auto_opened").length, 0);
    assert.deepEqual(page.selectedTabs(), ["recent"]);
  });

  it("the person's own choice beats a later open:week, and a repeated open:week reports once", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    page.click("week-tab-recent");
    page.data(weekData({ files_changed: 50 }), { open: "week" });
    assert.deepEqual(page.selectedTabs(), ["recent"]);
    assert.equal(page.sentOf("week_card_auto_opened").length, 0);

    const other = bootTabsPage();
    other.config(true);
    for (let i = 0; i < 5; i++) other.data(weekData({ files_changed: 48 + i }), { open: "week" });
    assert.equal(other.sentOf("week_card_auto_opened").length, 1);
    assert.equal(other.sentOf("week_card_week_shown").length, 1);
  });

  it("with no past sessions at all the card shows This week, and a brand-new person gets one panel without tabs", () => {
    const page = bootTabsPage({ sessions: [] });
    page.config(true);
    page.data(brandNewWeek(), { open: "recent" });
    assert.equal(page.card().hidden, false);
    assert.equal(page.el("week-tabs").hidden, true, "tabs shown to a brand-new person");
    assert.equal(page.el("week-card-title").hidden, false);
    assert.deepEqual(page.visiblePanes(), ["week"]);
    assert.match(text(page, "week-slide-week"), /Your first week starts here/);
    assert.ok(!/\d/.test(text(page, "week-slide-week")), "numbers in the brand-new panel: " + text(page, "week-slide-week"));
    assert.deepEqual(page.violations(), []);
  });
});

describe("page: the automatic move to Activity", () => {
  const armed = (options: { reducedMotion?: boolean } = {}) => {
    const page = bootTabsPage(options);
    page.config(true);
    page.data(weekData(), { open: "week" });
    return page;
  };

  it("happens once after a few seconds, is announced to no one and reports nothing", () => {
    const page = armed();
    page.advance(7_900);
    assert.deepEqual(page.selectedTabs(), ["week"]);
    page.advance(200);
    assert.deepEqual(page.selectedTabs(), ["activity"]);
    assert.equal(text(page, "week-card-live"), "", "a move the person did not make was announced");
    assert.equal(page.sentOf("week_card_event").length, 0);
  });

  it("is once: going back to This week and waiting never moves it again, and fresh data does not re-arm it", () => {
    const page = armed();
    page.advance(9_000);
    page.click("week-tab-week");
    page.advance(10 * 60_000);
    page.data(weekData({ files_changed: 50 }), { open: "week" });
    page.advance(10 * 60_000);
    assert.deepEqual(page.selectedTabs(), ["week"]);
  });

  it("never happens after the person picked a tab, even the one already open, or used the keyboard", () => {
    for (const how of ["click-same", "click-recent", "arrow"]) {
      const page = armed();
      page.advance(3_000);
      if (how === "click-same") page.click("week-tab-week");
      if (how === "click-recent") { page.click("week-tab-recent"); page.click("week-tab-week"); }
      if (how === "arrow") { page.focusIn("week-tab-week"); page.key("week-tab-week", "ArrowRight"); page.key("week-tab-activity", "ArrowLeft"); }
      page.advance(60_000);
      assert.ok(page.selectedTabs()[0] !== "activity" || how === "arrow", how + " " + page.selectedTabs());
      if (how === "arrow") assert.deepEqual(page.selectedTabs(), ["week"]);
    }
  });

  it("is paused while the pointer is over the card and resumes after it leaves", () => {
    const page = armed();
    page.advance(2_000);
    page.hover(true);
    page.advance(120_000);
    assert.deepEqual(page.selectedTabs(), ["week"]);
    page.hover(false);
    page.advance(500);
    assert.deepEqual(page.selectedTabs(), ["week"], "moved immediately after the pointer left");
    page.advance(10_000);
    assert.deepEqual(page.selectedTabs(), ["activity"]);
  });

  it("is paused while anything inside the card has keyboard focus, including the note box of the question", () => {
    const page = armed();
    page.focusIn("week-tab-week");
    page.advance(120_000);
    assert.deepEqual(page.selectedTabs(), ["week"]);
    page.post({ type: "week_card_feedback_state", step: "note-up", busy: false });
    page.focusIn("week-note-input");
    page.advance(120_000);
    assert.deepEqual(page.selectedTabs(), ["week"]);
    assert.equal(page.violations().length, 0);
  });

  it("never happens with reduced motion, including when it is switched on while waiting", () => {
    const page = armed({ reducedMotion: true });
    page.advance(60_000);
    assert.deepEqual(page.selectedTabs(), ["week"]);
    const late = armed();
    late.advance(4_000);
    late.state.reduced = true;
    late.advance(60_000);
    assert.deepEqual(late.selectedTabs(), ["week"]);
  });

  it("never happens while the document is hidden, and not at all if the home view is hidden when it comes due", () => {
    const hiddenDoc = armed();
    hiddenDoc.page.hidden = true;
    hiddenDoc.advance(60_000);
    assert.deepEqual(hiddenDoc.selectedTabs(), ["week"]);
    hiddenDoc.page.hidden = false;
    hiddenDoc.fireDocument("visibilitychange");
    hiddenDoc.advance(7_000);
    assert.deepEqual(hiddenDoc.selectedTabs(), ["week"], "moved sooner than a few seconds after becoming visible");
    hiddenDoc.advance(2_000);
    assert.deepEqual(hiddenDoc.selectedTabs(), ["activity"]);

    for (const hide of ["zero", "hero"] as const) {
      const homeHidden = armed();
      homeHidden.advance(3_000);
      if (hide === "zero") homeHidden.setZeroState(false); else homeHidden.setHome(false);
      homeHidden.advance(60_000);
      if (hide === "zero") homeHidden.setZeroState(true); else homeHidden.setHome(true);
      homeHidden.advance(60_000);
      assert.deepEqual(homeHidden.selectedTabs(), ["week"], "moved while or after the home view was hidden (" + hide + ")");
    }
  });

  it("does not run behind the share dialog the person opened", () => {
    const page = armed();
    page.hover(true);
    page.advance(2_000);
    page.focusIn("week-share-open");
    page.click("week-share-open");
    assert.equal(page.el("week-share-dialog").hasAttribute("open"), true);
    page.hover(false);
    page.focusOut(page.el("week-share-close"));
    page.advance(60_000);
    assert.deepEqual(page.selectedTabs(), ["week"], "the card moved to Activity behind the open share dialog and hid the button that will get focus back");
  });

  it("is cancelled when the card is switched off while waiting, with no timer left behind", () => {
    const page = armed();
    page.advance(3_000);
    page.config(false);
    assert.equal(page.timers.size, 0);
    page.advance(60_000);
    assert.equal(page.card().hidden, true);
    assert.deepEqual(page.violations(), []);
  });
});

describe("page: This week is counted as seen only when it is seen", () => {
  it("a result that arrives while the home view is hidden is not an automatic open and not a view of This week", () => {
    const page = bootTabsPage();
    page.config(true);
    page.setZeroState(false);
    page.data(weekData(), { open: "week" });
    assert.equal(page.sentOf("week_card_auto_opened").length, 0, "the first view of the day was recorded although no one saw the card");
    assert.equal(page.sentOf("week_card_week_shown").length, 0, "the question was counted as shown to a hidden home view");
  });

  it("a result that arrives while the document is hidden is not a view of This week", () => {
    const page = bootTabsPage();
    page.config(true);
    page.page.hidden = true;
    page.data(weekData(), { open: "week" });
    assert.equal(page.sentOf("week_card_week_shown").length, 0, "counted as shown to a hidden page");
  });

  it("is reported exactly once per page however often the tab is visited", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    for (let i = 0; i < 5; i++) { page.click("week-tab-week"); page.click("week-tab-activity"); page.click("week-tab-recent"); }
    page.click("week-tab-week");
    assert.equal(page.sentOf("week_card_week_shown").length, 1);
  });

  it("is never reported by visiting Recent or Activity alone", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    page.click("week-tab-activity");
    page.click("week-tab-recent");
    assert.equal(page.sentOf("week_card_week_shown").length, 0);
    assert.equal(page.sentOf("week_card_event").length, 1, "Activity opened by the person is reported once");
  });

  it("the question is hidden on Recent and visible on This week and Activity, so the automatic move never takes it away", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    page.post({ type: "week_card_feedback_state", step: "ask", busy: false });
    assert.equal(page.el("week-card-feedback").hidden, true);
    page.click("week-tab-week");
    assert.equal(page.el("week-card-feedback").hidden, false);
    page.click("week-tab-activity");
    assert.equal(page.el("week-card-feedback").hidden, false);
    page.click("week-tab-recent");
    assert.equal(page.el("week-card-feedback").hidden, true);
  });

  it("a question that arrives after the week emptied is not shown for a week without results", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "week" });
    page.data(emptyWeek({ window: { start: "2026-11-22", end: "2026-11-28", days: 7 } }), { feedback: "none" });
    page.post({ type: "week_card_feedback_state", step: "ask", busy: false });
    assert.match(text(page, "week-slide-week"), /No file changes yet this week/);
    assert.equal(page.el("week-card-feedback").hidden, true, "TELEMETRY: not asked about a week with no results");
  });
});

describe("page: no zeros", () => {
  const numbersIn = (page: TabsPage) => text(page, "week-slide-week");

  it("a week with no results says so and shows no number and no share button", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(emptyWeek(), { open: "recent" });
    page.click("week-tab-week");
    assert.match(numbersIn(page), /No file changes yet this week/);
    assert.ok(!/\d/.test(numbersIn(page)), numbersIn(page));
    assert.equal(page.el("week-slide-week").querySelector("#week-share-open"), null);
  });

  for (const [name, overrides] of [
    ["checks ran but no file changed", { files_changed: 0, projects: 0, lines_added: 0, lines_removed: 0, check_runs: 5, test_runs: 5, tasks_with_tests: 2, tasks_tests_green: 2, biggest: null }],
    ["risky commands were stopped but no file changed", { files_changed: 0, projects: 0, lines_added: 0, lines_removed: 0, check_runs: 0, test_runs: 0, tasks_with_tests: 0, tasks_tests_green: 0, risky_stopped: 2, biggest: null }],
    ["sensitive files were kept private but no file changed", { files_changed: 0, projects: 0, lines_added: 0, lines_removed: 0, check_runs: 0, test_runs: 0, tasks_with_tests: 0, tasks_tests_green: 0, risky_stopped: 0, sensitive_kept: 3, biggest: null }],
  ] as Array<[string, Record<string, unknown>]>) {
    it(`a week where ${name} shows no '0 files changed' and no '+0 / −0 lines' (CHANGELOG: says so instead of showing zeros)`, () => {
      const page = bootTabsPage();
      page.config(true);
      page.data(emptyWeek(overrides), { open: "week" });
      const shown = numbersIn(page);
      assert.ok(!/\b0 files? changed/.test(shown), shown);
      assert.ok(!/\+0\b/.test(shown) && !/−0\b/.test(shown), shown);
      assert.ok(!/\b0 projects?/.test(shown), shown);
    });
  }

  it("a week with results never prints undefined, NaN, null or [object] for fields the engine left out", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data({ files_changed: 3, window: { start: "2026-11-21", end: "2026-11-27", days: 7 } }, { open: "week" });
    const shown = numbersIn(page);
    assert.ok(!/undefined|NaN|\bnull\b|\[object/.test(shown), shown);
  });

  it("the Activity tab never prints a zero session count, token total or streak for an empty map", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(emptyWeek({ activity: {} }), { open: "recent" });
    page.click("week-tab-activity");
    assert.equal(page.el("week-slide-activity").querySelector(".week-map-foot"), null, "a summary line of zeros under an empty map");
    assert.match(page.el("week-slide-activity").textContent, /Your map fills in as you work/);
  });
});

describe("page: Recent Sessions is never lost, duplicated or stranded", () => {
  it("setting off and on: the list returns to the page when off and into the card when on", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    assert.equal(page.section().parent, page.pane());
    page.config(false);
    assert.notEqual(page.section().parent, page.pane());
    assert.equal(page.rendered(page.section()), true, "Recent Sessions is not shown on its own while the card is off");
    assert.deepEqual(page.violations(IDS), []);
    page.config(true);
    assert.equal(page.section().parent, page.pane());
    assert.deepEqual(page.violations(IDS), []);
  });

  it("Hide stats: Recent Sessions shows on its own above the note and nothing is stranded", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "week" });
    page.click("week-card-hide");
    page.config(false);
    assert.equal(page.rendered(page.section()), true);
    assert.equal(page.el("week-card-note").hidden, false);
    assert.deepEqual(page.violations(IDS), []);
    page.renderRecent(SESSIONS.slice(0, 2));
    assert.equal(page.rendered(page.section()), true);
    assert.deepEqual(page.realCards(), ["s1", "s2"]);
  });

  it("Hide stats that the host refuses (the setting stays on) leaves the card and the list as they were", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    page.click("week-tab-week");
    page.click("week-card-hide");
    page.config(true);
    assert.equal(page.card().hidden, false);
    assert.equal(page.el("week-card-note").hidden, true);
    assert.deepEqual(page.violations(IDS), []);
  });

  it("an engine error before any data leaves Recent Sessions on its own, and a later good answer moves it in", () => {
    const page = bootTabsPage();
    page.config(true);
    page.post({ type: "week_card_data", ok: false, error: "x", feedback: "none" });
    assert.equal(page.card().hidden, true);
    assert.equal(page.rendered(page.section()), true);
    page.advance(20_000);
    page.run("weekRequest()");
    assert.equal(page.sentOf("week_card_load").length, 2, "no retry after the retry delay");
    page.data(weekData(), { open: "recent" });
    assert.deepEqual(page.violations(IDS), []);
  });

  it("an engine error after data keeps the card exactly as it was", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    page.post({ type: "week_card_data", ok: false, error: "x", feedback: "none" });
    page.post({ type: "week_card_data", ok: false });
    assert.deepEqual(page.selectedTabs(), ["recent"]);
    assert.equal(page.section().parent, page.pane());
    assert.deepEqual(page.violations(IDS), []);
  });

  it("an engine that was not running when the page asked still gets its week once it starts (backend_ready within 15 seconds)", () => {
    const page = bootTabsPage();
    page.config(true);
    page.post({ type: "week_card_data", ok: false, error: "Andromity's engine is not running yet. Your week appears when it starts.", feedback: "none" });
    page.advance(3_000);
    page.run("weekRequest()");
    assert.equal(page.sentOf("week_card_load").length, 1, "an ordinary request inside the retry delay still waits");
    page.run("weekRequest(true)");
    assert.equal(page.sentOf("week_card_load").length, 2, "the engine started 3 seconds later, the page asked again, and the request was swallowed by the retry delay; the card stays away until some later trigger");
    const chat = readFileSync(join(process.cwd().endsWith("vscode-extension") ? process.cwd() : join(process.cwd(), "vscode-extension"), "src", "providers", "chatview", "chatClientScript.ts"), "utf8");
    const ready = chat.slice(chat.indexOf("case 'backend_ready'"), chat.indexOf("case 'backend_ready'") + 400);
    assert.match(ready, /weekRequest\(true\)/, "backend_ready must ask with the engine-started flag");
  });

  it("the session list emptying and refilling never loses, duplicates or strands the rows", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    page.renderRecent([]);
    assert.deepEqual(page.violations(), []);
    assert.equal(page.section().parent === page.pane(), false, "an empty list was left inside the card");
    page.renderRecent(null);
    page.renderRecent(SESSIONS);
    assert.deepEqual(page.violations(IDS), []);
    page.renderRecent([{ id: "current", name: "x", message_count: 4 }]);
    assert.deepEqual(page.violations(), []);
    page.renderRecent(SESSIONS);
    assert.equal(page.countById("recent-sessions-section"), 1);
  });

  it("renderHomeRecentSessions before the week script has any data does not throw and does not touch the card", () => {
    const page = bootTabsPage({ sessions: "skeleton" });
    assert.doesNotThrow(() => page.renderRecent(SESSIONS));
    assert.equal(page.card().hidden, true);
    assert.notEqual(page.section().parent, page.pane());
    page.config(true);
    assert.doesNotThrow(() => page.renderRecent(SESSIONS));
    assert.equal(page.card().hidden, true);
  });

  it("skeleton rows are never counted as sessions and never moved into the card", () => {
    const page = bootTabsPage({ sessions: "skeleton" });
    page.config(true);
    page.data(weekData(), { open: "recent" });
    assert.notEqual(page.section().parent, page.pane());
    assert.equal(page.el("week-tab-recent").hidden, true);
    assert.deepEqual(page.violations(), []);
  });

  it("a session switch that hides the home view and shows it again keeps everything", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    page.setZeroState(false);
    page.renderRecent(SESSIONS.slice(1));
    page.setZeroState(true);
    page.run("weekRequest()");
    assert.deepEqual(page.violations(["s2", "s3"]), []);
    assert.deepEqual(page.selectedTabs(), ["recent"]);
  });

  it("clicking a session row or its title and the All button reach the chat's delegated handler wherever the list sits", () => {
    const page = bootTabsPage();
    const probe = () => {
      page.delegated.length = 0;
      const rows = page.list().querySelectorAll(".recent-session-card");
      rows[1].dispatchEvent(new MiniEvent("click"));
      rows[2].querySelector(".recent-session-title")!.dispatchEvent(new MiniEvent("click"));
      assert.deepEqual(page.delegated, [{ action: "switch-session", id: "s2" }, { action: "switch-session", id: "s3" }]);
    };
    probe();
    page.config(true);
    page.data(weekData(), { open: "recent" });
    probe();
    page.delegated.length = 0;
    page.click("week-card-all");
    assert.deepEqual(page.delegated, [{ action: "view-all-sessions", id: null }]);
    page.click("week-tab-week");
    page.click("week-tab-recent");
    probe();
    page.config(false);
    probe();
    page.delegated.length = 0;
    page.section().querySelector(".recent-header-btn")!.dispatchEvent(new MiniEvent("click"));
    assert.deepEqual(page.delegated, [{ action: "view-all-sessions", id: null }], "the section's own All button stopped working when the card is off");
  });

  it("a random walk over every operation never breaks an invariant or throws", () => {
    let seed = 20261127;
    const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const pick = <T,>(items: T[]): T => items[Math.floor(random() * items.length)];
    const lists = [SESSIONS, SESSIONS.slice(0, 1), [], null, [{ id: "current", name: "x", message_count: 4 }], SESSIONS.slice(1)];
    const weeks = [weekData(), emptyWeek(), brandNewWeek(), weekData({ files_changed: 7, check_runs: 0 }), emptyWeek({ risky_stopped: 2 })];
    const opens = ["week", "recent", undefined, "x"];
    for (let run = 0; run < 12; run++) {
      const page = bootTabsPage({ sessions: run % 3 === 0 ? "skeleton" : SESSIONS });
      let rows: string[] = run % 3 === 0 ? [] : IDS;
      const log: string[] = [];
      for (let step = 0; step < 150; step++) {
        const op = Math.floor(random() * 17);
        try {
          switch (op) {
            case 0: log.push("config on"); page.config(true); break;
            case 1: log.push("config off"); page.config(false); break;
            case 2: if (!page.el("week-card-hide").hidden && !page.card().hidden) { log.push("hide"); page.click("week-card-hide"); page.config(false); } break;
            case 3: case 4: { const week = pick(weeks); const open = pick(opens); log.push("data " + open); page.data(week, { open }); break; }
            case 5: log.push("error"); page.post({ type: "week_card_data", ok: false }); break;
            case 6: case 7: {
              const list = pick(lists); log.push("list " + JSON.stringify(list && list.map((s) => s.id)));
              page.renderRecent(list);
              if (list && list.length) { const past = list.filter((s) => s.id !== "current" && s.message_count > 0).slice(0, 3); if (past.length) rows = past.map((s) => s.id); }
              break;
            }
            case 8: { const tab = pick(["recent", "week", "activity"]); if (!page.el("week-tab-" + tab).hidden && !page.card().hidden && !page.el("week-card-body").hidden) { log.push("click " + tab); page.click("week-tab-" + tab); } break; }
            case 9: { const tab = pick(["recent", "week", "activity"]); if (!page.el("week-tab-" + tab).hidden && !page.card().hidden && !page.el("week-card-body").hidden) { const key = pick(["ArrowLeft", "ArrowRight", "Home", "End", "ArrowUp", "ArrowDown", "x"]); log.push("key " + key); page.key("week-tab-" + tab, key); } break; }
            case 10: { const ms = Math.floor(random() * 70_000); log.push("advance " + ms); page.advance(ms); break; }
            case 11: { const on = random() < 0.5; log.push("zero " + on); page.setZeroState(on); break; }
            case 12: { const on = random() < 0.5; log.push("hover " + on); page.hover(on); break; }
            case 13: { const on = random() < 0.5; log.push("hidden " + on); page.page.hidden = on; page.fireDocument("visibilitychange"); break; }
            case 14: log.push("request"); page.run("weekRequest()"); break;
            case 15: { const step2 = pick(["ask", "none", "note-up", "note-down"]); log.push("feedback " + step2); page.post({ type: "week_card_feedback_state", step: step2, busy: random() < 0.5 }); break; }
            case 16: { const present = page.el("week-slide-week").querySelector("#week-share-open"); if (present && !page.card().hidden) { log.push("share"); page.click("week-share-open"); } break; }
          }
        } catch (error) {
          assert.fail("run " + run + " step " + step + " threw " + String((error as Error).stack) + "\n" + log.slice(-12).join("\n"));
        }
        const bad = page.violations(rows);
        assert.deepEqual(bad, [], "run " + run + " step " + step + "\n" + log.slice(-12).join("\n"));
      }
    }
  });
});

describe("page: tabs are accessible", () => {
  const withTabs = (sessions = SESSIONS) => {
    const page = bootTabsPage({ sessions });
    page.config(true);
    page.data(weekData(), { open: "recent" });
    return page;
  };

  it("the markup has a labelled tablist, three tabs wired to three tabpanels, and nothing selected before data arrives", () => {
    const page = bootTabsPage();
    const list = page.el("week-tabs");
    assert.equal(list.getAttribute("role"), "tablist");
    assert.ok(list.getAttribute("aria-label"));
    for (const [tab, pane] of [["recent", "week-pane-recent"], ["week", "week-slide-week"], ["activity", "week-slide-activity"]]) {
      const button = page.el("week-tab-" + tab);
      assert.equal(button.getAttribute("role"), "tab");
      assert.equal(button.getAttribute("aria-controls"), pane);
      assert.equal(page.el(pane).getAttribute("role"), "tabpanel");
      assert.equal(page.el(pane).getAttribute("aria-labelledby"), "week-tab-" + tab);
      assert.equal(button.getAttribute("aria-selected"), "false");
    }
    assert.ok(getWeekCardHtml().includes('aria-live="polite"'));
  });

  it("exactly one tab is selected and tabbable at every step of a tour", () => {
    const page = withTabs();
    for (const tab of ["week", "activity", "recent", "activity", "week"]) {
      page.click("week-tab-" + tab);
      assert.deepEqual(page.selectedTabs(), [tab]);
      assert.deepEqual(page.violations(IDS), []);
    }
  });

  it("arrow keys wrap, Home and End jump, and focus follows the selection (all three tabs)", () => {
    const page = withTabs();
    page.focusIn("week-tab-recent");
    let event = page.key("week-tab-recent", "ArrowLeft");
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(page.selectedTabs(), ["activity"]);
    assert.equal(page.doc.activeElement!.id, "week-tab-activity");
    page.key("week-tab-activity", "ArrowRight");
    assert.deepEqual(page.selectedTabs(), ["recent"]);
    assert.equal(page.doc.activeElement!.id, "week-tab-recent");
    page.key("week-tab-recent", "End");
    assert.deepEqual(page.selectedTabs(), ["activity"]);
    page.key("week-tab-activity", "Home");
    assert.deepEqual(page.selectedTabs(), ["recent"]);
    event = page.key("week-tab-recent", "Tab");
    assert.equal(event.defaultPrevented, false, "Tab must keep moving through the page");
    event = page.key("week-tab-recent", "Enter");
    assert.equal(event.defaultPrevented, false);
  });

  it("arrow keys, Home and End skip the Recent tab when it is hidden", () => {
    const page = withTabs([]);
    assert.equal(page.el("week-tab-recent").hidden, true);
    page.focusIn("week-tab-week");
    page.key("week-tab-week", "ArrowLeft");
    assert.deepEqual(page.selectedTabs(), ["activity"], "went to the hidden Recent tab or stalled");
    page.key("week-tab-activity", "ArrowRight");
    assert.deepEqual(page.selectedTabs(), ["week"]);
    page.key("week-tab-week", "Home");
    assert.deepEqual(page.selectedTabs(), ["week"]);
    page.key("week-tab-week", "End");
    assert.deepEqual(page.selectedTabs(), ["activity"]);
    assert.equal(page.doc.activeElement!.id, "week-tab-activity");
  });

  it("a keyboard event on a tab that is hidden or unknown does nothing and does not throw", () => {
    const page = withTabs([]);
    assert.doesNotThrow(() => page.key("week-tab-recent", "ArrowRight"));
    assert.deepEqual(page.selectedTabs(), ["recent" === page.selectedTabs()[0] ? "recent" : page.selectedTabs()[0]]);
    assert.deepEqual(page.violations(), []);
  });

  it("only the person's own moves are announced, and refreshes do not re-announce", () => {
    const page = withTabs();
    assert.equal(text(page, "week-card-live"), "");
    page.click("week-tab-activity");
    assert.equal(text(page, "week-card-live"), "Activity map");
    page.data(weekData({ files_changed: 77 }), { open: "recent" });
    page.renderRecent(SESSIONS);
    assert.equal(text(page, "week-card-live"), "Activity map");
  });

  it("when the tab the person is on disappears, focus is not left on a hidden control", () => {
    const page = withTabs();
    page.focusIn("week-tab-recent");
    page.renderRecent([]);
    const focused = page.doc.activeElement;
    assert.ok(!focused || page.rendered(focused), "focus is on " + (focused && focused.id) + " which is no longer shown");
  });

  it("every control the script toggles with the hidden attribute has a [hidden] rule where a class sets display", () => {
    const css = getWeekCardStyles();
    const toggled = ["week-card", "week-card-body", "week-card-note", "week-feedback", "week-tabs", "week-tab", "week-card-title", "week-card-all", "week-card-hide", "week-pane"];
    for (const name of toggled) {
      const sets = new RegExp("\\." + name + "\\s*\\{[^}]*display\\s*:").test(css);
      const guarded = new RegExp("\\." + name + "\\[hidden\\]").test(css);
      assert.ok(!sets || guarded, "." + name + " sets display but has no [hidden] rule, so hidden would not hide it");
    }
  });
});

describe("page: malformed messages from the host", () => {
  const weeks: Array<[string, unknown]> = [
    ["empty object", {}], ["tasks only", { tasks: 3 }], ["strings for numbers", { files_changed: "many", check_runs: "2", sessions: "x" }],
    ["negative and huge numbers", { files_changed: -5, check_runs: 2, projects: 1e308, lines_added: -1 }],
    ["bad window", { window: { start: 5, end: [] }, files_changed: 1, projects: 1 }], ["activity as array", { activity: [1, 2], sessions: 3 }],
    ["activity with junk", { activity: { "2026-11-27": 5, nope: { tokens: "x" } }, sessions: 1 }],
    ["biggest as text", { files_changed: 1, projects: 1, biggest: "x" }], ["biggest title object", { files_changed: 1, projects: 1, biggest: { title: {}, files: "y", tests: 5 } }],
    ["risky examples of objects", { risky_stopped: 1, risky_examples: [{}, null, 5] }], ["array", []], ["null week", null], ["string week", "x"],
  ];

  it("never throws and never leaves the card half-drawn, with or without open:week", () => {
    for (const open of ["week", "recent", undefined]) {
      for (const [name, week] of weeks) {
        const page = bootTabsPage();
        page.config(true);
        try {
          page.post({ type: "week_card_data", ok: true, week, feedback: "none", open });
          page.renderRecent(SESSIONS);
          page.advance(60_000);
        } catch (error) {
          assert.fail(name + " (open " + open + ") threw " + String((error as Error).message));
        }
        const bad = page.violations(IDS);
        assert.deepEqual(bad, [], name + " (open " + open + ")");
        if (!page.card().hidden) {
          const pane = page.el(["week-pane-recent", "week-slide-week", "week-slide-activity"][["recent", "week", "activity"].indexOf(page.selectedTabs()[0])]);
          assert.ok(pane.children.length > 0, name + ": the selected pane is empty");
        }
      }
    }
  });

  it("junk message shapes of every known type never throw", () => {
    const page = bootTabsPage();
    page.config(true);
    for (const type of ["week_card_config", "week_card_data", "week_card_feedback_state", "week_card_image_result", "week_card_caption_result"]) {
      for (const extra of [{}, { ok: true }, { ok: "yes", week: {} }, { enabled: "yes" }, { step: 5 }, { step: "ask", notice: {}, error: [] }, { success: "no" }]) {
        assert.doesNotThrow(() => page.post({ type, ...extra }), type + JSON.stringify(extra));
      }
    }
    page.data(weekData(), { open: "recent" });
    assert.deepEqual(page.violations(IDS), []);
  });
});

describe("documents agree with each other", () => {
  const root = process.cwd().endsWith("vscode-extension") ? join(process.cwd(), "..") : process.cwd();
  const read = (...parts: string[]) => readFileSync(join(root, ...parts), "utf8");
  const ext = (...parts: string[]) => read("vscode-extension", ...parts);

  it("the documented telemetry names are exactly the names the code records", () => {
    const doc = read("TELEMETRY.md");
    const section = doc.slice(doc.indexOf("### Home card"), doc.indexOf("## Feedback you send"));
    const documented = [...new Set([...section.matchAll(/`(week_card_[a-z_]+)`/g)].map((m) => m[1]))].sort();
    assert.deepEqual(documented, [...DOCUMENTED].sort());
    const sources = ["src/providers/weekCard/weekCardController.ts", "src/panels/SettingsPanel.ts", "src/providers/weekCard/weekCardScript.ts"].map((f) => ext(f)).join("\n");
    const pageTypes = new Set([...WEEK_CARD_MESSAGES, "week_card_config", "week_card_data", "week_card_feedback_state", "week_card_image_result", "week_card_caption_result"]);
    const inCode = [...new Set([...sources.matchAll(/["'](week_card_[a-z_]+)["']/g)].map((m) => m[1]))].filter((n) => !pageTypes.has(n)).sort();
    assert.deepEqual(inCode, documented);
  });

  it("the button, setting and tab names used in the docs exist on the page", () => {
    const html = getWeekCardHtml();
    for (const label of ["Hide stats", ">Recent<", ">This week<", ">Activity<"]) assert.ok(html.includes(label), label);
    const changelog = read("CHANGELOG.md").split("\n## [").find((section) => section.startsWith("0.2.28]")) ?? "";
    for (const label of ["**Hide stats**", "**This week**", "**Activity**", "andromity.home.weekCard"]) assert.ok(changelog.includes(label), label);
    const pkg = JSON.parse(ext("package.json")).contributes.configuration.properties["andromity.home.weekCard"];
    assert.match(pkg.description, /This week and Activity/);
    assert.match(ext("src/panels/SettingsPanel.ts"), /Hide stats on the card/);
  });

  it("the changelog sentence about a week without file changes holds for every kind of week without file changes", () => {
    const entry = read("CHANGELOG.md");
    assert.match(entry, /A week without file changes says so instead of showing zeros/);
    const page = bootTabsPage();
    page.config(true);
    page.data(emptyWeek({ check_runs: 4, test_runs: 4, tasks_with_tests: 1, tasks_tests_green: 1 }), { open: "week" });
    assert.match(text(page, "week-slide-week"), /No file changes yet this week/, "a week with checks but no file changes does not say so: " + text(page, "week-slide-week"));
  });

  it("the three tab names announced and shown are the ones TELEMETRY names", () => {
    const doc = read("TELEMETRY.md");
    assert.match(doc, /\*\*This week\*\*/);
    assert.match(doc, /\*\*Activity\*\*/);
    assert.ok(getWeekCardScript().includes("'Activity map'"));
  });
});

describe("page and host together: hiding, re-enabling and what the page renders", () => {
  it("Hide stats on the This week tab turns the stats off, leaves Recent Sessions on its own and is counted once", async () => {
    const host = makeHost();
    const page = bootTabsPage();
    const wire = link(page, host.controller);
    page.config(true);
    await wire.pump();
    page.click("week-card-hide");
    await wire.pump();
    assert.equal(settings.get("home.weekCard"), false);
    assert.equal(page.card().hidden, false, "the note that the stats are hidden is shown");
    assert.equal(page.el("week-card-note").hidden, false);
    assert.deepEqual(features.filter((f) => f === "week_card_hidden"), ["week_card_hidden"]);
    assert.equal(page.rendered(page.section()), true);
    assert.deepEqual(page.violations(IDS), []);
    const before = page.sentOf("week_card_load").length;
    page.run("weekRequest()");
    page.advance(120_000);
    page.run("weekRequest()");
    assert.equal(page.sentOf("week_card_load").length, before, "a hidden card asked the engine for its week");
  });

  it("switching the setting off and on again re-asks, keeps the person's list and does not open This week a second time that day", async () => {
    const host = makeHost();
    const page = bootTabsPage();
    const wire = link(page, host.controller);
    page.config(true);
    await wire.pump();
    page.click("week-tab-recent");
    page.config(false);
    page.config(true);
    await wire.pump();
    assert.deepEqual(page.violations(IDS), []);
    assert.deepEqual(page.selectedTabs(), ["recent"]);
    assert.equal(features.filter((f) => f === "week_card_shown").length, 1);
  });

  it("text from the engine (titles, commands, project names, hostile markup) is only ever text on both tabs", () => {
    const hostile = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData({
      risky_examples: [hostile], project_names: [hostile],
      biggest: { title: hostile, files: 3, tests: "green", seconds: 4, project: hostile },
      activity: { "2026-11-27": { tokens: 5, count: 1 } },
    }), { open: "week" });
    page.click("week-tab-activity");
    const bad = page.doc.body.descendants().filter((e) => ["IMG", "SCRIPT", "IFRAME"].includes(e.tagName) && e.id !== "week-brand-logo" && e.id !== "week-share-preview");
    assert.deepEqual(bad.map((e) => e.tagName), []);
    assert.ok(page.el("week-slide-week").textContent.includes("<img src=x onerror=alert(1)>"));
  });

  it("Personalisation does not say that nothing leaves the computer while the card also sends usage names and answers", () => {
    const panel = readFileSync(join(process.cwd().endsWith("vscode-extension") ? process.cwd() : join(process.cwd(), "vscode-extension"), "src", "panels", "SettingsPanel.ts"), "utf8");
    const block = panel.slice(panel.indexOf("Weekly stats on the home view"), panel.indexOf("Weekly stats on the home view") + 1500);
    assert.ok(block.length > 100, "the Personalisation block under test moved; update this test");
    assert.ok(!/nothing leaves this computer/.test(block), "TELEMETRY.md says feature-use names go to telemetry and a thumbs answer is sent when you click; the Personalisation text says nothing leaves this computer unless you share an image");
    assert.match(block, /numbers[^.<]*stay on this computer unless you share an image/);
  });
});

describe("the question across many VS Code sessions", () => {
  async function sessions(count: number, onAsk: (host: ReturnType<typeof makeHost>) => Promise<void>, store = new Map<string, unknown>()) {
    let asked = 0;
    for (let index = 0; index < count; index++) {
      const host = makeHost({ store });
      await host.send({ type: "week_card_load" });
      await host.send({ type: "week_card_week_shown" });
      if (host.posted.some((m) => m.type === "week_card_feedback_state" && m.step === "ask")) {
        asked++;
        await onAsk(host);
      }
    }
    return { asked, store };
  }

  it("ignored, it is shown five times in total and then never again", async () => {
    const result = await sessions(60, async () => {});
    assert.equal(result.asked, 5);
  });

  it("answered every time, it is shown three times, ten sessions apart, and never a fourth", async () => {
    const result = await sessions(80, async (host) => { await host.send({ type: "week_card_rate", rating: "up" }); });
    assert.equal(result.asked, 3);
    assert.equal((result.store.get(WEEK_CARD_FEEDBACK_KEY) as any).answers, 3);
    assert.equal(feedbackSent.length, 3);
  });

  it("'Don't ask again' ends it after one showing", async () => {
    const result = await sessions(30, async (host) => { await host.send({ type: "week_card_feedback_never" }); });
    assert.equal(result.asked, 1);
  });

  it("sessions that never open This week never count toward the ten", async () => {
    const store = new Map<string, unknown>();
    const first = await sessions(1, async (host) => { await host.send({ type: "week_card_rate", rating: "up" }); }, store);
    assert.equal(first.asked, 1);
    for (let index = 0; index < 40; index++) {
      const host = makeHost({ store });
      await host.send({ type: "week_card_load" });
    }
    const next = await sessions(9, async () => {}, store);
    assert.equal(next.asked, 0, "nine sessions that showed This week after an answer already brought the question back");
  });

  it("only the three page events that the document names are ever recorded, whatever name the page sends", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_load" });
    for (const event of ["week_shown", "auto_open", "auto_opened", "auto_move", "hidden", "rating_shown", "shown", "enabled", "share_saved", "SLIDE_ACTIVITY", "slide_activity ", "", 5, null, {}, ["slide_activity"]]) {
      await host.send({ type: "week_card_event", event });
    }
    assert.deepEqual(features, []);
    for (const event of ["slide_activity", "share_opened", "share_copied"]) await host.send({ type: "week_card_event", event });
    assert.deepEqual(features, ["week_card_slide_activity", "week_card_share_opened", "week_card_share_copied"]);
  });
});

describe("the card keeps its promises over a long-lived page", () => {
  it("a move to Activity the person did not make does not leave the card on Activity the next time the home view is shown", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "week" });
    page.advance(9_000);
    assert.deepEqual(page.selectedTabs(), ["activity"]);
    page.setZeroState(false);
    page.run("weekHomeHidden()");
    page.advance(5 * 60_000);
    page.setZeroState(true);
    page.run("weekRequest()");
    page.data(weekData(), { open: "recent" });
    assert.deepEqual(page.selectedTabs(), ["recent"], "CHANGELOG: it opens on Recent; a later view of the home view opened on the tab the page moved itself to");
    const chat = readFileSync(join(process.cwd().endsWith("vscode-extension") ? process.cwd() : join(process.cwd(), "vscode-extension"), "src", "providers", "chatview", "chatClientScript.ts"), "utf8");
    const hide = chat.slice(chat.indexOf("function hideZeroState()"), chat.indexOf("function showZeroState()"));
    assert.match(hide, /weekHomeHidden\(\)/, "the chat page must tell the card each time the home view is hidden");
    assert.equal((chat.match(/zeroState\.style\.display = 'none'/g) || []).length, 1, "the home view must be hidden only through hideZeroState");
  });

  it("a second day in the same page that the host says should open on This week does", () => {
    const page = bootTabsPage();
    page.config(true);
    page.data(weekData(), { open: "week" });
    page.advance(9_000);
    page.setZeroState(false);
    page.setZeroState(true);
    page.advance(2 * 24 * 3_600_000);
    page.run("weekRequest()");
    page.data(weekData({ window: { start: "2026-11-23", end: "2026-11-29", days: 7 }, files_changed: 61 }), { open: "week" });
    assert.deepEqual(page.selectedTabs(), ["week"], "TELEMETRY: opens on This week on the first view of a day with new results; the page opens on This week once per page, not once per day");
  });
});

describe("styles", () => {
  it("the high-contrast rule for the selected tab changes something that is actually drawn", () => {
    const css = getWeekCardStyles();
    const base = /\.week-tab\s*\{([^}]*)\}/.exec(css);
    const contrast = /body\.vscode-high-contrast \.week-btn[^{]*\{([^}]*)\}/.exec(css);
    assert.ok(base && contrast, "the rules under test moved; update this test");
    const zeroBorder = /border\s*:\s*0\s*;/.test(base[1]);
    const onlyColour = /^\s*border-color\s*:[^;]*;\s*$/.test(contrast[1]);
    assert.ok(!(zeroBorder && onlyColour), ".week-tab has border: 0 and the high-contrast rule only sets border-color, which draws nothing, so the selected tab has no high-contrast marker");
  });
});

describe("host: Hide stats", () => {
  it("counts one hide per change, not one per click", async () => {
    const host = makeHost();
    await host.send({ type: "week_card_hide" });
    await host.send({ type: "week_card_hide" });
    assert.equal(settings.get("home.weekCard"), false);
    assert.deepEqual(features, ["week_card_hidden"], "a second click on a card that was already off was counted as another hide");
  });

  it("does not count a hide that another window already made", async () => {
    const host = makeHost();
    settings.set("home.weekCard", false);
    await host.send({ type: "week_card_hide" });
    assert.deepEqual(features, [], "TELEMETRY: week_card_hidden is the Hide stats button; nothing was hidden by this click");
  });
});

