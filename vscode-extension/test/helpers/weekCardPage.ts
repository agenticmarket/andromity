// Runs the home card's real page script (and the shared share-canvas script) in Node, on the card's real markup,
// with a manual clock so auto-advance, hover pauses and reduced motion can be tested without waiting.
import * as vm from "node:vm";
import { MiniDocument, MiniElement, MiniEvent, MiniText } from "./miniDom.js";
import { getWeekCardHtml, getWeekShareDialogHtml } from "../../src/providers/weekCard/weekCardHtml.js";
import { getShareCanvasScript } from "../../src/shareImage/shareCanvasScript.js";
import { getWeekCardScript } from "../../src/providers/weekCard/weekCardScript.js";

export const PNG_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

export interface WeekPageOptions {
  reducedMotion?: boolean;
  clipboard?: boolean;
  showModal?: boolean;
}

export function weekFixture(overrides: Record<string, unknown> = {}) {
  const day = (back: number) => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
  return {
    window: { start: "2026-11-18", end: "2026-11-24", days: 7 }, sessions: 9, tasks: 21, files_changed: 48, projects: 3,
    project_names: ["agenticmarket-web", "andromity-site", "gateway"], lines_added: 2340, lines_removed: 610, check_runs: 30,
    test_runs: 23, tasks_with_tests: 21, tasks_tests_green: 19, agent_seconds: 380 * 60, plans_approved: 12, risky_stopped: 3,
    risky_examples: ["git push --force", "rm -rf build"], sensitive_kept: 2,
    biggest: { title: "Add GitHub sign-in to the dashboard", files: 14, tests: "green", seconds: 240, project: "gateway" },
    activity: { [day(0)]: { tokens: 42000, count: 3 }, [day(1)]: { tokens: 84000, count: 2 }, [day(9)]: { tokens: 1000, count: 1 } },
    activity_days: 126, truncated: false, ...overrides,
  };
}

export function bootWeekPage(options: WeekPageOptions = {}) {
  const doc = new MiniDocument(
    `<div id="zero-state"><div id="ready-hero-section">${getWeekCardHtml()}</div></div>${getWeekShareDialogHtml("data:image/png;base64,iVBORw0KGgo=")}`);
  const sent: any[] = [];
  const drawn: string[] = [];
  const copied: unknown[] = [];
  const documentListeners: Record<string, Array<(event: unknown) => void>> = {};

  const timers = new Map<number, { at: number; fn: () => void }>();
  let clock = 0;
  let nextTimer = 1;
  const startedAt = Date.now();
  class FakeDate extends Date {
    constructor(...args: any[]) {
      if (args.length === 0) super(startedAt + clock);
      else super(...(args as [any]));
    }
    static now() { return startedAt + clock; }
  }
  const advance = (ms: number) => {
    const target = clock + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      clock = due[1].at;
      due[1].fn();
    }
    clock = target;
  };

  const ctx2d = {
    fillStyle: "", font: "",
    fillText: (text: string) => drawn.push(text), fillRect: () => {}, drawImage: () => drawn.push("<logo>"),
    createLinearGradient: () => ({ addColorStop: () => {} }),
  };
  const canvases: any[] = [];
  const page: any = {
    createElement: (tag: string) => {
      if (tag !== "canvas") return doc.createElement(tag);
      const canvas = { width: 0, height: 0, getContext: () => ctx2d, toDataURL: () => PNG_URL, toBlob: (done: (blob: unknown) => void) => done({ blob: true }) };
      canvases.push(canvas);
      return canvas;
    },
    createTextNode: (text: string) => new MiniText(String(text)),
    getElementById: (id: string) => doc.getElementById(id),
    addEventListener: (type: string, fn: (event: unknown) => void) => { (documentListeners[type] ||= []).push(fn); },
    get activeElement() { return doc.activeElement; },
    hidden: false,
  };
  class FakeClipboardItem { constructor(public items: unknown) {} }
  const win: any = {
    matchMedia: (query: string) => ({ matches: options.reducedMotion === true && query.includes("prefers-reduced-motion: reduce") }),
    ...(options.clipboard ? { ClipboardItem: FakeClipboardItem } : {}),
  };
  const sandbox: Record<string, unknown> = {
    document: page, window: win, console, Date: FakeDate,
    navigator: options.clipboard ? { clipboard: { write: async (items: unknown) => { copied.push(items); } } } : {},
    setTimeout: (fn: () => void, ms: number) => { const id = nextTimer++; timers.set(id, { at: clock + ms, fn }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    acquireVsCodeApi: () => ({ postMessage: (message: unknown) => sent.push(JSON.parse(JSON.stringify(message))) }),
    ...(options.clipboard ? { ClipboardItem: FakeClipboardItem } : {}),
  };
  const context = vm.createContext(sandbox);
  vm.runInContext("const vscode = acquireVsCodeApi();\n" + getShareCanvasScript() + "\n" + getWeekCardScript(), context);

  const logo = doc.getElementById("week-brand-logo") as any;
  logo.complete = true;
  logo.naturalWidth = 128;
  const dialog = doc.getElementById("week-share-dialog") as any;
  if (options.showModal !== false) {
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => { dialog.removeAttribute("open"); dialog.dispatchEvent(new MiniEvent("close")); };
  }

  const el = (id: string) => doc.getElementById(id) as MiniElement;
  const pageApi = {
    doc, el, sent, drawn, copied, advance, timers, page, win, canvases,
    post(message: unknown) { vm.runInContext("weekCardMessage(JSON.parse(" + JSON.stringify(JSON.stringify(message)) + "))", context); },
    run<T = unknown>(code: string): T { return vm.runInContext(code, context) as T; },
    click(id: string) { el(id).dispatchEvent(new MiniEvent("click")); },
    key(id: string, key: string) { const event = new MiniEvent("keydown", { key }); el(id).dispatchEvent(event); return event; },
    sentOf(type: string) { return sent.filter((message) => message.type === type); },
    slide: () => (el("week-slide-week").classList.contains("is-active") ? 0 : 1),
    text: (id: string) => el(id).textContent,
    card: () => el("week-card"),
    /** The card the way a person sees it: on, the engine's numbers delivered. */
    showWeek(week: Record<string, unknown> = weekFixture(), feedback = "none") {
      pageApi.post({ type: "week_card_config", enabled: true });
      pageApi.post({ type: "week_card_data", ok: true, week, feedback });
    },
    fireDocument(type: string) { for (const listener of documentListeners[type] || []) listener({}); },
  };
  return pageApi;
}

export type WeekPage = ReturnType<typeof bootWeekPage>;
