// Adversarial tests for where a "Fix with Andromity" prompt lands: the real ChatViewProvider talking to the real
// chat webview script over a fake engine.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { installVscodeStub, vscodeStub, resetState, state as vs } from "./helpers/prVscodeStub.js";
import { loadChat } from "./helpers/chatHarness.js";

installVscodeStub();
(vscodeStub.languages as any).onDidChangeDiagnostics = () => ({ dispose() {} });
(vscodeStub.window as any).onDidChangeActiveTextEditor = () => ({ dispose() {} });
const { ChatViewProvider } = require("../src/providers/ChatViewProvider.js");

const PROMPT = "Fix this review finding on pull request #7 in acme/orders.\n\nFinding 1\n> the total is wrong";

function engine(sessions: Record<string, unknown[]>) {
  const calls: { method: string; params: any }[] = [];
  const held = new Set<string>();
  const waiting = new Map<string, (() => void)[]>();
  let created = 0;
  const listeners = new Map<string, ((params: unknown) => void)[]>();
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
    calls, sessions, held,
    call(method: string, params?: any): Promise<any> {
      calls.push({ method, params });
      if (!held.has(method)) return Promise.resolve(answer(method, params));
      return new Promise((resolve) => waiting.set(method, [...(waiting.get(method) ?? []), () => resolve(answer(method, params))]));
    },
    release(method: string) {
      held.delete(method);
      for (const resolve of waiting.get(method) ?? []) resolve();
      waiting.delete(method);
    },
    on(event: string, handler: (params: unknown) => void) { listeners.set(event, [...(listeners.get(event) ?? []), handler]); },
    off() {},
    emit(event: string, params: unknown) { for (const handler of listeners.get(event) ?? []) handler(params); },
  };
}

const HISTORY = [{ role: "user", content: "earlier question" }, { role: "assistant", content: "earlier answer" }];

function memento(initial: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(initial));
  return { get: (key: string, fallback?: unknown) => (store.has(key) ? store.get(key) : fallback), update: async (key: string, value: unknown) => { store.set(key, value); } };
}

/** One VS Code window: the provider, and the chat page once something opens the view. */
function vsWindow(rpc: ReturnType<typeof engine> | null, lastActive?: string) {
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
    get page() { return page!; },
    openView() {
      if (page) return;
      page = loadChat({ state: { currentSessionId: "" } });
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
    async offer(prompt = PROMPT): Promise<boolean> {
      const result: Promise<boolean> = provider.reviewHost().offerPrompt(prompt, "Fix review of #7");
      await w.pump();
      return result;
    },
    get box(): string { return page!.byId["prompt-input"].value; },
    type(text: string) {
      const input = page!.byId["prompt-input"];
      input.value = text;
      input.selectionStart = input.selectionEnd = text.length;
      for (const fn of input.listeners.input ?? []) fn({ target: input });
    },
    /** Presses Enter and returns what the page asked to send. */
    send(): any {
      const before = page!.posted.length;
      page!.promptKey({ key: "Enter" });
      return page!.posted.slice(before).find((m: any) => m.type === "send_prompt" || m.type === "submit_input");
    },
    close() { for (const fn of disposers) fn(); },
  };
  vscodeStub.commands.executeCommand = async (command: string, ...args: unknown[]) => {
    vs.commands.push({ command, args });
    if (command === "andromity.chatView.focus") w.openView();
    return undefined;
  };
  return w;
}

const originalExecute = vscodeStub.commands.executeCommand;
let w: ReturnType<typeof vsWindow>;

beforeEach(() => resetState());
afterEach(() => { w?.close(); vscodeStub.commands.executeCommand = originalExecute; });

const changing = (rpc: ReturnType<typeof engine>) =>
  rpc.calls.map((c) => c.method).filter((m) => /^(agent\.|config\.set|trust\.(?!status)|session\.(set|delete|update)|input\.|queue\.(add|submit))/.test(m));

describe("the prompt lands in a blank chat and is not sent", () => {
  it("control: chat never opened, engine quick", async () => {
    const rpc = engine({ old: HISTORY });
    w = vsWindow(rpc, "old");
    assert.equal(await w.offer(), true);
    assert.equal(w.box, PROMPT);
    assert.deepEqual(changing(rpc), []);
    const sent = w.send();
    assert.equal(sent.prompt, PROMPT);
    assert.deepEqual(rpc.sessions[sent.sessionId], [], `Enter sends to ${sent.sessionId}`);
  });

  it("chat never opened and the model list slower than the page: the chat must still be the blank one", async () => {
    const rpc = engine({ old: HISTORY });
    rpc.held.add("config.list_models");
    w = vsWindow(rpc, "old");
    assert.equal(await w.offer(), true);
    rpc.release("config.list_models");
    await w.pump();
    assert.equal(w.box, PROMPT);
    const sent = w.send();
    assert.deepEqual(rpc.sessions[sent.sessionId], [], `the finished startup load switched back: Enter sends to "${sent.sessionId}", which has history`);
  });

  it("text typed while the chat was still loading survives the click", async () => {
    const rpc = engine({ old: HISTORY });
    rpc.held.add("config.get");
    w = vsWindow(rpc, "old");
    w.openView();
    await w.pump();
    w.type("my half written question");
    assert.equal(await w.offer(), true);
    const afterClick = w.box;
    rpc.release("config.get");
    await w.pump();
    assert.ok(afterClick.includes("my half written question"), `the box now holds only: ${JSON.stringify(afterClick.slice(0, 40))}`);
  });

  it("clicking the same button a second time does not write the prompt twice", async () => {
    w = vsWindow(engine({ old: HISTORY }), "old");
    w.openView();
    await w.pump();
    await w.offer();
    await w.offer();
    assert.equal((w.box.match(/Finding 1/g) || []).length, 1, JSON.stringify(w.box));
  });
});

describe("what the person had stays", () => {
  it("control: typed text in the open blank chat is kept and the prompt is added after it", async () => {
    const rpc = engine({ blank: [] });
    w = vsWindow(rpc, "blank");
    w.openView();
    await w.pump();
    w.type("keep me");
    await w.offer();
    assert.equal(w.box, `keep me\n\n${PROMPT}`);
    assert.equal(rpc.calls.filter((c) => c.method === "session.create").length, 0);
    assert.deepEqual(changing(rpc), []);
  });

  it("control: with a turn running, a new chat is used; the draft, the image and the turn are left alone", async () => {
    const rpc = engine({ old: HISTORY });
    w = vsWindow(rpc, "old");
    w.openView();
    await w.pump();
    w.provider._runningSessions.add("old");
    w.page.post({ type: "session_loaded", session: { id: "old", messages: HISTORY }, images: ["data:image/png;base64,AAAA"] });
    w.type("draft for the old chat");
    assert.equal(await w.offer(), true);
    assert.equal(w.box, PROMPT);
    assert.deepEqual(changing(rpc), []);
    assert.equal(w.provider.isSessionRunning("old"), true);
    const sent = w.send();
    assert.notEqual(sent.sessionId, "old");
    assert.equal(sent.images.length, 1);
    w.page.post({ type: "session_switched", sessionId: "old" });
    assert.equal(w.box, "draft for the old chat");
  });

  it("after a turn finished in another chat, the open blank chat is used again", async () => {
    const rpc = engine({ old: HISTORY });
    w = vsWindow(rpc, "old");
    w.openView();
    await w.pump();
    w.provider._bindRpcEvents();
    rpc.emit("agent/started", { session_id: "old", scheduled: true });
    await w.offer();
    rpc.emit("agent/completed", { session_id: "old", scheduled: true });
    await w.pump();
    w.type("my note about the first finding");
    await w.offer("Fix this review finding.\n\nFinding 1\n> a second one");
    assert.ok(w.box.startsWith("my note about the first finding"), `switched to yet another new chat; the box holds ${JSON.stringify(w.box.slice(0, 40))}`);
  });

  it("control: a chat that only reviews (it has messages) is not reused", async () => {
    const rpc = engine({ review: HISTORY });
    w = vsWindow(rpc, "review");
    w.openView();
    await w.pump();
    await w.offer();
    assert.notEqual(w.send().sessionId, "review");
  });

  it("control: without the engine nothing is put in the box and the person is told", async () => {
    w = vsWindow(null);
    w.openView();
    await w.pump();
    assert.equal(await w.offer(), false);
    assert.equal(w.box, "");
    assert.equal(vs.warnings.length, 1);
  });
});

describe("latest-model ids", () => {
  it("control: a ~vendor/name-latest id reaches the engine unchanged when the prompt is sent", async () => {
    const rpc = engine({ blank: [] });
    w = vsWindow(rpc, "blank");
    w.openView();
    await w.pump();
    await w.offer();
    const sent = w.send();
    await w.provider._handleWebviewMessage({ ...sent, type: "send_prompt", model: "~anthropic/claude-sonnet-latest", provider: "openrouter" });
    assert.equal(rpc.calls.find((c) => c.method === "agent.prompt")?.params.model, "~anthropic/claude-sonnet-latest");
  });
});
