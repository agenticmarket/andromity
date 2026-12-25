// Second round: what the chat shows after a "Fix with Andromity" prompt, across view and engine restarts.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { installVscodeStub, vscodeStub, resetState } from "./helpers/prVscodeStub.js";
import { loadChat } from "./helpers/chatHarness.js";

installVscodeStub();
(vscodeStub.languages as any).onDidChangeDiagnostics = () => ({ dispose() {} });
(vscodeStub.window as any).onDidChangeActiveTextEditor = () => ({ dispose() {} });
const { ChatViewProvider } = require("../src/providers/ChatViewProvider.js");

const PROMPT = "Fix this review finding on pull request #7 in acme/orders.\n\nFinding 1\n> the total is wrong";
const HISTORY = [{ role: "user", content: "earlier question" }, { role: "assistant", content: "earlier answer" }];

function engine(sessions: Record<string, unknown[]>) {
  const calls: { method: string; params: any }[] = [];
  const held = new Set<string>();
  const waiting: (() => void)[] = [];
  let created = 0;
  const answer = (method: string, params: any): unknown => {
    switch (method) {
      case "config.get": return { default_provider: "andromity", default_model: "auto", pinned_models: [] };
      case "session.list": return Object.entries(sessions).map(([id, messages]) => ({ id, name: id, message_count: messages.length }));
      case "session.get": return { id: params.session_id, name: params.session_id, messages: sessions[params.session_id] ?? [], runtime: { event_seq: 0 } };
      case "session.create": { const id = `new${++created}`; sessions[id] = []; return { id, name: params.name }; }
      case "trust.status": return { is_trusted: true };
      case "config.list_models": case "config.list_providers": case "skills.list": return [];
      default: return {};
    }
  };
  return {
    calls, sessions,
    call(method: string, params?: any): Promise<any> {
      calls.push({ method, params });
      if (!held.has(method)) return Promise.resolve(answer(method, params));
      return new Promise((resolve) => waiting.push(() => resolve(answer(method, params))));
    },
    hold(method: string) { held.add(method); },
    release() { held.clear(); for (const resolve of waiting.splice(0)) resolve(); },
    on() {},
    off() {},
  };
}

function memento(initial: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(initial));
  return { get: (key: string, fallback?: unknown) => (store.has(key) ? store.get(key) : fallback), update: async (key: string, value: unknown) => { store.set(key, value); } };
}

function vsWindow(rpc: ReturnType<typeof engine>, lastActive: string) {
  const provider: any = new ChatViewProvider({ fsPath: "ext" } as any);
  Object.assign(provider, {
    _context: { globalState: memento(), workspaceState: memento({ "andromity.lastActiveSessionId": lastActive }), subscriptions: [], secrets: { get: async () => undefined } },
    _rpcClient: rpc,
    _diffManager: { setRpcClient() {} },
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
  let received: any[] = [];
  let disposers: (() => void)[] = [];
  const w = {
    provider,
    get page() { return page!; },
    /** What the host posted to the page that is open now. */
    get received() { return received; },
    forget() { received = []; },
    openView() {
      if (page) return;
      page = loadChat({ state: { currentSessionId: provider._currentSessionId || "" } });
      delivered = 0;
      received = [];
      const mine = page;
      provider.resolveWebviewView({
        visible: true, show() {},
        webview: {
          options: {}, html: "", cspSource: "",
          postMessage: (message: any) => { received.push(structuredClone(message)); mine.post(structuredClone(message)); return Promise.resolve(true); },
          onDidReceiveMessage: () => ({ dispose() {} }),
          asWebviewUri: (uri: unknown) => uri,
        },
        onDidChangeVisibility: () => ({ dispose() {} }),
        onDidDispose: (fn: () => void) => { disposers.push(fn); },
      } as any, {} as any, {} as any);
    },
    closeView() { for (const fn of disposers) fn(); disposers = []; page = null; },
    async pump(rounds = 30) {
      for (let i = 0; i < rounds; i++) {
        await new Promise((resolve) => setImmediate(resolve));
        while (page && delivered < page.posted.length) {
          const message = page.posted[delivered++];
          if (message.type === "ready") void provider._handleWebviewMessage(message);
        }
      }
    },
    async offer(): Promise<boolean> {
      const result: Promise<boolean> = provider.reviewHost().offerPrompt(PROMPT, "Fix review of #7");
      await w.pump();
      return result;
    },
    get box(): string { return page!.byId["prompt-input"].value; },
    /** The chats whose history was put on the open page. */
    loaded(): string[] { return received.filter((m) => m.type === "session_loaded" && m.session?.messages?.length).map((m) => m.session.id); },
  };
  vscodeStub.commands.executeCommand = async (command: string) => {
    if (command === "andromity.chatView.focus") w.openView();
    return undefined;
  };
  return w;
}

const originalExecute = vscodeStub.commands.executeCommand;
let w: ReturnType<typeof vsWindow>;
beforeEach(() => resetState());
afterEach(() => { w?.closeView(); vscodeStub.commands.executeCommand = originalExecute; });

/** Fix, then the person sends the prompt and the chat gets its history. */
async function fixedAndSent(rpc: ReturnType<typeof engine>) {
  w = vsWindow(rpc, "old");
  w.openView();
  await w.pump();
  await w.offer();
  const id: string = w.provider._currentSessionId;
  assert.notEqual(id, "old");
  rpc.sessions[id] = [{ role: "user", content: PROMPT }, { role: "assistant", content: "Done." }];
  return id;
}

describe("the chat that was offered a prompt, later", () => {
  it("shows its messages when the chat view is closed and opened again", async () => {
    const id = await fixedAndSent(engine({ old: HISTORY }));
    w.closeView();
    w.openView();
    await w.pump();
    assert.equal(w.provider._currentSessionId, id);
    assert.deepEqual([...new Set(w.loaded())], [id], "the page is empty while Send goes to a chat with history");
  });

  it("is read again from the engine after the engine restarts", async () => {
    const rpc = engine({ old: HISTORY });
    const id = await fixedAndSent(rpc);
    w.forget();
    const restarted = engine(rpc.sessions);
    w.provider.setRpcClient(restarted);
    await w.pump();
    assert.deepEqual([...new Set(w.loaded())], [id], "the chat was not read again, so a turn cut off by the restart stays as it was on screen");
  });

  it("guard: without a Fix, an engine restart reads the open chat again", async () => {
    const sessions = { old: [...HISTORY] };
    w = vsWindow(engine(sessions), "old");
    w.openView();
    await w.pump();
    w.forget();
    w.provider.setRpcClient(engine(sessions));
    await w.pump();
    assert.deepEqual([...new Set(w.loaded())], ["old"]);
  });

  it("guard: without a Fix, reopening the view shows the open chat's messages", async () => {
    w = vsWindow(engine({ old: HISTORY }), "old");
    w.openView();
    await w.pump();
    w.closeView();
    w.openView();
    await w.pump();
    assert.deepEqual([...new Set(w.loaded())], ["old"]);
  });
});

describe("guards: races around Fix", () => {
  it("guard: two Fix clicks at once make one new chat and write the prompt once", async () => {
    const rpc = engine({ old: HISTORY });
    w = vsWindow(rpc, "old");
    w.openView();
    await w.pump();
    const host = w.provider.reviewHost();
    await Promise.all([host.offerPrompt(PROMPT, "a"), host.offerPrompt(PROMPT, "a")]);
    await w.pump();
    assert.equal(rpc.calls.filter((c) => c.method === "session.create").length, 1);
    assert.equal(w.box.split("Finding 1").length - 1, 1);
  });

  it("guard: New chat pressed while Fix is still reading the open chat leaves the prompt in the chat shown", async () => {
    const rpc = engine({ old: HISTORY, blank: [] });
    w = vsWindow(rpc, "blank");
    w.openView();
    await w.pump();
    rpc.sessions.blank.push(...HISTORY);
    rpc.hold("session.get");
    const offered = w.provider.reviewHost().offerPrompt(PROMPT, "a");
    await w.pump();
    w.provider.setCurrentSessionId("old", true);
    rpc.release();
    await offered;
    await w.pump();
    assert.equal(w.box, PROMPT);
  });
});
