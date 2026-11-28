import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import * as vm from "node:vm";
import { MiniDocument, MiniElement } from "./helpers/miniDom.js";
import { hasPlan, planFileName, planToMarkdown } from "../src/providers/planMarkdown.js";

class StubUri {
  constructor(readonly scheme: string, readonly path: string) {}
  get fsPath(): string { return this.path; }
  static file(path: string): StubUri { return new StubUri("file", path); }
  static joinPath(base: StubUri, ...parts: string[]): StubUri {
    return new StubUri(base.scheme, [base.path.replace(/\/+$/, ""), ...parts].join("/"));
  }
  toString(): string { return `${this.scheme}://${this.path}`; }
}

interface HostState {
  folders: { uri: StubUri }[] | undefined;
  clipboard: string[];
  writeText: (text: string) => Promise<void>;
  warnings: string[];
  infos: { text: string; items: unknown[] }[];
  showInfo: () => Promise<unknown>;
  saveCalls: any[];
  saveDialog: (options: any) => Promise<StubUri | undefined>;
  written: { uri: StubUri; text: string }[];
  writeFile: (uri: StubUri, bytes: Uint8Array) => Promise<void>;
  shown: unknown[];
}

const ROOT = "/work/proj";

function freshHost(): HostState {
  return {
    folders: [{ uri: StubUri.file(ROOT) }],
    clipboard: [],
    writeText: async (text) => { host.clipboard.push(text); },
    warnings: [],
    infos: [],
    showInfo: async () => undefined,
    saveCalls: [],
    saveDialog: async () => StubUri.file(`${ROOT}/chosen.md`),
    written: [],
    writeFile: async (uri, bytes) => { host.written.push({ uri, text: new TextDecoder().decode(bytes) }); },
    shown: [],
  };
}

const host: HostState = freshHost();

const vscodeStub = {
  Uri: StubUri,
  env: { clipboard: { writeText: (text: string) => host.writeText(text) } },
  window: {
    showSaveDialog: (options: any) => { host.saveCalls.push(options); return host.saveDialog(options); },
    showWarningMessage: async (text: string) => { host.warnings.push(text); return undefined; },
    showInformationMessage: (text: string, ...items: unknown[]) => { host.infos.push({ text, items }); return host.showInfo(); },
    showTextDocument: async (target: unknown) => { host.shown.push(target); },
  },
  workspace: {
    get workspaceFolders() { return host.folders; },
    fs: { writeFile: (uri: StubUri, bytes: Uint8Array) => host.writeFile(uri, bytes) },
    asRelativePath: (uri: StubUri) => (uri.path.startsWith(`${ROOT}/`) ? uri.path.slice(ROOT.length + 1) : uri.path),
  },
  commands: { executeCommand: async () => undefined },
};

const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
const originalLoad = loader._load;
loader._load = function (id: string, ...args: unknown[]) {
  return id === "vscode" ? vscodeStub : originalLoad.call(this, id, ...args);
};
const { PlanViewProvider } = require("../src/providers/PlanViewProvider.js") as typeof import("../src/providers/PlanViewProvider.js");
loader._load = originalLoad;

beforeEach(() => { Object.assign(host, freshHost()); });

const fixedIt = (name: string, fn: () => void | Promise<void>, _found: { todo: string }) => it(name, fn);

const flush = async (rounds = 6): Promise<void> => { for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve)); };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value as object)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const collapse = (value: string): string => value.replace(/\s+/g, " ").trim();

const LINE = "[^\\n\\r\\u2028\\u2029\\u000b\\u000c]+";
const GRAMMAR = new RegExp(`^# ${LINE}\\n\\nStatus: ${LINE}\\n(?:\\n## Checklist\\n\\n(?:- \\[[ x]\\] ${LINE}\\n)+)?(?:\\n## Open questions\\n\\n(?:- ${LINE}\\n)+)?$`);
const countMatches = (text: string, pattern: RegExp): number => (text.match(pattern) || []).length;

function assertShape(md: string, steps: number, questions: number, label: string): void {
  assert.match(md, GRAMMAR, `grammar: ${JSON.stringify(label)}`);
  const [checklist, asked = ""] = md.split("\n## Open questions\n");
  assert.equal(countMatches(checklist, /^- \[[ x]\] /gm), steps, `step items: ${JSON.stringify(label)}`);
  assert.equal(countMatches(asked, /^- /gm), questions, `question items: ${JSON.stringify(label)}`);
  assert.equal(countMatches(md, /^#{1,6} /gm), 1 + (steps ? 1 : 0) + (questions ? 1 : 0), `headings: ${JSON.stringify(label)}`);
}

const BREAKOUTS = [
  "a\n# Injected", "a\r\n## Injected", "a\r# Injected", "a\u2028# Injected", "a\u2029# Injected", "a\u000b# Injected", "a\u000c# Injected",
  "a\n- [x] Injected", "a\n\n---\n\n# Injected", "a\n```\ncode\n```", "a\t# Injected", "\n# Leading", "trailing\n", "a\n\n\n b", "a\r\n\r\n- [ ] b",
];

describe("planToMarkdown: nothing a title, step, status or question says can leave its own line", () => {
  for (const text of BREAKOUTS) {
    const label = JSON.stringify(text);
    it(`title ${label}`, () => {
      assertShape(planToMarkdown({ title: text }), 0, 0, label);
    });
    it(`step ${label}`, () => {
      for (const step of [text, { title: text }, { text }, { title: text, status: "done" }]) {
        assertShape(planToMarkdown({ title: "T", steps: [step, "second"] }), 2, 0, label);
      }
    });
    it(`status ${label}`, () => {
      assertShape(planToMarkdown({ title: "T", status: text }), 0, 0, label);
    });
    it(`question ${label}`, () => {
      assertShape(planToMarkdown({ title: "T", questions: [text, "second"] }), 0, 2, label);
    });
  }

  it("a step that looks like a finished task item stays one unfinished item", () => {
    const md = planToMarkdown({ title: "T", steps: ["x\n- [x] fake", "- [x] fake"] });
    assert.deepEqual(md.split("\n").filter((l) => l.startsWith("- [")), ["- [ ] x - [x] fake", "- [ ] - [x] fake"]);
  });

  it("holds for 1500 seeded random plans built from hostile fragments", () => {
    const next = prng(20241111);
    for (let i = 0; i < 1500; i++) {
      const stepCount = Math.floor(next() * 6);
      const steps: unknown[] = [];
      let expectedSteps = 0;
      for (let s = 0; s < stepCount; s++) {
        const text = junk(next);
        const status = STATUSES[Math.floor(next() * STATUSES.length)];
        const kind = Math.floor(next() * 5);
        if (kind === 0) { steps.push(text); if (collapse(text)) expectedSteps++; }
        else if (kind === 1) { steps.push({ title: text, status }); if (collapse(text)) expectedSteps++; }
        else if (kind === 2) { steps.push({ text, status }); if (collapse(text)) expectedSteps++; }
        else if (kind === 3) steps.push(null);
        else steps.push({ status });
      }
      if (stepCount > 0 && expectedSteps === 0) { steps.push("fallback"); expectedSteps++; }
      const questions = Array.from({ length: Math.floor(next() * 4) }, () => junk(next));
      const expectedQuestions = questions.filter((q) => collapse(q)).length;
      const plan = { title: `T${junk(next)}`, status: junk(next), steps, questions };
      const label = JSON.stringify(plan);
      assertShape(planToMarkdown(plan), expectedSteps, expectedQuestions, label);
    }
  });
});

const STATUSES: unknown[] = ["pending", "active", "in_progress", "done", "DONE", "failed", "skipped", "weird", "", null, undefined, 5];
const POOL = [
  "a", "Z", "9", " ", "\t", "\n", "\r", "\r\n", "\u2028", "\u2029", "\u000b", "\u000c", "#", "##", "- ", "- [x] ", "[ ]", "`", "```", "*", "_", "<", "&", "\\",
  "e\u0301", "ह", "中", "مرحبا", "\u{1F600}", "\u202e", "\u00a0", "\u200b", "..", "/", ":", "%", "$&", "-", "--",
];

function prng(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function junk(next: () => number, max = 10): string {
  let out = "";
  for (let i = Math.floor(next() * max); i > 0; i--) out += POOL[Math.floor(next() * POOL.length)];
  return out;
}

describe("planToMarkdown: content fidelity", () => {
  it("renders the documented layout for a typical engine plan", () => {
    const md = planToMarkdown({
      title: "Add dark mode",
      status: "approved",
      steps: [{ id: "t1", title: "Write CSS", status: "done" }, { id: "t2", title: "Wire toggle", status: "active" }, { id: "t3", title: "Docs", status: "pending" }, { id: "t4", title: "Flaky", status: "failed" }, { id: "t5", title: "Later", status: "skipped" }],
      body: "## Goals\n\nShip it.",
      questions: ["Which theme first?"],
    });
    assert.equal(md, [
      "# Add dark mode", "", "Status: approved", "", "## Checklist", "",
      "- [x] Write CSS", "- [ ] Wire toggle (in progress)", "- [ ] Docs", "- [ ] Flaky (failed)", "- [ ] Later (skipped)",
      "", "## Goals", "", "Ship it.", "", "## Open questions", "", "- Which theme first?", "",
    ].join("\n"));
  });

  it("keeps non-Latin scripts, emoji and joiners byte-for-byte and encodes as valid UTF-8", () => {
    const titles = ["योजना बनाएं", "添加深色模式", "مرحبا بالعالم", "\u{1F600} plan \u{1F469}\u200d\u{1F4BB}", "Привет, мир", "ก้าวหน้า"];
    for (const title of titles) {
      const md = planToMarkdown({ title, steps: [title], questions: [title], body: title });
      assert.ok(md.startsWith(`# ${title}\n`));
      assert.equal(countMatches(md, new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")), 4);
      assert.equal(new TextDecoder().decode(new TextEncoder().encode(md)), md);
    }
  });

  it("matches statuses case-insensitively and never marks unknown statuses as done", () => {
    const line = (status: unknown) => planToMarkdown({ title: "T", steps: [{ title: "s", status }] }).split("\n").find((l) => l.startsWith("- ["));
    assert.equal(line("DONE"), "- [x] s");
    assert.equal(line("Done"), "- [x] s");
    assert.equal(line("Failed"), "- [ ] s (failed)");
    assert.equal(line("IN_PROGRESS"), "- [ ] s (in progress)");
    for (const status of ["weird", "", null, undefined, 5, {}, [], true, "doneness"]) assert.equal(line(status), "- [ ] s", String(status));
  });

  it("handles every step shape without throwing and skips only empty ones", () => {
    const steps: unknown[] = ["a", 7, 0, null, undefined, "", "   ", {}, { status: "done" }, { title: "b" }, { text: "c" }, { title: null, text: "d" }, [], [["x"]]];
    const items = planToMarkdown({ title: "T", steps }).split("\n").filter((l) => l.startsWith("- ["));
    assert.deepEqual(items, ["- [ ] a", "- [ ] 7", "- [ ] 0", "- [ ] b", "- [ ] c", "- [ ] d"]);
  });

  it("tolerates non-array steps, questions and non-string fields without throwing", () => {
    const odd: unknown[] = [null, undefined, "text", 5, {}, [], true];
    for (const value of odd) {
      assert.doesNotThrow(() => planToMarkdown({ title: "T", steps: value, questions: value, status: value, body: value, plan_md: value, description: value } as any));
    }
    assert.equal(planToMarkdown({ title: "T", steps: "a\nb", questions: "q" } as any), "# T\n\nStatus: pending\n");
  });

  it("body precedence is body, then plan_md, then description, skipping blank and non-string values", () => {
    const md = (fields: object) => planToMarkdown({ title: "T", ...fields });
    assert.ok(md({ body: "B", plan_md: "P", description: "D" }).includes("\nB\n"));
    assert.ok(!md({ body: "B", plan_md: "P", description: "D" }).includes("P"));
    assert.ok(md({ body: "  \n ", plan_md: "P", description: "D" }).includes("\nP\n"));
    assert.ok(md({ body: 42, plan_md: null, description: "D" }).includes("\nD\n"));
    assert.equal(md({ body: "", plan_md: "\n\t", description: " " }), "# T\n\nStatus: pending\n");
  });

  it("normalises CRLF in the body and trims it", () => {
    const md = planToMarkdown({ title: "T", body: "\r\n\r\n## A\r\n\r\nline one\r\nline two\r\n\r\n" });
    assert.ok(!md.includes("\r"));
    assert.ok(md.includes("\n## A\n\nline one\nline two\n"));
    assert.ok(md.endsWith("line two\n"));
  });

  it("ends with exactly one newline and never stacks blank lines around the body", () => {
    const md = planToMarkdown({ title: "T", steps: ["a"], questions: ["q"], body: "x\n\ny\n\n\n" });
    assert.ok(md.endsWith("\n") && !md.endsWith("\n\n"));
    assert.ok(!md.includes("\n\n\n"));
  });

  it("never mutates the plan it is given", () => {
    const plan = deepFreeze({ title: "T", status: "done", steps: [{ title: "a", status: "done" }, "b"], questions: ["q"], body: "B\r\n" });
    assert.doesNotThrow(() => planToMarkdown(plan));
  });

  it("handles 100k-character fields quickly", () => {
    const big = "word ".repeat(40000);
    const started = Date.now();
    const md = planToMarkdown({ title: big, steps: [big], questions: [big], body: big });
    assert.ok(md.length > 400000);
    assert.ok(Date.now() - started < 2000);
  });

  fixedIt("does not leak placeholder text for question or step objects", () => {
    const md = planToMarkdown({ title: "T", steps: [{ title: { a: 1 } }], questions: [{ question: "Which theme?" }, null, undefined] } as any);
    assert.ok(!/\[object Object\]|undefined|null/.test(md), md);
  }, { todo: "questions as objects (the shape ask_questions uses) and object-valued step titles are exported as [object Object]; the Plan tab shows the same" });

  fixedIt("an all-empty checklist does not leave a dangling heading", () => {
    const md = planToMarkdown({ title: "T", steps: [null, "", "   ", {}] });
    assert.ok(!md.includes("## Checklist"), md);
  }, { todo: "steps that are all empty still emit a '## Checklist' heading with no items" });

  fixedIt("a step with an empty title falls back to its text like the Plan tab does", () => {
    const md = planToMarkdown({ title: "T", steps: [{ title: "", text: "Do the thing" }] });
    assert.ok(md.includes("- [ ] Do the thing"), md);
  }, { todo: "stepText uses ?? so title '' wins over text; the webview uses || and shows 'Do the thing'" });

  fixedIt("a title ending in ' #' keeps its text when read as a Markdown heading", () => {
    const heading = (title: string) => planToMarkdown({ title }).split("\n")[0].replace(/^#{1,6}[ \t]+/, "").replace(/[ \t]+#+[ \t]*$/, "").trimEnd();
    for (const title of ["Port to C #", "Fix issue ##", "#"]) assert.equal(heading(title), title);
  }, { todo: "an ATX heading drops a trailing ' #' run as its closing sequence, so the exported title loses characters" });

  fixedIt("an unterminated code fence in the body does not swallow the open questions", () => {
    const md = planToMarkdown({ title: "T", body: "Plan:\n\n```js\nconst a = 1;", questions: ["Which?"] });
    let inFence = false;
    for (const line of md.split("\n")) {
      if (/^\s{0,3}(```|~~~)/.test(line)) inFence = !inFence;
      if (line === "## Open questions") assert.equal(inFence, false, "the questions heading sits inside an open code fence");
    }
  }, { todo: "the body is appended verbatim, so an odd number of fences turns '## Open questions' into code" });

  fixedIt("a lone carriage return in the body is normalised like CRLF", () => {
    assert.ok(!planToMarkdown({ title: "T", body: "a\rb\r\nc" }).includes("\r"));
  }, { todo: "only \\r\\n is normalised; a lone \\r survives into the exported file" });

  fixedIt("U+0085 in a title, step or question cannot start a new line for line-splitting readers", () => {
    const md = planToMarkdown({ title: "a\u0085# x", steps: ["a\u0085- [x] y"], questions: ["a\u0085# z"] });
    assert.ok(!md.includes("\u0085"));
  }, { todo: "oneLine uses \\s, which does not include NEL (U+0085); readers that split on it (Python str.splitlines) see injected lines" });
});

describe("hasPlan", () => {
  it("is true only for an object whose title has visible text", () => {
    for (const value of [null, undefined, "plan", 5, true, [], [{ title: "x" }], {}, { title: "" }, { title: "  \n\t " }, { title: null }, { title: undefined }, { title: "\u00a0\u2028" }]) {
      assert.equal(hasPlan(value), false, JSON.stringify(value));
    }
    for (const value of [{ title: "x" }, { title: " x " }, { title: "योजना" }]) assert.equal(hasPlan(value), true, JSON.stringify(value));
  });
});

describe("planFileName", () => {
  const SAFE = /^plan(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?\.md$/;
  const RESERVED = /^(?:con|prn|aux|nul|clock\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i;

  it("slugs ordinary titles", () => {
    assert.equal(planFileName({ title: "Add dark mode" }), "plan-add-dark-mode.md");
    assert.equal(planFileName({ title: "  Fix: login (v2)!  " }), "plan-fix-login-v2.md");
    assert.equal(planFileName({ title: "a\nb\tc" }), "plan-a-b-c.md");
  });

  it("falls back to plan.md, never plan-.md, when nothing Latin is left", () => {
    for (const title of ["", "   ", "!!!", "...", "---", "योजना बनाएं", "添加深色模式", "مرحبا", "\u{1F600}\u{1F680}", "#", "\u200b"]) {
      assert.equal(planFileName({ title }), "plan.md", JSON.stringify(title));
    }
  });

  it("is safe and portable for hostile titles: no separators, dots, colons, reserved names or trailing junk", () => {
    const titles = [
      "CON", "PRN", "AUX", "NUL", "COM1", "LPT1", "con.txt", "NUL.md", "com\u00b9", "clock$", "../../etc/passwd", "..\\..\\Windows\\System32", "C:\\Windows\\win.ini", "/etc/passwd",
      "a/b\\c:d*e?f\"g<h>i|j", "foo. . .", "foo   ", ".hidden", "..", "\u202e", "\u0000nul", "a\u0000b", "%2e%2e%2f", "~$tmp", "plan", "x".repeat(1000), "word ".repeat(300), "-".repeat(100000),
    ];
    for (const title of titles) {
      const name = planFileName({ title });
      assert.match(name, SAFE, JSON.stringify(title).slice(0, 60));
      assert.ok(name.length <= 68, `length ${name.length}`);
      assert.ok(!RESERVED.test(name.split(".")[0]), name);
      assert.ok(!/[\\/:*?"<>|\u0000-\u001f]|\.\.|\.$| $/.test(name), name);
    }
  });

  it("cuts the slug at 60 characters without a trailing hyphen", () => {
    const name = planFileName({ title: `${"a".repeat(59)} bbbbbbbb` });
    assert.equal(name, `plan-${"a".repeat(59)}.md`);
    assert.equal(planFileName({ title: "a".repeat(200) }), `plan-${"a".repeat(60)}.md`);
  });

  it("is deterministic and safe for 3000 seeded random titles", () => {
    const next = prng(7);
    for (let i = 0; i < 3000; i++) {
      const title = junk(next, 40);
      const name = planFileName({ title });
      assert.match(name, SAFE, JSON.stringify(title));
      assert.equal(planFileName({ title }), name);
    }
  });

  it("finishes in linear time on pathological titles", () => {
    const started = Date.now();
    planFileName({ title: "a-".repeat(500000) });
    planFileName({ title: "-".repeat(1000000) });
    planFileName({ title: "\u0301".repeat(500000) });
    assert.ok(Date.now() - started < 3000);
  });

  fixedIt("strips accents instead of splitting the word", () => {
    assert.equal(planFileName({ title: "Café Müller" }), "plan-cafe-muller.md");
    assert.equal(planFileName({ title: "Zürich naïve señor" }), "plan-zurich-naive-senor.md");
    assert.equal(planFileName({ title: "Crème brûlée" }), "plan-creme-brulee.md");
  }, { todo: "NFKD leaves combining marks, which then become hyphens: 'Café Müller' gives plan-cafe-mu-ller.md" });
});

interface Timers {
  setTimeout: (fn: () => void, ms?: number) => number;
  clearTimeout: (id: number) => void;
  advance: (ms: number) => void;
  count: () => number;
}

function fakeTimers(): Timers {
  let now = 0;
  let seq = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout: (fn, ms = 0) => { const id = ++seq; pending.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => { pending.delete(id); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        pending.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
      }
      now = end;
    },
    count: () => pending.size,
  };
}

interface Page {
  doc: MiniDocument;
  sent: () => any[];
  message: (data: unknown) => void;
  advance: (ms: number) => void;
  timers: () => number;
  button: (action: "copy" | "download") => MiniElement | null;
}

const WEBVIEW = { cspSource: "vscode-webview:", asWebviewUri: (u: unknown) => u };

function htmlFor(plan: unknown): string {
  const provider: any = new PlanViewProvider(StubUri.file("/ext") as any);
  provider._currentPlan = plan;
  return provider._getHtmlForWebview(WEBVIEW);
}

function loadPage(html: string, onPost?: (message: any) => void): Page {
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const doc = new MiniDocument('<div id="app"><div class="empty-state">No active plan in this session.</div></div>');
  const timers = fakeTimers();
  const listeners = new Map<string, Array<(event: any) => void>>();
  const posted: any[] = [];
  const sandbox: any = {
    acquireVsCodeApi: () => ({ postMessage: (message: unknown) => { const copy = JSON.parse(JSON.stringify(message)); posted.push(copy); onPost?.(copy); } }),
    document: {
      getElementById: (id: string) => doc.getElementById(id),
      querySelector: (selector: string) => doc.querySelector(selector),
      querySelectorAll: (selector: string) => doc.querySelectorAll(selector),
      addEventListener: (type: string, fn: (event: any) => void) => doc.documentElement.addEventListener(type, fn),
    },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    addEventListener: (type: string, fn: (event: any) => void) => { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
    console,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(scripts[scripts.length - 1], sandbox, { filename: "planView.js" });
  return {
    doc,
    sent: () => posted.filter((m) => m.type !== "webview_ready"),
    message: (data) => { const event = { data: JSON.parse(JSON.stringify(data)) }; for (const fn of listeners.get("message") ?? []) fn(event); },
    advance: (ms) => timers.advance(ms),
    timers: () => timers.count(),
    button: (action) => doc.querySelector(`[data-action="${action}-plan"]`),
  };
}

const iconOf = (el: MiniElement): string => {
  const html = el.innerHTML;
  if (html.includes('points="20 6 9 17 4 12"')) return "done";
  if (html.includes("<rect")) return "copy";
  if (html.includes('points="7 10 12 15 17 10"')) return "download";
  return "unknown";
};

const PLAN = { title: "Add dark mode", status: "approved", steps: [{ title: "Write CSS", status: "done" }, "Wire toggle"], questions: ["Which theme?"], body: "## Goals\n\nShip it." };

describe("webview: header buttons", () => {
  it("shows no buttons in the empty state and both once a plan renders", () => {
    const page = loadPage(htmlFor(null));
    assert.ok(page.button("copy") === null, "button still present");
    assert.ok(page.button("download") === null, "button still present");
    assert.ok(page.doc.querySelector(".empty-state"));
    page.message({ type: "plan_updated", plan: PLAN });
    assert.ok(page.button("copy"));
    assert.ok(page.button("download"));
    page.message({ type: "plan_updated", plan: { ...PLAN, title: "" } });
    assert.ok(page.button("copy") === null, "button still present");
    assert.ok(page.doc.querySelector(".empty-state"));
  });

  it("shows the buttons for a plan embedded in the initial HTML", () => {
    const page = loadPage(htmlFor(PLAN));
    assert.ok(page.button("copy"));
    assert.ok(page.button("download"));
    assert.equal(page.doc.querySelectorAll(".plan-actions").length, 1);
  });

  fixedIt("removes the buttons when the session has no plan any more", () => {
    const page = loadPage(htmlFor(null));
    page.message({ type: "plan_updated", plan: PLAN });
    page.message({ type: "plan_updated", plan: null });
    assert.ok(page.button("copy") === null, "button still present");
    assert.ok(page.button("download") === null, "button still present");
  }, { todo: "the webview ignores plan_updated with plan null, so after a session switch the previous plan, its Approve/Reject buttons and now dead Copy/Download buttons stay on screen" });

  fixedIt("offers the buttons only when the host will act on the plan", () => {
    for (const title of ["x", " ", "\n", "\u00a0", "\u200b", "0"]) {
      const page = loadPage(htmlFor(null));
      page.message({ type: "plan_updated", plan: { title } });
      if (page.button("copy")) assert.equal(hasPlan({ title }), true, `button shown for title ${JSON.stringify(title)} but the host ignores it silently`);
    }
  }, { todo: "a whitespace-only title is truthy in the webview (buttons rendered) but hasPlan() is false, so both buttons do nothing and say nothing" });

  it("renders accessible, keyboard-reachable buttons", () => {
    const page = loadPage(htmlFor(PLAN));
    const labels = new Set<string>();
    for (const action of ["copy", "download"] as const) {
      const button = page.button(action) as MiniElement;
      assert.equal(button.tagName, "BUTTON");
      assert.equal(button.getAttribute("type"), "button");
      assert.ok(!button.disabled && !button.hidden);
      assert.ok(!button.hasAttribute("tabindex") || Number(button.getAttribute("tabindex")) >= 0);
      assert.ok(button.title.length > 0);
      const label = button.getAttribute("aria-label") ?? "";
      assert.ok(label.length > 0);
      assert.match(label, action === "copy" ? /copy/i : /download/i);
      labels.add(label);
      for (const svg of button.descendants().filter((e) => e.tagName === "SVG")) assert.equal(svg.getAttribute("aria-hidden"), "true");
    }
    assert.equal(labels.size, 2);
  });

  it("ships a visible keyboard focus style and a layout that survives long titles", () => {
    const html = htmlFor(PLAN);
    assert.match(html, /\.plan-action-btn:focus-visible\s*\{[^}]*outline:\s*1px solid/);
    assert.ok(!/\.plan-action-btn[^{]*\{[^}]*outline:\s*none/.test(html));
    assert.match(html, /\.plan-title\s*\{[^}]*min-width:\s*0[^}]*overflow-wrap:\s*anywhere|\.plan-title\s*\{[^}]*overflow-wrap:\s*anywhere[^}]*min-width:\s*0/);
    assert.match(html, /\.plan-actions\s*\{[^}]*flex-shrink:\s*0/);
  });

  it("each click posts exactly one typed message, also when the inner icon is the target", () => {
    const page = loadPage(htmlFor(PLAN));
    (page.button("copy") as MiniElement).click();
    assert.deepEqual(page.sent(), [{ type: "copy_plan_markdown" }]);
    (page.button("download") as MiniElement).descendants()[0].click();
    assert.deepEqual(page.sent(), [{ type: "copy_plan_markdown" }, { type: "download_plan" }]);
  });

  it("re-rendering never stacks click handlers", () => {
    const page = loadPage(htmlFor(PLAN));
    for (let i = 0; i < 5; i++) page.message({ type: "plan_updated", plan: { ...PLAN, status: i % 2 ? "pending" : "approved" } });
    (page.button("download") as MiniElement).click();
    assert.deepEqual(page.sent(), [{ type: "download_plan" }]);
  });

  it("approve and reject still post their own messages and never an export", () => {
    const page = loadPage(htmlFor(null));
    page.message({ type: "plan_updated", plan: { ...PLAN, status: "pending" } });
    const decide = page.doc.querySelectorAll('[data-action="decide-plan"]');
    assert.equal(decide.length, 2);
    decide[0].click();
    decide[1].click();
    assert.deepEqual(page.sent().map((m) => m.type), ["approve_plan", "reject_plan"]);
  });
});

describe("webview: confirmation feedback", () => {
  const done = (page: Page, action: unknown) => page.message({ type: "plan_export_done", action });

  it("flips the copy button to a check titled 'Copied' for exactly 1.5 s, then restores it", () => {
    const page = loadPage(htmlFor(PLAN));
    const copy = page.button("copy") as MiniElement;
    assert.equal(iconOf(copy), "copy");
    done(page, "copy");
    assert.equal(iconOf(copy), "done");
    assert.equal(copy.title, "Copied");
    assert.ok(copy.classList.contains("is-done"));
    page.advance(1499);
    assert.equal(copy.title, "Copied");
    page.advance(1);
    assert.equal(iconOf(copy), "copy");
    assert.equal(copy.title, "Copy as Markdown");
    assert.ok(!copy.classList.contains("is-done"));
    assert.equal(copy.getAttribute("aria-label"), "Copy plan as Markdown");
    assert.equal(page.timers(), 0);
  });

  it("flips only the download button for 'download' and calls it 'Saved'", () => {
    const page = loadPage(htmlFor(PLAN));
    done(page, "download");
    const download = page.button("download") as MiniElement;
    assert.equal(iconOf(download), "done");
    assert.equal(download.title, "Saved");
    assert.equal(iconOf(page.button("copy") as MiniElement), "copy");
    page.advance(1500);
    assert.equal(iconOf(download), "download");
    assert.equal(download.title, "Download as Markdown");
  });

  it("keeps the two buttons on independent timers", () => {
    const page = loadPage(htmlFor(PLAN));
    const copy = page.button("copy") as MiniElement;
    const download = page.button("download") as MiniElement;
    done(page, "copy");
    page.advance(1000);
    done(page, "download");
    page.advance(500);
    assert.equal(iconOf(copy), "copy");
    assert.equal(iconOf(download), "done");
    page.advance(1000);
    assert.equal(iconOf(download), "download");
    assert.equal(page.timers(), 0);
  });

  it("a repeated confirmation restarts the window instead of reverting early", () => {
    const page = loadPage(htmlFor(PLAN));
    const copy = page.button("copy") as MiniElement;
    done(page, "copy");
    page.advance(1000);
    done(page, "copy");
    page.advance(1000);
    assert.equal(iconOf(copy), "done");
    assert.equal(page.timers(), 1);
    page.advance(500);
    assert.equal(iconOf(copy), "copy");
    assert.equal(copy.title, "Copy as Markdown");
    assert.equal(page.timers(), 0);
  });

  it("ignores unknown, missing and wrongly typed actions without throwing or starting timers", () => {
    const page = loadPage(htmlFor(PLAN));
    for (const action of [undefined, null, "", "Copy", "COPY", "copy ", "copy-plan", "save", "__proto__", "constructor", "toString", 0, 1, true, ["copy"], { toString: () => "copy" }]) {
      assert.doesNotThrow(() => done(page, action), JSON.stringify(action));
    }
    assert.equal(iconOf(page.button("copy") as MiniElement), "copy");
    assert.equal(iconOf(page.button("download") as MiniElement), "download");
    assert.equal(page.timers(), 0);
  });

  it("does nothing, and leaves no timer behind, when no plan is rendered", () => {
    const page = loadPage(htmlFor(null));
    assert.doesNotThrow(() => { done(page, "copy"); done(page, "download"); });
    assert.equal(page.timers(), 0);
    assert.ok(page.doc.querySelector(".empty-state"));
  });

  it("a re-render during the window shows consistent idle buttons and the old timer cannot disturb them", () => {
    const page = loadPage(htmlFor(PLAN));
    done(page, "copy");
    page.advance(400);
    page.message({ type: "plan_updated", plan: { ...PLAN, steps: [{ title: "Write CSS", status: "done" }, { title: "Wire toggle", status: "active" }] } });
    const fresh = page.button("copy") as MiniElement;
    assert.equal(iconOf(fresh), "copy");
    assert.equal(fresh.title, "Copy as Markdown");
    assert.ok(!fresh.classList.contains("is-done"));
    page.advance(5000);
    assert.equal(iconOf(fresh), "copy");
    assert.equal(fresh.title, "Copy as Markdown");
    assert.equal(page.timers(), 0);
  });

  it("a confirmation after a re-render lands on the new button and a stale one does not revert it early", () => {
    const page = loadPage(htmlFor(PLAN));
    done(page, "copy");
    page.advance(1000);
    page.message({ type: "plan_updated", plan: PLAN });
    done(page, "copy");
    const fresh = page.button("copy") as MiniElement;
    assert.equal(iconOf(fresh), "done");
    page.advance(1499);
    assert.equal(iconOf(fresh), "done");
    page.advance(1);
    assert.equal(iconOf(fresh), "copy");
  });

  it("a plan replaced by the empty state mid-window does not throw when the timer fires", () => {
    const page = loadPage(htmlFor(PLAN));
    done(page, "download");
    page.message({ type: "plan_updated", plan: { title: "" } });
    assert.doesNotThrow(() => page.advance(2000));
    assert.ok(page.button("download") === null, "button still present");
  });

  fixedIt("announces the result to assistive technology", () => {
    const page = loadPage(htmlFor(PLAN));
    const copy = page.button("copy") as MiniElement;
    const before = copy.getAttribute("aria-label");
    done(page, "copy");
    const live = page.doc.body.descendants().filter((e) => (e.getAttribute("aria-live") || e.getAttribute("role") === "status" || e.getAttribute("role") === "alert") && e.textContent.trim());
    assert.ok(live.length > 0 || copy.getAttribute("aria-label") !== before, "the check icon and title change are silent for screen-reader users");
  }, { todo: "the confirmation only swaps an aria-hidden icon and the title attribute; there is no live region and the aria-label never changes" });
});

describe("webview: hostile plan text stays text", () => {
  const EVIL = `"><img src=x onerror=alert(1)><script>alert(2)</script><button data-action="download-plan">x</button>'&\`<style>*{display:none}</style>`;
  const hostilePlan = {
    title: EVIL,
    status: EVIL,
    steps: [{ title: EVIL, status: "done" }, EVIL, { text: EVIL, status: EVIL }],
    questions: [EVIL],
    body: `${EVIL}\n\n[click](https://x"onmouseover="alert(1)) **${EVIL}** \`${EVIL}\`\n\n- ${EVIL}\n# ${EVIL}`,
    description: EVIL,
  };

  function assertInert(doc: MiniDocument): void {
    for (const el of doc.body.descendants()) {
      assert.ok(!["SCRIPT", "IMG", "IFRAME", "OBJECT", "EMBED", "STYLE", "LINK", "META", "FORM"].includes(el.tagName), `injected <${el.tagName}>`);
      for (const [name, value] of el.attributes) {
        assert.ok(!name.startsWith("on") && name !== "src" && name !== "srcdoc", `${el.tagName}[${name}]`);
        assert.ok(!/^\s*javascript:/i.test(value) || name === "title", `${el.tagName}[${name}]`);
      }
    }
    for (const action of ["copy-plan", "download-plan"]) {
      assert.equal(doc.querySelectorAll(`[data-action="${action}"]`).length, 1, `${action} count`);
    }
  }

  it("through a plan_updated message", () => {
    const page = loadPage(htmlFor(null));
    page.message({ type: "plan_updated", plan: hostilePlan });
    assertInert(page.doc);
    assert.equal((page.doc.querySelector(".plan-title") as MiniElement).textContent, EVIL);
    (page.button("download") as MiniElement).click();
    assert.deepEqual(page.sent(), [{ type: "download_plan" }]);
  });

  it("through the plan embedded in the page, as long as it cannot close the script", () => {
    const embedded = JSON.parse(JSON.stringify({ ...hostilePlan, title: "<b>Title</b> & 'quotes' \"x\"" }).split("</script>").join("</scrip>"));
    const page = loadPage(htmlFor(embedded));
    assertInert(page.doc);
    assert.equal((page.doc.querySelector(".plan-title") as MiniElement).textContent, "<b>Title</b> & 'quotes' \"x\"");
  });

  for (const [name, title] of [["</script>", "x</script><img src=x onerror=alert(1)>"], ["an HTML comment opener", "<!--<script>"]] as const) {
    fixedIt(`a title containing ${name} cannot break out of the embedded plan JSON`, () => {
      const html = htmlFor({ title, status: "pending", steps: [] });
      assert.equal(countMatches(html, /<\/script>/gi), 1, "an extra </script> ends the page script early");
      assert.ok(!html.includes(title), "the raw title is embedded unescaped in the script");
    }, { todo: "PlanViewProvider embeds JSON.stringify(plan) in its inline script; PlanEditorPanel uses scriptJson() for the same data. A model-written title with </script> kills the whole Plan tab script (no buttons, no approval); <!--<script> does the same" });
  }
});

interface Mounted {
  provider: any;
  view: any;
  posted: any[];
  state: { deliver?: (message: any) => void };
  send: (message: unknown) => Promise<void>;
  exported: () => any[];
}

function mount(plan: any = null, sessionId = "s1"): Mounted {
  const posted: any[] = [];
  let handler: ((message: any) => Promise<void>) | undefined;
  const state: Mounted["state"] = {};
  const view: any = {
    webview: {
      options: {}, html: "", cspSource: "vscode-webview:", asWebviewUri: (u: unknown) => u,
      postMessage: (message: any) => { posted.push(message); state.deliver?.(message); return Promise.resolve(true); },
      onDidReceiveMessage: (fn: (message: any) => Promise<void>) => { handler = fn; return { dispose() {} }; },
    },
  };
  const provider: any = new PlanViewProvider(StubUri.file("/ext") as any);
  if (plan) provider.setActiveSession(sessionId, plan);
  provider.resolveWebviewView(view, {}, {});
  return { provider, view, posted, state, send: (message) => handler!(message), exported: () => posted.filter((m) => m.type === "plan_export_done") };
}

const COPY = { type: "copy_plan_markdown" };
const DOWNLOAD = { type: "download_plan" };

describe("host: Copy as Markdown", () => {
  it("puts exactly the Markdown of the current plan on the clipboard and confirms once", async () => {
    const m = mount(PLAN);
    await m.send(COPY);
    assert.deepEqual(host.clipboard, [planToMarkdown(PLAN)]);
    assert.deepEqual(m.exported(), [{ type: "plan_export_done", action: "copy" }]);
    assert.deepEqual(host.warnings, []);
    assert.equal(host.saveCalls.length, 0);
  });

  it("does nothing and says nothing without a usable plan", async () => {
    for (const plan of [null, { title: "" }, { title: "  \n\t" }, { status: "approved", steps: ["a"] }]) {
      const m = mount(plan);
      await m.send(COPY);
      await m.send(DOWNLOAD);
      assert.deepEqual(host.clipboard, [], JSON.stringify(plan));
      assert.equal(host.saveCalls.length, 0);
      assert.deepEqual(m.exported(), []);
      assert.deepEqual(host.warnings, []);
      assert.deepEqual(host.infos, []);
    }
  });

  it("uses the host's own plan and ignores anything the message adds", async () => {
    const m = mount(PLAN);
    await m.send({ ...COPY, markdown: "EVIL", plan: { title: "EVIL" }, text: "EVIL", path: "/etc/passwd" });
    assert.deepEqual(host.clipboard, [planToMarkdown(PLAN)]);
  });

  it("copies the newest plan after the plan changed and the old session's plan after a switch back", async () => {
    const m = mount(PLAN, "s1");
    m.provider.updatePlan({ ...PLAN, title: "Second" }, "s1");
    await m.send(COPY);
    m.provider.setActiveSession("s2", { title: "Other session" });
    m.provider.setActiveSession("s1");
    await m.send(COPY);
    assert.deepEqual(host.clipboard.map((c) => c.split("\n")[0]), ["# Second", "# Second"]);
  });

  it("shows one friendly warning and no confirmation when the clipboard fails", async () => {
    host.writeText = async () => { throw new Error("EPERM: clipboard locked at C:\\Users\\secret\\x.node"); };
    const m = mount(PLAN);
    await assert.doesNotReject(m.send(COPY));
    assert.equal(host.warnings.length, 1);
    assert.ok(!/EPERM|secret|Error|at /.test(host.warnings[0]), host.warnings[0]);
    assert.deepEqual(m.exported(), []);
  });

  it("works when no view has been resolved and does not mutate the plan", async () => {
    const provider: any = new PlanViewProvider(StubUri.file("/ext") as any);
    provider._currentPlan = deepFreeze({ title: "T", steps: ["a"] });
    await assert.doesNotReject(provider._copyPlan());
    assert.deepEqual(host.clipboard, ["# T\n\nStatus: pending\n\n## Checklist\n\n- [ ] a\n"]);
  });

  it("a webview that is gone (postMessage resolves false) is not a failure", async () => {
    const m = mount(PLAN);
    m.view.webview.postMessage = () => Promise.resolve(false);
    await m.send(COPY);
    await m.send(DOWNLOAD);
    assert.deepEqual(host.warnings, []);
    assert.equal(host.clipboard.length, 1);
    assert.equal(host.written.length, 1);
  });

  fixedIt("a throwing postMessage after a successful copy is not reported as a copy failure", async () => {
    const m = mount(PLAN);
    m.view.webview.postMessage = () => { throw new Error("Webview is disposed"); };
    await m.send(COPY);
    assert.equal(host.clipboard.length, 1);
    assert.deepEqual(host.warnings, []);
  }, { todo: "postMessage sits inside the try block, so a throw after a successful copy shows \"couldn't copy the plan\". Defensive only: VS Code's postMessage returns false once disposed" });

  fixedIt("a throwing postMessage after a successful save still offers to open the file and does not reject", async () => {
    const m = mount(PLAN);
    m.view.webview.postMessage = () => { throw new Error("Webview is disposed"); };
    await assert.doesNotReject(m.send(DOWNLOAD));
    assert.equal(host.written.length, 1);
    assert.equal(host.infos.length, 1);
  }, { todo: "postMessage in _downloadPlan is outside the try, so the handler rejects after the file is written and the 'Plan saved' toast never appears. Defensive only" });
});

describe("host: Download as Markdown", () => {
  it("suggests plan-<slug>.md in the first workspace folder with a Markdown filter", async () => {
    host.folders = [{ uri: StubUri.file("/work/first") }, { uri: StubUri.file("/work/second") }];
    const m = mount(PLAN);
    await m.send(DOWNLOAD);
    assert.equal(host.saveCalls.length, 1);
    assert.equal(host.saveCalls[0].defaultUri.path, "/work/first/plan-add-dark-mode.md");
    assert.deepEqual(host.saveCalls[0].filters, { Markdown: ["md"] });
  });

  it("whatever the title says, the suggested file is a single safe segment directly inside the folder", async () => {
    for (const title of ["../../etc/passwd", "..\\..\\Windows\\win.ini", "CON", "NUL", "COM1", "C:\\x", "/abs/path", "a/b", "!!!", "योजना", "x".repeat(1000)]) {
      host.saveCalls = [];
      const m = mount({ title });
      await m.send(DOWNLOAD);
      const suggested: string = host.saveCalls[0].defaultUri.path;
      assert.ok(suggested.startsWith(`${ROOT}/`), suggested);
      const name = suggested.slice(ROOT.length + 1);
      assert.ok(!/[\\/]|\.\./.test(name) && /^plan(-[a-z0-9-]+)?\.md$/.test(name), `${title.slice(0, 20)} -> ${name}`);
    }
  });

  it("writes the Markdown, as UTF-8 and nowhere else, to the file the user chose", async () => {
    const chosen = StubUri.file("/elsewhere/mine.md");
    host.saveDialog = async () => chosen;
    const plan = { ...PLAN, title: "योजना \u{1F600}", steps: ["中文 step", "مرحبا"] };
    const m = mount(plan);
    await m.send(DOWNLOAD);
    assert.equal(host.written.length, 1);
    assert.equal(host.written[0].uri, chosen);
    assert.equal(host.written[0].text, planToMarkdown(plan));
    assert.deepEqual(m.exported(), [{ type: "plan_export_done", action: "download" }]);
  });

  it("a message cannot choose the target or the content", async () => {
    const m = mount(PLAN);
    await m.send({ ...DOWNLOAD, uri: "file:///etc/passwd", path: "/etc/passwd", markdown: "EVIL", target: { path: "/etc/passwd" } });
    assert.equal(host.written.length, 1);
    assert.equal(host.written[0].uri.path, `${ROOT}/chosen.md`);
    assert.equal(host.written[0].text, planToMarkdown(PLAN));
    assert.ok(!host.saveCalls[0].defaultUri.path.includes("passwd"));
  });

  it("still opens the dialog and writes only where the user points when there is no workspace folder", async () => {
    for (const folders of [undefined, []]) {
      Object.assign(host, freshHost(), { folders });
      const m = mount(PLAN);
      await assert.doesNotReject(m.send(DOWNLOAD));
      assert.equal(host.saveCalls.length, 1);
      assert.equal(host.written.length, 1);
      assert.equal(host.written[0].uri.path, `${ROOT}/chosen.md`);
    }
  });

  it("writes nothing and says nothing when the dialog is cancelled", async () => {
    host.saveDialog = async () => undefined;
    const m = mount(PLAN);
    await m.send(DOWNLOAD);
    assert.equal(host.written.length, 0);
    assert.deepEqual(m.exported(), []);
    assert.deepEqual(host.infos, []);
    assert.deepEqual(host.warnings, []);
  });

  it("a failed write gives one friendly warning, no confirmation and no 'saved' toast", async () => {
    host.writeFile = async () => { throw new Error("EACCES: permission denied, open 'C:\\Windows\\System32\\x.md'"); };
    const m = mount(PLAN);
    await assert.doesNotReject(m.send(DOWNLOAD));
    assert.equal(host.warnings.length, 1);
    assert.ok(!/EACCES|System32|Error|permission denied/.test(host.warnings[0]), host.warnings[0]);
    assert.deepEqual(m.exported(), []);
    assert.deepEqual(host.infos, []);
  });

  it("confirms in the page before the 'saved' toast is dismissed and opens the file only on 'Open'", async () => {
    const toast = deferred<unknown>();
    host.showInfo = () => toast.promise;
    const m = mount(PLAN);
    const pending = m.send(DOWNLOAD);
    await flush();
    assert.equal(m.exported().length, 1);
    assert.equal(host.infos.length, 1);
    assert.match(host.infos[0].text, /^Plan saved to chosen\.md\.$/);
    assert.deepEqual(host.infos[0].items, ["Open"]);
    assert.equal(host.shown.length, 0);
    toast.resolve("Open");
    await pending;
    assert.equal(host.shown.length, 1);
    assert.equal((host.shown[0] as StubUri).path, `${ROOT}/chosen.md`);
  });

  it("dismissing the toast or any other answer opens nothing", async () => {
    for (const answer of [undefined, "Dismiss", "", null, "open"]) {
      host.shown = [];
      host.showInfo = async () => answer;
      const m = mount(PLAN);
      await m.send(DOWNLOAD);
      assert.equal(host.shown.length, 0, String(answer));
    }
  });

  it("saves the plan that was current at click time, with a name and content that agree, even if the plan changes while the dialog is open", async () => {
    const dialog = deferred<StubUri | undefined>();
    host.saveDialog = () => dialog.promise;
    const m = mount({ ...PLAN, title: "First plan" }, "s1");
    const pending = m.send(DOWNLOAD);
    m.provider.updatePlan({ ...PLAN, title: "Second plan" }, "s1");
    m.provider.setActiveSession("s2", { title: "Other session" });
    dialog.resolve(StubUri.file(`${ROOT}/plan-first-plan.md`));
    await pending;
    assert.equal(host.saveCalls[0].defaultUri.path, `${ROOT}/plan-first-plan.md`);
    assert.equal(host.written.length, 1);
    assert.ok(host.written[0].text.startsWith("# First plan\n"));
  });

  fixedIt("two rapid clicks open a single dialog", async () => {
    const dialog = deferred<StubUri | undefined>();
    host.saveDialog = () => dialog.promise;
    const m = mount(PLAN);
    const first = m.send(DOWNLOAD);
    const second = m.send(DOWNLOAD);
    dialog.resolve(StubUri.file(`${ROOT}/chosen.md`));
    await Promise.all([first, second]);
    assert.equal(host.saveCalls.length, 1);
    assert.equal(host.written.length, 1);
    assert.equal(host.infos.length, 1);
  }, { todo: "_downloadPlan has no in-flight guard, so a double click before the dialog appears queues two save dialogs and writes/announces twice" });

  fixedIt("a save dialog that throws shows a friendly warning instead of an unhandled rejection", async () => {
    host.saveDialog = async () => { throw new Error("dialog service unavailable"); };
    const m = mount(PLAN);
    await assert.doesNotReject(m.send(DOWNLOAD));
    assert.equal(host.warnings.length, 1);
    assert.ok(!/unavailable|Error/.test(host.warnings[0]));
  }, { todo: "showSaveDialog is awaited outside the try, so a failure rejects the message handler and the user sees nothing" });
});

describe("host: malformed webview messages and existing actions", () => {
  it("ignores messages of an unknown or wrongly typed kind", async () => {
    const m = mount(PLAN);
    for (const message of [{}, { type: null }, { type: 5 }, { type: {} }, { type: ["copy_plan_markdown"] }, { type: "COPY_PLAN_MARKDOWN" }, { type: "copy_plan_markdown " }, { type: "copy-plan" }, { type: "plan_export_done" }, "copy_plan_markdown", 42, true, []]) {
      await assert.doesNotReject(m.send(message), JSON.stringify(message));
    }
    assert.deepEqual(host.clipboard, []);
    assert.equal(host.saveCalls.length, 0);
  });

  fixedIt("does not reject on a null or undefined message", async () => {
    const m = mount(PLAN);
    await assert.doesNotReject(m.send(null));
    await assert.doesNotReject(m.send(undefined));
  }, { todo: "the handler reads message.type without a guard, so null/undefined reject the async callback (pre-existing, not part of the export code)" });

  it("approve and reject still reach the plan action handler with the session id", async () => {
    const calls: unknown[][] = [];
    const m = mount(PLAN, "s9");
    m.provider.setPlanActionHandler((...args: unknown[]) => calls.push(args));
    await m.send({ type: "approve_plan", feedback: "go" });
    await m.send({ type: "reject_plan" });
    assert.deepEqual(calls, [[true, "go", "s9"], [false, "", "s9"]]);
  });
});

describe("page and host together", () => {
  function connect(plan: any) {
    const m = mount(plan);
    let page: Page | undefined;
    m.state.deliver = (message) => page?.message(message);
    page = loadPage(m.view.webview.html, (message) => { void m.send(message); });
    return { m, page };
  }

  it("clicking Copy copies, then the button shows 'Copied' for 1.5 s", async () => {
    const { page } = connect(PLAN);
    await flush();
    (page.button("copy") as MiniElement).click();
    await flush();
    assert.deepEqual(host.clipboard, [planToMarkdown(PLAN)]);
    const copy = page.button("copy") as MiniElement;
    assert.equal(copy.title, "Copied");
    assert.equal(iconOf(page.button("download") as MiniElement), "download");
    page.advance(1500);
    assert.equal(copy.title, "Copy as Markdown");
  });

  it("clicking Download saves through the dialog and flips only the download button to 'Saved'", async () => {
    const { page } = connect(PLAN);
    await flush();
    (page.button("download") as MiniElement).click();
    await flush();
    assert.equal(host.written.length, 1);
    assert.equal(host.written[0].text, planToMarkdown(PLAN));
    assert.equal((page.button("download") as MiniElement).title, "Saved");
    assert.equal((page.button("copy") as MiniElement).title, "Copy as Markdown");
  });

  it("a cancelled dialog and a failed clipboard leave both buttons idle", async () => {
    const { page } = connect(PLAN);
    await flush();
    host.saveDialog = async () => undefined;
    host.writeText = async () => { throw new Error("nope"); };
    (page.button("download") as MiniElement).click();
    (page.button("copy") as MiniElement).click();
    await flush();
    assert.equal(iconOf(page.button("download") as MiniElement), "download");
    assert.equal(iconOf(page.button("copy") as MiniElement), "copy");
    assert.equal(page.timers(), 0);
  });

  fixedIt("buttons on a stale plan do nothing, with no feedback, once the host has no plan", async () => {
    const { m, page } = connect(PLAN);
    await flush();
    m.provider.setActiveSession("s2", null);
    await flush();
    const copy = page.button("copy");
    if (copy) {
      copy.click();
      await flush();
      assert.ok(m.exported().length > 0 || host.warnings.length > 0, "the visible Copy button silently did nothing");
    }
  }, { todo: "after a session switch to a session with no plan, plan_updated {plan:null} is ignored by the page; the old plan and its Copy/Download buttons stay and clicking them is a silent no-op" });
});
