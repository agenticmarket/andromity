/** Adversarial tests for the optional email on feedback, the check-in and the waitlist, and the About link. */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import Module from "node:module";
import { element, loadChat, stub } from "./helpers/chatHarness.js";

let airGapOn = false;
const copied: string[] = [];
const opened: string[] = [];
const boxes: any[] = [];
let boxAnswers: Array<string | undefined | ((options: any) => string | undefined)> = [];
let warningChoice: string | undefined;
const mockVscode = {
  workspace: {
    getConfiguration: () => ({
      inspect: (key: string) => (key === "airGap.enabled" ? { globalValue: airGapOn } : undefined),
      get: (_key: string, fallback: unknown) => fallback,
    }),
  },
  window: {
    showInputBox: async (options: any) => {
      boxes.push(options);
      const next = boxAnswers.shift();
      return typeof next === "function" ? next(options) : next;
    },
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => warningChoice,
    withProgress: async (_options: unknown, task: () => unknown) => task(),
  },
  env: {
    uriScheme: "vscode",
    clipboard: { writeText: async (text: string) => { copied.push(text); } },
    openExternal: async (uri: { url: string }) => { opened.push(uri.url); return true; },
  },
  Uri: { parse: (url: string) => ({ url }) },
  ProgressLocation: { Notification: 15 },
};
const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
const originalLoad = loader._load;
loader._load = function (id, ...args) {
  return id === "vscode" ? mockVscode : originalLoad.call(this, id, ...args);
};
const { MAX_EMAIL_LENGTH, cleanEmail, feedbackPayload, validateFeedback } = require("../src/engagement/feedbackSubmit.js");
const { handleFeedbackMessage } = require("../src/engagement/feedbackWebview.js");
const { FeedbackNotifications } = require("../src/engagement/feedbackNotifications.js");
const { cleanCheckIn } = require("../src/engagement/checkIn.js");
const { WaitlistController } = require("../src/engagement/waitlistController.js");
const { initialEngagementState } = require("../src/engagement/feedbackPrompt.js");
const { onFeatureUse } = require("../src/telemetry/featureUsage.js");
loader._load = originalLoad;

// No test here may reach a real server.
interface Call { url: string; raw: string; body: any }
const calls: Call[] = [];
let respond: (url: string) => number | Promise<number> = () => 201;
globalThis.fetch = (async (url: unknown, init: any) => {
  calls.push({ url: String(url), raw: init.body, body: JSON.parse(init.body) });
  const status = await respond(String(url));
  if (status === 0) throw new TypeError("fetch failed");
  return { ok: status >= 200 && status < 300, status };
}) as unknown as typeof fetch;

const features: string[] = [];
onFeatureUse((feature: string) => features.push(feature));

const ADDRESS = "someone.test+beta@example.com";
const FEEDBACK_URL = "https://telemetry.agenticmarket.dev/feedback";
const WAITLIST_URL = "https://telemetry.agenticmarket.dev/waitlist";
const ANSWER = { wants: ["faster"], heard_from: "friend" };

beforeEach(() => {
  airGapOn = false;
  delete process.env.ANDROMITY_AIRGAP;
  calls.length = 0;
  copied.length = 0;
  opened.length = 0;
  boxes.length = 0;
  boxAnswers = [];
  warningChoice = undefined;
  features.length = 0;
  respond = () => 201;
});

function context() {
  const state = { ...initialEngagementState(), activeDays: 5, completedTurns: 30 };
  const store = new Map<string, unknown>([["andromity.engagement", state]]);
  return {
    store,
    globalState: {
      get: (key: string) => store.get(key),
      update: async (key: string, value: unknown) => { store.set(key, value); },
      setKeysForSync: () => {},
    },
    extension: { packageJSON: { version: "0.2.30" } },
  };
}

const worker = () => import(pathToFileURL(join(__dirname, "..", "..", "..", "telemetry-worker", "feedback.js")).href);

describe("cleanEmail against hostile addresses", () => {
  const hostile = [
    "a@b.co\nEmail: x@y.co", "a@b.co\r\nBcc: x@y.co", "a@b\n.co", "a@b.co\n\nEmail: x@y.co", "a\tb@c.co",
    "a\u0000@b.co", "a@b.co\u0007", "a\u001b[31m@b.co", "a\u0085@b.co",
    "a\u202E@b.co", "a@b\u2066.co", "a\u200B@b.co", "a\u200F@b.co", "a@b.co\u2028x", "a\u00A0b@c.co", "a\uD800@b.co",
    "a@b.co x@y.co", "a@b.co,x@y.co", "a@b.co;x@y.co", "Bob <a@b.co>", "<script>alert(1)</script>@b.co", "a@<img>.co",
    '"a"@b.co', "a@@b.co", "a@b", "a@b.c", "@b.co", "a@", "a@.co", "a@b..co", "a@b.co.", "mailto:a@b.co", "a@[127.0.0.1]",
    "a".repeat(65) + "@b.co", "a@" + "b".repeat(64) + ".co", "a@b." + "c".repeat(64),
  ];

  it("refuses every one of them without repeating it in the error", () => {
    for (const input of hostile) {
      const result = cleanEmail(input);
      assert.ok("error" in result, JSON.stringify(input));
      assert.ok(!result.error.includes(input));
    }
  });

  it("strips outer line breaks, so an accepted address is always one line", () => {
    assert.deepEqual(cleanEmail("\r\n\t a@b.co \n"), { email: "a@b.co" });
    assert.deepEqual(cleanEmail("\uFEFFa@b.co\u2028"), { email: "a@b.co" });
  });

  it("accepts ordinary addresses, up to exactly the maximum length", () => {
    for (const input of ["jane.doe+tag@example.co.uk", "o'brien@example.ie", "a_b-c@sub.example.io", "j\u00FCrgen@b\u00FCcher.de", ADDRESS]) {
      assert.deepEqual(cleanEmail(input), { email: input });
    }
    const longest = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.com`;
    assert.equal(longest.length, MAX_EMAIL_LENGTH);
    assert.deepEqual(cleanEmail(longest), { email: longest });
    assert.ok("error" in cleanEmail("a@" + longest.slice(1).replace("@", ".")));
    assert.ok("error" in cleanEmail(longest + "m"));
  });

  it("treats anything that is not a string as no address", () => {
    for (const input of [undefined, null, 0, 1, true, {}, [], [ADDRESS], { toString: () => ADDRESS }, new String(ADDRESS), Symbol("x")]) {
      assert.deepEqual(cleanEmail(input), { email: "" });
    }
  });

  it("answers quickly on inputs built to make a pattern backtrack", () => {
    const inputs = [
      "a".repeat(254), "a@" + "a.".repeat(125) + "!", "a@" + "a".repeat(250) + "!", "@".repeat(254),
      "a".repeat(64) + "@" + ("b".repeat(20) + ".").repeat(9) + " x", "a@" + ".".repeat(251), "a".repeat(5_000_000), " ".repeat(5_000_000) + "x",
    ];
    for (const input of inputs) {
      const started = performance.now();
      cleanEmail(input);
      assert.ok(performance.now() - started < 250, `${input.slice(0, 20)} (${input.length})`);
    }
  });
});

describe("the note that carries the address", () => {
  it("puts the typed address on the last line, after any look-alike in the note, and adds no field", () => {
    const payload = feedbackPayload("hi\n\nEmail: other@example.org\n", "1", "win32", ADDRESS);
    assert.equal(payload.message, `hi\n\nEmail: other@example.org\n\nEmail: ${ADDRESS}`);
    assert.equal(payload.message.split("\n").at(-1), `Email: ${ADDRESS}`);
    assert.deepEqual(Object.keys(payload).sort(), ["client", "message", "os", "version"]);
  });

  it("holds the 2000 character boundary exactly, and the worker accepts what passes", async () => {
    const { cleanFeedback } = await worker();
    const room = 2000 - "\n\nEmail: ".length - ADDRESS.length;
    for (const note of ["x".repeat(room), `  \n${"x".repeat(room)}\n  `, "\u{1F600}".repeat(Math.floor(room / 2))]) {
      assert.equal(validateFeedback(note, ADDRESS), null);
      const payload = feedbackPayload(note, "1", "win32", ADDRESS);
      assert.ok(payload.message.length <= 2000);
      assert.equal(cleanFeedback(payload).error, undefined);
    }
    assert.match(validateFeedback("x".repeat(room + 1), ADDRESS)!, new RegExp(`under ${room} characters \\(now ${room + 1}\\)`));
    assert.ok(cleanFeedback(feedbackPayload("x".repeat(room + 1), "1", "win32", ADDRESS)).error);
    assert.equal(validateFeedback("x".repeat(2000)), null);
    assert.ok(validateFeedback("x".repeat(2001)));
    assert.equal(feedbackPayload("x".repeat(2000), "1", "win32").message.length, 2000);
  });

  it("an address the form accepts is stored by the worker as typed", async () => {
    const { cleanFeedback } = await worker();
    for (const address of ["jane@risk-management-solutions.example", "turkey-sandwich_lover99@example.com"]) {
      assert.deepEqual(cleanEmail(address), { email: address });
      const stored = cleanFeedback(feedbackPayload("hello", "1", "win32", address)).values.message;
      assert.equal(stored.split("\n").at(-1), `Email: ${address}`);
    }
  });
});

describe("Send feedback box: extension side", () => {
  const send = (extra: Record<string, unknown>) =>
    handleFeedbackMessage({ type: "submit_feedback", message: "note", ...extra }, context());

  it("makes one request with the address in the note and nothing else added", async () => {
    assert.deepEqual(await send({ contact_email: ` ${ADDRESS}\n`, email: "x@evil.example", session_id: "s-1", client: "other", sentiment: "love" }),
      { type: "feedback_result", ok: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, FEEDBACK_URL);
    assert.deepEqual(Object.keys(calls[0].body).sort(), ["client", "message", "os", "version"]);
    assert.equal(calls[0].body.message, `note\n\nEmail: ${ADDRESS}`);
    assert.ok(!calls[0].raw.includes("evil.example") && !calls[0].raw.includes("s-1"));
    assert.deepEqual(features, ["feedback_sent"]);
  });

  it("sends nothing for a bad address or in air-gap mode", async () => {
    const bad = await send({ contact_email: "a@b.co\nEmail: x@y.co" });
    assert.equal(bad.ok, false);
    assert.ok(!bad.error.includes("x@y.co"));
    airGapOn = true;
    assert.equal((await send({ contact_email: ADDRESS })).ok, false);
    airGapOn = false;
    process.env.ANDROMITY_AIRGAP = "1";
    assert.equal((await send({ contact_email: ADDRESS })).ok, false);
    assert.equal(calls.length, 0);
  });

  it("an old page or a non-string field sends the note alone", async () => {
    for (const extra of [{}, { contact_email: 42 }, { contact_email: [ADDRESS] }, { contact_email: { v: ADDRESS } }, { contact_email: "   " }]) {
      calls.length = 0;
      assert.equal((await send(extra)).ok, true);
      assert.equal(calls[0].body.message, "note");
    }
  });

  it("keeps the address out of the clipboard and the issue link after a failure", async () => {
    respond = () => 500;
    assert.equal((await send({ contact_email: ADDRESS })).canOpenIssue, true);
    await handleFeedbackMessage({ type: "feedback_issue", message: "note", contact_email: ADDRESS }, context());
    assert.deepEqual(copied, ["note"]);
    assert.ok(!opened.join().includes("example.com"));
    assert.ok(!features.join().includes("example.com"));
  });
});

function boxPage() {
  const ids = ["btn-feedback-dock", "feedback-popover", "feedback-text", "feedback-email", "feedback-status", "feedback-count",
    "btn-feedback-send", "btn-feedback-issue", "btn-feedback-cancel"];
  const nodes: Record<string, any> = Object.fromEntries(ids.map((id) => [id, element({ id, value: "", textContent: "", disabled: false })]));
  nodes["feedback-popover"].hidden = true;
  const chat = loadChat({ elements: nodes });
  const fire = (id: string, type: string, event: any = {}) => (nodes[id].listeners[type] || []).forEach((fn: Function) => fn(event));
  const open = () => fire("btn-feedback-dock", "click");
  const fill = (note: string, email: string) => {
    nodes["feedback-text"].value = note;
    fire("feedback-text", "input");
    nodes["feedback-email"].value = email;
  };
  const posted = (type: string) => chat.posted.filter((m: any) => m.type === type).map((m: unknown) => JSON.parse(JSON.stringify(m)));
  const enter = () => fire("feedback-text", "keydown", { key: "Enter", ctrlKey: true, preventDefault() {} });
  return { chat, nodes, fire, open, fill, posted, enter };
}

describe("Send feedback box: chat page", () => {
  it("has one optional email field in the chat markup", () => {
    const source = readFileSync(join(__dirname, "..", "..", "src", "providers", "chatview", "chatHtml.ts"), "utf8");
    const inputs = source.match(/<input[^>]*id="feedback-email"[^>]*>/g) || [];
    assert.equal(inputs.length, 1);
    assert.match(inputs[0], /type="email"/);
    assert.match(inputs[0], /aria-label="Your email \(optional\)"/);
    assert.ok(!/\brequired\b/.test(inputs[0]));
  });

  it("posts the address once however often Send is pressed, and keeps both fields through a failure", () => {
    const p = boxPage();
    p.open();
    p.fill("note", `  ${ADDRESS} `);
    p.fire("btn-feedback-send", "click");
    p.fire("btn-feedback-send", "click");
    p.enter();
    assert.deepEqual(p.posted("submit_feedback"), [{ type: "submit_feedback", message: "note", contact_email: ADDRESS }]);
    p.chat.post({ type: "feedback_result", ok: false, error: "no", canOpenIssue: true });
    p.fire("btn-feedback-cancel", "click");
    p.open();
    assert.equal(p.nodes["feedback-email"].value.trim(), ADDRESS);
    assert.equal(p.nodes["feedback-text"].value, "note");
    p.fire("btn-feedback-send", "click");
    assert.equal(p.posted("submit_feedback").length, 2);
    p.chat.post({ type: "feedback_result", ok: true });
    assert.equal(p.nodes["feedback-email"].value, "");
    assert.equal(p.nodes["feedback-text"].value, "");
  });

  it("the GitHub issue button posts no address, and an address alone cannot be sent", () => {
    const p = boxPage();
    p.open();
    p.fill("", ADDRESS);
    p.fire("btn-feedback-send", "click");
    p.enter();
    assert.equal(p.posted("submit_feedback").length, 0);
    p.fill("note", ADDRESS);
    p.fire("btn-feedback-issue", "click");
    assert.deepEqual(p.posted("feedback_issue"), [{ type: "feedback_issue", message: "note" }]);
  });

  it("leaves the key out for a blank field", () => {
    const p = boxPage();
    p.open();
    p.fill("note", "   ");
    p.fire("btn-feedback-send", "click");
    assert.ok(!("contact_email" in p.chat.posted.find((m: any) => m.type === "submit_feedback")));
  });
});

/** The real chat script with cards that build fresh, empty inputs on every render, as a browser does. */
function cardPage() {
  const chat = loadChat();
  const created: any[] = [];
  const doc = chat.sandbox.document;
  doc.createElement = () => {
    let html = "";
    let inputs: Record<string, any> = {};
    const node = element({ removed: false, remove() { this.removed = true; } });
    Object.defineProperty(node, "innerHTML", {
      get: () => html,
      set: (next: string) => {
        html = String(next);
        inputs = {};
        for (const m of html.matchAll(/<(?:input|textarea)\b[^>]*\bid="([^"]+)"[^>]*>/g)) inputs[m[1]] = element({ tagName: "INPUT", value: "" });
      },
    });
    node.input = (id: string) => inputs[id] ?? null;
    created.push(node);
    return node;
  };
  const live = () => created.filter((node) => !node.removed);
  doc.getElementById = (id: string) => {
    if (id === "checkin-card" || id === "waitlist-card") return live().find((node) => node.id === id) ?? null;
    if (/^(checkin|waitlist)-(note|email|wants-note|heard-note)$/.test(id)) return live().map((node) => node.input(id)).find(Boolean) ?? null;
    return id in chat.byId ? chat.byId[id] : stub();
  };
  const click = (action: string, attrs: Record<string, string> = {}) => {
    const target = element({ tagName: "BUTTON" });
    target.setAttribute("data-action", action);
    for (const [name, value] of Object.entries(attrs)) target.setAttribute(name, value);
    target.closest = (selector: string) => (selector === "[data-action]" ? target : null);
    for (const listener of chat.docListeners.click || []) listener({ target, preventDefault() {}, stopPropagation() {} });
  };
  const field = (id: string) => doc.getElementById(id);
  const type = (id: string, value: string) => { field(id).value = value; };
  const html = (id = "checkin-card") => String(doc.getElementById(id)?.innerHTML ?? "");
  const posted = (kind: string) => chat.posted.filter((m: any) => m.type === kind).map((m: unknown) => JSON.parse(JSON.stringify(m)));
  const everything = () => JSON.stringify(chat.posted);
  const checkIn = () => chat.post({ type: "feedback_checkin", session_id: "s", annoyances: [{ id: "slow", label: "Slow responses" }] });
  const face = (sentiment: string) => click("checkin-sentiment", { "data-sentiment": sentiment });
  const waitlist = () => {
    chat.post({ type: "waitlist_form", joined: false, wants: [{ id: "faster", label: "Faster" }], heardFrom: [{ id: "friend", label: "Friend" }] });
  };
  const pick = () => { click("waitlist-want", { "data-id": "faster" }); click("waitlist-heard", { "data-id": "friend" }); };
  return { chat, click, field, type, html, posted, everything, checkIn, face, waitlist, pick };
}
const emailFields = (html: string) => (html.match(/type="email"/g) || []).length;
const INJECTION = '"><img src=x onerror=alert(1)>';

describe("check-in card", () => {
  it("Love it sends at once, then takes the address once, and can retry", () => {
    const p = cardPage();
    p.checkIn();
    assert.equal(emailFields(p.html()), 0, "no email before a face is chosen");
    p.face("love");
    p.face("love");
    assert.deepEqual(p.posted("checkin_send"), [{ type: "checkin_send", sentiment: "love", annoyances: [], message: "" }]);
    p.chat.post({ type: "checkin_result", ok: true });
    assert.equal(emailFields(p.html()), 1);
    p.type("checkin-email", ADDRESS);
    p.click("checkin-email-send");
    p.click("checkin-email-send");
    assert.deepEqual(p.posted("checkin_email"), [{ type: "checkin_email", contact_email: ADDRESS }]);
    assert.match(p.html(), /data-action="checkin-email-send" disabled/);
    assert.equal(p.field("checkin-email").value, ADDRESS, "kept while sending");
    p.chat.post({ type: "checkin_result", ok: false, error: "<b>no</b>" });
    assert.ok(p.html().includes("&lt;b&gt;no&lt;/b&gt;"));
    assert.equal(p.field("checkin-email").value, ADDRESS, "kept after a failure");
    p.click("checkin-email-send");
    assert.equal(p.posted("checkin_email").length, 2);
    p.chat.post({ type: "checkin_result", ok: true });
    assert.ok(p.html().includes("Thanks, we have your email."));
    assert.equal(emailFields(p.html()), 0);
    p.click("checkin-email-send");
    assert.equal(p.posted("checkin_email").length, 2);
  });

  it("closing the thanks step or leaving for a review never sends the typed address", () => {
    for (const action of ["checkin-close", "checkin-review", "checkin-never"]) {
      const p = cardPage();
      p.checkIn();
      p.face("love");
      p.chat.post({ type: "checkin_result", ok: true });
      p.type("checkin-email", ADDRESS);
      p.click(action);
      assert.ok(!p.everything().includes("example.com"), action);
    }
  });

  it("Skip and the close button on the details step never send the typed address", () => {
    for (const action of ["checkin-skip", "checkin-close", "checkin-never", "checkin-review"]) {
      const p = cardPage();
      p.checkIn();
      p.face("bad");
      p.type("checkin-email", ADDRESS);
      p.type("checkin-note", "private note");
      p.click(action);
      assert.ok(!p.everything().includes("example.com"), action);
      assert.ok(!p.everything().includes("private note"), action);
    }
  });

  it("Send posts once, keeps what was typed through an error, and a later Skip still sends no address", () => {
    const p = cardPage();
    p.checkIn();
    p.face("ok");
    assert.equal(emailFields(p.html()), 1);
    p.click("checkin-chip", { "data-id": "slow" });
    p.type("checkin-note", "note");
    p.type("checkin-email", INJECTION);
    p.click("checkin-send");
    p.click("checkin-send");
    p.click("checkin-skip");
    assert.deepEqual(p.posted("checkin_send"), [{ type: "checkin_send", sentiment: "ok", annoyances: ["slow"], message: "note", contact_email: INJECTION }]);
    p.chat.post({ type: "checkin_result", ok: false, error: "bad address" });
    assert.ok(!p.html().includes("<img"), "typed text never becomes markup");
    assert.equal(p.field("checkin-email").value, INJECTION);
    assert.equal(p.field("checkin-note").value, "note");
    assert.match(p.html(), /data-id="slow" aria-pressed="true"/);
    p.click("checkin-skip");
    assert.deepEqual(p.posted("checkin_send")[1], { type: "checkin_send", sentiment: "ok", annoyances: [], message: "" });
  });

  it("Write a review keeps the thanks card only while an unsent address is on it", () => {
    const p = cardPage();
    p.checkIn();
    p.face("love");
    p.chat.post({ type: "checkin_result", ok: true });
    p.type("checkin-email", ADDRESS);
    p.click("checkin-review");
    p.click("checkin-review");
    assert.equal(p.field("checkin-email").value, ADDRESS, "still on screen");
    p.click("checkin-email-send");
    p.click("checkin-review");
    assert.notEqual(p.html(), "", "open while the send is unanswered");
    p.chat.post({ type: "checkin_result", ok: true });
    p.click("checkin-review");
    assert.equal(p.html(), "", "closed once sent");

    for (const typed of ["", "   "]) {
      const q = cardPage();
      q.checkIn();
      q.face("love");
      q.chat.post({ type: "checkin_result", ok: true });
      q.type("checkin-email", typed);
      q.click("checkin-review");
      assert.equal(q.html(), "");
    }
  });

  it("Leave a review still closes the OK and Not great thanks, which have no email field", () => {
    const stuck: string[] = [];
    for (const action of ["checkin-send", "checkin-skip"]) {
      const p = cardPage();
      p.checkIn();
      p.face("bad");
      p.type("checkin-email", ADDRESS);
      p.click(action);
      p.chat.post({ type: "checkin_result", ok: true });
      assert.equal(emailFields(p.html()), 0);
      p.click("checkin-review");
      if (p.html() !== "") stuck.push(action);
    }
    assert.deepEqual(stuck, [], "the card stayed open");
  });

  it("a new card does not start with the last card's address", () => {
    const p = cardPage();
    p.checkIn();
    p.face("bad");
    p.type("checkin-email", ADDRESS);
    p.click("checkin-close");
    p.checkIn();
    p.face("bad");
    assert.equal(p.field("checkin-email").value, "");
  });

  it("page and extension together: love, a failed address, then a delivered one", async () => {
    const p = cardPage();
    const host = new FeedbackNotifications(context());
    p.checkIn();
    p.face("love");
    p.chat.post(await host.sendCheckIn(p.posted("checkin_send")[0]));
    p.type("checkin-email", ADDRESS);
    respond = () => 0;
    p.click("checkin-email-send");
    p.chat.post(await host.sendCheckInEmail(p.posted("checkin_email")[0]));
    assert.ok(p.html().includes("Your email couldn&#39;t be sent"));
    respond = () => 201;
    p.click("checkin-email-send");
    p.chat.post(await host.sendCheckInEmail(p.posted("checkin_email")[1]));
    assert.ok(p.html().includes("Thanks, we have your email."));
    assert.equal(calls.length, 3);
    assert.ok(!calls[0].raw.includes("Email"));
    assert.equal(calls[2].body.message, `[check-in]\n\nEmail: ${ADDRESS}`);
  });
});

describe("check-in: extension side", () => {
  it("adds the address to the note only, and keeps it out of usage telemetry", async () => {
    const host = new FeedbackNotifications(context());
    await host.sendCheckIn({ sentiment: "bad", annoyances: ["slow"], message: "", contact_email: ADDRESS, email: "x@evil.example" });
    assert.deepEqual(Object.keys(calls[0].body).sort(), ["annoyances", "client", "message", "os", "sentiment", "version"]);
    assert.equal(calls[0].body.message, `Email: ${ADDRESS}`);
    assert.ok(!calls[0].raw.includes("evil.example"));
    assert.deepEqual(features, ["feedback_checkin_sent"]);
    features.length = 0;
    await host.sendCheckInEmail({ contact_email: ADDRESS, sentiment: "love", message: "smuggled" } as any);
    assert.deepEqual(Object.keys(calls[1].body).sort(), ["client", "message", "os", "version"]);
    assert.equal(calls[1].body.message, `[check-in]\n\nEmail: ${ADDRESS}`);
    assert.deepEqual(features, []);
  });

  it("refuses bad, missing and non-string addresses and air-gap mode without a request", async () => {
    const host = new FeedbackNotifications(context());
    for (const contact_email of [undefined, "", "  ", 7, [ADDRESS], "a@b", "a@b.co\nx"]) {
      assert.equal((await host.sendCheckInEmail({ contact_email })).ok, false, JSON.stringify(contact_email));
    }
    assert.equal((await host.sendCheckIn({ sentiment: "ok", contact_email: "a@b" })).ok, false);
    airGapOn = true;
    assert.equal((await host.sendCheckInEmail({ contact_email: ADDRESS })).ok, false);
    assert.equal((await host.sendCheckIn({ sentiment: "ok", contact_email: ADDRESS })).ok, false);
    assert.equal(calls.length, 0);
  });

  it("reads an old page's answer as having no address", () => {
    assert.deepEqual(cleanCheckIn({ sentiment: "ok", message: "n" }), { answer: { sentiment: "ok", annoyances: [], message: "n" } });
  });
});

describe("Send Feedback command", () => {
  const run = () => new FeedbackNotifications(context()).sendFeedback();

  it("validates the address box, and Enter on an empty one sends without it", async () => {
    boxAnswers = ["note", (options) => {
      assert.equal(options.validateInput(""), null);
      assert.equal(options.validateInput(ADDRESS), null);
      assert.ok(options.validateInput("a@b"));
      assert.ok(options.validateInput("a@b.co x@y.co"));
      return "";
    }];
    await run();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.message, "note");
    assert.ok(!("value" in boxes[1]), "the address box starts empty");
  });

  it("refuses an address that would push a long note over the limit", async () => {
    boxAnswers = ["x".repeat(2000), (options) => {
      assert.equal(options.validateInput(""), null);
      assert.match(options.validateInput(ADDRESS), /under \d+ characters/);
      return undefined;
    }];
    await run();
    assert.equal(calls.length, 0);
  });

  it("cancelling the address box sends nothing and keeps the note until it is sent", async () => {
    const host = new FeedbackNotifications(context());
    boxAnswers = ["my note", undefined];
    await host.sendFeedback();
    assert.equal(calls.length, 0);
    boxAnswers = [undefined];
    await host.sendFeedback();
    assert.equal(boxes[2].value, "my note");
    boxAnswers = ["my note", ADDRESS];
    await host.sendFeedback();
    assert.equal(boxes[3].value, "my note");
    assert.equal(calls[0].body.message, `my note\n\nEmail: ${ADDRESS}`);
    boxAnswers = [undefined];
    await host.sendFeedback();
    assert.equal(boxes.at(-1).value, "");
    assert.ok(!features.join().includes("example.com"));
  });

  it("copies the note without the address when delivery fails", async () => {
    respond = () => 500;
    warningChoice = "Copy and Open GitHub Issue";
    boxAnswers = [" note ", ADDRESS];
    await run();
    assert.deepEqual(copied, ["note"]);
    assert.ok(!opened.join().includes("example.com"));
    assert.ok(!features.join().includes("example.com"));
  });

  it("opens no box in air-gap mode", async () => {
    airGapOn = true;
    boxAnswers = ["note", ADDRESS];
    await run();
    assert.equal(boxes.length, 0);
    assert.equal(calls.length, 0);
  });

  it("sends nothing if air-gap mode is turned on while the boxes are open", async () => {
    boxAnswers = ["note", () => { airGapOn = true; return ADDRESS; }];
    await run();
    assert.equal(calls.length, 0, "the address left the machine in air-gap mode");
  });

  it("keeps the note when air-gap mode stops the send", async () => {
    const host = new FeedbackNotifications(context());
    boxAnswers = ["kept note", () => { airGapOn = true; return ""; }];
    await host.sendFeedback();
    airGapOn = false;
    boxAnswers = [undefined];
    await host.sendFeedback();
    assert.equal(boxes[2].value, "kept note");
    assert.equal(calls.length, 0);
  });

  it("says how to get out when the note is too long for the address", async () => {
    boxAnswers = ["x".repeat(2000), (options) => {
      assert.match(options.validateInput(ADDRESS), /^Your note is too long to add this address\. Please keep it under \d+ characters \(now 2000\)\. Press Esc/);
      assert.ok(!options.validateInput("a@b").includes("too long"));
      return undefined;
    }];
    await run();
  });
});

describe("waitlist: extension side", () => {
  const join_ = (controller: any, extra: Record<string, unknown> = {}) => controller.join({ ...ANSWER, ...extra });

  it("joins first, then sends the address apart; the /waitlist body never has it", async () => {
    const reply = await join_(new WaitlistController(context()), { contact_email: ADDRESS, email: "x@evil.example" });
    assert.deepEqual(reply, { type: "waitlist_result", ok: true, email_sent: true });
    assert.deepEqual(calls.map((c) => c.url), [WAITLIST_URL, FEEDBACK_URL]);
    assert.ok(!calls[0].raw.includes("example") && !/email/i.test(calls[0].raw));
    assert.deepEqual(Object.keys(calls[1].body).sort(), ["client", "message", "os", "version"]);
    assert.equal(calls[1].body.message, `[waitlist] Faster responses\n\nEmail: ${ADDRESS}`);
    assert.ok(!features.join().includes("example"));
  });

  it("does not send the address when joining fails or is unavailable, and sends it once on retry", async () => {
    const controller = new WaitlistController(context());
    for (const status of [500, 503, 400, 429, 0]) {
      calls.length = 0;
      respond = () => status;
      const reply = await join_(controller, { contact_email: ADDRESS });
      assert.equal(reply.ok, false);
      assert.ok(!("email_sent" in reply));
      assert.deepEqual(calls.map((c) => c.url), [WAITLIST_URL], String(status));
      assert.ok(!calls[0].raw.includes("example"));
    }
    calls.length = 0;
    respond = () => 201;
    assert.equal((await join_(controller, { contact_email: ADDRESS })).email_sent, true);
    assert.equal(calls.length, 2);
  });

  it("stays joined when only the address fails", async () => {
    const ctx = context();
    const controller = new WaitlistController(ctx);
    for (const status of [500, 0]) {
      ctx.store.delete("andromity.waitlistJoined");
      respond = (url) => (url === FEEDBACK_URL ? status : 201);
      assert.deepEqual(await join_(controller, { contact_email: ADDRESS }), { type: "waitlist_result", ok: true, email_sent: false });
      assert.equal(controller.joined(), true);
    }
  });

  it("two clicks make one join and one note", async () => {
    const controller = new WaitlistController(context());
    const [a, b] = await Promise.all([join_(controller, { contact_email: ADDRESS }), join_(controller, { contact_email: ADDRESS })]);
    assert.deepEqual(a, b);
    assert.equal(calls.length, 2);
  });

  it("refuses a bad address or air-gap mode before anything is sent, and ignores a non-string", async () => {
    const controller = new WaitlistController(context());
    assert.equal((await join_(controller, { contact_email: "a@b" })).ok, false);
    airGapOn = true;
    assert.equal((await join_(controller, { contact_email: ADDRESS })).ok, false);
    airGapOn = false;
    assert.equal(calls.length, 0);
    assert.equal(controller.joined(), false);
    assert.deepEqual(await join_(controller, { contact_email: [ADDRESS] }), { type: "waitlist_result", ok: true });
    assert.equal(calls.length, 1);
  });

  it("does not send the address if air-gap mode is turned on while joining", async () => {
    respond = () => { airGapOn = true; return 201; };
    await join_(new WaitlistController(context()), { contact_email: ADDRESS });
    assert.equal(calls.filter((c) => c.raw.includes(ADDRESS)).length, 0, "the address left the machine in air-gap mode");
  });

  it("does not silently drop an address typed in a second open form after joining", async () => {
    const controller = new WaitlistController(context());
    await join_(controller);
    const reply = await join_(controller, { contact_email: ADDRESS });
    const delivered = calls.some((c) => c.raw.includes(ADDRESS));
    assert.ok(delivered || reply.email_sent === false, `neither sent nor reported: ${JSON.stringify(reply)}`);
  });

  it("does not silently drop an address sent while another page's join is in flight", async () => {
    const controller = new WaitlistController(context());
    const first = join_(controller);
    const reply = await join_(controller, { contact_email: ADDRESS });
    await first;
    const delivered = calls.some((c) => c.raw.includes(ADDRESS));
    assert.ok(delivered || reply.email_sent === false, `neither sent nor reported: ${JSON.stringify(reply)}`);
  });

  const OTHER = "second.person@example.org";
  const entries = () => calls.filter((c) => c.url === WAITLIST_URL).length;
  const notesWith = (address: string) => calls.filter((c) => c.url === FEEDBACK_URL && c.body.message.endsWith(`Email: ${address}`)).length;

  it("enters once and sends each address once when the joined flag cannot be saved", async () => {
    for (const firstAddress of [ADDRESS, ""]) {
      calls.length = 0;
      const ctx = context();
      ctx.globalState.update = async () => { throw new Error("read-only"); };
      const controller = new WaitlistController(ctx);
      const replies = await Promise.all([
        join_(controller, { contact_email: firstAddress }), join_(controller, { contact_email: OTHER }),
        join_(controller, { contact_email: OTHER }), join_(controller),
      ]);
      assert.ok(replies.every((r: any) => r.ok));
      assert.equal(entries(), 1, firstAddress || "no first address");
      assert.equal(notesWith(OTHER), 1);
      if (firstAddress) assert.equal(notesWith(firstAddress), 1);
    }
  });

  it("when the first join fails, a waiting one sends nothing, and nothing stays stuck", async () => {
    const controller = new WaitlistController(context());
    respond = () => 500;
    const [a, b] = await Promise.all([join_(controller, { contact_email: ADDRESS }), join_(controller, { contact_email: OTHER })]);
    assert.equal(a.ok, false);
    assert.equal(b.ok, false);
    assert.equal(calls.length, 1);
    await assert.rejects(Promise.all([
      controller.join(ANSWER, async () => { throw new Error("boom"); }),
      controller.join({ ...ANSWER, contact_email: OTHER }),
    ]));
    respond = () => 201;
    calls.length = 0;
    assert.equal((await join_(controller, { contact_email: OTHER })).email_sent, true);
    assert.equal(entries(), 1);
    assert.equal(notesWith(OTHER), 1);
  });

  it("when only the first address fails, the waiting one is still sent", async () => {
    let notes = 0;
    respond = (url) => (url === FEEDBACK_URL && notes++ === 0 ? 500 : 201);
    const controller = new WaitlistController(context());
    const [a, b] = await Promise.all([join_(controller, { contact_email: ADDRESS }), join_(controller, { contact_email: OTHER })]);
    assert.equal(a.email_sent, false);
    assert.equal(b.email_sent, true);
    assert.equal(entries(), 1);
    assert.equal(notesWith(OTHER), 1);
  });

  it("after joining, a bad address or air-gap mode sends nothing", async () => {
    const controller = new WaitlistController(context());
    await join_(controller);
    calls.length = 0;
    assert.equal((await join_(controller, { contact_email: "a@b" })).ok, false);
    airGapOn = true;
    assert.equal((await join_(controller, { contact_email: ADDRESS })).ok, false);
    assert.equal(calls.length, 0);
  });

  it("reports the address as not sent when air-gap mode comes on while joining", async () => {
    respond = () => { airGapOn = true; return 201; };
    const controller = new WaitlistController(context());
    assert.deepEqual(await join_(controller, { contact_email: ADDRESS }), { type: "waitlist_result", ok: true, email_sent: false });
    assert.equal(controller.joined(), true);
    assert.equal(calls.length, 1);
  });
});

describe("waitlist: chat page", () => {
  it("keeps the typed address through a missing answer and a failed join, and posts once", () => {
    const p = cardPage();
    p.waitlist();
    assert.equal(emailFields(p.html("waitlist-card")), 1);
    p.type("waitlist-email", INJECTION);
    p.click("waitlist-send");
    assert.equal(p.posted("waitlist_join").length, 0);
    assert.equal(p.field("waitlist-email").value, INJECTION);
    assert.ok(!p.html("waitlist-card").includes("<img"));
    p.pick();
    p.click("waitlist-send");
    p.click("waitlist-send");
    assert.equal(p.posted("waitlist_join").length, 1);
    assert.equal(p.posted("waitlist_join")[0].contact_email, INJECTION);
    p.chat.post({ type: "waitlist_result", ok: false, error: "no" });
    assert.equal(p.field("waitlist-email").value, INJECTION);
  });

  it("says what happened to the address", async () => {
    for (const [status, expected] of [
      [201, "or by email."],
      [500, "your email couldn't be sent. To add it, run Andromity: Send Feedback from the Command Palette."],
    ] as const) {
      const p = cardPage();
      const host = new WaitlistController(context());
      respond = (url) => (url === FEEDBACK_URL ? status : 201);
      p.waitlist();
      p.pick();
      p.type("waitlist-email", ADDRESS);
      p.click("waitlist-send");
      p.chat.post(await host.join(p.posted("waitlist_join")[0]));
      assert.ok(p.html("waitlist-card").includes(expected), p.html("waitlist-card"));
    }
    const commands = JSON.parse(readFileSync(join(__dirname, "..", "..", "package.json"), "utf8")).contributes.commands;
    assert.ok(commands.some((c: any) => c.category === "Andromity" && c.title === "Send Feedback"), "the named command exists");
  });

  it("without an address posts no key and claims nothing about email", () => {
    const p = cardPage();
    p.waitlist();
    p.pick();
    p.type("waitlist-email", "   ");
    p.click("waitlist-send");
    assert.ok(!("contact_email" in p.chat.posted.find((m: any) => m.type === "waitlist_join")));
    p.chat.post({ type: "waitlist_result", ok: true });
    assert.ok(!/email/i.test(p.html("waitlist-card")));
  });
});

describe("the AI code review link", () => {
  const URL_ = "https://andromity.com/?utm_source=vscode";

  it("/about shows it once and clicking asks the extension to open it", () => {
    const p = cardPage();
    const added: any[] = [];
    const create = p.chat.sandbox.document.createElement;
    p.chat.sandbox.document.createElement = () => { const node = create(); added.push(node); return node; };
    p.chat.eval("appendAboutCard()");
    const html = String(added[0].innerHTML);
    assert.equal(html.split(`data-url="${URL_}"`).length - 1, 1);
    assert.ok(html.includes("AI code review (free in beta):"));
    p.click("open-portal", { "data-url": URL_ });
    assert.deepEqual(p.posted("open_external_url"), [{ type: "open_external_url", url: URL_ }]);
  });

  it("Settings About has the card, wired like the other outside links", () => {
    const source = readFileSync(join(__dirname, "..", "..", "src", "panels", "SettingsPanel.ts"), "utf8");
    assert.equal(source.split('id="about-code-review"').length - 1, 1);
    const card = source.slice(source.indexOf('id="about-code-review"'), source.indexOf("<!-- 2. Software License Card -->"));
    assert.ok(card.includes(`<button class="btn" data-action="open-portal" data-url="${URL_}"`));
    assert.ok(card.includes("Andromity AI code review") && card.includes("Free in beta"));
  });
});
