// Adversarial tests for the VS Code side of review notifications and for offering the fix prompt.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { installVscodeStub, resetState, state, vscodeStub } from "./helpers/prVscodeStub.js";

installVscodeStub();
const windowState = { focused: true };
const shown: { text: string; items: string[] }[] = [];
let click: ((choice: string | undefined) => void) | null = null;
Object.assign(vscodeStub.window, {
  state: windowState,
  onDidChangeWindowState: () => ({ dispose() {} }),
  showInformationMessage: (text: string, ...items: string[]) => {
    shown.push({ text, items });
    if (!items.length) return Promise.resolve(undefined);
    return new Promise((resolve) => { click = resolve; });
  },
});
Object.assign(vscodeStub.authentication, { onDidChangeSessions: () => ({ dispose() {} }) });
const { watchForReviews } = require("../src/integrations/pullRequest/reviewNotifications.js") as typeof import("../src/integrations/pullRequest/reviewNotifications.js");
const { RepoViewController } = require("../src/panels/repoView/repoViewController.js") as typeof import("../src/panels/repoView/repoViewController.js");
const data = require("../src/integrations/pullRequest/repoViewData.js") as typeof import("../src/integrations/pullRequest/repoViewData.js");

const MIN = 60_000;
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve)); };

const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, now: Date.now, fetch: globalThis.fetch };
let t = 0;
let ids = 0;
const timers = new Map<number, { at: number; run: () => void }>();

async function advance(ms: number) {
  const end = t + ms;
  for (;;) {
    const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (!next) break;
    timers.delete(next[0]);
    t = next[1].at;
    next[1].run();
    await flush();
  }
  t = end;
  await flush();
}

interface Pull { number: number; head: string; owner: string; cross?: boolean; reviews: Record<string, unknown>[] }
let pulls: Record<string, Pull[]> = {};
let requests: string[] = [];
let disposables: { dispose(): unknown }[] = [];

beforeEach(() => {
  resetState();
  shown.length = 0;
  click = null;
  windowState.focused = true;
  pulls = {};
  requests = [];
  timers.clear();
  t = Date.parse("2026-12-25T10:00:00Z");
  state.session = { accessToken: "gho_test", account: { label: "ada", id: "1" }, scopes: ["repo"] };
  globalThis.setTimeout = ((run: () => void, ms: number) => { timers.set(++ids, { at: t + ms, run }); return ids; }) as never;
  globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as never;
  Date.now = () => t;
  globalThis.fetch = (async (input: unknown, init: { body?: string }) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.github.com") throw new Error("blocked");
    requests.push(url.pathname);
    let body: unknown;
    if (url.pathname === "/graphql") {
      const vars = JSON.parse(init.body!).variables;
      const nodes = (pulls[`${vars.owner}/${vars.repo}`] ?? []).filter((pull) => pull.head === vars.head).map((pull) => ({
        number: pull.number, headRefName: pull.head, isCrossRepository: pull.cross === true, headRepositoryOwner: { login: pull.owner }, reviews: { nodes: pull.reviews },
      }));
      body = { data: { repository: { pullRequests: { nodes } } } };
    } else {
      const [, , owner, repo] = url.pathname.split("/");
      body = { owner: { login: owner }, name: repo, default_branch: "main" };
    }
    return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
  }) as never;
});

afterEach(() => {
  while (disposables.length) disposables.pop()!.dispose();
  globalThis.setTimeout = real.setTimeout;
  globalThis.clearTimeout = real.clearTimeout;
  Date.now = real.now;
  globalThis.fetch = real.fetch;
});

function gitRepo(root: string, remotes: Record<string, string>, head: string, upstream?: { remote: string; name: string }) {
  return {
    rootUri: { fsPath: root },
    state: {
      HEAD: { name: head, commit: "c1", upstream } as { name: string; commit: string; upstream?: { remote: string; name: string } },
      remotes: Object.entries(remotes).map(([name, full]) => ({ name, fetchUrl: `https://github.com/${full}.git` })),
      indexChanges: [],
    },
  };
}

function start(repositories: ReturnType<typeof gitRepo>[]) {
  const exports = { enabled: true, getAPI: () => ({ repositories }) };
  state.gitExtension = { isActive: true, exports, activate: async () => exports };
  const offered: string[] = [];
  const opened: unknown[] = [];
  const memory = new Map<string, unknown>();
  const context = { globalState: { get: (key: string) => memory.get(key), update: async (key: string, value: unknown) => { memory.set(key, value); } } };
  disposables.push(watchForReviews(context as never, {
    host: { offerPrompt: async (prompt: string) => { offered.push(prompt); return true; } } as never,
    show: (target) => { opened.push(target); },
  }));
  return { offered, opened };
}

const addPull = (at: string, extra: Partial<Pull> = {}) => {
  const pull: Pull = { number: 7, head: "feature", owner: at.split("/")[0], reviews: [], ...extra };
  (pulls[at] ??= []).push(pull);
  return pull;
};

const post = (pull: Pull, body = "**High**: the token is logged.") => pull.reviews.push({
  id: `PRR_${pull.reviews.length + 1}`, state: "COMMENTED", submittedAt: new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z"), body: "", viewerDidAuthor: false,
  author: { login: "reviewer" }, comments: { nodes: [{ path: "a.ts", line: 1, originalLine: 1, body, replyTo: null }] },
});

describe("watchForReviews", () => {
  it("Fix is not offered when the pull request's repository moved on, although another repository has a branch of that name", async () => {
    const api = gitRepo("/w/api", { origin: "acme/api" }, "dev");
    const web = gitRepo("/w/web", { origin: "acme/web" }, "dev");
    const pull = addPull("acme/api", { head: "dev" });
    const { offered } = start([api, web]);
    await advance(30_000);
    post(pull);
    await advance(3 * MIN);
    assert.equal(shown.length, 1);
    api.state.HEAD = { name: "main", commit: "c9" };
    click!("Fix with Andromity");
    await flush();
    assert.equal(offered.length, 0, "findings of acme/api offered while its branch is not checked out");
  });

  it("a fork branch that tracks the parent's main still gets its pull request's reviews", async () => {
    const repo = gitRepo("/w/app", { upstream: "acme/app", origin: "me/app" }, "feature", { remote: "upstream", name: "main" });
    const pull = addPull("acme/app", { owner: "me", cross: true });
    start([repo]);
    await advance(30_000);
    post(pull);
    await advance(20 * MIN);
    assert.equal(shown.length, 1, "started with: git switch -c feature upstream/main, then pushed to origin");
  });

  it("guard: a fork branch pushed to origin gets its pull request's reviews", async () => {
    const repo = gitRepo("/w/app", { upstream: "acme/app", origin: "me/app" }, "feature", { remote: "origin", name: "feature" });
    const pull = addPull("acme/app", { owner: "me", cross: true });
    start([repo]);
    await advance(30_000);
    post(pull);
    await advance(20 * MIN);
    assert.equal(shown.length, 1);
  });

  it("guard: GitHub text is not in the notification, sign-in is only ever silent, and Fix only offers the prompt", async () => {
    const pull = addPull("acme/app");
    const { offered } = start([gitRepo("/w/app", { origin: "acme/app" }, "feature")]);
    await advance(30_000);
    post(pull, "**High**: <evil> click https://evil.example");
    await advance(3 * MIN);
    assert.equal(shown[0].text, "Review finished on pull request #7: 1 High");
    assert.deepEqual(shown[0].items, ["Fix with Andromity", "Show"]);
    click!("Fix with Andromity");
    await flush();
    assert.equal(offered.length, 1);
    assert.equal(state.commands.length, 0);
    assert.ok(state.sessionRequests.length > 0);
    for (const request of state.sessionRequests) assert.deepEqual(request.options, { silent: true });
  });

  it("guard: after switching branch, Fix says to check it out again and offers nothing", async () => {
    const repo = gitRepo("/w/app", { origin: "acme/app" }, "feature");
    const pull = addPull("acme/app");
    const { offered } = start([repo]);
    await advance(30_000);
    post(pull);
    await advance(3 * MIN);
    repo.state.HEAD = { name: "main", commit: "c9" };
    click!("Fix with Andromity");
    await flush();
    assert.equal(offered.length, 0);
    assert.match(shown[1].text, /Check out the branch of pull request #7/);
  });

  it("guard: air-gap mode, the setting off or a signed-out window send nothing; dispose leaves no timer", async () => {
    for (const config of [{ "airGap.enabled": true }, { "pullRequest.reviewNotifications": false }, null]) {
      state.config = { andromity: config ?? {} };
      if (!config) state.session = null;
      addPull("acme/app");
      start([gitRepo("/w/app", { origin: "acme/app" }, "feature")]);
      await advance(60 * MIN);
      assert.deepEqual(requests, []);
      while (disposables.length) disposables.pop()!.dispose();
      assert.equal(timers.size, 0);
    }
  });
});

describe("the pull request view's Fix", () => {
  /** Opens the view on `feature`, checks out `later`, comes back to the view and presses Fix. */
  async function fixAfter(later: string) {
    let checkedOut = "feature";
    let now = 0;
    const offered: string[] = [];
    const node = {
      __typename: "PullRequest", number: 7, url: "https://github.com/acme/app/pull/7", title: "t", state: "OPEN", isDraft: false, headRefName: "feature",
      isCrossRepository: false, headRepositoryOwner: { login: "acme" }, author: { login: "ada" },
    };
    const client = {
      viewer: async () => "ada",
      repository: async () => ({ owner: "acme", repo: "app" }),
      graphql: async (query: string) => {
        if (query === data.COUNT_QUERY) return { search: { issueCount: 1 } };
        if (query === data.SEARCH_QUERY) return { search: { issueCount: 1, pageInfo: { hasNextPage: false }, nodes: [node] } };
        if (query === data.BRANCH_QUERY) return { repository: { pullRequests: { nodes: [node] } } };
        return { repository: { pullRequest: { ...node, reviewThreads: { nodes: [{ id: "PRRT_1", path: "a.ts", line: 1, comments: { nodes: [{ author: { login: "reviewer" }, body: "Bug." }] } }] } } } };
      },
    };
    const controller = new RepoViewController({
      post: () => {},
      github: async () => client as never,
      repositories: async () => [{ owner: "acme", repo: "app", label: "acme/app", root: "/w/app", branch: checkedOut, localOwner: "acme" }],
      pickRepository: async () => null,
      host: { offerPrompt: async (prompt: string) => { offered.push(prompt); return true; } } as never,
      startReview: async () => {},
      errorText: () => "",
      airGap: () => false,
      openExternal: async () => {},
      copy: async () => {},
      notify: () => {},
      track: () => {},
      now: () => now,
    });
    await controller.start();
    checkedOut = later;
    now = 5 * MIN;
    await controller.returned();
    await controller.fix(7, ["PRRT_1"]);
    return offered.length;
  }

  it("guard: is offered while the pull request's branch stays checked out", async () => {
    assert.equal(await fixAfter("feature"), 1);
  });

  it("is not offered after another branch was checked out and the view came back", async () => {
    assert.equal(await fixAfter("main"), 0, "the view still thinks the pull request's branch is checked out");
  });
});
