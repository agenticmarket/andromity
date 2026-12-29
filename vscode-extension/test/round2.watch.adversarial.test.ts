// Second round for the review watcher. Timers run on their own monotonic time, as setTimeout does, so the
// wall clock can be moved without moving them.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GitHubError } from "../src/integrations/pullRequest/github.js";
import type { ReviewedPull, Review } from "../src/integrations/pullRequest/reviewFindings.js";
import { ReviewWatcher, type WatchedBranch } from "../src/integrations/pullRequest/reviewWatch.js";

const MIN = 60_000;
const START = Date.parse("2026-12-25T10:00:00Z");
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };

interface Pull { number: number; head: string; owner: string; reviews: Record<string, unknown>[]; open?: boolean }

function world(branches: WatchedBranch[] = [branch()]) {
  let mono = 0;
  let skew = 0;
  let id = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const repos: Record<string, Pull[]> = {};
  const failures: Record<string, () => GitHubError> = {};
  const calls: string[] = [];
  let gate: Promise<void> | null = null;
  const github = {
    async graphql(_query: string, vars: { owner: string; repo: string; head: string }) {
      const at = `${vars.owner}/${vars.repo}`;
      calls.push(at);
      const held = gate;
      gate = null;
      const failure = failures[at]?.();
      if (held) await held;
      if (failure) throw failure;
      const nodes = (repos[at] ?? []).filter((pull) => pull.head === vars.head && pull.open !== false).map((pull) => ({
        number: pull.number, headRefName: pull.head, isCrossRepository: false, headRepositoryOwner: { login: pull.owner }, reviews: { nodes: pull.reviews },
      }));
      return { repository: { pullRequests: { nodes: structuredClone(nodes) } } };
    },
    async repository(owner: string, repo: string) {
      return { owner, repo, defaultBranch: "main", isPrivate: false, canPush: true };
    },
  };
  const state = { focused: true };
  const notes: { pull: ReviewedPull; review: Review }[] = [];
  let store: unknown;
  const watcher = new ReviewWatcher({
    enabled: () => true,
    focused: () => state.focused,
    branches: async () => branches,
    github: async () => github as never,
    seen: { get: () => structuredClone(store), set: (value) => { store = structuredClone(value); } },
    notify: (pull, entry) => { notes.push({ pull, review: entry }); },
    now: () => START + mono + skew,
    setTimer: (run, ms) => { timers.set(++id, { at: mono + ms, run }); return id; },
    clearTimer: (timer) => { timers.delete(timer as number); },
  });
  return {
    watcher, repos, failures, calls, notes,
    hold() { let release!: () => void; gate = new Promise<void>((resolve) => { release = resolve; }); return release; },
    setClock(by: number) { skew += by; },
    /** A review stamped with GitHub's clock, which is the true time. */
    review(name: string) {
      return { id: name, state: "COMMENTED", submittedAt: new Date(START + mono).toISOString().replace(/\.\d{3}Z$/, "Z"), body: "Please look.", viewerDidAuthor: false, author: { login: "reviewer" }, comments: { nodes: [] } };
    },
    pull(at: string, extra: Partial<Pull> = {}) {
      const made: Pull = { number: 7, head: "feature", owner: at.split("/")[0], reviews: [], ...extra };
      (repos[at] ??= []).push(made);
      return made;
    },
    focus(on: boolean) { state.focused = on; watcher.focusChanged(); },
    async advance(ms: number) {
      const end = mono + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        mono = next[1].at;
        next[1].run();
        await flush();
      }
      mono = end;
      await flush();
    },
  };
}

function branch(extra: Partial<WatchedBranch> = {}): WatchedBranch {
  return { root: "/w/app", branch: "feature", commit: "c1", repos: [{ owner: "acme", repo: "app" }], localOwner: "acme", ...extra };
}

describe("the clock", () => {
  it("after the clock is set back three hours, a new review is still noticed within twenty minutes", async () => {
    const w = world();
    const pull = w.pull("acme/app");
    w.watcher.start();
    await w.advance(30_000);
    w.setClock(-180 * MIN);
    pull.reviews.push(w.review("PRR_1"));
    w.focus(false);
    w.focus(true);
    await w.advance(20 * MIN);
    assert.equal(w.notes.length, 1, "the next look was put off by as much as the clock moved");
  });

  it("a pull request opened while its branch is watched: a clock ten minutes fast does not swallow its review", async () => {
    const w = world();
    w.setClock(10 * MIN);
    w.watcher.start();
    await w.advance(3 * MIN);
    w.pull("acme/app").reviews.push(w.review("PRR_1"));
    await w.advance(20 * MIN);
    assert.equal(w.notes.length, 1);
  });
});

describe("one repository fails while another works", () => {
  it("an upstream remote GitHub won't show does not lose the review of the pull request on origin", async () => {
    const w = world([branch({ localOwner: "me", repos: [{ owner: "acme", repo: "gone" }, { owner: "me", repo: "app" }] })]);
    w.failures["acme/gone"] = () => new GitHubError("not_found", 200);
    w.watcher.start();
    await w.advance(30_000);
    await w.advance(5 * MIN);
    w.pull("me/app").reviews.push(w.review("PRR_1"));
    await w.advance(180 * MIN);
    assert.equal(w.notes.length, 1, "the first look never counted, so the review was later taken for an old one");
  });

  it("a repository that keeps timing out does not stop the window's other repository from being watched", async () => {
    const w = world([branch({ root: "/w/big", repos: [{ owner: "acme", repo: "big" }] }), branch()]);
    w.failures["acme/big"] = () => new GitHubError("timeout");
    const pull = w.pull("acme/app");
    w.watcher.start();
    await w.advance(30_000);
    pull.reviews.push(w.review("PRR_1"));
    await w.advance(120 * MIN);
    assert.ok(w.calls.includes("acme/app"), "the second repository was never asked");
  });
});

describe("guards", () => {
  it("guard: a review submitted while the pull request was closed is announced once after it reopens, older ones not", async () => {
    const w = world();
    const pull = w.pull("acme/app");
    pull.reviews.push(w.review("PRR_old"));
    w.watcher.start();
    await w.advance(30_000);
    pull.open = false;
    await w.advance(10 * MIN);
    pull.reviews.push(w.review("PRR_new"));
    pull.open = true;
    await w.advance(60 * MIN);
    assert.deepEqual(w.notes.map((note) => note.review.id), ["PRR_new"]);
  });

  it("guard: focus changing every three seconds for ten minutes makes no more than one request a minute", async () => {
    const w = world();
    w.pull("acme/app");
    w.watcher.start();
    for (let i = 0; i < 100; i++) {
      await w.advance(3000);
      w.focus(false);
      await w.advance(3000);
      w.focus(true);
    }
    assert.ok(w.calls.length >= 1 && w.calls.length <= 11, `${w.calls.length} requests in ten minutes`);
  });

  it("guard: a refusal that arrives after the account changed is not held against the new account", async () => {
    const w = world();
    w.pull("acme/app");
    let fail = true;
    w.failures["acme/app"] = (() => (fail ? new GitHubError("not_found", 200) : undefined)) as never;
    const release = w.hold();
    w.watcher.start();
    await w.advance(30_000);
    fail = false;
    w.watcher.accountChanged();
    release();
    await flush();
    await w.advance(3 * MIN);
    assert.equal(w.calls.length, 2);
  });
});
