// Adversarial tests for offerRepository: it asks at most once per folder per window, creates nothing unless the person
// picks "Create repository", remembers "Don't ask again", never throws whatever the editor, engine or memento does,
// and its telemetry names never carry a path.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type * as vscode from "vscode";

interface Shown {
  text: string;
  args: unknown[];
}

interface Recorder {
  info: Shown[];
  warn: Shown[];
  choice: () => unknown;
  confirm: (shown: Shown) => unknown;
  warnBehaviour: (shown: Shown) => unknown;
  infoThrows: boolean;
}

const rec: Recorder = { info: [], warn: [], choice: () => undefined, confirm: () => undefined, warnBehaviour: () => undefined, infoThrows: false };

const stub = {
  window: {
    showInformationMessage: (text: string, ...args: unknown[]) => {
      const shown = { text, args };
      rec.info.push(shown);
      if (rec.infoThrows) throw new Error("window is closing");
      return args.includes("Create repository") ? rec.choice() : rec.confirm(shown);
    },
    showWarningMessage: (text: string, ...args: unknown[]) => {
      const shown = { text, args };
      rec.warn.push(shown);
      return rec.warnBehaviour(shown);
    },
  },
};

const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
const originalLoad = loader._load;
loader._load = function (id, ...args) {
  return id === "vscode" ? stub : originalLoad.call(this, id, ...args);
};

type Prompt = typeof import("../src/integrations/missingRepositoryPrompt.js");
type ClientArg = Parameters<Prompt["offerRepository"]>[0];
const modulePath = require.resolve("../src/integrations/missingRepositoryPrompt.js");
const featureUsage = require("../src/telemetry/featureUsage.js") as typeof import("../src/telemetry/featureUsage.js");

/** A fresh copy of the module, so its once-per-window memory starts empty (a new window). */
function freshModule(): Prompt {
  delete require.cache[modulePath];
  return require(modulePath) as Prompt;
}

interface Call {
  method: string;
  params: unknown;
  timeoutMs: unknown;
}

function fakeClient(reply: (call: Call) => unknown = () => ({ success: true, repository_root: "x" })): { calls: Call[]; client: ClientArg } {
  const calls: Call[] = [];
  const client = {
    call: (method: string, params?: unknown, timeoutMs?: unknown) => {
      const entry = { method, params, timeoutMs };
      calls.push(entry);
      return Promise.resolve().then(() => reply(entry));
    },
  } as unknown as ClientArg;
  return { calls, client };
}

class FakeState {
  store = new Map<string, unknown>();
  updates: Array<[string, unknown]> = [];
  update_mode: "ok" | "reject" | "throw" = "ok";
  get_mode: "ok" | "throw" = "ok";

  get<T>(key: string, fallback?: T): T | undefined {
    if (this.get_mode === "throw") throw new Error("memento unavailable");
    return (this.store.has(key) ? this.store.get(key) : fallback) as T | undefined;
  }

  update(key: string, value: unknown): Promise<void> {
    if (this.update_mode === "throw") throw new Error("update blew up");
    this.updates.push([key, value]);
    if (this.update_mode === "reject") return Promise.reject(new Error("write failed"));
    this.store.set(key, value);
    return Promise.resolve();
  }

  keys(): readonly string[] {
    return [...this.store.keys()];
  }
}

const asState = (state: unknown) => state as vscode.Memento;
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const flush = async () => {
  for (let i = 0; i < 6; i++) await delay(0);
};
const never = () => new Promise<never>(() => {});

const WIN = process.platform === "win32";
const FOLDER = WIN ? "C:\\Work\\App" : "/work/app";
const OTHER = WIN ? "C:\\Work\\Other" : "/work/other";

const offers = () => rec.info.filter((shown) => shown.args.includes("Create repository"));
const confirmations = () => rec.info.filter((shown) => !shown.args.includes("Create repository"));

const heard: string[] = [];
const sent: Array<{ method: string; params: unknown }> = [];
let unsubscribe: () => void = () => {};

beforeEach(() => {
  rec.info = [];
  rec.warn = [];
  rec.choice = () => undefined;
  rec.confirm = () => undefined;
  rec.warnBehaviour = () => undefined;
  rec.infoThrows = false;
  heard.length = 0;
  sent.length = 0;
  featureUsage.setFeatureUsageGate(() => true);
  featureUsage.setFeatureUsageClient({
    call: async (method: string, params?: unknown) => {
      sent.push({ method, params });
      return undefined as never;
    },
  });
  unsubscribe = featureUsage.onFeatureUse((name) => heard.push(name));
});

afterEach(() => {
  unsubscribe();
  featureUsage.setFeatureUsageClient(null);
  featureUsage.setFeatureUsageGate(() => true);
});

describe("offerRepository: how it asks", () => {
  it("asks once, non-modally, with exactly two buttons, naming the folder and promising nothing yet", async () => {
    const { offerRepository, CREATE, NEVER } = freshModule();
    const { calls, client } = fakeClient();
    await offerRepository(client, FOLDER, asState(new FakeState()));
    assert.equal(offers().length, 1);
    assert.deepEqual(offers()[0].args, [CREATE, NEVER]);
    assert.ok(offers()[0].text.includes("App") || offers()[0].text.includes("app"));
    assert.ok(/git init/i.test(offers()[0].text) && /commit/i.test(offers()[0].text));
    assert.ok(!/\b(created|initiali[sz]ed)\b/i.test(offers()[0].text));
    assert.equal(calls.length, 0);
    assert.deepEqual(heard, ["repo_prompt_shown"]);
  });

  it("opens one dialog for twelve simultaneous offers about the same folder", async () => {
    const { offerRepository } = freshModule();
    rec.choice = never;
    const { client } = fakeClient();
    const state = asState(new FakeState());
    for (let i = 0; i < 12; i++) void offerRepository(client, FOLDER, state);
    await flush();
    assert.equal(offers().length, 1);
  });

  it("opens no second dialog while the first is still on screen, however long it stays", async () => {
    const { offerRepository } = freshModule();
    rec.choice = never;
    const { client } = fakeClient();
    const state = asState(new FakeState());
    void offerRepository(client, FOLDER, state);
    await flush();
    await Promise.race([offerRepository(client, FOLDER, state), delay(50)]);
    assert.equal(offers().length, 1);
  });

  it("stays silent for the rest of the window after the first answer, whatever it was", async () => {
    const { offerRepository } = freshModule();
    const { client } = fakeClient();
    const state = asState(new FakeState());
    for (let i = 0; i < 5; i++) await offerRepository(client, FOLDER, state);
    assert.equal(offers().length, 1);
    assert.deepEqual(heard, ["repo_prompt_shown"]);
  });

  it("asks once for each different folder, and a folder that only shares a prefix is a different folder", async () => {
    const { offerRepository } = freshModule();
    const { client } = fakeClient();
    const state = asState(new FakeState());
    const sub = WIN ? "C:\\Work\\App\\Sub" : "/work/app/sub";
    const sibling = WIN ? "C:\\Work\\App2" : "/work/app2";
    for (const folder of [FOLDER, OTHER, sub, sibling, FOLDER, OTHER]) await offerRepository(client, folder, state);
    assert.equal(offers().length, 4);
  });

  it("asks again in a new window for a folder it was never told to forget", async () => {
    const state = asState(new FakeState());
    const { client } = fakeClient();
    await freshModule().offerRepository(client, FOLDER, state);
    await freshModule().offerRepository(client, FOLDER, state);
    assert.equal(offers().length, 2);
  });

  const spellings = WIN
    ? ["C:\\Work\\App\\", "C:\\Work\\App\\.", "c:\\work\\app", "C:/Work/App", "C:\\Work\\Other\\..\\App", "C:\\WORK\\APP\\", "C:\\Work\\\\App"]
    : ["/work/app/", "/work/./app", "/work/other/../app", "/work//app"];
  for (const spelling of spellings) {
    it(`treats ${JSON.stringify(spelling)} as the same folder as ${JSON.stringify(FOLDER)}`, async () => {
      const { offerRepository } = freshModule();
      const { client } = fakeClient();
      const state = asState(new FakeState());
      await offerRepository(client, FOLDER, state);
      await offerRepository(client, spelling, state);
      assert.equal(offers().length, 1, "the same folder was offered a repository twice");
    });
  }

  it("treats the extended-length form of a Windows path as the same folder", { skip: !WIN }, async () => {
    const { offerRepository } = freshModule();
    const { client } = fakeClient();
    const state = asState(new FakeState());
    await offerRepository(client, "C:\\Work\\App", state);
    await offerRepository(client, "\\\\?\\C:\\Work\\App", state);
    assert.equal(offers().length, 1);
  });

  it("treats a network folder spelled in a different case as the same folder", { skip: !WIN }, async () => {
    const { offerRepository } = freshModule();
    const { client } = fakeClient();
    const state = asState(new FakeState());
    await offerRepository(client, "\\\\SERVER\\Share\\App", state);
    await offerRepository(client, "\\\\server\\share\\app", state);
    assert.equal(offers().length, 1);
  });

  it("keeps folders that differ only in case apart where the file system is case-sensitive", async () => {
    const { offerRepository } = freshModule();
    const { client } = fakeClient();
    const state = asState(new FakeState());
    const real = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
    Object.defineProperty(process, "platform", { value: "linux" });
    try {
      await offerRepository(client, "/Work/App", state);
      await offerRepository(client, "/work/app", state);
    } finally {
      Object.defineProperty(process, "platform", real);
    }
    assert.equal(offers().length, 2);
  });
});

describe("offerRepository: nothing is created without the button", () => {
  const notConsent: [string, unknown][] = [
    ["dismissed", undefined],
    ["null", null],
    ["an empty string", ""],
    ["a lower-case spelling", "create repository"],
    ["an upper-case spelling", "CREATE REPOSITORY"],
    ["a leading space", " Create repository"],
    ["a trailing space", "Create repository "],
    ["a shortened label", "Create"],
    ["a trailing null character", "Create repository\u0000"],
    ["an object carrying the label", { title: "Create repository" }],
    ["an array carrying the label", ["Create repository"]],
    ["the number 0", 0],
    ["false", false],
  ];
  for (const [label, choice] of notConsent) {
    it(`never calls the engine when the answer is ${label}`, async () => {
      const { offerRepository } = freshModule();
      const { calls, client } = fakeClient();
      rec.choice = () => choice;
      await offerRepository(client, FOLDER, asState(new FakeState()));
      assert.equal(calls.length, 0);
      assert.equal(rec.warn.length, 0);
      assert.equal(confirmations().length, 0);
      assert.ok(!heard.includes("repo_prompt_created"));
    });
  }

  it("never calls the engine when the dialog throws, rejects or hangs", async () => {
    for (const how of ["throw", "reject", "hang"]) {
      const { offerRepository } = freshModule();
      const { calls, client } = fakeClient();
      rec.infoThrows = how === "throw";
      rec.choice = how === "reject" ? () => Promise.reject(new Error("closed")) : how === "hang" ? never : () => undefined;
      const pending = offerRepository(client, FOLDER, asState(new FakeState()));
      await Promise.race([pending, delay(30)]);
      assert.equal(calls.length, 0, how);
    }
  });

  it("never calls the engine for 'Don't ask again', and leaves the folder untouched", async () => {
    const { offerRepository, NEVER } = freshModule();
    const { calls, client } = fakeClient();
    rec.choice = () => NEVER;
    await offerRepository(client, FOLDER, asState(new FakeState()));
    assert.equal(calls.length, 0);
    assert.deepEqual(heard, ["repo_prompt_shown", "repo_prompt_declined"]);
  });
});

describe("offerRepository: when the person picks Create repository", () => {
  it("makes exactly one engine call with only the folder, a two-minute limit and the success message", async () => {
    const { offerRepository, CREATE } = freshModule();
    const { calls, client } = fakeClient();
    rec.choice = () => CREATE;
    await offerRepository(client, FOLDER, asState(new FakeState()));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "git.init_repository");
    assert.deepEqual(calls[0].params, { project_path: FOLDER });
    assert.deepEqual(Object.keys(calls[0].params as object), ["project_path"]);
    assert.equal(calls[0].timeoutMs, 120_000);
    assert.equal(confirmations().length, 1);
    assert.ok(/Created a Git repository/.test(confirmations()[0].text));
    assert.deepEqual(confirmations()[0].args, []);
    assert.equal(rec.warn.length, 0);
    assert.deepEqual(heard, ["repo_prompt_shown", "repo_prompt_created"]);
  });

  const notSuccess: [string, unknown][] = [
    ["the string 'true'", { success: "true" }],
    ["the number 1", { success: 1 }],
    ["the string 'yes'", { success: "yes" }],
    ["an object", { success: {} }],
    ["[true]", { success: [true] }],
    ["no success field", {}],
    ["null", null],
    ["undefined", undefined],
    ["a bare string", "ok"],
    ["a number", 7],
    ["an empty array", []],
    ["[true]", [true]],
  ];
  for (const [label, reply] of notSuccess) {
    it(`does not claim a repository was created when the answer is ${label}`, async () => {
      const { offerRepository, CREATE } = freshModule();
      const { client } = fakeClient(() => reply);
      rec.choice = () => CREATE;
      await offerRepository(client, FOLDER, asState(new FakeState()));
      assert.equal(confirmations().length, 0);
      assert.equal(rec.warn.length, 1);
      assert.ok(!heard.includes("repo_prompt_created"));
    });
  }

  it("shows the engine's refusal text, trimmed and cut to 400 characters", async () => {
    const { offerRepository, CREATE } = freshModule();
    const { client } = fakeClient(() => ({ success: false, error: `   ${"x".repeat(5000)}   ` }));
    rec.choice = () => CREATE;
    await offerRepository(client, FOLDER, asState(new FakeState()));
    assert.equal(rec.warn[0].text, "x".repeat(400));
  });

  for (const [label, error] of [["missing", undefined], ["empty", ""], ["blank", "  \n "], ["a number", 42], ["an object", { message: "boom" }], ["null", null]] as [string, unknown][]) {
    it(`shows a plain fallback when the engine's error is ${label}`, async () => {
      const { offerRepository, CREATE } = freshModule();
      const { client } = fakeClient(() => ({ success: false, error }));
      rec.choice = () => CREATE;
      await offerRepository(client, FOLDER, asState(new FakeState()));
      assert.ok(/^Git couldn't create the repository\./.test(rec.warn[0].text));
      assert.ok(!/boom|\[object/.test(rec.warn[0].text));
    });
  }

  it("does not throw and warns when the engine call rejects", async () => {
    const { offerRepository, CREATE } = freshModule();
    const { client } = fakeClient(() => {
      throw new Error("Request timed out: git.init_repository");
    });
    rec.choice = () => CREATE;
    await assert.doesNotReject(offerRepository(client, FOLDER, asState(new FakeState())));
    assert.equal(rec.warn.length, 1);
    assert.ok(!rec.warn[0].text.includes("timed out"));
  });

  it("does not throw and warns when the engine call throws before returning a promise", async () => {
    const { offerRepository, CREATE } = freshModule();
    const client = { call: () => { throw new Error("socket closed"); } } as unknown as ClientArg;
    rec.choice = () => CREATE;
    await assert.doesNotReject(offerRepository(client, FOLDER, asState(new FakeState())));
    assert.equal(rec.warn.length, 1);
  });

  for (const [label, client] of [["has no call method", {}], ["has a call that is not a function", { call: "nope" }]] as [string, unknown][]) {
    it(`does not throw when the client ${label}`, async () => {
      const { offerRepository, CREATE } = freshModule();
      rec.choice = () => CREATE;
      await assert.doesNotReject(offerRepository(client as ClientArg, FOLDER, asState(new FakeState())));
      assert.equal(rec.warn.length, 1);
      assert.ok(!heard.includes("repo_prompt_created"));
    });
  }

  it("does not offer the same folder again in this window after the engine refused it", async () => {
    const { offerRepository, CREATE } = freshModule();
    const { client } = fakeClient(() => ({ success: false, error: "This folder is already in a Git repository." }));
    rec.choice = () => CREATE;
    const state = asState(new FakeState());
    await offerRepository(client, FOLDER, state);
    await offerRepository(client, FOLDER, state);
    assert.equal(offers().length, 1);
  });

  it("does not offer the same folder again in this window after the engine call timed out", async () => {
    const { offerRepository, CREATE } = freshModule();
    const { client } = fakeClient(() => {
      throw new Error("Request timed out: git.init_repository");
    });
    rec.choice = () => CREATE;
    const state = asState(new FakeState());
    await offerRepository(client, FOLDER, state);
    await offerRepository(client, FOLDER, state);
    await offerRepository(client, FOLDER, state);
    assert.equal(offers().length, 1, "every later turn would ask again and wait two minutes again");
  });

  it("does not offer the same folder again after it was created", async () => {
    const { offerRepository, CREATE } = freshModule();
    const { calls, client } = fakeClient();
    rec.choice = () => CREATE;
    const state = asState(new FakeState());
    await offerRepository(client, FOLDER, state);
    await offerRepository(client, FOLDER, state);
    assert.equal(offers().length, 1);
    assert.equal(calls.length, 1);
  });

  it("makes one call, not two, when the same folder is offered again while the first creation is still running", async () => {
    const { offerRepository, CREATE } = freshModule();
    const { calls, client } = fakeClient(never);
    rec.choice = () => CREATE;
    const state = asState(new FakeState());
    void offerRepository(client, FOLDER, state);
    await flush();
    await Promise.race([offerRepository(client, FOLDER, state), delay(50)]);
    assert.equal(calls.length, 1);
    assert.equal(offers().length, 1);
  });

  it("keeps two folders apart when both are created at the same time", async () => {
    const { offerRepository, CREATE } = freshModule();
    const { calls, client } = fakeClient(async (call) => {
      await delay(10);
      return { success: true, repository_root: (call.params as { project_path: string }).project_path };
    });
    rec.choice = () => CREATE;
    const state = asState(new FakeState());
    await Promise.all([offerRepository(client, FOLDER, state), offerRepository(client, OTHER, state)]);
    assert.deepEqual(calls.map((c) => (c.params as { project_path: string }).project_path).sort(), [FOLDER, OTHER].sort());
    assert.equal(confirmations().length, 2);
  });

  it("does not throw when the success message or the warning dialog fails", async () => {
    const { offerRepository, CREATE } = freshModule();
    rec.choice = () => CREATE;
    rec.confirm = () => { throw new Error("no window"); };
    await assert.doesNotReject(offerRepository(fakeClient().client, FOLDER, asState(new FakeState())));
    rec.warnBehaviour = () => Promise.reject(new Error("no window"));
    await assert.doesNotReject(offerRepository(fakeClient(() => ({ success: false })).client, OTHER, asState(new FakeState())));
  });
});

describe("offerRepository: Don't ask again", () => {
  it("stores only the folder key, once, and sends nothing but the event name", async () => {
    const { offerRepository, NEVER, DECLINED_KEY } = freshModule();
    const state = new FakeState();
    rec.choice = () => NEVER;
    await offerRepository(fakeClient().client, FOLDER, asState(state));
    assert.equal(state.updates.length, 1);
    assert.equal(state.updates[0][0], DECLINED_KEY);
    assert.deepEqual(state.updates[0][1], [WIN ? FOLDER.toLowerCase() : FOLDER]);
    assert.deepEqual(sent.map((s) => s.method), ["telemetry.recordFeature", "telemetry.recordFeature"]);
    assert.deepEqual(sent.map((s) => (s.params as { feature: string }).feature), ["repo_prompt_shown", "repo_prompt_declined"]);
  });

  it("suppresses the prompt in a new window for that folder but not for another", async () => {
    const state = asState(new FakeState());
    const { client } = fakeClient();
    rec.choice = () => "Don't ask again";
    await freshModule().offerRepository(client, FOLDER, state);
    rec.info = [];
    rec.choice = () => undefined;
    await freshModule().offerRepository(client, FOLDER, state);
    assert.equal(offers().length, 0);
    await freshModule().offerRepository(client, OTHER, state);
    assert.equal(offers().length, 1);
  });

  const variants = WIN ? ["C:\\Work\\App\\", "c:\\work\\app", "C:/Work/App", "C:\\Work\\Other\\..\\App", "C:\\WORK\\APP\\."] : ["/work/app/", "/work/./app", "/work/other/../app"];
  for (const variant of variants) {
    it(`remembers the decision for ${JSON.stringify(variant)} too`, async () => {
      const state = asState(new FakeState());
      const { client } = fakeClient();
      rec.choice = () => "Don't ask again";
      await freshModule().offerRepository(client, FOLDER, state);
      rec.info = [];
      await freshModule().offerRepository(client, variant, state);
      assert.equal(offers().length, 0, "a folder the person said to stop asking about was offered again");
    });
  }

  it("does not let a decision about one folder cover its parent, child or prefix-sharing sibling", async () => {
    const state = asState(new FakeState());
    const { client } = fakeClient();
    rec.choice = () => "Don't ask again";
    await freshModule().offerRepository(client, FOLDER, state);
    rec.info = [];
    rec.choice = () => undefined;
    const parent = WIN ? "C:\\Work" : "/work";
    const child = WIN ? "C:\\Work\\App\\Sub" : "/work/app/sub";
    const sibling = WIN ? "C:\\Work\\App2" : "/work/app2";
    for (const folder of [parent, child, sibling]) await freshModule().offerRepository(client, folder, state);
    assert.equal(offers().length, 3);
  });

  it("keeps earlier decisions when another folder is declined, even when both dialogs are answered together", async () => {
    const { offerRepository, DECLINED_KEY } = freshModule();
    const state = new FakeState();
    const { client } = fakeClient();
    let answered = 0;
    rec.choice = () => { answered++; return delay(answered * 5).then(() => "Don't ask again"); };
    await Promise.all([offerRepository(client, FOLDER, asState(state)), offerRepository(client, OTHER, asState(state))]);
    const stored = state.get<string[]>(DECLINED_KEY) ?? [];
    assert.equal(stored.length, 2);
  });

  it("keeps at most the newest hundred decisions", async () => {
    const { offerRepository, DECLINED_KEY } = freshModule();
    const state = new FakeState();
    const { client } = fakeClient();
    rec.choice = () => "Don't ask again";
    const folder = (i: number) => (WIN ? `C:\\Many\\f${i}` : `/many/f${i}`);
    for (let i = 0; i < 130; i++) await offerRepository(client, folder(i), asState(state));
    const stored = state.get<string[]>(DECLINED_KEY) ?? [];
    assert.ok(stored.length <= 100, String(stored.length));
    assert.equal(stored[stored.length - 1], WIN ? folder(129).toLowerCase() : folder(129));
    assert.ok(!stored.includes(WIN ? folder(0).toLowerCase() : folder(0)));
  });

  it("does not throw and still stays quiet in this window when the memento cannot save", async () => {
    for (const mode of ["reject", "throw"] as const) {
      const { offerRepository } = freshModule();
      const state = new FakeState();
      state.update_mode = mode;
      rec.info = [];
      rec.choice = () => "Don't ask again";
      const { client } = fakeClient();
      await assert.doesNotReject(offerRepository(client, FOLDER, asState(state)), mode);
      await offerRepository(client, FOLDER, asState(state));
      assert.equal(offers().length, 1, mode);
    }
  });

  it("does not throw when the memento cannot even be read", async () => {
    const { offerRepository } = freshModule();
    const state = new FakeState();
    state.get_mode = "throw";
    await assert.doesNotReject(offerRepository(fakeClient().client, FOLDER, asState(state)));
  });

  const corrupt: [string, unknown][] = [
    ["a string", "C:\\Work\\App"],
    ["a number", 7],
    ["null", null],
    ["an object", { [FOLDER]: true }],
    ["an array of mixed values", [1, null, {}, ["x"], undefined, true]],
    ["ten thousand entries that do not match", Array.from({ length: 10000 }, (_, i) => `/nowhere/${i}`)],
  ];
  for (const [label, stored] of corrupt) {
    it(`still asks, quickly and without throwing, when the stored value is ${label}`, async () => {
      const { offerRepository, DECLINED_KEY } = freshModule();
      const state = new FakeState();
      state.store.set(DECLINED_KEY, stored);
      const started = Date.now();
      await assert.doesNotReject(offerRepository(fakeClient().client, FOLDER, asState(state)));
      assert.equal(offers().length, 1);
      assert.ok(Date.now() - started < 500);
    });
  }

  it("repairs a corrupt stored value into a list of strings when it saves a decision", async () => {
    const { offerRepository, DECLINED_KEY } = freshModule();
    const state = new FakeState();
    state.store.set(DECLINED_KEY, [1, null, "/kept/folder", {}]);
    rec.choice = () => "Don't ask again";
    await offerRepository(fakeClient().client, FOLDER, asState(state));
    const stored = state.get<unknown[]>(DECLINED_KEY) ?? [];
    assert.ok(stored.every((item) => typeof item === "string"));
    assert.ok(stored.includes("/kept/folder"));
  });
});

describe("offerRepository: malformed input", () => {
  const unusable: [string, unknown][] = [
    ["undefined", undefined], ["null", null], ["0", 0], ["1", 1], ["true", true], ["an object", {}], ["an array", ["/work/app"]],
    ["a function", () => FOLDER], ["a symbol", Symbol("p")], ["a bigint", BigInt(5)],
    ["an empty string", ""], ["spaces", "   "], ["a tab and newline", "\t\n"],
    ["a relative path", "relative/path"], ["a dot-relative path", "./x"], ["a parent-relative path", "../x"], ["a bare dot", "."],
    ["a drive without a folder", "C:"], ["a drive-relative path", "C:foo"], ["a home shortcut", "~"], ["a URL", "https://example.com/work/app"],
  ];
  for (const [label, projectPath] of unusable) {
    it(`neither asks nor throws for ${label}`, async () => {
      const { offerRepository } = freshModule();
      const { calls, client } = fakeClient();
      await assert.doesNotReject(offerRepository(client, projectPath, asState(new FakeState())));
      assert.equal(offers().length, 0);
      assert.equal(calls.length, 0);
      assert.deepEqual(heard, []);
    });
  }

  it("neither asks nor throws without a client, or without a memento", async () => {
    const { offerRepository } = freshModule();
    for (const [client, state] of [[null, new FakeState()], [undefined, new FakeState()], [fakeClient().client, undefined], [fakeClient().client, null]] as [ClientArg, unknown][]) {
      await assert.doesNotReject(offerRepository(client, FOLDER, state as vscode.Memento | undefined));
    }
    assert.equal(offers().length, 0);
  });

  it("does not throw for a memento that is not one", async () => {
    for (const state of [{}, { get: 5 }, "state", 7, { get: () => { throw new Error("x"); }, update: () => {} }]) {
      const { offerRepository } = freshModule();
      await assert.doesNotReject(offerRepository(fakeClient().client, FOLDER, state as unknown as vscode.Memento));
    }
  });

  it("raises no unhandled rejection for any of those inputs when used the way the chat view uses it", async () => {
    const seen: unknown[] = [];
    const listener = (reason: unknown) => { seen.push(reason); };
    process.on("unhandledRejection", listener);
    try {
      const { offerRepository } = freshModule();
      for (const state of [{}, undefined, { get: () => { throw new Error("x"); } }, new FakeState()]) {
        for (const projectPath of [undefined, null, 5, "", FOLDER, "relative"]) {
          void offerRepository(fakeClient().client, projectPath, state as unknown as vscode.Memento);
        }
      }
      await delay(30);
    } finally {
      process.off("unhandledRejection", listener);
    }
    assert.deepEqual(seen, []);
  });

  const engineRefuses: [string, string][] = [
    ["a drive root", WIN ? "C:\\" : "/"],
    ["a path with a null character", `${FOLDER}\u0000evil`],
    ["a root-relative path on Windows", "\\Work\\App"],
  ];
  for (const [label, projectPath] of engineRefuses) {
    it(`does not offer a repository the engine would refuse straight away: ${label}`, { skip: label.includes("root-relative") && !WIN }, async () => {
      const { offerRepository } = freshModule();
      const { client } = fakeClient();
      await offerRepository(client, projectPath, asState(new FakeState()));
      assert.equal(offers().length, 0, `offered ${JSON.stringify(projectPath)}, which create_repository or the RPC refuses`);
    });
  }
});

describe("offerRepository: telemetry never carries a path or an error", () => {
  const SECRET = "secret-client-name";
  const secretFolder = WIN ? `C:\\Clients\\${SECRET}\\Project` : `/home/u/${SECRET}/Project`;
  const allowed = new Set(["repo_prompt_shown", "repo_prompt_created", "repo_prompt_declined"]);

  async function flows() {
    for (const scenario of ["created", "declined", "refused", "timeout", "dismissed"]) {
      const { offerRepository, CREATE, NEVER } = freshModule();
      const state = asState(new FakeState());
      rec.choice = () => (scenario === "declined" ? NEVER : scenario === "dismissed" ? undefined : CREATE);
      const client = fakeClient(() => {
        if (scenario === "refused") return { success: false, error: `no way for ${secretFolder} ${SECRET}` };
        if (scenario === "timeout") throw new Error(`timed out for ${secretFolder} ${SECRET}`);
        return { success: true, repository_root: secretFolder };
      }).client;
      await offerRepository(client, secretFolder, state);
    }
    await flush();
  }

  it("sends only the three repo_prompt names, as bare feature names", async () => {
    await flows();
    assert.ok(heard.length >= 5);
    for (const name of heard) {
      assert.ok(allowed.has(name), name);
      assert.ok(name.length <= 31 && /^repo_prompt_[a-z]+$/.test(name), name);
    }
    for (const entry of sent) {
      assert.equal(entry.method, "telemetry.recordFeature");
      assert.deepEqual(Object.keys(entry.params as object), ["feature"]);
    }
  });

  it("never lets any part of the folder or the engine's text reach what is heard or sent", async () => {
    await flows();
    const everything = JSON.stringify({ heard, sent });
    for (const fragment of [SECRET, "Clients", "Project", "no way for", "timed out", "\\\\", "C:", "/home"]) {
      assert.ok(!everything.includes(fragment), `${fragment} appears in ${everything}`);
    }
  });

  it("records nothing when telemetry is switched off, but still asks", async () => {
    featureUsage.setFeatureUsageGate(() => false);
    const { offerRepository } = freshModule();
    await offerRepository(fakeClient().client, FOLDER, asState(new FakeState()));
    assert.equal(sent.length, 0);
    assert.equal(offers().length, 1);
  });
});

describe("offerRepository: wiring", () => {
  const root = join(__dirname, "..", "..");
  const read = (...parts: string[]) => readFileSync(join(root, ...parts), "utf8");
  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? sources(full) : /\.(ts|js|html)$/.test(name) ? [full] : [];
    });

  it("ChatViewProvider binds git/noRepository once and hands over only the folder, with the window's own memento", () => {
    const source = read("src", "providers", "ChatViewProvider.ts");
    assert.equal((source.match(/"git\/noRepository"/g) ?? []).length, 1);
    const start = source.indexOf('bind("git/noRepository"');
    const body = source.slice(start, source.indexOf("});", start));
    assert.ok(body.includes("offerRepository(client, projectPath, this._context?.workspaceState)"));
    assert.ok(body.includes("void offerRepository"));
    assert.ok(!/session_id|sessionId/.test(body));
  });

  it("the engine call that creates a repository is made from exactly one place in the extension", () => {
    const hits = sources(join(root, "src")).filter((file) => readFileSync(file, "utf8").includes("git.init_repository"));
    assert.deepEqual(hits.map((file) => file.slice(root.length + 1).replace(/\\/g, "/")), ["src/integrations/missingRepositoryPrompt.ts"]);
  });

  it("the extension never starts git init itself", () => {
    const offenders = sources(join(root, "src")).filter((file) => /["'`]init["'`]\s*[,\]]/.test(readFileSync(file, "utf8")) && /(execFile|spawn|exec)\w*\([^)]*git/.test(readFileSync(file, "utf8")));
    assert.deepEqual(offenders, []);
  });

  it("every feature name the prompt records is a literal repo_prompt_ name that TELEMETRY.md lists", () => {
    const source = read("src", "integrations", "missingRepositoryPrompt.ts");
    const calls = [...source.matchAll(/recordFeatureUse\(([^)]*)\)/g)].map((match) => match[1].trim());
    assert.ok(calls.length >= 3);
    for (const argument of calls) assert.ok(/^"repo_prompt_[a-z]+"$/.test(argument), argument);
    const telemetryDoc = join(root, "..", "TELEMETRY.md");
    if (existsSync(telemetryDoc)) {
      const text = readFileSync(telemetryDoc, "utf8");
      for (const argument of new Set(calls)) assert.ok(text.includes(argument.replace(/"/g, "")), argument);
      assert.ok(!/repo_prompt_\w+[^.]*\b(path|folder name)\b[^.]*sent/i.test(text));
    }
  });

  it("accepts the real RpcClient (compile-time check of the call signature)", () => {
    const check: ClientArg = null as unknown as import("../src/server/RpcClient.js").RpcClient;
    assert.equal(check, null);
  });
});
