// Adversarial tests for the review watcher: fake clock, fake timers, a scripted GitHub.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GitHubError } from "../src/integrations/pullRequest/github.js";
import type { ReviewedPull, Review } from "../src/integrations/pullRequest/reviewFindings.js";
import { MAX_WAIT_MS, MIN_WAIT_MS, ReviewWatcher, type WatchedBranch } from "../src/integrations/pullRequest/reviewWatch.js";

const MIN = 60_000;
const START = Date.parse("2026-12-25T10:00:00Z");

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };

class Clock {
  t = START;
  private id = 0;
  readonly timers = new Map<number, { at: number; run: () => void }>();
  now = () => this.t;
  set = (run: () => void, ms: number) => { this.timers.set(++this.id, { at: this.t + ms, run }); return this.id; };
  clear = (id: unknown) => { this.timers.delete(id as number); };
  async advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      const next = [...this.timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].at;
      next[1].run();
      await flush();
    }
    this.t = end;
    await flush();
  }
}

interface Pull { number: number; head: string; owner: string; cross?: boolean; reviews: Record<string, unknown>[] }

class FakeGitHub {
  calls: string[] = [];
  repos: Record<string, Pull[]> = {};
  parents: Record<string, { owner: string; repo: string }> = {};
  failWith: unknown = null;
  private gate: Promise<void> | null = null;

  hold() {
    let release!: () => void;
    let fail!: (error: unknown) => void;
    this.gate = new Promise<void>((resolve, reject) => { release = resolve; fail = reject; });
    return { release, fail };
  }

  async graphql(query: string, vars: { owner: string; repo: string; head: string }) {
    this.calls.push(`${vars.owner}/${vars.repo}`);
    const gate = this.gate;
    this.gate = null;
    if (gate) await gate;
    if (this.failWith) throw this.failWith;
    const first = Number(/pullRequests\([^)]*first: (\d+)/.exec(query)?.[1] ?? 100);
    const nodes = (this.repos[`${vars.owner}/${vars.repo}`] ?? []).filter((pull) => pull.head === vars.head).slice(0, first).map((pull) => ({
      number: pull.number, headRefName: pull.head, isCrossRepository: pull.cross === true, headRepositoryOwner: { login: pull.owner },
      reviews: { nodes: pull.reviews },
    }));
    return { repository: { pullRequests: { nodes: structuredClone(nodes) } } };
  }

  async repository(owner: string, repo: string) {
    this.calls.push(`REST ${owner}/${repo}`);
    return { owner, repo, defaultBranch: "main", isPrivate: false, canPush: true, parent: this.parents[`${owner}/${repo}`] };
  }
}

const review = (id: string, submitted: number, extra: Record<string, unknown> = {}) => ({
  id, state: "COMMENTED", submittedAt: new Date(submitted).toISOString().replace(/\.\d{3}Z$/, "Z"), body: "Please look.", viewerDidAuthor: false,
  author: { login: "reviewer" }, comments: { nodes: [] }, ...extra,
});

const branch = (extra: Partial<WatchedBranch> = {}): WatchedBranch => ({
  root: "/w/app", branch: "feature", commit: "c1", repos: [{ owner: "acme", repo: "app" }], localOwner: "acme", ...extra,
});

/** Storage shared by all windows of one machine. */
class Store {
  value: unknown = undefined;
  write: (value: unknown) => PromiseLike<void> | void = (value) => { this.value = value; };
  get = () => structuredClone(this.value);
  set = (value: unknown) => this.write(structuredClone(value));
}

function world(options: { clock?: Clock; github?: FakeGitHub; store?: Store; branches?: WatchedBranch[] } = {}) {
  const clock = options.clock ?? new Clock();
  const github = options.github ?? new FakeGitHub();
  const store = options.store ?? new Store();
  const state = { enabled: true, focused: true, signedIn: true, branches: options.branches ?? [branch()] };
  const notes: { pull: ReviewedPull; review: Review }[] = [];
  const watcher = new ReviewWatcher({
    enabled: () => state.enabled,
    focused: () => state.focused,
    branches: async () => state.branches,
    github: async () => (state.signedIn ? github as never : null),
    seen: store,
    notify: (pull, entry) => { notes.push({ pull, review: entry }); },
    now: clock.now,
    setTimer: clock.set,
    clearTimer: clock.clear,
  });
  const focus = (on: boolean) => { state.focused = on; watcher.focusChanged(); };
  return { clock, github, store, state, notes, watcher, focus };
}

const openPull = (github: FakeGitHub, extra: Partial<Pull> = {}, at = "acme/app") => {
  const pull: Pull = { number: 7, head: "feature", owner: "acme", reviews: [], ...extra };
  (github.repos[at] ??= []).push(pull);
  return pull;
};

/** Starts the watcher, lets its first check pass, then posts a review. */
async function watching(w: ReturnType<typeof world>, pull: Pull) {
  w.watcher.start();
  await w.clock.advance(30_000);
  pull.reviews.push(review("PRR_1", w.clock.t));
}

describe("requests that are running when the window changes", () => {
  it("losing focus while a request is running does not lead to a notification", async () => {
    const w = world();
    await watching(w, openPull(w.github));
    const held = w.github.hold();
    await w.clock.advance(3 * MIN);
    w.focus(false);
    held.release();
    await flush();
    assert.equal(w.notes.length, 0, "notified from a window that had already lost focus");
    w.focus(true);
    await w.clock.advance(20 * MIN);
    assert.equal(w.notes.length, 1);
  });

  it("losing focus stops the requests for the window's other repositories", async () => {
    const w = world({ branches: [branch(), branch({ root: "/w/api", repos: [{ owner: "acme", repo: "api" }] })] });
    openPull(w.github);
    openPull(w.github, {}, "acme/api");
    const held = w.github.hold();
    w.watcher.start();
    await w.clock.advance(30_000);
    w.focus(false);
    held.release();
    await flush();
    assert.deepEqual(w.github.calls, ["acme/app"], "GitHub was asked while the window was in the background");
  });

  it("guard: disposing or turning the setting off during a request leaves no notification and, when disposed, no timer", async () => {
    for (const stop of ["dispose", "off"] as const) {
      const w = world();
      await watching(w, openPull(w.github));
      const held = w.github.hold();
      await w.clock.advance(3 * MIN);
      if (stop === "dispose") w.watcher.dispose();
      else { w.state.enabled = false; w.watcher.changed(); }
      held.release();
      await w.clock.advance(60 * MIN);
      assert.equal(w.notes.length, 0, stop);
      if (stop === "dispose") assert.equal(w.clock.timers.size, 0);
    }
  });

  it("guard: overlapping checks give one notification", async () => {
    const w = world();
    await watching(w, openPull(w.github));
    const held = w.github.hold();
    await w.clock.advance(3 * MIN);
    const second = w.watcher.check();
    held.release();
    await second;
    await w.clock.advance(20 * MIN);
    assert.equal(w.notes.length, 1);
  });
});

describe("rate limits", () => {
  const limited = (clock: Clock) => new GitHubError("rate_limited", 403, null, clock.t + 30 * MIN);

  it("a commit does not cut a rate limit short", async () => {
    const w = world();
    openPull(w.github);
    w.github.failWith = limited(w.clock);
    w.watcher.start();
    await w.clock.advance(30_000);
    assert.equal(w.github.calls.length, 1);
    w.state.branches = [branch({ commit: "c2" })];
    w.watcher.changed();
    await w.clock.advance(5 * MIN);
    assert.equal(w.github.calls.length, 1, "asked again before the limit's reset time");
  });

  it("switching away and back while a request is running does not cut a rate limit short", async () => {
    const w = world();
    openPull(w.github);
    const held = w.github.hold();
    w.watcher.start();
    await w.clock.advance(30_000);
    w.focus(false);
    w.focus(true);
    await w.clock.advance(2000);
    const error = limited(w.clock);
    w.github.failWith = error;
    held.fail(error);
    await flush();
    await w.clock.advance(5 * MIN);
    assert.equal(w.github.calls.length, 1, "asked again before the limit's reset time");
  });

  it("guard: without other events the reset time is waited for, and quiet checks back off to the longest wait", async () => {
    const w = world();
    openPull(w.github);
    w.github.failWith = limited(w.clock);
    w.watcher.start();
    await w.clock.advance(29 * MIN);
    assert.equal(w.github.calls.length, 1);
    w.github.failWith = null;
    await w.clock.advance(3 * 60 * MIN);
    const before = w.github.calls.length;
    await w.clock.advance(MAX_WAIT_MS - 1);
    assert.ok(w.github.calls.length - before <= 1, "faster than the longest wait after a long quiet time");
    assert.ok(MIN_WAIT_MS >= 2 * MIN);
  });
});

describe("whose pull request", () => {
  it("the parent's own branch with the same name is not the fork's branch", async () => {
    const w = world({ branches: [branch({ branch: "dev", localOwner: "me", repos: [{ owner: "acme", repo: "app" }, { owner: "me", repo: "app" }] })] });
    await watching(w, openPull(w.github, { head: "dev", owner: "acme", cross: false }));
    await w.clock.advance(20 * MIN);
    assert.deepEqual(w.notes.map((n) => n.pull.number), [], "notified about a release pull request that is not this branch's");
  });

  it("the same, when the fork has only origin and the parent is looked up", async () => {
    const w = world({ branches: [branch({ branch: "dev", localOwner: "me", repos: [{ owner: "me", repo: "app" }] })] });
    w.github.parents["me/app"] = { owner: "acme", repo: "app" };
    await watching(w, openPull(w.github, { head: "dev", owner: "acme", cross: false }));
    await w.clock.advance(20 * MIN);
    assert.deepEqual(w.notes.map((n) => n.pull.number), []);
  });

  it("the fork's pull request is found when five other forks use the same branch name", async () => {
    const w = world({ branches: [branch({ branch: "patch-1", localOwner: "me", repos: [{ owner: "acme", repo: "app" }] })] });
    for (let i = 1; i <= 5; i++) openPull(w.github, { number: i, head: "patch-1", owner: `other${i}`, cross: true });
    await watching(w, openPull(w.github, { number: 9, head: "patch-1", owner: "me", cross: true }));
    await w.clock.advance(20 * MIN);
    assert.deepEqual(w.notes.map((n) => n.pull.number), [9]);
  });

  it("guard: someone else's fork with the same branch name is never taken", async () => {
    const w = world({ branches: [branch({ localOwner: "me", repos: [{ owner: "acme", repo: "app" }] })] });
    await watching(w, openPull(w.github, { owner: "mallory", cross: true }));
    await w.clock.advance(20 * MIN);
    assert.equal(w.notes.length, 0);
  });
});

describe("one notification per review", () => {
  it("a second window that started later does not swallow the first window's review", async () => {
    const first = world();
    const pull = openPull(first.github);
    first.watcher.start();
    await first.clock.advance(30_000);
    first.focus(false);
    await first.clock.advance(5 * MIN);
    pull.reviews.push(review("PRR_1", first.clock.t));
    await first.clock.advance(MIN);
    const second = world({ clock: first.clock, github: first.github, store: first.store });
    second.watcher.start();
    await first.clock.advance(MIN);
    second.focus(false);
    first.focus(true);
    await first.clock.advance(20 * MIN);
    assert.equal(first.notes.length + second.notes.length, 1, "the review that arrived while the first window watched was never shown");
  });

  it("a storage write that fails to persist does not lose the notification", async () => {
    const w = world();
    await watching(w, openPull(w.github));
    // VS Code's Memento holds the new value in memory even when saving it fails.
    w.store.write = (value) => { w.store.value = value; return Promise.reject(new Error("disk full")); };
    await w.clock.advance(60 * MIN);
    assert.equal(w.notes.length, 1);
  });

  it("guard: a slow storage write, reload, branch switching and an edited review give one notification", async () => {
    const w = world();
    const pull = openPull(w.github);
    await watching(w, pull);
    w.store.write = async (value) => { w.store.value = value; await flush(); };
    await w.clock.advance(3 * MIN);
    pull.reviews[0].body = "Edited.";
    for (const name of ["main", "feature", "main", "feature"]) {
      w.state.branches = [branch({ branch: name })];
      w.watcher.changed();
      await w.clock.advance(2 * MIN);
    }
    w.watcher.dispose();
    const reloaded = world({ clock: w.clock, github: w.github, store: w.store });
    reloaded.watcher.start();
    await w.clock.advance(20 * MIN);
    assert.equal(w.notes.length + reloaded.notes.length, 1);
  });

  it("guard: own, reply-only, pending, dismissed and earlier reviews are not announced", async () => {
    const w = world();
    const pull = openPull(w.github);
    pull.reviews.push(review("PRR_old", START - MIN));
    w.watcher.start();
    await w.clock.advance(30_000);
    const now = w.clock.t;
    pull.reviews.push(
      review("PRR_mine", now, { viewerDidAuthor: true }),
      review("PRR_reply", now, { body: "", comments: { nodes: [{ path: "a", line: 1, body: "ok", replyTo: { id: "PRRC_1" } }] } }),
      review("PRR_pending", now, { state: "PENDING", submittedAt: null }),
      review("PRR_dismissed", now, { state: "DISMISSED" }),
    );
    await w.clock.advance(30 * MIN);
    assert.deepEqual(w.notes.map((n) => n.review.id), []);
  });

  it("guard: signed out or switched off, GitHub is not asked", async () => {
    for (const off of ["signedIn", "enabled", "focused"] as const) {
      const w = world();
      openPull(w.github);
      w.state[off] = false;
      w.watcher.start();
      await w.clock.advance(60 * MIN);
      assert.deepEqual(w.github.calls, [], off);
    }
  });
});

describe("what was there before watching, when the local clock is off", () => {
  it("a slow local clock does not announce a review submitted before watching began", async () => {
    const w = world();
    const skew = 10 * MIN;
    const pull = openPull(w.github);
    pull.reviews.push(review("PRR_before", w.clock.t + skew - 5 * MIN));
    w.watcher.start();
    await w.clock.advance(30_000);
    assert.equal(w.notes.length, 0);
  });

  it("a fast local clock does not swallow a review submitted after watching began", async () => {
    const w = world();
    const skew = 10 * MIN;
    const pull = openPull(w.github);
    w.watcher.start();
    await w.clock.advance(30_000);
    await w.clock.advance(MIN);
    pull.reviews.push(review("PRR_after", w.clock.t - skew));
    await w.clock.advance(20 * MIN);
    assert.equal(w.notes.length, 1);
  });
});
