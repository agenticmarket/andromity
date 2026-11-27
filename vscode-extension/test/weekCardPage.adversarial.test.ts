import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as vm from "node:vm";
import { MiniEvent } from "./helpers/miniDom.js";
import { bootWeekPage, weekFixture, WEEK_PANE_IDS, type WeekPage, type WeekTab } from "./helpers/weekCardPage.js";
import { getChatClientScript } from "../src/providers/chatview/chatClientScript.js";
import { getShareCanvasScript } from "../src/shareImage/shareCanvasScript.js";
import { getWeekCardScript } from "../src/providers/weekCard/weekCardScript.js";

const tick = () => new Promise((resolve) => setImmediate(resolve));

const FIXED_IMAGE_TEXT = new Set([
  "ANDROMITY", "This week's work.", "FILES CHANGED", "TASKS ENDED WITH TESTS GREEN", "TASKS WITH RECEIPTS", "AGENT TIME", "LINES ADDED",
  "LINES REMOVED", "RISKY COMMANDS STOPPED", "PROJECTS", "PLANS APPROVED", "SENSITIVE FILES KEPT PRIVATE",
  "Numbers from receipts written by code, not by the AI.", "Build your next idea with Andromity.", "github.com/agenticmarket/andromity", "<logo>",
  "SESSION", "SESSIONS", "ACTIVE DAY", "ACTIVE DAYS", "DAY CURRENT STREAK",
  "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
]);
const GRID_TITLE = /^DAILY SESSION ACTIVITY · LAST \d+ WEEKS \(UTC\)$/;

function notNumbersOnly(drawn: string[], allowedExtra: string[] = []): string[] {
  return drawn.filter((text) => !(
    FIXED_IMAGE_TEXT.has(text) || allowedExtra.includes(text) || /^[+−]?[\d,]+$/.test(text) || /^[\d,]+ of [\d,]+$/.test(text) ||
    /^\d+ min$/.test(text) || text === "<1 min" || GRID_TITLE.test(text) || /^\d+ h \d+ min$/.test(text) || /^Last 7 days · .*\d{4}$/.test(text)));
}

async function shareOf(page: WeekPage, week: Record<string, unknown>, ticked = false) {
  page.showWeek(week);
  if (page.doc.getElementById("week-share-open")) page.click("week-share-open");
  else page.run("weekOpenShare(null)");
  await tick();
  if (ticked) {
    (page.el("week-share-projects") as any).checked = true;
    page.el("week-share-projects").dispatchEvent(new MiniEvent("change"));
    await tick();
  }
}

function assertWhole(page: WeekPage, label = "") {
  if (page.card().hidden) return;
  const tab = page.tab();
  assert.notEqual(tab, "", "the card is shown but no tab is selected " + label);
  assert.deepEqual(page.panes(), [tab], "the card is shown but its panels do not match its tab " + label);
  const pane = WEEK_PANE_IDS[tab as WeekTab];
  assert.ok(page.text(pane).trim().length > 0 || page.el(pane).children.length > 0, "the card is shown but empty " + label);
}

describe("week card page adversarial: malformed messages from the host", () => {
  const messages: unknown[] = [
    { type: "week_card_data" }, { type: "week_card_data", ok: true }, { type: "week_card_data", ok: true, week: {} },
    { type: "week_card_data", ok: true, week: { window: null } }, { type: "week_card_data", ok: true, week: [] },
    { type: "week_card_data", ok: true, week: "x" }, { type: "week_card_data", ok: true, week: 5 },
    { type: "week_card_data", ok: true, week: { tasks: 3 } },
    { type: "week_card_data", ok: true, week: weekFixture({ risky_examples: null }) },
    { type: "week_card_data", ok: true, week: weekFixture({ project_names: 5 }) },
    { type: "week_card_data", ok: true, week: weekFixture({ activity: null }) },
    { type: "week_card_data", ok: true, week: weekFixture({ biggest: 5 }) },
    { type: "week_card_data", ok: true, week: weekFixture({ window: null }) },
    { type: "week_card_data", ok: true, week: weekFixture({ window: { start: "x", end: 5 } }) },
    { type: "week_card_data", ok: true, week: weekFixture({ activity_days: -5 }) },
    { type: "week_card_data", ok: true, week: weekFixture({ activity_days: "many" }) },
    { type: "week_card_feedback_state", step: {} }, { type: "week_card_feedback_state", step: 5, error: {}, notice: {} },
    { type: "week_card_feedback_state" }, { type: "week_card_image_result" }, { type: "week_card_image_result", success: "yes" },
    { type: "week_card_config" }, { type: "week_card_config", enabled: "yes" }, { type: "week_card_config", enabled: 1 },
    {}, { type: 5 }, { type: null },
  ];

  it("none of them throws, and a good message afterwards still shows the card", () => {
    const page = bootWeekPage();
    page.post({ type: "week_card_config", enabled: true });
    const thrown: string[] = [];
    for (const message of messages) {
      try {
        page.post(message);
      } catch (error) {
        thrown.push(JSON.stringify(message).slice(0, 120) + " -> " + String((error as Error).message));
      }
    }
    for (const raw of ["undefined", "null", "5", "'text'", "[]", "true"]) {
      try {
        page.run("weekCardMessage(" + raw + ")");
      } catch (error) {
        thrown.push(raw + " -> " + String((error as Error).message));
      }
    }
    assert.deepEqual(thrown, []);
    page.post({ type: "week_card_config", enabled: true });
    page.post({ type: "week_card_data", ok: true, week: weekFixture(), feedback: "none" });
    assert.equal(page.card().hidden, false);
    assert.match(page.text("week-slide-week"), /48/);
  });

  it("a card that failed to draw a bad message is not left half-built and visible", () => {
    const page = bootWeekPage();
    page.post({ type: "week_card_config", enabled: true });
    try {
      page.post({ type: "week_card_data", ok: true, week: { tasks: 3 }, feedback: "none" });
    } catch {
      // the next assertion is about what the person sees
    }
    assertWhole(page);
  });

  it("whatever a malformed answer did, a card that is shown is whole: one tab selected, its panel showing and not empty", () => {
    for (const message of messages) {
      const page = bootWeekPage();
      page.post({ type: "week_card_config", enabled: true });
      try {
        page.post(message);
      } catch {
        // what matters is what the person sees
      }
      assertWhole(page, JSON.stringify(message).slice(0, 100));
    }
  });

  it("an unreal calendar date never reaches the screen as NaN or undefined", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture({ window: { start: "2026-13-45", end: "2026-02-31", days: 7 } }));
    const sub = page.text("week-card-sub");
    assert.doesNotMatch(sub, /NaN|undefined/);
  });
});

describe("week card page adversarial: loading", () => {
  it("a flood of requests inside the minute makes one load, and the next minute one more", () => {
    const page = bootWeekPage();
    page.post({ type: "week_card_config", enabled: true });
    page.post({ type: "week_card_data", ok: true, week: weekFixture(), feedback: "none" });
    for (let i = 0; i < 1000; i++) page.run("weekRequest()");
    assert.equal(page.sentOf("week_card_load").length, 1);
    page.advance(59_000);
    for (let i = 0; i < 1000; i++) page.run("weekRequest()");
    assert.equal(page.sentOf("week_card_load").length, 1);
    page.advance(2_000);
    page.run("weekRequest()");
    assert.equal(page.sentOf("week_card_load").length, 2);
  });

  it("repeated 'on' messages do not each cause an engine call", () => {
    const page = bootWeekPage();
    for (let i = 0; i < 50; i++) page.post({ type: "week_card_config", enabled: true });
    assert.ok(page.sentOf("week_card_load").length <= 1, page.sentOf("week_card_load").length + " loads for 50 identical 'on' messages");
  });

  it("while the card is off, neither a stale answer nor a flood of 'off' messages loads or shows anything", () => {
    const page = bootWeekPage();
    page.post({ type: "week_card_config", enabled: false });
    for (let i = 0; i < 20; i++) page.post({ type: "week_card_config", enabled: false });
    page.post({ type: "week_card_data", ok: true, week: weekFixture(), feedback: "ask" });
    for (let i = 0; i < 20; i++) page.run("weekRequest()");
    assert.equal(page.sentOf("week_card_load").length, 0);
    assert.equal(page.card().hidden, true);
    assert.equal(page.el("week-card-feedback").hidden, true);
  });

  it("a setting that flips off and on again during a load ends with the card on and the older answer shown", () => {
    const page = bootWeekPage();
    page.post({ type: "week_card_config", enabled: true });
    page.post({ type: "week_card_config", enabled: false });
    page.post({ type: "week_card_data", ok: true, week: weekFixture({ files_changed: 11 }), feedback: "none" });
    assert.equal(page.card().hidden, true, "an answer that arrived while off must not show the card");
    page.post({ type: "week_card_config", enabled: true });
    page.post({ type: "week_card_data", ok: true, week: weekFixture({ files_changed: 12 }), feedback: "none" });
    assert.equal(page.card().hidden, false);
    assert.match(page.text("week-slide-week"), /12/);
  });

  it("a reload after a restart with the setting off shows nothing and says nothing", () => {
    const page = bootWeekPage();
    page.post({ type: "week_card_config", enabled: false });
    assert.equal(page.card().hidden, true);
    assert.equal(page.el("week-card-note").hidden, true);
    assert.equal(page.sentOf("week_card_load").length, 0);
  });
});

describe("week card page adversarial: moving between tabs", () => {
  it("the automatic move is never reported, and a person's own visit is reported once however often they come back", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(8_100);
    assert.equal(page.tab(), "activity");
    assert.equal(page.sentOf("week_card_event").length, 0);
    page.click("week-tab-week");
    page.click("week-tab-activity");
    page.click("week-tab-week");
    page.click("week-tab-activity");
    assert.equal(page.sentOf("week_card_event").filter((m) => m.event === "slide_activity").length, 1);
  });

  it("hovering at the last moment keeps the card where it is until the pointer leaves", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(7_900);
    page.el("week-card").dispatchEvent(new MiniEvent("mouseenter"));
    page.advance(60_000);
    assert.equal(page.tab(), "week");
    page.el("week-card").dispatchEvent(new MiniEvent("mouseleave"));
    page.advance(1_500);
    assert.equal(page.tab(), "activity");
  });

  it("numbers arriving while the pointer is already over the card do not start the clock", () => {
    const page = bootWeekPage();
    page.post({ type: "week_card_config", enabled: true });
    page.el("week-card").dispatchEvent(new MiniEvent("mouseenter"));
    page.post({ type: "week_card_data", ok: true, week: weekFixture(), feedback: "none", open: "week" });
    page.advance(120_000);
    assert.equal(page.tab(), "week");
  });

  it("turning the card off cancels a pending move, and turning it on again does not bring a stale one back", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(4_000);
    page.post({ type: "week_card_config", enabled: false });
    page.advance(120_000);
    assert.equal(page.tab(), "week");
    page.post({ type: "week_card_config", enabled: true });
    page.advance(100);
    assert.equal(page.tab(), "week");
  });

  it("a move that was due while the home view was hidden does not happen when it comes back", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.el("zero-state").style.display = "none";
    page.advance(9_000);
    page.el("zero-state").style.display = "flex";
    page.advance(60_000);
    assert.equal(page.tab(), "week");
  });

  it("a move is not made once the person has left This week, whichever tab they went to", () => {
    for (const away of ["recent", "activity"] as const) {
      const page = bootWeekPage();
      page.recent(2);
      page.showWeek();
      page.click("week-tab-" + away);
      page.click("week-tab-week");
      page.advance(600_000);
      assert.equal(page.tab(), "week", away);
    }
  });

  it("a keypress on a tab that is hidden does nothing and is not swallowed", () => {
    const page = bootWeekPage();
    page.showWeek();
    assert.equal(page.el("week-tab-recent").hidden, true);
    for (const key of ["ArrowRight", "ArrowLeft", "Home", "End", "ArrowDown", "ArrowUp"]) {
      const event = page.key("week-tab-recent", key);
      assert.equal(event.defaultPrevented, false, key);
    }
    assert.equal(page.tab(), "week");
    assert.equal(page.sentOf("week_card_event").length, 0);
  });

  it("only the exact word week opens This week: anything else the host might say opens Recent and reports nothing", () => {
    for (const open of ["WEEK", "Week", "week ", " week", "week\u0000", "weeks", "", "recent", null, true, 1, 0, ["week"], { open: "week" }]) {
      const page = bootWeekPage();
      page.recent(2);
      page.post({ type: "week_card_config", enabled: true });
      page.post({ type: "week_card_data", ok: true, week: weekFixture(), feedback: "none", open });
      assert.equal(page.tab(), "recent", JSON.stringify(open));
      assert.equal(page.sentOf("week_card_auto_opened").length, 0, JSON.stringify(open));
      assert.equal(page.sentOf("week_card_week_shown").length, 0, JSON.stringify(open));
      assert.equal(page.timers.size, 0, JSON.stringify(open));
    }
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(weekFixture(), "none", "week");
    assert.equal(page.tab(), "week");
  });

  it("a flood of identical answers reports one auto-open and one view, and arms one timer", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.post({ type: "week_card_config", enabled: true });
    for (let i = 0; i < 1000; i++) page.post({ type: "week_card_data", ok: true, week: weekFixture(), feedback: "none", open: "week" });
    assert.equal(page.sentOf("week_card_auto_opened").length, 1);
    assert.equal(page.sentOf("week_card_week_shown").length, 1);
    assert.equal(page.timers.size, 1);
    page.advance(8_100);
    assert.equal(page.tab(), "activity");
    assert.equal(page.timers.size, 0);
  });

  it("an answer that shows the card while the setting flips off and on does not report the auto-open twice", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.post({ type: "week_card_config", enabled: false });
    page.post({ type: "week_card_config", enabled: true });
    page.post({ type: "week_card_data", ok: true, week: weekFixture(), feedback: "none", open: "week" });
    assert.equal(page.sentOf("week_card_auto_opened").length, 1);
    assert.equal(page.sentOf("week_card_week_shown").length, 1);
  });

  it("a malformed answer that follows a good one leaves the tab and the panels as they were", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(weekFixture(), "none", "recent");
    page.click("week-tab-activity");
    page.post({ type: "week_card_data", ok: true, week: "x", feedback: "none", open: "week" });
    page.post({ type: "week_card_data", ok: false, feedback: "none", open: "week" });
    assert.equal(page.tab(), "activity");
    assert.deepEqual(page.panes(), ["activity"]);
    assert.equal(page.card().hidden, false);
  });

  it("a feedback message that arrives while the card is off is never shown", () => {
    const page = bootWeekPage();
    page.post({ type: "week_card_config", enabled: false });
    page.post({ type: "week_card_feedback_state", step: "ask", busy: false });
    assert.equal(page.card().hidden, true);
    assert.equal(page.el("week-card-feedback").hidden, true);
  });
});

describe("week card page adversarial: what the card says", () => {
  it("one file and one stopped command are written in the singular in the caption too", async () => {
    const page = bootWeekPage();
    await shareOf(page, weekFixture({ files_changed: 1, risky_stopped: 1, plans_approved: 1 }));
    const caption = page.run<string>("weekState.share.caption");
    assert.match(caption, /\b1 file changed/);
    assert.match(caption, /\b1 risky command stopped/);
    assert.doesNotMatch(caption, /\b1 files\b|\b1 risky commands\b/);
  });

  it("time under half a minute is not shown as 0 min of work", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture({ agent_seconds: 20, biggest: { title: "t", files: 1, tests: "none", seconds: 20, project: "p" } }));
    assert.doesNotMatch(page.text("week-slide-week"), /\b0 min\b/);
  });

  it("the share status does not say the caption was copied before the host says so", async () => {
    const page = bootWeekPage();
    await shareOf(page, weekFixture());
    page.click("week-share-caption");
    assert.doesNotMatch(page.text("week-share-status"), /copied/i);
  });

  it("every number on the page comes out of the engine's numbers: nothing is invented for an empty card", () => {
    for (const sessions of [0, 4]) {
      const page = bootWeekPage();
      page.showWeek(weekFixture({ tasks: 0, files_changed: 0, sessions, activity: {}, check_runs: 0, risky_stopped: 0, sensitive_kept: 0 }));
      assert.doesNotMatch(page.text("week-slide-week"), /\b\d+\b/, "sessions " + sessions);
    }
  });

  it("a week that has only some of the results shows only those numbers and none of the others", () => {
    const none = { files_changed: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0, tasks_with_tests: 0, test_runs: 0, tasks_tests_green: 0, plans_approved: 0, agent_seconds: 0, biggest: null, risky_examples: [] };
    const page = bootWeekPage();
    page.showWeek(weekFixture({ ...none, sensitive_kept: 2 }));
    const text = page.text("week-slide-week");
    assert.match(text, /kept sensitive files private 2×/);
    assert.doesNotMatch(text, /Stopped|Tests ran|Checks ran|The agent worked|Biggest/);
  });

  it("a session name that is markup stays text inside the card, drawn by the chat page's own renderer", () => {
    const page = bootWeekPage();
    page.recent([
      { id: "s1", name: `<img src=x onerror="alert(1)"><script>alert(2)</script>`, message_count: 3, model: `vendor/<svg onload=alert(3)>` },
      { id: `"><iframe src="https://evil.example"></iframe>`, name: "ok", message_count: 2 },
    ]);
    page.showWeek(weekFixture(), "none", "recent");
    assert.equal(page.recentHome(), "panel");
    const bad: string[] = [];
    for (const node of page.card().descendants()) {
      if (["SCRIPT", "IFRAME", "OBJECT", "EMBED", "IMG", "A", "FORM"].includes(node.tagName) && node.id !== "week-share-preview") bad.push(node.tagName);
      for (const [name, value] of node.attributes) if (name.startsWith("on") || name === "srcdoc" || /javascript:/i.test(value)) bad.push(node.tagName + "[" + name + "]");
    }
    assert.deepEqual(bad, []);
    assert.ok(page.text("week-pane-recent").includes("<script>alert(2)</script>"));
  });
});

describe("week card page adversarial: the share image", () => {
  const hostile = () => weekFixture({
    biggest: { title: "SECRET-TITLE <script>", files: 3, tests: "green", seconds: 60, project: "SECRET-PROJECT" },
    risky_examples: ["rm -rf SECRET-DIR", "curl https://secret.example/token"],
    project_names: ["alpha", "<b>beta</b>"],
  });

  it("draws numbers and fixed words only, in every format, with project names off", async () => {
    for (const format of ["square", "landscape", "story"]) {
      const page = bootWeekPage();
      page.showWeek(hostile());
      (page.el("week-share-format") as any).value = format;
      page.click("week-share-open");
      await tick();
      assert.deepEqual(notNumbersOnly(page.drawn), [], format);
    }
  });

  it("with the box ticked the only extra text is the project names line, and never the task title or commands", async () => {
    for (const format of ["square", "landscape", "story"]) {
      const page = bootWeekPage();
      page.showWeek(hostile());
      (page.el("week-share-format") as any).value = format;
      page.click("week-share-open");
      await tick();
      page.drawn.length = 0;
      (page.el("week-share-projects") as any).checked = true;
      page.el("week-share-projects").dispatchEvent(new MiniEvent("change"));
      await tick();
      assert.deepEqual(notNumbersOnly(page.drawn, ["alpha  ·  <b>beta</b>"]), [], format);
      assert.ok(page.drawn.includes("alpha  ·  <b>beta</b>"));
    }
  });

  it("a ticked box with no project names draws no names line and no empty separator", async () => {
    const page = bootWeekPage();
    await shareOf(page, weekFixture({ project_names: [] }), true);
    assert.deepEqual(notNumbersOnly(page.drawn), []);
  });

  it("the preview's description and the caption carry no name, title or command either", async () => {
    const page = bootWeekPage();
    await shareOf(page, hostile(), true);
    const alt = (page.el("week-share-preview") as any).alt as string;
    const caption = page.run<string>("weekState.share.caption");
    for (const text of [alt, caption]) for (const secret of ["SECRET", "alpha", "beta", "rm -rf", "curl", "script"]) assert.ok(!text.includes(secret), secret + " in " + text);
  });

  it("numbers that are not numbers are drawn as zero, not as NaN or the text they were", async () => {
    const page = bootWeekPage();
    await shareOf(page, weekFixture({ files_changed: "12 SECRET", lines_added: NaN, lines_removed: null, agent_seconds: "x", risky_stopped: {}, plans_approved: [] }));
    const text = page.drawn.join("\n");
    assert.doesNotMatch(text, /NaN|undefined|SECRET|\[object/);
  });
});

describe("week card page adversarial: the page script among the chat page's scripts", () => {
  const state = { currentSessionId: "", currentModel: "", currentProvider: "", currentMode: "safe", currentProfile: "builder", currentReasoning: "auto" };

  it("the chat page still compiles and declares none of the share or week names a second time", () => {
    const chat = getChatClientScript("icon.svg", state as never);
    assert.doesNotThrow(() => new vm.Script(chat));
    const mine = getShareCanvasScript() + getWeekCardScript();
    const rest = chat.replace(getShareCanvasScript(), "").replace(getWeekCardScript(), "");
    const names = new Set([...mine.matchAll(/^\s{4}(?:async\s+)?(?:function|const|let|var)\s+(\w+)/gm)].map((m) => m[1]));
    const doubled = [...names].filter((name) => new RegExp("(?:function|const|let|var|class)\\s+" + name + "\\b").test(rest));
    assert.deepEqual(doubled, []);
  });

  it("the card's markup has the ids its script reads, once each", () => {
    const script = getWeekCardScript();
    const ids = new Set([
      ...[...script.matchAll(/getElementById\('([\w-]+)'\)/g)].map((m) => m[1]),
      ...Object.values(WEEK_PANE_IDS), ...["recent", "week", "activity"].map((name) => "week-tab-" + name),
    ]);
    const page = bootWeekPage();
    for (const id of ids) {
      if (["ready-hero-section", "zero-state", "week-note-input"].includes(id)) continue;
      const found = page.doc.body.descendants().filter((node) => node.id === id).length;
      assert.equal(found, 1, "#" + id + " is in the page " + found + " times");
    }
  });

  it("the first tab starts empty, and nothing in the chat page changes the Recent Sessions list except the renderer the card is told about", () => {
    assert.equal(bootWeekPage().el("week-pane-recent").children.length, 0);
    const chat = getChatClientScript("icon.svg", state as never);
    const start = chat.indexOf("function renderHomeRecentList(");
    const end = chat.indexOf("let activeSessionFilter", start);
    assert.ok(start > 0 && end > start);
    const outside = chat.slice(0, start) + chat.slice(end);
    assert.doesNotMatch(outside, /recentSessionsList\.(innerHTML|textContent|appendChild|append\(|prepend|replaceChildren|insertAdjacentHTML|removeChild|remove\()/);
    assert.doesNotMatch(outside, /recentSessionsSection\.(style|hidden|remove|appendChild|setAttribute|classList)/);
  });
});
