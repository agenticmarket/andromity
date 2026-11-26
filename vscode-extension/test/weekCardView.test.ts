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

  it("hides everything again when the setting is turned off, and stops sliding", () => {
    const page = bootWeekPage();
    page.showWeek();
    assert.equal(page.card().hidden, false);
    page.post({ type: "week_card_config", enabled: false });
    assert.equal(page.card().hidden, true);
    page.advance(60_000);
    assert.equal(page.slide(), 0);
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
    assert.equal(textOf(page, "week-card-title"), "Your week with Andromity");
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

  it("says plainly when there was activity but no receipts", () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture({ tasks: 0, files_changed: 0, projects: 0, biggest: null }));
    const week = textOf(page, "week-slide-week");
    assert.match(week, /No receipts yet this week/);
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

  it("refreshes in place without losing the slide the person is on", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.click("week-next");
    page.post({ type: "week_card_data", ok: true, week: weekFixture({ files_changed: 50 }), feedback: "none" });
    assert.equal(page.slide(), 1);
    page.click("week-prev");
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

describe("week card: slides", () => {
  it("starts on the week, with two dots, and exposes the slides to assistive technology", () => {
    const page = bootWeekPage();
    page.showWeek();
    assert.equal(page.slide(), 0);
    assert.equal(page.el("week-slide-week").getAttribute("aria-hidden"), "false");
    assert.equal(page.el("week-slide-activity").getAttribute("aria-hidden"), "true");
    assert.ok(page.el("week-slide-activity").hasAttribute("inert"));
    assert.ok(!page.el("week-slide-week").hasAttribute("inert"));
    assert.equal(page.el("week-dot-0").getAttribute("aria-selected"), "true");
    assert.equal(page.el("week-dot-1").getAttribute("aria-selected"), "false");
    assert.equal(page.el("week-dot-1").getAttribute("tabindex"), "-1");
    assert.equal(page.card().getAttribute("aria-roledescription"), "carousel");
    assert.equal(page.el("week-slide-week").getAttribute("role"), "group");
  });

  it("moves to the activity map once, about eight seconds after the numbers arrive, without announcing it", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(7_900);
    assert.equal(page.slide(), 0);
    page.advance(200);
    assert.equal(page.slide(), 1);
    assert.equal(page.el("week-slide-activity").getAttribute("aria-hidden"), "false");
    assert.equal(textOf(page, "week-card-title"), "Activity map");
    assert.equal(textOf(page, "week-card-sub"), "Last 18 weeks · UTC days");
    assert.equal(textOf(page, "week-card-live"), "");
    assert.equal(page.sentOf("week_card_event").length, 0);
    page.advance(60_000);
    assert.equal(page.slide(), 1);
  });

  it("does not slide again after a refresh brings the same numbers", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(8_100);
    page.click("week-prev");
    page.post({ type: "week_card_data", ok: true, week: weekFixture({ sessions: 10 }), feedback: "none" });
    page.advance(60_000);
    assert.equal(page.slide(), 0);
  });

  it("pauses while the pointer is over the card and carries on with the time that was left", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(5_000);
    page.card().dispatchEvent(new MiniEvent("mouseenter"));
    page.advance(60_000);
    assert.equal(page.slide(), 0);
    page.card().dispatchEvent(new MiniEvent("mouseleave"));
    page.advance(2_900);
    assert.equal(page.slide(), 0);
    page.advance(200);
    assert.equal(page.slide(), 1);
  });

  it("pauses while keyboard focus is inside the card, and resumes when it leaves", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(4_000);
    page.el("week-next").dispatchEvent(new MiniEvent("focusin"));
    page.advance(60_000);
    assert.equal(page.slide(), 0);
    page.el("week-next").dispatchEvent(new MiniEvent("focusout", { relatedTarget: page.el("week-prev") }));
    page.advance(60_000);
    assert.equal(page.slide(), 0);
    page.el("week-next").dispatchEvent(new MiniEvent("focusout", { relatedTarget: null }));
    page.advance(4_100);
    assert.equal(page.slide(), 1);
  });

  it("never moves on its own when the person prefers reduced motion", () => {
    const page = bootWeekPage({ reducedMotion: true });
    page.showWeek();
    assert.equal(page.timers.size, 0);
    page.advance(600_000);
    assert.equal(page.slide(), 0);
    page.click("week-next");
    assert.equal(page.slide(), 1);
  });

  it("stops sliding on its own once the person takes control, and announces what they moved to", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(2_000);
    page.click("week-next");
    assert.equal(page.slide(), 1);
    assert.equal(textOf(page, "week-card-live"), "Activity map, slide 2 of 2");
    assert.equal(page.timers.size, 0);
    page.click("week-prev");
    assert.equal(page.slide(), 0);
    assert.equal(textOf(page, "week-card-live"), "Your week, slide 1 of 2");
    page.advance(600_000);
    assert.equal(page.slide(), 0);
  });

  it("previous and next wrap around, and the dots go to their slide", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.click("week-prev");
    assert.equal(page.slide(), 1);
    page.click("week-next");
    assert.equal(page.slide(), 0);
    page.click("week-dot-1");
    assert.equal(page.slide(), 1);
    page.click("week-dot-0");
    assert.equal(page.slide(), 0);
  });

  it("the dots work from the keyboard: arrows, Home and End, with focus following the slide", () => {
    const page = bootWeekPage();
    page.showWeek();
    const arrow = page.key("week-dot-0", "ArrowRight");
    assert.equal(arrow.defaultPrevented, true);
    assert.equal(page.slide(), 1);
    assert.equal(page.doc.activeElement?.id, "week-dot-1");
    assert.equal(page.el("week-dot-1").getAttribute("tabindex"), "0");
    assert.equal(page.el("week-dot-0").getAttribute("tabindex"), "-1");
    page.key("week-dot-1", "ArrowLeft");
    assert.equal(page.slide(), 0);
    page.key("week-dot-0", "End");
    assert.equal(page.slide(), 1);
    page.key("week-dot-1", "Home");
    assert.equal(page.slide(), 0);
    const other = page.key("week-dot-0", "a");
    assert.equal(other.defaultPrevented, false);
    assert.equal(page.slide(), 0);
  });

  it("counts a visit to the activity map only when the person chose it, and only once", () => {
    const page = bootWeekPage();
    page.showWeek();
    page.advance(8_100);
    assert.equal(page.sentOf("week_card_event").length, 0);
    page.click("week-prev");
    page.click("week-next");
    page.click("week-prev");
    page.click("week-next");
    assert.deepEqual(page.sentOf("week_card_event"), [{ type: "week_card_event", event: "slide_activity" }]);
  });

  it("waits for the view to be visible before sliding", () => {
    const page = bootWeekPage();
    page.page.hidden = true;
    page.showWeek();
    page.advance(8_100);
    assert.equal(page.slide(), 0);
    page.page.hidden = false;
    page.fireDocument("visibilitychange");
    page.advance(8_100);
    assert.equal(page.slide(), 1);
  });
});

describe("week card: do you like this card", () => {
  const ask = () => {
    const page = bootWeekPage();
    page.showWeek(weekFixture(), "ask");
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
