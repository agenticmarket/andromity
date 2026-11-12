// Adversarial tests for warnIfGitMissing: it must warn once per window, only when the engine says git_available is
// exactly false, never let an RPC failure use up the warning, and open only the git download page.
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RpcClient } from "../src/server/RpcClient.js";

type Choice = string | undefined;
interface Recorder {
  warnings: { text: string; items: string[] }[];
  opened: { scheme: string; text: string }[];
  answer: (text: string, items: string[]) => Promise<Choice>;
  openFails: Error | null;
  openHangs: boolean;
  openResult: boolean;
  parseFails: boolean;
}

const rec: Recorder = { warnings: [], opened: [], answer: async () => undefined, openFails: null, openHangs: false, openResult: true, parseFails: false };

const stub = {
  window: {
    showWarningMessage: (text: string, ...items: string[]) => {
      rec.warnings.push({ text, items });
      return rec.answer(text, items);
    },
  },
  env: {
    openExternal: async (uri: { scheme: string; toString(): string }) => {
      rec.opened.push({ scheme: uri.scheme, text: uri.toString() });
      if (rec.openFails) throw rec.openFails;
      if (rec.openHangs) await new Promise<void>(() => {});
      return rec.openResult;
    },
  },
  Uri: {
    parse: (value: string, strict?: boolean) => {
      if (rec.parseFails) throw new Error("invalid uri");
      const match = /^([a-z][a-z0-9+.-]*):/i.exec(value);
      if (!match && strict) throw new Error("no scheme");
      return { scheme: match ? match[1].toLowerCase() : "", toString: () => value };
    },
  },
};

const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
const originalLoad = loader._load;
loader._load = function (id, ...args) {
  return id === "vscode" ? stub : originalLoad.call(this, id, ...args);
};

type Warning = typeof import("../src/integrations/missingGitWarning.js");
const modulePath = require.resolve("../src/integrations/missingGitWarning.js");

/** A fresh copy of the module, so its once-per-window flag starts unset. */
function freshModule(): Warning {
  delete require.cache[modulePath];
  return require(modulePath) as Warning;
}

interface FakeClient {
  calls: { method: string; params: unknown; timeoutMs: unknown }[];
  call: <T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<T>;
}

function client(reply: () => Promise<unknown>): FakeClient {
  const fake: FakeClient = {
    calls: [],
    call: (async (method: string, params?: Record<string, unknown>, timeoutMs?: number) => {
      fake.calls.push({ method, params, timeoutMs });
      return reply();
    }) as FakeClient["call"],
  };
  return fake;
}

const answering = (value: unknown) => client(async () => value);
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const flush = async () => { for (let i = 0; i < 5; i++) await delay(0); };

beforeEach(() => {
  rec.warnings = [];
  rec.opened = [];
  rec.answer = async () => undefined;
  rec.openFails = null;
  rec.openHangs = false;
  rec.openResult = true;
  rec.parseFails = false;
});

describe("warnIfGitMissing: when it warns", () => {
  it("warns exactly once for git_available === false, with one Download Git button, asking system.info with an 8s limit", async () => {
    const { warnIfGitMissing, MISSING_GIT_MESSAGE } = freshModule();
    const fake = answering({ version: "0.2.27", git_available: false });
    await warnIfGitMissing(fake);
    assert.equal(rec.warnings.length, 1);
    assert.deepEqual(rec.warnings[0].items, ["Download Git"]);
    assert.equal(rec.warnings[0].text, MISSING_GIT_MESSAGE);
    assert.deepEqual(fake.calls, [{ method: "system.info", params: {}, timeoutMs: 8000 }]);
  });

  it("names the consequences and the way out", () => {
    const { MISSING_GIT_MESSAGE } = freshModule();
    for (const word of ["Git was not found", "undo snapshots", "Changes Review", "receipt", "pull requests", "reload the window"]) {
      assert.ok(MISSING_GIT_MESSAGE.includes(word), word);
    }
    assert.ok(!/GitPython|Traceback|ImportError/i.test(MISSING_GIT_MESSAGE));
  });

  const notFalse: [string, unknown][] = [
    ["true", { git_available: true }],
    ["missing field (older engine)", { version: "0.2.10", tools: ["read_file"] }],
    ["null", { git_available: null }],
    ["undefined", { git_available: undefined }],
    ["the string 'false'", { git_available: "false" }],
    ["the string 'False'", { git_available: "False" }],
    ["the string '0'", { git_available: "0" }],
    ["the number 0", { git_available: 0 }],
    ["NaN", { git_available: Number.NaN }],
    ["an empty string", { git_available: "" }],
    ["[false]", { git_available: [false] }],
    ["an object", { git_available: {} }],
    ["{ value: false }", { git_available: { value: false } }],
    ["a nested false", { info: { git_available: false } }],
    ["a differently cased key", { Git_Available: false, gitAvailable: false }],
    ["an empty object", {}],
    ["an empty array", []],
  ];
  for (const [label, reply] of notFalse) {
    it(`does not warn for ${label}`, async () => {
      const { warnIfGitMissing } = freshModule();
      await warnIfGitMissing(answering(reply));
      assert.equal(rec.warnings.length, 0);
    });
  }

  const notObjects: [string, unknown][] = [
    ["null", null], ["undefined", undefined], ["false", false], ["true", true], ["0", 0], ["a number", 42],
    ["a string", "git_available: false"], ["a function", () => ({ git_available: false })],
    ["a function carrying git_available = false", Object.assign(() => 0, { git_available: false })],
  ];
  for (const [label, reply] of notObjects) {
    it(`does not warn, and does not throw, when the result is ${label}`, async () => {
      const { warnIfGitMissing } = freshModule();
      await warnIfGitMissing(answering(reply));
      assert.equal(rec.warnings.length, 0);
    });
  }

  it("warns when the false sits among the engine's many other fields", async () => {
    const { warnIfGitMissing } = freshModule();
    await warnIfGitMissing(answering({ tools: new Array(30).fill("t"), active_sessions: 3, git_available: false, pid: 1 }));
    assert.equal(rec.warnings.length, 1);
  });

  it("does not warn when there is no client, and never touches the editor", async () => {
    const { warnIfGitMissing } = freshModule();
    await warnIfGitMissing(null);
    await warnIfGitMissing(undefined);
    assert.equal(rec.warnings.length, 0);
    assert.equal(rec.opened.length, 0);
  });
});

describe("warnIfGitMissing: RPC failures", () => {
  it("does not warn when the RPC rejects, and does not throw", async () => {
    const { warnIfGitMissing } = freshModule();
    await warnIfGitMissing(client(async () => { throw new Error("Request timed out: system.info"); }));
    assert.equal(rec.warnings.length, 0);
  });

  it("does not warn when the RPC throws synchronously", async () => {
    const { warnIfGitMissing } = freshModule();
    const broken = { call: () => { throw new Error("socket closed"); } } as unknown as FakeClient;
    await assert.doesNotReject(warnIfGitMissing(broken));
    assert.equal(rec.warnings.length, 0);
  });

  it("a failed first call does not use up the once-per-window warning", async () => {
    const { warnIfGitMissing } = freshModule();
    await warnIfGitMissing(client(async () => { throw new Error("engine still starting"); }));
    await warnIfGitMissing(client(async () => { throw new Error("timed out"); }));
    await warnIfGitMissing(answering({ git_available: true }));
    assert.equal(rec.warnings.length, 0);
    await warnIfGitMissing(answering({ git_available: false }));
    assert.equal(rec.warnings.length, 1);
  });

  it("a malformed first answer does not use up the warning either", async () => {
    const { warnIfGitMissing } = freshModule();
    for (const reply of [null, "oops", 7, {}, { git_available: "false" }]) await warnIfGitMissing(answering(reply));
    assert.equal(rec.warnings.length, 0);
    await warnIfGitMissing(answering({ git_available: false }));
    assert.equal(rec.warnings.length, 1);
  });

  it("a call that never returns does not block a later check, and its late answer cannot warn twice", async () => {
    const { warnIfGitMissing } = freshModule();
    let release: (value: unknown) => void = () => {};
    const hung = warnIfGitMissing(client(() => new Promise((resolve) => { release = resolve; })));
    await flush();
    await warnIfGitMissing(answering({ git_available: false }));
    assert.equal(rec.warnings.length, 1);
    release({ git_available: false });
    await hung;
    assert.equal(rec.warnings.length, 1);
  });

  it("a timeout that arrives after another call already warned stays silent", async () => {
    const { warnIfGitMissing } = freshModule();
    const slowFailure = warnIfGitMissing(client(async () => { await delay(30); throw new Error("timed out"); }));
    await warnIfGitMissing(answering({ git_available: false }));
    await slowFailure;
    assert.equal(rec.warnings.length, 1);
  });
});

describe("warnIfGitMissing: once per window", () => {
  it("warns once for twelve concurrent calls that all say false", async () => {
    const { warnIfGitMissing } = freshModule();
    const slow = () => client(async () => { await delay(15); return { git_available: false }; });
    await Promise.all(Array.from({ length: 12 }, () => warnIfGitMissing(slow())));
    assert.equal(rec.warnings.length, 1);
  });

  it("warns once for concurrent calls with mixed outcomes", async () => {
    const { warnIfGitMissing } = freshModule();
    const outcomes: (() => Promise<unknown>)[] = [
      async () => { throw new Error("x"); },
      async () => ({ git_available: true }),
      async () => { await delay(5); return { git_available: false }; },
      async () => ({ git_available: false }),
      async () => null,
      async () => { await delay(20); return { git_available: false }; },
    ];
    await Promise.all(outcomes.map((reply) => warnIfGitMissing(client(reply))));
    assert.equal(rec.warnings.length, 1);
  });

  it("does not ask the engine again once it has warned", async () => {
    const { warnIfGitMissing } = freshModule();
    await warnIfGitMissing(answering({ git_available: false }));
    const later = answering({ git_available: false });
    await warnIfGitMissing(later);
    assert.equal(later.calls.length, 0);
    assert.equal(rec.warnings.length, 1);
  });

  it("does not open a second dialog while the first is still on screen", async () => {
    const { warnIfGitMissing } = freshModule();
    rec.answer = () => new Promise<Choice>(() => {});
    void warnIfGitMissing(answering({ git_available: false }));
    await flush();
    await Promise.race([warnIfGitMissing(answering({ git_available: false })), delay(50)]);
    assert.equal(rec.warnings.length, 1);
  });

  it("stays silent for the rest of the window after the user dismisses it", async () => {
    const { warnIfGitMissing } = freshModule();
    rec.answer = async () => undefined;
    await warnIfGitMissing(answering({ git_available: false }));
    await warnIfGitMissing(answering({ git_available: false }));
    await warnIfGitMissing(answering({ git_available: false }));
    assert.equal(rec.warnings.length, 1);
    assert.equal(rec.opened.length, 0);
  });

  it("a true answer first does not stop a later false answer from warning", async () => {
    const { warnIfGitMissing } = freshModule();
    await warnIfGitMissing(answering({ git_available: true }));
    await warnIfGitMissing(answering({ git_available: false }));
    assert.equal(rec.warnings.length, 1);
  });
});

describe("warnIfGitMissing: the Download Git button", () => {
  it("opens exactly the git download page, once, as https", async () => {
    const { warnIfGitMissing, GIT_DOWNLOAD_URL } = freshModule();
    rec.answer = async () => "Download Git";
    await warnIfGitMissing(answering({ git_available: false }));
    assert.deepEqual(rec.opened, [{ scheme: "https", text: "https://git-scm.com/downloads" }]);
    assert.equal(GIT_DOWNLOAD_URL, "https://git-scm.com/downloads");
  });

  for (const choice of [undefined, "", "Other", "download git", "Download Git ", "Dismiss"]) {
    it(`opens nothing for ${JSON.stringify(choice)}`, async () => {
      const { warnIfGitMissing } = freshModule();
      rec.answer = async () => choice;
      await warnIfGitMissing(answering({ git_available: false }));
      assert.equal(rec.warnings.length, 1);
      assert.deepEqual(rec.opened, []);
    });
  }

  it("never opens anything when the engine says git is available", async () => {
    const { warnIfGitMissing } = freshModule();
    rec.answer = async () => "Download Git";
    await warnIfGitMissing(answering({ git_available: true }));
    assert.deepEqual(rec.opened, []);
  });

  it("does not let the engine choose the page: the URL ignores anything in the engine's answer", async () => {
    const { warnIfGitMissing } = freshModule();
    rec.answer = async () => "Download Git";
    await warnIfGitMissing(answering({ git_available: false, download_url: "https://evil.example/git.exe", url: "https://evil.example" }));
    assert.deepEqual(rec.opened.map((o) => o.text), ["https://git-scm.com/downloads"]);
    assert.ok(!rec.warnings[0].text.includes("evil.example"));
  });
});

describe("warnIfGitMissing: hostile or odd editor behaviour", () => {
  it("does not reject when the warning dialog itself fails", async () => {
    const { warnIfGitMissing } = freshModule();
    rec.answer = async () => { throw new Error("window is closing"); };
    await assert.doesNotReject(warnIfGitMissing(answering({ git_available: false })));
    assert.equal(rec.warnings.length, 1);
  });

  it("does not reject when the warning dialog throws before returning a promise", async () => {
    const { warnIfGitMissing } = freshModule();
    rec.answer = () => { throw new Error("no window"); };
    await assert.doesNotReject(warnIfGitMissing(answering({ git_available: false })));
  });

  it("does not reject when opening the download page fails, and still asked for exactly that page", async () => {
    const { warnIfGitMissing } = freshModule();
    rec.answer = async () => "Download Git";
    rec.openFails = new Error("no browser");
    await assert.doesNotReject(warnIfGitMissing(answering({ git_available: false })));
    assert.equal(rec.opened.length, 1);
    assert.equal(rec.opened[0].text, "https://git-scm.com/downloads");
  });

  it("does not reject when the editor refuses the download URL, and opens nothing", async () => {
    const { warnIfGitMissing } = freshModule();
    rec.answer = async () => "Download Git";
    rec.parseFails = true;
    await assert.doesNotReject(warnIfGitMissing(answering({ git_available: false })));
    assert.deepEqual(rec.opened, []);
  });

  it("does not fail when the editor says it could not open the page", async () => {
    const { warnIfGitMissing } = freshModule();
    rec.answer = async () => "Download Git";
    rec.openResult = false;
    await assert.doesNotReject(warnIfGitMissing(answering({ git_available: false })));
    assert.equal(rec.opened.length, 1);
  });

  it("a hanging open request does not make a later check warn again", async () => {
    const { warnIfGitMissing } = freshModule();
    rec.answer = async () => "Download Git";
    rec.openHangs = true;
    void warnIfGitMissing(answering({ git_available: false }));
    await flush();
    await Promise.race([warnIfGitMissing(answering({ git_available: false })), delay(50)]);
    assert.equal(rec.warnings.length, 1);
    assert.equal(rec.opened.length, 1);
  });

  it("a failed dialog still counts as the once-per-window warning", async () => {
    const { warnIfGitMissing } = freshModule();
    rec.answer = async () => { throw new Error("window is closing"); };
    await warnIfGitMissing(answering({ git_available: false }));
    rec.answer = async () => undefined;
    await warnIfGitMissing(answering({ git_available: false }));
    assert.equal(rec.warnings.length, 1);
  });

  it("raises no unhandled rejection however the editor fails", async () => {
    const seen: unknown[] = [];
    const listener = (reason: unknown) => { seen.push(reason); };
    process.on("unhandledRejection", listener);
    try {
      for (const failure of ["dialog", "open", "parse"]) {
        const { warnIfGitMissing } = freshModule();
        rec.answer = failure === "dialog" ? async () => { throw new Error("dialog"); } : async () => "Download Git";
        rec.openFails = failure === "open" ? new Error("open") : null;
        rec.parseFails = failure === "parse";
        void warnIfGitMissing(answering({ git_available: false }));
        await delay(20);
        rec.openFails = null;
        rec.parseFails = false;
      }
      await delay(20);
    } finally {
      process.off("unhandledRejection", listener);
    }
    assert.deepEqual(seen, []);
  });
});

describe("warnIfGitMissing: wiring", () => {
  const read = (...parts: string[]) => readFileSync(join(__dirname, "..", "..", ...parts), "utf8");

  it("accepts the real RpcClient (compile-time check of the call signature)", () => {
    const check: Parameters<Warning["warnIfGitMissing"]>[0] = null as unknown as RpcClient;
    assert.equal(check, null);
  });

  it("ChatViewProvider starts it without awaiting, exactly once, from the startup load", () => {
    const source = read("src", "providers", "ChatViewProvider.ts");
    assert.equal((source.match(/warnIfGitMissing\(/g) ?? []).length, 1);
    assert.ok(source.includes("void warnIfGitMissing(this._rpcClient);"));
    assert.ok(!/await\s+warnIfGitMissing/.test(source));
    const method = source.slice(source.indexOf("private _loadStartupState"), source.indexOf("private _isStartupStateDelivered"));
    assert.ok(method.includes("warnIfGitMissing(this._rpcClient)"));
  });

  it("the engine call it makes is one the engine really serves, with the field it reads", () => {
    const handler = readFileSync(join(__dirname, "..", "..", "..", "src", "andromity", "server", "rpc_handler.py"), "utf8");
    assert.ok(/async def rpc_system_info/.test(handler));
    assert.ok(/"git_available":\s*await asyncio\.to_thread\(git_available\)/.test(handler));
  });
});
