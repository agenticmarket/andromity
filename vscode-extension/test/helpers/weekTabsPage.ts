// Runs the home card's real page script together with the chat page's real Recent Sessions markup and the chat page's
// real renderHomeRecentSessions code (sliced out of chatHtml.ts / chatClientScript.ts), on a small DOM with a manual
// clock. Nothing here is written to pass: it exposes the page's state so a test can look for ways it breaks.
import * as vm from "node:vm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MiniDocument, MiniElement, MiniEvent, MiniText } from "./miniDom.js";
import { getWeekCardHtml, getWeekShareDialogHtml } from "../../src/providers/weekCard/weekCardHtml.js";
import { getShareCanvasScript } from "../../src/shareImage/shareCanvasScript.js";
import { getWeekCardScript } from "../../src/providers/weekCard/weekCardScript.js";
import { getChatClientScript } from "../../src/providers/chatview/chatClientScript.js";

const SRC = join(__dirname, "..", "..", "..", "src");

export const PNG_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

export function weekData(overrides: Record<string, unknown> = {}) {
  const day = (back: number) => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
  return {
    window: { start: "2026-11-21", end: "2026-11-27", days: 7 }, sessions: 9, tasks: 21, files_changed: 48, projects: 3,
    project_names: ["alpha", "beta"], lines_added: 2340, lines_removed: 610, check_runs: 30,
    test_runs: 23, tasks_with_tests: 21, tasks_tests_green: 19, agent_seconds: 380 * 60, plans_approved: 12, risky_stopped: 3,
    risky_examples: ["git push --force"], sensitive_kept: 2,
    biggest: { title: "Add sign-in", files: 14, tests: "green", seconds: 240, project: "alpha" },
    activity: { [day(0)]: { tokens: 42000, count: 3 }, [day(1)]: { tokens: 84000, count: 2 } },
    activity_days: 126, truncated: false, ...overrides,
  };
}

export function emptyWeek(overrides: Record<string, unknown> = {}) {
  return weekData({
    sessions: 2, tasks: 2, files_changed: 0, projects: 0, project_names: [], lines_added: 0, lines_removed: 0, check_runs: 0,
    test_runs: 0, tasks_with_tests: 0, tasks_tests_green: 0, agent_seconds: 0, plans_approved: 0, risky_stopped: 0,
    risky_examples: [], sensitive_kept: 0, biggest: null, ...overrides,
  });
}

export function brandNewWeek() {
  return weekData({
    sessions: 0, tasks: 0, files_changed: 0, projects: 0, project_names: [], lines_added: 0, lines_removed: 0, check_runs: 0,
    test_runs: 0, tasks_with_tests: 0, tasks_tests_green: 0, agent_seconds: 0, plans_approved: 0, risky_stopped: 0,
    risky_examples: [], sensitive_kept: 0, biggest: null, activity: {},
  });
}

export interface Session { id: string; name: string; message_count: number; conversation_count?: number }
export const SESSIONS: Session[] = [
  { id: "s1", name: "Fix the login bug", message_count: 5, conversation_count: 4 },
  { id: "s2", name: "Write the migration", message_count: 7, conversation_count: 6 },
  { id: "s3", name: "Review the diff", message_count: 3, conversation_count: 2 },
];

/** The real Recent Sessions markup, in the real place (right before the card), cut out of chatHtml.ts. */
let cachedMarkup = "";
function recentMarkup(): string {
  if (cachedMarkup) return cachedMarkup;
  const html = readFileSync(join(SRC, "providers", "chatview", "chatHtml.ts"), "utf8");
  const start = html.indexOf('<div class="recent-sessions-section" id="recent-sessions-section"');
  const end = html.indexOf("${getWeekCardHtml()}");
  if (start < 0 || end < start) throw new Error("could not find the Recent Sessions markup in chatHtml.ts");
  cachedMarkup = html.slice(start, end) + getWeekCardHtml();
  return cachedMarkup;
}

/** The real list-rendering code of the chat page. */
let cachedRender = "";
function recentRenderCode(): string {
  if (cachedRender) return cachedRender;
  const script = getChatClientScript("icon.svg", {
    currentSessionId: "current", currentModel: "m", currentProvider: "p", currentMode: "safe", currentProfile: "builder",
    currentReasoning: "medium",
  } as never);
  const start = script.indexOf("function sessionMessageCount(s)");
  const end = script.indexOf("let activeSessionFilter");
  if (start < 0 || end < start) throw new Error("could not find renderHomeRecentSessions in chatClientScript.ts");
  cachedRender = script.slice(start, end);
  return cachedRender;
}

export interface TabsPageOptions {
  reducedMotion?: boolean;
  /** "skeleton" leaves the markup's three skeleton rows, as before init_state. */
  sessions?: Session[] | "skeleton";
  clipboard?: boolean;
}

export function bootTabsPage(options: TabsPageOptions = {}) {
  const doc = new MiniDocument(
    `<div id="zero-state"><div id="ready-hero-section">${recentMarkup()}</div></div>${getWeekShareDialogHtml("data:image/png;base64,iVBORw0KGgo=")}`);
  const sent: any[] = [];
  const delegated: Array<{ action: string | null; id: string | null }> = [];
  const documentListeners: Record<string, Array<(event: unknown) => void>> = {};
  const timers = new Map<number, { at: number; fn: () => void }>();
  const state = { reduced: options.reducedMotion === true };
  let clock = 0;
  let nextTimer = 1;
  const startedAt = Date.parse("2026-11-27T10:00:00Z");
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
    fillStyle: "", font: "", fillText: () => {}, fillRect: () => {}, drawImage: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
  };
  const page: any = {
    createElement: (tag: string) => {
      if (tag !== "canvas") return doc.createElement(tag);
      return { width: 0, height: 0, getContext: () => ctx2d, toDataURL: () => PNG_URL, toBlob: (done: (blob: unknown) => void) => done({ blob: true }) };
    },
    createTextNode: (text: string) => new MiniText(String(text)),
    getElementById: (id: string) => doc.getElementById(id),
    addEventListener: (type: string, fn: (event: unknown) => void) => { (documentListeners[type] ||= []).push(fn); },
    get activeElement() { return doc.activeElement; },
    hidden: false,
  };
  const win: any = {
    matchMedia: (query: string) => ({ matches: state.reduced && query.includes("prefers-reduced-motion: reduce") }),
  };
  const sandbox: Record<string, unknown> = {
    document: page, window: win, console, Date: FakeDate, navigator: {},
    setTimeout: (fn: () => void, ms: number) => { const id = nextTimer++; timers.set(id, { at: clock + ms, fn }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    acquireVsCodeApi: () => ({ postMessage: (message: unknown) => sent.push(JSON.parse(JSON.stringify(message))) }),
    escapeHtml: (value: unknown) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    cleanPromptForDisplay: (value: unknown) => String(value ?? ""),
    formatDateBadge: () => "today",
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(
    "const vscode = acquireVsCodeApi();\n" + getShareCanvasScript() + "\n" + getWeekCardScript() + "\n" +
    "const recentSessionsSection = document.getElementById('recent-sessions-section');\n" +
    "const recentSessionsList = document.getElementById('recent-sessions-list');\n" +
    "let currentSessionId = 'current';\n" + recentRenderCode(), context);

  const logo = doc.getElementById("week-brand-logo") as any;
  logo.complete = true;
  const dialog = doc.getElementById("week-share-dialog") as any;
  dialog.showModal = () => dialog.setAttribute("open", "");
  dialog.close = () => { dialog.removeAttribute("open"); dialog.dispatchEvent(new MiniEvent("close")); };

  // The chat page's delegated handler reads the closest [data-action]; this records what it would have acted on.
  doc.body.addEventListener("click", (event: any) => {
    const target = event.target && typeof event.target.closest === "function" ? event.target.closest("[data-action]") : null;
    if (target) delegated.push({ action: target.getAttribute("data-action"), id: target.getAttribute("data-session-id") });
  });

  const el = (id: string) => doc.getElementById(id) as MiniElement;
  const api = {
    doc, el, sent, delegated, advance, timers, page, win, state,
    post(message: unknown) { vm.runInContext("weekCardMessage(JSON.parse(" + JSON.stringify(JSON.stringify(message)) + "))", context); },
    run<T = unknown>(code: string): T { return vm.runInContext(code, context) as T; },
    sentOf(type: string) { return sent.filter((message) => message.type === type); },
    click(id: string) { el(id).dispatchEvent(new MiniEvent("click")); },
    key(id: string, key: string, extra: Record<string, unknown> = {}) {
      const event = new MiniEvent("keydown", { key, ...extra });
      el(id).dispatchEvent(event);
      return event;
    },
    section: () => el("recent-sessions-section"),
    list: () => el("recent-sessions-list"),
    card: () => el("week-card"),
    pane: () => el("week-pane-recent"),
    renderRecent(sessions: Session[] | null) {
      sandbox.__sessions = sessions;
      vm.runInContext("renderHomeRecentSessions(__sessions)", context);
    },
    config(enabled: boolean) { api.post({ type: "week_card_config", enabled }); },
    data(week: Record<string, unknown>, extra: Record<string, unknown> = {}) {
      api.post({ type: "week_card_data", ok: true, week, feedback: "none", ...extra });
    },
    setHome(visible: boolean) {
      (el("ready-hero-section").style as Record<string, string>).display = visible ? "flex" : "none";
    },
    setZeroState(visible: boolean) {
      (el("zero-state").style as Record<string, string>).display = visible ? "flex" : "none";
    },
    fireDocument(type: string) { for (const listener of documentListeners[type] || []) listener({}); },
    hover(on: boolean) { el("week-card").dispatchEvent(new MiniEvent(on ? "mouseenter" : "mouseleave")); },
    focusIn(id: string) { const target = el(id); target.focus(); target.dispatchEvent(new MiniEvent("focusin")); },
    focusOut(related: MiniElement | null) {
      const from = doc.activeElement as MiniElement;
      from.dispatchEvent(new MiniEvent("focusout", { relatedTarget: related }));
      doc.activeElement = related;
    },
    /** The tab the card shows as selected, or "" when none. */
    selectedTabs(): string[] {
      return ["recent", "week", "activity"].filter((name) => el("week-tab-" + name).getAttribute("aria-selected") === "true");
    },
    visiblePanes(): string[] {
      return [["recent", "week-pane-recent"], ["week", "week-slide-week"], ["activity", "week-slide-activity"]]
        .filter(([, id]) => !el(id).hidden).map(([name]) => name);
    },
    tabState(): Record<string, { hidden: boolean; selected: string | null; tabindex: string | null }> {
      const out: Record<string, { hidden: boolean; selected: string | null; tabindex: string | null }> = {};
      for (const name of ["recent", "week", "activity"]) {
        const tab = el("week-tab-" + name);
        out[name] = { hidden: tab.hidden, selected: tab.getAttribute("aria-selected"), tabindex: tab.getAttribute("tabindex") };
      }
      return out;
    },
    /** Whether the element would be painted inside the home view: nothing between it and the home view is hidden. */
    rendered(node: MiniElement | null): boolean {
      for (let at: MiniElement | null = node; at && at.id !== "ready-hero-section"; at = at.parent) {
        if (at.hidden || (at.style as Record<string, string>).display === "none") return false;
      }
      return true;
    },
    countById(id: string): number { return doc.body.descendants().filter((e) => e.id === id).length; },
    realCards(): string[] {
      return api.list().querySelectorAll(".recent-session-card").filter((c) => !c.classList.contains("skeleton"))
        .map((c) => c.getAttribute("data-session-id") || "");
    },
    /** Everything that must always hold for the card and the Recent Sessions list, whatever happened before. */
    violations(expectedCards?: string[]): string[] {
      const bad: string[] = [];
      const card = api.card();
      const section = api.section();
      const pane = api.pane();
      if (api.countById("recent-sessions-section") !== 1) bad.push("recent-sessions-section count " + api.countById("recent-sessions-section"));
      if (api.countById("recent-sessions-list") !== 1) bad.push("recent-sessions-list count " + api.countById("recent-sessions-list"));
      const real = api.realCards();
      if (new Set(real).size !== real.length) bad.push("duplicate session rows " + real.join(","));
      if (expectedCards && JSON.stringify(real) !== JSON.stringify(expectedCards)) bad.push("rows " + real.join(",") + " expected " + expectedCards.join(","));
      const inPane = section.parent === pane;
      const body = el("week-card-body");
      if (inPane && (card.hidden || body.hidden)) bad.push("Recent Sessions left inside a hidden card");
      if (inPane && el("week-tab-recent").hidden) bad.push("Recent Sessions inside the pane but the Recent tab is hidden");
      const sectionShown = (section.style as Record<string, string>).display !== "none" && real.length > 0;
      if (sectionShown && !api.rendered(section) && !(inPane && !card.hidden && !body.hidden && !el("week-tab-recent").hidden)) {
        bad.push("a non-empty Recent Sessions list is not reachable");
      }
      if (!card.hidden && !body.hidden) {
        const selected = api.selectedTabs();
        if (selected.length !== 1) bad.push("selected tabs: " + selected.join(","));
        const panes = api.visiblePanes();
        if (panes.length !== 1) bad.push("visible panes: " + panes.join(","));
        if (selected[0] && panes[0] && selected[0] !== panes[0]) bad.push("selected " + selected[0] + " but pane " + panes[0]);
        if (selected[0] && el("week-tab-" + selected[0]).hidden) bad.push("selected tab is hidden");
        const tabs = api.tabState();
        const zeros = Object.entries(tabs).filter(([, t]) => t.tabindex === "0").map(([n]) => n);
        if (zeros.length !== 1 || zeros[0] !== selected[0]) bad.push("roving tabindex: " + zeros.join(","));
        const tab = selected[0];
        if (el("week-card-all").hidden !== (tab !== "recent")) bad.push("All button visibility wrong on " + tab);
        if (el("week-card-hide").hidden !== (tab === "recent")) bad.push("Hide stats visibility wrong on " + tab);
        if (!el("week-card-feedback").hidden && tab === "recent") bad.push("feedback visible on " + tab);
      }
      return bad;
    },
  };
  if (options.sessions !== "skeleton") api.renderRecent(options.sessions ?? SESSIONS);
  return api;
}

export type TabsPage = ReturnType<typeof bootTabsPage>;
