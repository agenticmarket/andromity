// Fix with Andromity: which branch and repository count as checked out, and which chat shows the offered prompt.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { installVscodeStub, vscodeStub, resetState, state as vs } from "./helpers/prVscodeStub.js";
import { loadChat } from "./helpers/chatHarness.js";
import { bootRepoView } from "./helpers/repoViewDom.js";

installVscodeStub();
(vscodeStub.languages as any).onDidChangeDiagnostics = () => ({ dispose() {} });
(vscodeStub.window as any).onDidChangeActiveTextEditor = () => ({ dispose() {} });
const data = require("../src/integrations/pullRequest/repoViewData.js") as typeof import("../src/integrations/pullRequest/repoViewData.js");
const { RepoViewController } = require("../src/panels/repoView/repoViewController.js") as typeof import("../src/panels/repoView/repoViewController.js");
const { RepoViewPanel } = require("../src/panels/RepoViewPanel.js") as typeof import("../src/panels/RepoViewPanel.js");
const { ChatViewProvider } = require("../src/providers/ChatViewProvider.js");
const { repoViewClient } = require("../src/providers/repoView/repoViewClient.js") as typeof import("../src/providers/repoView/repoViewClient.js");

const PROMPT = "Fix this review finding on pull request #7 in acme/orders.\n\nFinding 1\n> the total is wrong";
const HISTORY = [{ role: "user", content: "earlier question" }, { role: "assistant", content: "earlier answer" }];

// ── The Pull Requests view ──────────────────────────────────────────────────

function rawPr(headOwner: string): Record<string, unknown> {
  return {
    __typename: "PullRequest", number: 7, title: "PR 7", state: "OPEN", isDraft: false, url: "https://github.com/acme/orders/pull/7",
    updatedAt: "2026-11-01T10:00:00Z", authorAssociation: "CONTRIBUTOR", author: { login: "ada" }, headRefName: "feature", baseRefName: "main",
    isCrossRepository: headOwner !== "acme", headRepositoryOwner: { login: headOwner }, comments: { totalCount: 1 }, labels: { nodes: [] },
    reviewDecision: null, reviewRequests: { nodes: [] }, lastCommit: { nodes: [] },
  };
}

function github(world: { down: boolean; headOwner: string }) {
  return {
    async viewer() { return "ada"; },
    async repository(owner: string, repo: string) { return { owner, repo }; },
    async graphql(query: string, vars: any) {
      if (query === data.COUNT_QUERY) return { search: { issueCount: 1 } };
      if (query === data.SEARCH_QUERY) return { search: { issueCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: /is:pr/.test(vars.q) ? [rawPr(world.headOwner)] : [] } };
      if (query === data.BRANCH_QUERY) {
        if (world.down) throw new Error("fetch failed");
        return { repository: { pullRequests: { nodes: vars.head === "feature" ? [rawPr(world.headOwner)] : [] } } };
      }
      return { repository: { pullRequest: {
        ...rawPr(world.headOwner), body: "", additions: 1, deletions: 1, changedFiles: 1, commitCount: { totalCount: 1 }, mergeStateStatus: "CLEAN",
        comments: { nodes: [] }, latestReviews: { nodes: [] }, closingIssuesReferences: { nodes: [] },
        reviewThreads: { nodes: [{ id: "t1", path: "src/a.ts", line: 3, isResolved: false, isOutdated: false,
          comments: { nodes: [{ author: { login: "reviewer" }, authorAssociation: "NONE", body: "High: the total is wrong", createdAt: "2026-11-01T10:00:00Z" }] } }] },
      } } };
    },
  };
}

function view(repositories?: () => Promise<any>, headOwner = "acme") {
  const world = { down: false, headOwner, branch: "main" };
  const offered: string[] = [];
  const notes: string[] = [];
  const hub = github(world);
  const c = new RepoViewController({
    post: () => {},
    github: async () => hub as any,
    repositories: repositories ?? (async () => [{ owner: "acme", repo: "orders", label: "acme/orders", root: "/work/orders", branch: world.branch, localOwner: "acme" }]),
    pickRepository: async () => null,
    host: { offerPrompt: async (prompt: string) => { offered.push(prompt); return true; } } as any,
    startReview: async () => {},
    errorText: () => "error",
    airGap: () => false,
    openExternal: async () => {},
    copy: async () => {},
    notify: (text) => { notes.push(text); },
    track: () => {},
    now: () => 1_000_000,
  });
  const open = async () => { await c.start(); await c.select(7); };
  return { c, world, offered, notes, open };
}

describe("Fix follows the branch checked out while the view stays visible", () => {
  it("works right after the pull request's branch is checked out, and is refused right after leaving it", async () => {
    const v = view();
    await v.open();
    v.world.branch = "feature";
    await v.c.fix(7, ["t1"]);
    assert.equal(v.offered.length, 1, v.notes.join(" | "));
    v.world.branch = "main";
    await v.c.fix(7, ["t1"]);
    assert.equal(v.offered.length, 1);
  });

  it("offers nothing while GitHub can't be reached, and works on the next click once it can", async () => {
    const v = view();
    await v.open();
    v.world.branch = "feature";
    v.world.down = true;
    await v.c.fix(7, ["t1"]);
    assert.equal(v.offered.length, 0);
    v.world.down = false;
    await v.c.fix(7, ["t1"]);
    assert.equal(v.offered.length, 1, `GitHub is back and "feature" is checked out, but the failed lookup is kept: ${v.notes.at(-1)}`);
  });
});

type Remote = { name: string; fetchUrl?: string; pushUrl?: string };

/** The real panel over what VS Code's Git extension reports, with its messages going to `post`. */
function showPanel(head: { name: string; upstream?: { remote: string; name: string } }, remotes: Remote[], post: (message: unknown) => void = () => {}) {
  const listeners: (() => void)[] = [];
  const off = () => ({ dispose() {} });
  const state = { HEAD: head, remotes, onDidChange: (listener: () => void) => { listeners.push(listener); return off(); } };
  vs.gitExtension = {
    isActive: true,
    exports: { enabled: true, getAPI: () => ({ repositories: [{ rootUri: { fsPath: "/work/orders" }, state }] }) },
    activate: async () => undefined,
  };
  (vscodeStub.window as any).createWebviewPanel = () => ({
    webview: { html: "", cspSource: "", asWebviewUri: (uri: unknown) => uri, onDidReceiveMessage: off, postMessage: async (message: unknown) => { post(structuredClone(message)); return true; } },
    onDidDispose: off, onDidChangeViewState: off, reveal() {}, dispose() {},
  });
  (vscodeStub.Uri as any).joinPath = (base: unknown) => base;
  const panel: any = RepoViewPanel.show({ fsPath: "ext" } as any, {} as any);
  RepoViewPanel.current = undefined;
  return { controller: panel.controller, state, changed: () => { for (const listener of listeners) listener(); } };
}

const panelRepositories = (remotes: Remote[], upstream: { remote: string; name: string }) =>
  showPanel({ name: "feature", upstream }, remotes).controller.deps.repositories as () => Promise<any>;

describe("a branch pushed to the user's fork counts as the user's own", () => {
  const acme = "https://github.com/acme/orders.git";
  const fork = "git@github.com:me/orders.git";

  beforeEach(() => resetState());
  afterEach(() => { vs.gitExtension = undefined; });

  it("tracking myfork/feature while origin is the base repository", async () => {
    const repositories = panelRepositories([{ name: "origin", fetchUrl: acme }, { name: "myfork", fetchUrl: fork }], { remote: "myfork", name: "feature" });
    const v = view(repositories, "me");
    await v.open();
    await v.c.fix(7, ["t1"]);
    assert.equal(v.offered.length, 1, v.notes.join(" | "));
  });

  it("origin fetches from the base repository and has the fork as its push URL", async () => {
    const repositories = panelRepositories([{ name: "origin", fetchUrl: acme, pushUrl: fork }], { remote: "origin", name: "feature" });
    const v = view(repositories, "me");
    await v.open();
    await v.c.fix(7, ["t1"]);
    assert.equal(v.offered.length, 1, `the branch is pushed to me/orders: ${v.notes.join(" | ")}`);
  });
});

describe("the visible page after a checkout", () => {
  beforeEach(() => resetState());
  afterEach(() => { vs.gitExtension = undefined; });

  it("shows the Fix button once Git reports that the pull request's branch was checked out", async () => {
    const page = bootRepoView(repoViewClient.toString());
    const panel = showPanel({ name: "main" }, [{ name: "origin", fetchUrl: "https://github.com/acme/orders.git" }], (message) => page.post(message));
    const hub = github({ down: false, headOwner: "acme" });
    panel.controller.deps.github = async () => hub;
    panel.controller.deps.host = { offerPrompt: async () => true };
    await panel.controller.start();
    await panel.controller.select(7);
    page.post({ type: "open_tab", tab: "conversation", number: 7 });
    assert.equal(page.$("fix-thread-t1"), null, "control: no Fix while another branch is checked out");
    panel.state.HEAD = { name: "feature" };
    panel.changed();
    for (let i = 0; i < 30 && !page.$("fix-thread-t1"); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(page.$("fix-thread-t1"), "the page still says to check out the branch, and has no button to press until Refresh");
  });
});

// ── The chat ────────────────────────────────────────────────────────────────

function engine(sessions: Record<string, unknown[]>) {
  const held = new Set<string>();
  const waiting = new Map<string, (() => void)[]>();
  const created: string[] = [];
  const answer = (method: string, params: any): unknown => {
    switch (method) {
      case "config.get": return { default_provider: "andromity", default_model: "auto", pinned_models: [] };
      case "session.list": return Object.entries(sessions).map(([id, messages]) => ({ id, name: id, message_count: messages.length }));
      case "session.get": return { id: params.session_id, name: params.session_id, messages: sessions[params.session_id] ?? [], runtime: { event_seq: 0 } };
      case "session.create": { const id = `new${created.length + 1}`; created.push(params.name); sessions[id] = []; return { id, name: params.name }; }
      case "trust.status": return { is_trusted: true };
      case "config.list_models": case "config.list_providers": case "skills.list": return [];
      default: return {};
    }
  };
  return {
    sessions, created,
    call(method: string, params?: any): Promise<any> {
      if (!held.has(method)) return Promise.resolve(answer(method, params));
      return new Promise((resolve) => waiting.set(method, [...(waiting.get(method) ?? []), () => resolve(answer(method, params))]));
    },
    hold(...methods: string[]) { for (const method of methods) held.add(method); },
    release(method: string) {
      held.delete(method);
      for (const resolve of waiting.get(method) ?? []) resolve();
      waiting.delete(method);
    },
    on() {},
    off() {},
  };
}

function memento(initial: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(initial));
  return { get: (key: string, fallback?: unknown) => (store.has(key) ? store.get(key) : fallback), update: async (key: string, value: unknown) => { store.set(key, value); } };
}

function vsWindow(rpc: ReturnType<typeof engine>, lastActive?: string) {
  const provider: any = new ChatViewProvider({ fsPath: "ext" } as any);
  Object.assign(provider, {
    _context: { globalState: memento(), workspaceState: memento(lastActive ? { "andromity.lastActiveSessionId": lastActive } : {}), subscriptions: [], secrets: { get: async () => undefined } },
    _rpcClient: rpc,
    _getHtmlForWebview: () => "",
    _refreshSidePanel: () => {},
    _refreshOllamaDetection: async () => {},
    fetchUsage: async () => {},
    broadcastActiveEditorContext: () => {},
    broadcastMascotConfig: () => {},
    broadcastAirGapState: () => {},
    getWorkspaceIndex: async () => ({ files: [], dirs: [] }),
    getWallpaperConfig: () => undefined,
  });
  let page: ReturnType<typeof loadChat> | null = null;
  let delivered = 0;
  const disposers: (() => void)[] = [];
  const w = {
    provider,
    openView() {
      if (page) return;
      page = loadChat({ state: { currentSessionId: provider._currentSessionId || "" } });
      provider.resolveWebviewView({
        visible: true, show() {},
        webview: {
          options: {}, html: "", cspSource: "",
          postMessage: (message: unknown) => { page!.post(structuredClone(message)); return Promise.resolve(true); },
          onDidReceiveMessage: () => ({ dispose() {} }),
          asWebviewUri: (uri: unknown) => uri,
        },
        onDidChangeVisibility: () => ({ dispose() {} }),
        onDidDispose: (fn: () => void) => { disposers.push(fn); },
      } as any, {} as any, {} as any);
    },
    async pump(rounds = 30) {
      for (let i = 0; i < rounds; i++) {
        await new Promise((resolve) => setImmediate(resolve));
        while (page && delivered < page.posted.length) {
          const message = page.posted[delivered++];
          if (message.type === "ready") void provider._handleWebviewMessage(message);
        }
      }
    },
    fix(): Promise<boolean> { return provider.reviewHost().offerPrompt(PROMPT, "Fix review of #7"); },
    get box(): string { return page!.byId["prompt-input"].value; },
    /** Presses Enter and returns the chat the page would send to. */
    sendsTo(): string {
      const before = page!.posted.length;
      page!.promptKey({ key: "Enter" });
      return page!.posted.slice(before).find((m: any) => m.type === "send_prompt" || m.type === "submit_input")?.sessionId;
    },
    close() { for (const fn of disposers) fn(); },
  };
  vscodeStub.commands.executeCommand = async (command: string) => {
    if (command === "andromity.chatView.focus") w.openView();
    return undefined;
  };
  return w;
}

const originalExecute = vscodeStub.commands.executeCommand;
let w: ReturnType<typeof vsWindow>;

/** The box holds the prompt once, and Enter goes to a chat nothing was said in. */
function assertOfferedChatShown(rpc: ReturnType<typeof engine>) {
  assert.equal(w.box.split("Finding 1").length - 1, 1, `the box holds ${JSON.stringify(w.box)}`);
  const id = w.sendsTo();
  assert.equal(id, w.provider._currentSessionId);
  assert.deepEqual(rpc.sessions[id], [], `Enter sends to "${id}"`);
}

describe("the offered chat is the one shown, whatever start-up is waiting for", () => {
  beforeEach(() => resetState());
  afterEach(() => { w?.close(); vscodeStub.commands.executeCommand = originalExecute; });

  for (const method of ["config.get", "session.list", "session.create"]) {
    it(`${method} is slow and Fix opens the chat view`, async () => {
      const rpc = engine({ old: HISTORY });
      rpc.hold(method);
      w = vsWindow(rpc, "old");
      const offered = w.fix();
      await w.pump();
      rpc.release(method);
      assert.equal(await offered, true);
      await w.pump();
      assertOfferedChatShown(rpc);
    });
  }

  it("a second Fix while start-up and the new chat are both slow", async () => {
    const rpc = engine({ old: HISTORY });
    rpc.hold("config.get", "session.create");
    w = vsWindow(rpc, "old");
    w.openView();
    await w.pump();
    const both = [w.fix(), w.fix()];
    await w.pump();
    rpc.release("config.get");
    await w.pump();
    rpc.release("session.create");
    assert.deepEqual(await Promise.all(both), [true, true]);
    await w.pump();
    assert.equal(rpc.created.length, 1);
    assertOfferedChatShown(rpc);
  });

  it("Fix while start-up is still reading the last chat, which is blank", async () => {
    const rpc = engine({ blank: [] });
    rpc.hold("session.get");
    w = vsWindow(rpc, "blank");
    w.openView();
    await w.pump();
    const offered = w.fix();
    await w.pump();
    rpc.release("session.get");
    assert.equal(await offered, true);
    await w.pump();
    assertOfferedChatShown(rpc);
  });
});
