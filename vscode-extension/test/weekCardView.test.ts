import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MiniEvent, type MiniElement } from "./helpers/miniDom.js";
import { bootWeekPage, weekFixture, type WeekPage } from "./helpers/weekCardPage.js";

const HOSTILE_TITLE = `<img src=x onerror="alert('title')"> <script>alert(1)</script>`;
const HOSTILE_COMMAND = `"><svg onload=alert('command')>`;
const HOSTILE_PROJECT = `</span><iframe src="https://evil.example"></iframe>`;

function textOf(page: WeekPage, id: string) {
  return page.text(id).replace(/\s+/g, " ").trim();
}

/** Anything in the card or the dialog that would load or run something if the engine's text were treated as markup. */
function injected(root: MiniElement): string[] {
  const bad: string[] = [];
  for (const node of root.descendants()) {
    if (["SCRIPT", "IFRAME", "OBJECT", "EMBED", "IMG", "STYLE", "LINK", "A", "FORM"].includes(node.tagName) && node.id !== "week-share-preview" && node.id !== "week-brand-logo") bad.push(node.tagName);
    for (const [name, value] of node.attributes) {
      if (name.startsWith("on") || (name === "href" || name === "srcdoc") || /javascript:/i.test(value)) bad.push(`${node.tagName}[${name}]`);
    }
  }
  return bad;
}

describe("week card: when it is off", () => {
  it("asks for nothing before the host says it is on, and nothing once it says it is off", () => {
    const page = bootWeekPage();
    page.run("weekRequest()");
    assert.equal(page.sentOf("week_card_load").length, 0);
    page.post({ type: "week_card_config", enabled: false });
    page.run("weekRequest()");
    page.run("weekRequest()");
    assert.equal(page.sentOf("week_card_load").length, 0);
    assert.equal(page.card().hidden, true);
  });

  it("asks once when it is turned on, and not again while that is loading", () => {
    const page = bootWeekPage();
    page.post({ type: "week_card_config", enabled: true });
    page.run("weekRequest()");
    assert.equal(page.sentOf("week_card_load").length, 1);
  });

  it("hides everything again when the setting is turned off, and stops moving to the Activity tab", () => {
    const page = bootWeekPage();
    page.showWeek();
    assert.equal(page.card().hidden, false);
    page.post({ type: "week_card_config", enabled: false });
    assert.equal(page.card().hidden, true);
    assert.equal(page.timers.size, 0);
    page.advance(60_000);
    assert.equal(page.tab(), "week");
  });

  it("does not ask while the home view is not showing", () => {
    const page = bootWeekPage();
    page.el("zero-state").style.display = "none";
    page.post({ type: "week_card_config", enabled: true });
    assert.equal(page.sentOf("week_card_load").length, 0);
  });

  it("Hide asks the host to turn the setting off, then says where to turn it back on", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.click("week-card-hide");
    assert.equal(page.sentOf("week_card_hide").length, 1);
    page.post({ type: "week_card_config", enabled: false });
    assert.equal(page.card().hidden, false);
    assert.equal(page.el("week-card-body").hidden, true);
    assert.equal(page.el("week-card-note").hidden, false);
    assert.match(textOf(page, "week-card-note-text"), /Personalisation/);
    page.click("week-card-open-settings");
    assert.equal(page.sentOf("open_personalisation").length, 1);
    page.post({ type: "week_card_config", enabled: true });
    assert.equal(page.el("week-card-note").hidden, true);
    assert.equal(page.el("week-card-body").hidden, false);
  });

  it("a card turned off from Personalisation simply disappears", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.post({ type: "week_card_config", enabled: false });
    assert.equal(page.card().hidden, true);
    assert.equal(page.el("week-card-note").hidden, true);
  });
});

describe("week card: what it shows", () => {
  it("shows the week's outcomes with their units", () => {
    const page = bootWeekPage();
    page.showWeek();
    const week = textOf(page, "week-slide-week");
    assert.match(week, /48\s*files changed in 3 projects/);
    assert.match(week, /\+2,340 \/ −610 lines/);
    assert.match(week, /Tests ran 23× · ended green in 19 of 21 tasks/);
    assert.match(week, /The agent worked 6 h 20 min · you approved 12 plans/);
    assert.match(week, /Stopped 3 risky commands \(git push --force, rm -rf build\) · kept sensitive files private 2×/);
    assert.match(week, /Biggest task\s*Add GitHub sign-in to the dashboard\s*14 files · tests green · 4 min/);
    assert.equal(textOf(page, "week-card-sub"), "Last 7 days · 18–24 Nov");
    assert.equal(textOf(page, "week-tab-week"), "This week");
    assert.equal(page.el("week-card-title").hidden, true);
  });

  it("leaves out a line it has nothing to say for, rather than showing zeros", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture({ risky_stopped: 0, risky_examples: [], sensitive_kept: 0, plans_approved: 0, agent_seconds: 0, tasks_with_tests: 0, check_runs: 0, test_runs: 0, tasks_tests_green: 0, biggest: null }));
    const week = textOf(page, "week-slide-week");
    assert.doesNotMatch(week, /Stopped|kept sensitive|The agent worked|Tests ran|Biggest/);
    assert.doesNotMatch(week, /(^| )0 (tests|plans|risky)/);
  });

  it("says what a one-file, one-project week is without plurals gone wrong", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture({ files_changed: 1, projects: 1, risky_stopped: 1, risky_examples: [], plans_approved: 1, sensitive_kept: 0, tasks_with_tests: 1, tasks_tests_green: 1, test_runs: 1, check_runs: 1 }));
    const week = textOf(page, "week-slide-week");
    assert.match(week, /1\s*file changed in 1 project(?!s)/);
    assert.match(week, /Stopped 1 risky command/);
    assert.match(week, /approved 1 plan(?!s)/);
    assert.match(week, /green in 1 of 1 task(?!s)/);
  });

  it("shows the activity map with the Usage tab's squares, and a calm line when it is empty", () => {
    const page = bootWeekPage();
    page.showWeek();
    const map = page.el("week-slide-activity").descendants().find((node) => node.className === "week-map") as any;
    assert.match(map.innerHTML, /^<svg/);
    assert.equal((map.innerHTML.match(/class="usage-day"/g) || []).length, 126);
    assert.ok(!map.innerHTML.includes('tabindex="0"'));
    const today = new Date().toISOString().slice(0, 10);
    assert.ok(map.innerHTML.includes(today + ": 42,000 tokens · 3 sessions (UTC)"));
    assert.match(textOf(page, "week-slide-activity"), /6\s*sessions\s*127k\s*tokens\s*2-day streak/);
    const empty = bootWeekPage();
    empty.showWeek(weekFixture({ activity: {}, tasks: 0, sessions: 0 }));
    const text = textOf(empty, "week-slide-activity");
    assert.match(text, /Your map fills in as you work/);
    assert.doesNotMatch(text.replace(/\d{4}-\d{2}-\d{2}: 0 tokens · 0 sessions \(UTC\)/g, ""), /0 sessions|NaN|undefined/);
  });

  it("welcomes a new person instead of showing zeros that look broken", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture({ sessions: 0, tasks: 0, files_changed: 0, projects: 0, project_names: [], lines_added: 0, lines_removed: 0, check_runs: 0, test_runs: 0, tasks_with_tests: 0, tasks_tests_green: 0, agent_seconds: 0, plans_approved: 0, risky_stopped: 0, risky_examples: [], sensitive_kept: 0, biggest: null, activity: {} }));
    const week = textOf(page, "week-slide-week");
    assert.match(week, /Your first week starts here/);
    assert.doesNotMatch(week, /\b0\b|NaN|undefined|Share my week/);
    assert.equal(page.card().hidden, false);
  });

  it("says plainly when there was activity but no file changes", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture({ tasks: 0, files_changed: 0, projects: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0, biggest: null }));
    const week = textOf(page, "week-slide-week");
    assert.match(week, /No file changes yet this week/);
    assert.match(week, /Git project/);
    assert.doesNotMatch(week, /Share my week/);
  });

  it("notes when a very large history was only partly counted", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture({ truncated: true }));
    assert.match(textOf(page, "week-slide-week"), /some of it is not counted/);
  });

  it("shows nothing when the engine can't answer, and tries again later", () => {
    const page = bootWeekPage();
    page.post({ type: "week_card_config", enabled: true });
    page.post({ type: "week_card_data", ok: false, error: "The engine is not running", feedback: "none" });
    assert.equal(page.card().hidden, true);
    page.run("weekRequest()");
    assert.equal(page.sentOf("week_card_load").length, 1);
    page.advance(16_000);
    page.run("weekRequest()");
    assert.equal(page.sentOf("week_card_load").length, 2);
  });

  it("refreshes in place without losing the tab the person is on", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.click("week-tab-activity");
    page.post({ type: "week_card_data", ok: true, week: weekFixture({ files_changed: 50 }), feedback: "none", open: "week" });
    assert.equal(page.tab(), "activity");
    page.click("week-tab-week");
    assert.match(textOf(page, "week-slide-week"), /50\s*files changed/);
  });
});

describe("week card: engine text is only ever text", () => {
  it("shows hostile titles, commands and project names as plain text and builds no markup from them", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture({
      project_names: [HOSTILE_PROJECT],
      risky_examples: [HOSTILE_COMMAND],
      biggest: { title: HOSTILE_TITLE, files: 3, tests: "failed", seconds: null, project: HOSTILE_PROJECT },
    }));
    const slide = page.el("week-slide-week");
    assert.deepEqual(injected(page.card()), []);
    assert.ok(textOf(page, "week-slide-week").includes(HOSTILE_TITLE));
    assert.ok(textOf(page, "week-slide-week").includes(HOSTILE_COMMAND));
    assert.match(textOf(page, "week-slide-week"), /3 files · tests failed/);
    const code = slide.descendants().filter((node) => node.tagName === "CODE");
    assert.equal(code.length, 1);
    assert.equal(code[0].textContent, HOSTILE_COMMAND);
    for (const node of page.card().descendants()) {
      if (node.tagName !== "SVG" && node.tagName !== "PATH" && node.tagName !== "POLYLINE" && node.tagName !== "CIRCLE") assert.ok(!node.outerHTML.includes("<img"), node.outerHTML);
    }
  });

  it("builds the card with no event handlers in its markup and no script or style it brought along", () => {
    const page = bootWeekPage();
    page.showWeek();
    const html = page.card().outerHTML;
    assert.doesNotMatch(html, /\son[a-z]+=/i);
    assert.doesNotMatch(html, /javascript:|<script|<style/i);
  });
});

describe("week card: tabs", () => {
  it("starts on This week when Recent Sessions has nothing, and tells assistive technology which tab and panel is which", () => {
    const page = bootWeekPage();
    page.showWeek();
    assert.equal(page.tab(), "week");
    assert.deepEqual(page.tabs(), ["week", "activity"]);
    assert.deepEqual(page.panes(), ["week"]);
    assert.equal(page.el("week-tabs").getAttribute("role"), "tablist");
    for (const [tab, pane] of [["recent", "week-pane-recent"], ["week", "week-slide-week"], ["activity", "week-slide-activity"]]) {
      assert.equal(page.el("week-tab-" + tab).getAttribute("role"), "tab");
      assert.equal(page.el("week-tab-" + tab).getAttribute("aria-controls"), pane);
      assert.equal(page.el(pane).getAttribute("role"), "tabpanel");
      assert.equal(page.el(pane).getAttribute("aria-labelledby"), "week-tab-" + tab);
    }
    assert.equal(page.el("week-tab-week").getAttribute("aria-selected"), "true");
    assert.equal(page.el("week-tab-week").getAttribute("tabindex"), "0");
    assert.equal(page.el("week-tab-activity").getAttribute("aria-selected"), "false");
    assert.equal(page.el("week-tab-activity").getAttribute("tabindex"), "-1");
    assert.equal(page.el("week-tab-recent").getAttribute("aria-selected"), "false");
    assert.equal(page.el("week-tab-recent").getAttribute("tabindex"), "-1");
  });

  it("has no arrows, dots or carousel left in its markup", () => {
    const page = bootWeekPage();
    page.showWeek();
    for (const id of ["week-prev", "week-next", "week-dot-0", "week-dot-1", "week-dots"]) assert.equal(page.el(id), null, id);
    assert.equal(page.card().getAttribute("aria-roledescription"), null);
    for (const pane of ["week-pane-recent", "week-slide-week", "week-slide-activity"]) {
      assert.equal(page.el(pane).hasAttribute("inert"), false, pane);
      assert.equal(page.el(pane).getAttribute("aria-hidden"), null, pane);
    }
  });

  it("moves to the Activity tab once, about eight seconds after the numbers arrive, without announcing it", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(7_900);
    assert.equal(page.tab(), "week");
    page.advance(200);
    assert.equal(page.tab(), "activity");
    assert.deepEqual(page.panes(), ["activity"]);
    assert.equal(page.el("week-tab-activity").getAttribute("tabindex"), "0");
    assert.equal(page.el("week-card-title").hidden, true);
    assert.equal(textOf(page, "week-card-sub"), "Last 18 weeks · UTC days");
    assert.equal(textOf(page, "week-card-live"), "");
    assert.equal(page.sentOf("week_card_event").length, 0);
    page.advance(60_000);
    assert.equal(page.tab(), "activity");
  });

  it("does not move again after a refresh brings new numbers", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(8_100);
    page.click("week-tab-week");
    page.post({ type: "week_card_data", ok: true, week: weekFixture({ sessions: 10 }), feedback: "none", open: "week" });
    page.advance(60_000);
    assert.equal(page.tab(), "week");
  });

  it("pauses while the pointer is over the card and carries on with the time that was left", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(5_000);
    page.card().dispatchEvent(new MiniEvent("mouseenter"));
    page.advance(60_000);
    assert.equal(page.tab(), "week");
    page.card().dispatchEvent(new MiniEvent("mouseleave"));
    page.advance(2_900);
    assert.equal(page.tab(), "week");
    page.advance(200);
    assert.equal(page.tab(), "activity");
  });

  it("pauses while keyboard focus is inside the card, and resumes when it leaves", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(4_000);
    page.el("week-tab-week").dispatchEvent(new MiniEvent("focusin"));
    page.advance(60_000);
    assert.equal(page.tab(), "week");
    page.el("week-tab-week").dispatchEvent(new MiniEvent("focusout", { relatedTarget: page.el("week-tab-activity") }));
    page.advance(60_000);
    assert.equal(page.tab(), "week");
    page.el("week-tab-week").dispatchEvent(new MiniEvent("focusout", { relatedTarget: null }));
    page.advance(4_100);
    assert.equal(page.tab(), "activity");
  });

  it("never moves on its own when the person prefers reduced motion", () => {
    const page = bootWeekPage({ reducedMotion: true });
    page.showWeek();
    assert.equal(page.timers.size, 0);
    page.advance(600_000);
    assert.equal(page.tab(), "week");
    page.click("week-tab-activity");
    assert.equal(page.tab(), "activity");
  });

  it("stops moving on its own once the person takes control, and announces what they moved to", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(2_000);
    page.click("week-tab-activity");
    assert.equal(page.tab(), "activity");
    assert.equal(textOf(page, "week-card-live"), "Activity map");
    assert.equal(page.timers.size, 0);
    page.click("week-tab-week");
    assert.equal(page.tab(), "week");
    assert.equal(textOf(page, "week-card-live"), "Your week");
    page.advance(600_000);
    assert.equal(page.tab(), "week");
  });

  it("a click on a tab shows its panel and only its panel, and Recent announces itself too", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.recent(2);
    for (const tab of ["activity", "recent", "week", "recent", "activity"] as const) {
      page.click("week-tab-" + tab);
      assert.equal(page.tab(), tab);
      assert.deepEqual(page.panes(), [tab]);
      for (const other of ["recent", "week", "activity"] as const) {
        assert.equal(page.el("week-tab-" + other).getAttribute("tabindex"), other === tab ? "0" : "-1", tab + "/" + other);
        assert.equal(page.el("week-tab-" + other).getAttribute("aria-selected"), other === tab ? "true" : "false", tab + "/" + other);
      }
    }
    page.click("week-tab-recent");
    assert.equal(textOf(page, "week-card-live"), "Recent sessions");
  });

  it("clicking the tab that is already selected changes nothing and sends nothing again", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.click("week-tab-week");
    page.click("week-tab-week");
    assert.equal(page.tab(), "week");
    assert.equal(page.sentOf("week_card_week_shown").length, 1);
  });

  it("the tabs work from the keyboard: arrows wrap, Home and End jump, and focus follows the tab", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.recent(2);
    page.click("week-tab-recent");
    const right = page.key("week-tab-recent", "ArrowRight");
    assert.equal(right.defaultPrevented, true);
    assert.equal(page.tab(), "week");
    assert.equal(page.doc.activeElement?.id, "week-tab-week");
    assert.equal(page.el("week-tab-week").getAttribute("tabindex"), "0");
    assert.equal(page.el("week-tab-recent").getAttribute("tabindex"), "-1");
    page.key("week-tab-week", "ArrowRight");
    assert.equal(page.tab(), "activity");
    assert.equal(page.doc.activeElement?.id, "week-tab-activity");
    page.key("week-tab-activity", "ArrowRight");
    assert.equal(page.tab(), "recent");
    assert.equal(page.doc.activeElement?.id, "week-tab-recent");
    page.key("week-tab-recent", "ArrowLeft");
    assert.equal(page.tab(), "activity");
    page.key("week-tab-activity", "ArrowLeft");
    assert.equal(page.tab(), "week");
    page.key("week-tab-week", "End");
    assert.equal(page.tab(), "activity");
    assert.equal(page.doc.activeElement?.id, "week-tab-activity");
    page.key("week-tab-activity", "Home");
    assert.equal(page.tab(), "recent");
    assert.equal(page.doc.activeElement?.id, "week-tab-recent");
    const other = page.key("week-tab-recent", "a");
    assert.equal(other.defaultPrevented, false);
    assert.equal(page.tab(), "recent");
    page.key("week-tab-recent", "ArrowDown");
    assert.equal(page.tab(), "week");
    page.key("week-tab-week", "ArrowUp");
    assert.equal(page.tab(), "recent");
  });

  it("the keyboard skips a tab that is hidden: with no Recent Sessions, Home, End and the arrows stay on the two tabs", () => {
    const page = bootWeekPage();
    page.showWeek();
    assert.equal(page.el("week-tab-recent").hidden, true);
    page.key("week-tab-week", "Home");
    assert.equal(page.tab(), "week");
    page.key("week-tab-week", "ArrowLeft");
    assert.equal(page.tab(), "activity");
    page.key("week-tab-activity", "ArrowRight");
    assert.equal(page.tab(), "week");
    page.key("week-tab-week", "End");
    assert.equal(page.tab(), "activity");
    assert.equal(page.doc.activeElement?.id, "week-tab-activity");
    page.key("week-tab-activity", "Home");
    assert.equal(page.tab(), "week");
    assert.equal(page.doc.activeElement?.id, "week-tab-week");
  });

  it("counts a visit to the Activity tab only when the person chose it, and only once", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(8_100);
    assert.equal(page.sentOf("week_card_event").length, 0);
    page.click("week-tab-week");
    page.click("week-tab-activity");
    page.click("week-tab-week");
    page.click("week-tab-activity");
    assert.deepEqual(page.sentOf("week_card_event"), [{ type: "week_card_event", event: "slide_activity" }]);
  });

  it("an arrow key to the Activity tab counts as the person's own visit", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.key("week-tab-week", "ArrowRight");
    assert.deepEqual(page.sentOf("week_card_event"), [{ type: "week_card_event", event: "slide_activity" }]);
  });

  it("waits for the view to be visible before moving", () => {
    const page = bootWeekPage();
    page.page.hidden = true;
    page.showWeek();
    page.advance(8_100);
    assert.equal(page.tab(), "week");
    page.page.hidden = false;
    page.fireDocument("visibilitychange");
    page.advance(8_100);
    assert.equal(page.tab(), "activity");
  });
});

describe("week card: do you like this card", () => {
  const ask = () => {
    const page = bootWeekPage();
    page.showWeek();
    page.post({ type: "week_card_feedback_state", step: "ask", busy: false });
    return page;
  };

  it("shows the question under the card with thumbs and Don't ask again, and sends only on a click", () => {
    const page = ask();
    const box = page.el("week-card-feedback");
    assert.equal(box.hidden, false);
    assert.match(textOf(page, "week-card-feedback"), /Do you like this card\?/);
    assert.equal(page.el("week-rate-up").getAttribute("aria-label"), "I like this card");
    assert.equal(page.el("week-rate-down").getAttribute("aria-label"), "I do not like this card");
    assert.equal(textOf(page, "week-rate-never"), "Don't ask again");
    assert.equal(page.sent.filter((m) => m.type.startsWith("week_card_rate")).length, 0);
    page.click("week-rate-down");
    assert.deepEqual(page.sentOf("week_card_rate"), [{ type: "week_card_rate", rating: "down" }]);
    page.click("week-rate-never");
    assert.equal(page.sentOf("week_card_feedback_never").length, 1);
  });

  it("offers a short optional note after a rating, keeps what was typed through an error, and sends on Enter or Send", () => {
    const page = ask();
    page.post({ type: "week_card_feedback_state", step: "note-up", busy: false });
    assert.match(textOf(page, "week-card-feedback"), /Anything to add\? \(optional\)/);
    const input = page.el("week-note-input") as any;
    assert.ok(Number(input.getAttribute("maxlength")) < 2000 && Number(input.getAttribute("maxlength")) > 1900);
    input.value = "more of the map please";
    page.post({ type: "week_card_feedback_state", step: "note-up", busy: false, error: "Your note couldn't be sent right now." });
    assert.equal((page.el("week-note-input") as any).value, "more of the map please");
    assert.match(textOf(page, "week-card-feedback"), /couldn't be sent/);
    page.click("week-note-send");
    assert.deepEqual(page.sentOf("week_card_note"), [{ type: "week_card_note", message: "more of the map please" }]);
    const enter = page.key("week-note-input", "Enter");
    assert.equal(enter.defaultPrevented, true);
    assert.equal(page.sentOf("week_card_note").length, 2);
    page.click("week-note-skip");
    assert.equal(page.sentOf("week_card_note_skip").length, 1);
  });

  it("asks something different after a thumbs down, and thanks the person when the note went", () => {
    const page = ask();
    page.post({ type: "week_card_feedback_state", step: "note-down", busy: false });
    assert.match(textOf(page, "week-card-feedback"), /What would you change\?/);
    page.post({ type: "week_card_feedback_state", step: "none", busy: false, notice: "Thanks, your note was sent." });
    assert.equal(textOf(page, "week-card-feedback"), "Thanks, your note was sent.");
    page.post({ type: "week_card_feedback_state", step: "none", busy: false });
    assert.equal(page.el("week-card-feedback").hidden, true);
  });

  it("does not rebuild a note being typed when the numbers refresh", () => {
    const page = ask();
    page.post({ type: "week_card_feedback_state", step: "note-up", busy: false });
    (page.el("week-note-input") as any).value = "half a thought";
    page.post({ type: "week_card_data", ok: true, week: weekFixture({ sessions: 11 }), feedback: "note-up" });
    assert.equal((page.el("week-note-input") as any).value, "half a thought");
  });

  it("shows no question when the host does not ask", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture(), "none");
    assert.equal(page.el("week-card-feedback").hidden, true);
    assert.equal(page.el("week-rate-up"), null);
  });

  it("disables the answers while one is being sent", () => {
    const page = ask();
    page.post({ type: "week_card_feedback_state", step: "ask", busy: true });
    assert.equal(page.el("week-rate-up").hasAttribute("disabled"), true);
    assert.equal(page.el("week-rate-down").hasAttribute("disabled"), true);
  });

  it("tells the host the This week tab is showing, once, the first time it does, and asks nothing before that", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(weekFixture(), "none", "recent");
    assert.equal(page.tab(), "recent");
    assert.equal(page.sentOf("week_card_week_shown").length, 0);
    page.click("week-tab-activity");
    assert.equal(page.sentOf("week_card_week_shown").length, 0);
    page.click("week-tab-week");
    assert.equal(page.sentOf("week_card_week_shown").length, 1);
    page.click("week-tab-recent");
    page.click("week-tab-week");
    page.post({ type: "week_card_data", ok: true, week: weekFixture({ sessions: 12 }), feedback: "none", open: "recent" });
    assert.equal(page.sentOf("week_card_week_shown").length, 1);
  });

  it("tells the host when the card opens on This week by itself, before anything is clicked", () => {
    const page = bootWeekPage();
    page.showWeek();
    assert.deepEqual(page.sentOf("week_card_week_shown"), [{ type: "week_card_week_shown" }]);
  });

  it("is shown under This week and Activity, hidden under Recent, and waits there for a question that arrives while Recent is showing", () => {
    const page = ask();
    page.recent(2);
    assert.equal(page.tab(), "week");
    assert.equal(page.el("week-card-feedback").hidden, false);
    page.click("week-tab-activity");
    assert.equal(page.el("week-card-feedback").hidden, false, "the automatic move to Activity must not take the question away");
    page.click("week-tab-recent");
    assert.equal(page.el("week-card-feedback").hidden, true);
    assert.match(textOf(page, "week-card-feedback"), /Do you like this card\?/, "it is kept, not rebuilt, while hidden");
    page.post({ type: "week_card_feedback_state", step: "note-up", busy: false });
    assert.equal(page.el("week-card-feedback").hidden, true);
    page.click("week-tab-week");
    assert.equal(page.el("week-card-feedback").hidden, false);
    assert.match(textOf(page, "week-card-feedback"), /Anything to add\?/);
  });

  it("a question that arrives with the numbers, from a host that asked before, shows on This week and nowhere else", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(weekFixture(), "ask", "recent");
    assert.equal(page.tab(), "recent");
    assert.equal(page.el("week-card-feedback").hidden, true);
    page.click("week-tab-week");
    assert.equal(page.el("week-card-feedback").hidden, false);
    assert.match(textOf(page, "week-card-feedback"), /Do you like this card\?/);
  });

});

describe("week card: Recent Sessions in the first tab", () => {
  it("opens on Recent when it has sessions, shows nothing else, and does not move by itself", () => {
    const page = bootWeekPage();
    page.recent(3);
    page.showWeek(weekFixture(), "none", "recent");
    assert.equal(page.tab(), "recent");
    assert.deepEqual(page.tabs(), ["recent", "week", "activity"]);
    assert.deepEqual(page.panes(), ["recent"]);
    assert.equal(page.sentOf("week_card_auto_opened").length, 0);
    assert.equal(page.sentOf("week_card_week_shown").length, 0);
    assert.equal(page.timers.size, 0);
    page.advance(600_000);
    assert.equal(page.tab(), "recent");
  });

  it("opens on This week when Recent has no sessions, even though the host answered Recent", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture(), "none", "recent");
    assert.equal(page.tab(), "week");
    assert.deepEqual(page.tabs(), ["week", "activity"]);
    assert.equal(page.sentOf("week_card_auto_opened").length, 0);
    page.advance(600_000);
    assert.equal(page.tab(), "week");
  });

  it("does not count the skeleton rows the page starts with as sessions", () => {
    const page = bootWeekPage();
    assert.equal(page.el("recent-sessions-list").querySelectorAll(".skeleton").length, 3);
    page.showWeek(weekFixture(), "none", "recent");
    assert.equal(page.tab(), "week");
    assert.equal(page.el("week-tab-recent").hidden, true);
    assert.equal(page.recentHome(), "before-card");
  });

  it("opens on This week only when the host says so, there are results and the person has not chosen a tab", () => {
    const week = bootWeekPage();
    week.recent(3);
    week.showWeek(weekFixture(), "none", "week");
    assert.equal(week.tab(), "week");
    assert.deepEqual(week.sentOf("week_card_auto_opened"), [{ type: "week_card_auto_opened" }]);

    const noResults = bootWeekPage();
    noResults.recent(3);
    noResults.showWeek(weekFixture({ files_changed: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0 }), "none", "week");
    assert.equal(noResults.tab(), "recent");
    assert.equal(noResults.sentOf("week_card_auto_opened").length, 0);

    const missing = bootWeekPage();
    missing.recent(3);
    missing.showWeek(weekFixture(), "none", null);
    assert.equal(missing.tab(), "recent");
    assert.equal(missing.sentOf("week_card_auto_opened").length, 0);

    const chosen = bootWeekPage();
    chosen.recent(3);
    chosen.showWeek(weekFixture(), "none", "recent");
    chosen.click("week-tab-activity");
    chosen.post({ type: "week_card_data", ok: true, week: weekFixture({ sessions: 10 }), feedback: "none", open: "week" });
    assert.equal(chosen.tab(), "activity");
    assert.equal(chosen.sentOf("week_card_auto_opened").length, 0);
  });

  it("moves to Activity by itself only after it opened on This week by itself, never from a tab the person is on", () => {
    const opened = bootWeekPage();
    opened.recent(3);
    opened.showWeek(weekFixture(), "none", "week");
    opened.advance(8_100);
    assert.equal(opened.tab(), "activity");

    const recent = bootWeekPage();
    recent.recent(3);
    recent.showWeek(weekFixture(), "none", "recent");
    recent.click("week-tab-week");
    recent.advance(600_000);
    assert.equal(recent.tab(), "week");
    assert.equal(recent.timers.size, 0);
  });

  it("an auto-opened This week is left alone when the person goes to Recent before the move", () => {
    const page = bootWeekPage();
    page.recent(3);
    page.showWeek(weekFixture(), "none", "week");
    page.advance(3_000);
    page.click("week-tab-recent");
    page.advance(600_000);
    assert.equal(page.tab(), "recent");
  });

  it("reports an auto-open once, however often the numbers refresh", () => {
    const page = bootWeekPage();
    page.recent(2);
    for (let i = 0; i < 4; i++) page.showWeek(weekFixture({ sessions: 10 + i }), "none", "week");
    assert.equal(page.sentOf("week_card_auto_opened").length, 1);
  });

  it("holds the Recent Sessions section inside the first tab while the card shows, with its sessions", () => {
    const page = bootWeekPage();
    assert.equal(page.recentHome(), "before-card");
    page.recent(3);
    assert.equal(page.recentHome(), "before-card");
    page.showWeek(weekFixture(), "none", "recent");
    assert.equal(page.recentHome(), "panel");
    assert.equal(page.el("week-pane-recent").querySelectorAll(".recent-session-card").length, 3);
    assert.equal(page.el("recent-sessions-list").parentNode, page.el("recent-sessions-section"));
    assert.equal(page.el("recent-sessions-section").style.display, "flex");
  });

  it("puts it back before the card when the setting is turned off, and in again when it is turned on", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(weekFixture(), "none", "recent");
    assert.equal(page.recentHome(), "panel");
    page.post({ type: "week_card_config", enabled: false });
    assert.equal(page.recentHome(), "before-card");
    assert.equal(page.card().hidden, true);
    assert.equal(page.el("recent-sessions-section").style.display, "flex");
    assert.equal(page.el("recent-sessions-list").querySelectorAll(".recent-session-card").length, 2);
    page.post({ type: "week_card_config", enabled: true });
    page.post({ type: "week_card_data", ok: true, week: weekFixture(), feedback: "none", open: "recent" });
    assert.equal(page.recentHome(), "panel");
  });

  it("puts it back before the card when the person hides the stats, and the note takes the card's place", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(weekFixture(), "none", "recent");
    page.click("week-tab-week");
    page.click("week-card-hide");
    page.post({ type: "week_card_config", enabled: false });
    assert.equal(page.recentHome(), "before-card");
    assert.equal(page.el("week-card-note").hidden, false);
    assert.equal(page.el("week-card-body").hidden, true);
    assert.equal(page.el("week-pane-recent").children.length, 0);
  });

  it("puts it back before the card when the list empties, and the card carries on with the other tabs", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(weekFixture(), "none", "recent");
    assert.equal(page.tab(), "recent");
    page.recent(0);
    assert.equal(page.recentHome(), "before-card");
    assert.equal(page.el("recent-sessions-section").style.display, "none");
    assert.equal(page.el("week-tab-recent").hidden, true);
    assert.equal(page.tab(), "week");
    assert.deepEqual(page.panes(), ["week"]);
    assert.equal(page.card().hidden, false);
  });

  it("brings it back in when sessions come back, and returns to Recent unless the person picked a tab or is pointing at the card", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(weekFixture(), "none", "recent");
    page.recent(0);
    assert.equal(page.tab(), "week");
    page.recent(2);
    assert.equal(page.recentHome(), "panel");
    assert.deepEqual(page.tabs(), ["recent", "week", "activity"]);
    assert.equal(page.tab(), "recent");

    const pointing = bootWeekPage();
    pointing.recent(2);
    pointing.showWeek(weekFixture(), "none", "recent");
    pointing.recent(0);
    pointing.card().dispatchEvent(new MiniEvent("mouseenter"));
    pointing.recent(2);
    assert.equal(pointing.tab(), "week", "nothing moves under the pointer");

    const picked = bootWeekPage();
    picked.recent(2);
    picked.showWeek(weekFixture(), "none", "recent");
    picked.click("week-tab-week");
    picked.recent(0);
    picked.recent(2);
    assert.equal(picked.tab(), "week", "the person's own pick stays");
  });

  it("a person on Recent stays there when the list is redrawn with other sessions", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(weekFixture(), "none", "recent");
    page.recent(3);
    assert.equal(page.tab(), "recent");
    assert.equal(page.el("week-pane-recent").querySelectorAll(".recent-session-card").length, 3);
    assert.equal(page.recentHome(), "panel");
  });

  it("leaves the section alone when the card is not showing yet, and before the first numbers", () => {
    const page = bootWeekPage();
    page.recent(2);
    assert.equal(page.recentHome(), "before-card");
    page.post({ type: "week_card_config", enabled: true });
    page.recent(3);
    assert.equal(page.recentHome(), "before-card");
    assert.equal(page.card().hidden, true);
  });

  it("shows All on the Recent tab only, and Hide stats on the other two", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(weekFixture(), "none", "recent");
    for (const [tab, all] of [["recent", true], ["week", false], ["activity", false]] as const) {
      page.click("week-tab-" + tab);
      assert.equal(page.el("week-card-all").hidden, !all, tab);
      assert.equal(page.el("week-card-hide").hidden, all, tab);
    }
    assert.equal(page.el("week-card-all").getAttribute("data-action"), "view-all-sessions");
    assert.equal(textOf(page, "week-card-all"), "All");
    assert.equal(textOf(page, "week-card-hide"), "Hide stats");
  });

  it("has no sub line on the Recent tab, and the week's range and the map's span on the others", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(weekFixture(), "none", "recent");
    assert.equal(textOf(page, "week-card-sub"), "");
    page.click("week-tab-week");
    assert.equal(textOf(page, "week-card-sub"), "Last 7 days · 18–24 Nov");
    page.click("week-tab-activity");
    assert.equal(textOf(page, "week-card-sub"), "Last 18 weeks · UTC days");
    page.click("week-tab-recent");
    assert.equal(textOf(page, "week-card-sub"), "");
  });

  it("the chat page tells the card about the list even when drawing it fails halfway", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(weekFixture(), "none", "recent");
    page.recent(0);
    assert.equal(page.recentHome(), "before-card");
    assert.throws(() => page.run("renderHomeRecentSessions([{ id: 'x', message_count: 3, get name() { throw new Error('hostile'); } }])"));
    assert.equal(page.el("recent-sessions-section").style.display, "flex");
    assert.equal(page.recentHome(), "panel");
    assert.equal(page.el("week-tab-recent").hidden, false);
  });
});

describe("week card: a person's first week", () => {
  const brandNew = () => weekFixture({ sessions: 0, tasks: 0, files_changed: 0, projects: 0, project_names: [], lines_added: 0, lines_removed: 0, check_runs: 0, test_runs: 0, tasks_with_tests: 0, tasks_tests_green: 0, agent_seconds: 0, plans_approved: 0, risky_stopped: 0, risky_examples: [], sensitive_kept: 0, biggest: null, activity: {} });

  it("shows only the This week panel with its welcome and the card's own title, with no tabs", () => {
    const page = bootWeekPage();
    page.showWeek(brandNew(), "none", "recent");
    assert.equal(page.card().hidden, false);
    assert.equal(page.el("week-tabs").hidden, true);
    assert.equal(page.el("week-card-title").hidden, false);
    assert.equal(textOf(page, "week-card-title"), "Your week with Andromity");
    assert.deepEqual(page.tabs(), ["week"]);
    assert.deepEqual(page.panes(), ["week"]);
    assert.match(textOf(page, "week-slide-week"), /Your first week starts here/);
    assert.equal(page.el("week-card-all").hidden, true);
    assert.equal(page.el("week-card-hide").hidden, false);
  });

  it("does not move, and does not announce an auto-open, because there are no results", () => {
    const page = bootWeekPage();
    page.showWeek(brandNew(), "none", "week");
    assert.equal(page.sentOf("week_card_auto_opened").length, 0);
    assert.equal(page.timers.size, 0);
    page.advance(600_000);
    assert.deepEqual(page.panes(), ["week"]);
  });

  it("still tells the host the This week panel is showing, so it is counted", () => {
    const page = bootWeekPage();
    page.showWeek(brandNew(), "none", "recent");
    assert.equal(page.sentOf("week_card_week_shown").length, 1);
  });

  it("is not single mode when there are sessions in Recent, even for a week with no activity", () => {
    const page = bootWeekPage();
    page.recent(2);
    page.showWeek(brandNew(), "none", "recent");
    assert.equal(page.el("week-tabs").hidden, false);
    assert.equal(page.el("week-card-title").hidden, true);
    assert.equal(page.tab(), "recent");
  });

  it("is not a first week once the person has any session or any activity, and says so without numbers", () => {
    for (const change of [{ sessions: 2 }, { activity: { "2026-11-20": { tokens: 5, count: 1 } } }]) {
      const page = bootWeekPage();
      page.showWeek({ ...brandNew(), ...change }, "none", "recent");
      const text = textOf(page, "week-slide-week");
      assert.equal(page.el("week-tabs").hidden, false, JSON.stringify(change));
      assert.deepEqual(page.tabs(), ["week", "activity"], JSON.stringify(change));
      assert.match(text, /No file changes yet this week/, JSON.stringify(change));
      assert.doesNotMatch(text, /\d/, JSON.stringify(change));
    }
  });

  it("goes from single mode to tabs when Recent Sessions arrives, and back again when it leaves", () => {
    const page = bootWeekPage();
    page.showWeek(brandNew(), "none", "recent");
    assert.equal(page.el("week-tabs").hidden, true);
    page.recent(2);
    assert.equal(page.el("week-tabs").hidden, false);
    assert.equal(page.el("week-card-title").hidden, true);
    assert.deepEqual(page.tabs(), ["recent", "week", "activity"]);
    page.recent(0);
    assert.equal(page.el("week-tabs").hidden, true);
    assert.equal(page.el("week-card-title").hidden, false);
  });
});

describe("week card: when there are no results", () => {
  const none = { files_changed: 0, check_runs: 0, risky_stopped: 0, sensitive_kept: 0 };

  it("a week with activity but none of the four results says so with no numbers and no Share button", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture({ ...none, lines_added: 10, plans_approved: 3, agent_seconds: 600, test_runs: 4, tasks: 6 }), "none", "recent");
    const text = textOf(page, "week-slide-week");
    assert.match(text, /No file changes yet this week/);
    assert.doesNotMatch(text, /\d|Share my week/);
    assert.equal(page.el("week-share-open"), null);
  });

  it("each one of the four makes a result by itself: the week shows it without zeros, and Share only when files changed", () => {
    for (const key of Object.keys(none)) {
      const page = bootWeekPage();
      page.showWeek(weekFixture({ ...none, [key]: 3, biggest: null, risky_examples: [] }), "none", "recent");
      page.click("week-tab-week");
      const text = textOf(page, "week-slide-week");
      assert.match(text, /3/, key);
      assert.doesNotMatch(text, /\b0 files\b|\+0\b|−0\b/, key);
      if (key === "files_changed") {
        assert.doesNotMatch(text, /No file changes yet/, key);
        assert.notEqual(page.doc.getElementById("week-share-open"), null, key);
      } else {
        assert.match(text, /No file changes yet this week/, key);
        assert.equal(page.doc.getElementById("week-share-open"), null, key);
      }
    }
  });

  it("does not open on This week, and does not count as a result a number that is not one of the four", () => {
    for (const key of ["lines_added", "lines_removed", "test_runs", "agent_seconds", "plans_approved", "tasks", "sessions", "projects"]) {
      const page = bootWeekPage();
      page.recent(2);
      page.showWeek(weekFixture({ ...none, [key]: 40 }), "none", "week");
      assert.equal(page.tab(), "recent", key);
      assert.equal(page.sentOf("week_card_auto_opened").length, 0, key);
    }
  });

  it("values that are not numbers above zero do not count as results", () => {
    for (const bad of [0, -3, NaN, null, undefined, "", "0", [], {}, false]) {
      const page = bootWeekPage();
      page.recent(2);
      page.showWeek(weekFixture({ files_changed: bad, check_runs: bad, risky_stopped: bad, sensitive_kept: bad }), "none", "week");
      assert.equal(page.tab(), "recent", String(bad));
      assert.equal(page.sentOf("week_card_auto_opened").length, 0, String(bad));
    }
  });

  it("is a calm panel on the Activity tab too: the map shows even with no results", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture({ ...none }), "none", "recent");
    page.click("week-tab-activity");
    assert.equal(page.tab(), "activity");
    assert.match(textOf(page, "week-slide-activity"), /sessions/);
  });
});

describe("week card: share my week", () => {
  const openShare = (page: WeekPage) => {
    page.click("week-share-open");
  };

  it("opens a preview made from numbers only, and tells the host that it opened", async () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture({ biggest: { title: HOSTILE_TITLE, files: 3, tests: "green", seconds: 60, project: "SECRET-PROJECT" }, risky_examples: ["rm -rf SECRET-DIR"], project_names: ["SECRET-PROJECT"] }));
    openShare(page);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.el("week-share-dialog").hasAttribute("open"), true);
    assert.deepEqual(page.sentOf("week_card_event"), [{ type: "week_card_event", event: "share_opened" }]);
    const text = page.drawn.join("\n");
    for (const expected of ["ANDROMITY", "This week's work.", "48", "19 of 21", "6 h 20 min", "+2,340", "−610", "3", "github.com/agenticmarket/andromity", "Numbers from receipts written by code, not by the AI."]) {
      assert.ok(text.includes(expected), expected);
    }
    for (const secret of ["SECRET", "alert", "rm -rf", "git push", "sign-in", "gateway", "agenticmarket-web"]) assert.ok(!text.includes(secret), secret);
    assert.equal(page.el("week-share-save").hasAttribute("disabled"), false);
    assert.match((page.el("week-share-preview") as any).src, /^data:image\/png;base64,/);
    assert.ok(!(page.el("week-share-preview") as any).alt.includes("SECRET"));
    assert.match((page.el("week-share-preview") as any).alt, /48 files changed/);
  });

  it("adds project names only when the box is ticked", async () => {
    const page = bootWeekPage();
    page.showWeek();
    openShare(page);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(!page.drawn.join("\n").includes("andromity-site"));
    page.drawn.length = 0;
    (page.el("week-share-projects") as any).checked = true;
    page.el("week-share-projects").dispatchEvent(new MiniEvent("change"));
    await new Promise((resolve) => setImmediate(resolve));
    const text = page.drawn.join("\n");
    assert.ok(text.includes("agenticmarket-web  ·  andromity-site  ·  gateway"));
    assert.ok(!text.includes("sign-in"));
  });

  it("draws every format at its size", async () => {
    const page = bootWeekPage();
    page.showWeek();
    openShare(page);
    const sizes: Array<[number, number]> = [];
    for (const format of ["square", "landscape", "story"]) {
      (page.el("week-share-format") as any).value = format;
      page.el("week-share-format").dispatchEvent(new MiniEvent("change"));
      await new Promise((resolve) => setImmediate(resolve));
      const canvas = page.canvases.at(-1);
      sizes.push([canvas.width, canvas.height]);
    }
    assert.deepEqual(sizes, [[1080, 1080], [1200, 675], [1080, 1920]]);
  });

  it("saves through the host with the PNG and the chosen format, and never saves without an image", async () => {
    const page = bootWeekPage();
    page.showWeek();
    openShare(page);
    await new Promise((resolve) => setImmediate(resolve));
    (page.el("week-share-format") as any).value = "story";
    page.el("week-share-format").dispatchEvent(new MiniEvent("change"));
    await new Promise((resolve) => setImmediate(resolve));
    page.click("week-share-save");
    const [saved] = page.sentOf("week_card_save_image");
    assert.match(saved.image, /^data:image\/png;base64,/);
    assert.equal(saved.format, "story");
    assert.deepEqual(Object.keys(saved).sort(), ["format", "image", "type"]);
    assert.equal(page.el("week-share-save").hasAttribute("disabled"), true);
    page.post({ type: "week_card_image_result", success: false, cancelled: true });
    assert.equal(textOf(page, "week-share-status"), "Save cancelled.");
    assert.equal(page.el("week-share-save").hasAttribute("disabled"), false);
    page.post({ type: "week_card_image_result", success: true });
    assert.equal(page.el("week-share-dialog").hasAttribute("open"), false);
    assert.equal(textOf(page, "week-card-live"), "Weekly card saved.");
  });

  it("copies the caption through the host", async () => {
    const page = bootWeekPage();
    page.showWeek();
    openShare(page);
    await new Promise((resolve) => setImmediate(resolve));
    page.click("week-share-caption");
    const [message] = page.sentOf("week_card_copy_caption");
    assert.match(message.caption, /^My week with Andromity \(18–24 Nov 2026\): 48 files changed, \+2,340 \/ −610 lines, tests green in 19 of 21 tasks, 6 h 20 min of agent work, 3 risky commands stopped\./);
    assert.ok(!message.caption.includes("gateway") && !message.caption.includes("sign-in"));
  });

  it("copies the image when this view allows it, and falls back to the host save when it does not", async () => {
    const allowed = bootWeekPage({ clipboard: true });
    allowed.showWeek();
    openShare(allowed);
    await new Promise((resolve) => setImmediate(resolve));
    allowed.click("week-share-copy-image");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(allowed.copied.length, 1);
    assert.equal(textOf(allowed, "week-share-status"), "Image copied. Paste it into your post.");
    assert.ok(allowed.sentOf("week_card_event").some((m) => m.event === "share_copied"));
    const blocked = bootWeekPage();
    blocked.showWeek();
    openShare(blocked);
    await new Promise((resolve) => setImmediate(resolve));
    blocked.click("week-share-copy-image");
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(textOf(blocked, "week-share-status"), /Use Save PNG instead/);
    assert.equal(blocked.sentOf("week_card_save_image").length, 0);
  });

  it("closes from its button, returning focus to where it opened", async () => {
    const page = bootWeekPage();
    page.showWeek();
    openShare(page);
    await new Promise((resolve) => setImmediate(resolve));
    page.click("week-share-close");
    assert.equal(page.el("week-share-dialog").hasAttribute("open"), false);
    assert.equal(page.doc.activeElement?.id, "week-share-open");
  });

  it("shows a calm error when the picture can't be made", async () => {
    const page = bootWeekPage();
    page.showWeek();
    (page.el("week-brand-logo") as any).naturalWidth = 0;
    openShare(page);
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(textOf(page, "week-share-status"), /Could not create the image/);
    assert.equal(page.el("week-share-save").hasAttribute("disabled"), true);
    page.click("week-share-save");
    assert.equal(page.sentOf("week_card_save_image").length, 0);
  });
});
