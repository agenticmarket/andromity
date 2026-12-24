/* Notices a new review on the open pull request of the branch that is checked out. Free of VS Code so it can be
   driven directly. It only reads, never asks for a sign-in, and stays idle while the window is in the background. */

import { GitHubError, type GitHubClient } from "./github.js";
import type { RepoRef } from "./repoViewData.js";
import { BRANCH_REVIEWS_QUERY, readReviewedPulls, type Review, type ReviewedPull } from "./reviewFindings.js";

export interface WatchedBranch {
  /** The repository's folder. */
  root: string;
  branch: string;
  commit: string | null;
  /** Where its pull request can be, most likely first. */
  repos: RepoRef[];
  /** Owner of the remote the branch is pushed to, to tell it from a fork's branch of the same name. */
  localOwner: string | null;
}

export interface SeenStore {
  get(): unknown;
  set(value: Record<string, { ids: string[]; at: number }>): PromiseLike<void> | void;
}

export interface ReviewWatchDeps {
  enabled(): boolean;
  focused(): boolean;
  /** The branches to watch, or none when there is no repository on GitHub. */
  branches(): Promise<WatchedBranch[]>;
  /** A client for a sign-in that already exists. Must never prompt. */
  github(): Promise<GitHubClient | null>;
  seen: SeenStore;
  notify(pull: ReviewedPull, review: Review): void;
  now(): number;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

export const FIRST_CHECK_MS = 20_000;
/** Commits in quick succession don't bring checks closer together than this. */
export const MIN_GAP_MS = 60_000;
export const MIN_WAIT_MS = 2 * 60_000;
export const MAX_WAIT_MS = 15 * 60_000;
export const REFUSED_WAIT_MS = 60 * 60_000;
const BACKOFF = 1.5;
const MAX_BRANCHES = 3;
const MAX_PULLS_REMEMBERED = 100;
const MAX_IDS = 60;
const MAX_NOTICES = 3;
const BRANCH = /^[^\u0000-\u0020\u007f~^:?*[\\]{1,250}$/;

export class ReviewWatcher {
  private timer: unknown = null;
  private wait = MIN_WAIT_MS;
  private dueAt = 0;
  private running = false;
  private again = false;
  private disposed = false;
  /** When each branch was first watched here: older reviews were there before. */
  private readonly since = new Map<string, number>();
  private position = "";
  private lastLook = 0;
  private readonly parents = new Map<string, RepoRef | null>();

  constructor(private readonly deps: ReviewWatchDeps) {}

  start(): void {
    this.schedule(FIRST_CHECK_MS);
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  /** The window came to the front: check when one is due, otherwise wait for it. */
  focusChanged(): void {
    if (this.disposed) return;
    if (!this.deps.focused()) return this.cancel();
    if (this.timer === null) this.schedule(Math.max(1000, this.dueAt - this.deps.now()));
  }

  /** Another branch, a new commit, a sign-in or a changed setting: start again from the shortest wait. */
  changed(): void {
    if (this.disposed) return;
    this.wait = MIN_WAIT_MS;
    this.schedule(Math.max(FIRST_CHECK_MS, this.lastLook + MIN_GAP_MS - this.deps.now()));
  }

  private cancel(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }

  private schedule(ms: number): void {
    this.cancel();
    if (this.disposed) return;
    this.dueAt = this.deps.now() + ms;
    if (!this.deps.focused()) return;
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      void this.check();
    }, ms);
  }

  async check(): Promise<void> {
    if (this.disposed) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    let next = MAX_WAIT_MS;
    try {
      next = await this.look();
    } catch (error) {
      next = this.afterError(error);
    } finally {
      this.running = false;
    }
    if (this.again) {
      this.again = false;
      next = Math.min(next, MIN_WAIT_MS);
    }
    this.schedule(next);
  }

  private afterError(error: unknown): number {
    if (error instanceof GitHubError) {
      if (error.kind === "rate_limited") {
        const until = (error.resetAt ?? 0) - this.deps.now();
        return Math.min(REFUSED_WAIT_MS, Math.max(MAX_WAIT_MS, until + 5000));
      }
      if (["unauthorized", "sso", "forbidden", "not_found", "oauth_restricted", "invalid"].includes(error.kind)) return REFUSED_WAIT_MS;
    }
    return this.longer();
  }

  private longer(): number {
    const now = this.wait;
    this.wait = Math.min(MAX_WAIT_MS, Math.round(this.wait * BACKOFF));
    return now;
  }

  /** One look at GitHub. Returns how long to wait for the next one. */
  private async look(): Promise<number> {
    if (!this.deps.enabled() || !this.deps.focused()) return MAX_WAIT_MS;
    const branches = (await this.deps.branches()).filter((entry) => BRANCH.test(entry.branch)).slice(0, MAX_BRANCHES);
    if (!branches.length) return MAX_WAIT_MS;
    const position = branches.map((entry) => `${entry.root}\n${entry.branch}\n${entry.commit ?? ""}`).join("\n\n");
    if (position !== this.position) this.wait = MIN_WAIT_MS;
    this.position = position;
    const github = await this.deps.github();
    if (!github) return MAX_WAIT_MS;
    const now = this.deps.now();
    this.lastLook = now;
    for (const entry of branches) {
      const key = `${entry.root}\n${entry.branch}`;
      if (!this.since.has(key)) this.since.set(key, now);
    }
    let failure: unknown = null;
    for (const entry of branches) {
      try {
        const pull = await this.pullOf(github, entry);
        if (pull) await this.report(pull, this.since.get(`${entry.root}\n${entry.branch}`) ?? now);
      } catch (error) {
        failure = failure ?? error;
        if (error instanceof GitHubError && ["rate_limited", "unauthorized", "network", "timeout"].includes(error.kind)) break;
      }
    }
    if (failure) return this.afterError(failure);
    return this.longer();
  }

  private async pullOf(github: GitHubClient, entry: WatchedBranch): Promise<ReviewedPull | null> {
    let failure: unknown = null;
    const repos = entry.repos.slice(0, 2);
    for (let i = 0; i < repos.length; i++) {
      const repo = repos[i];
      if (this.disposed || !this.deps.enabled()) return null;
      try {
        const pulls = readReviewedPulls(await github.graphql(BRANCH_REVIEWS_QUERY, { owner: repo.owner, repo: repo.repo, head: entry.branch }), repo);
        const match = pulls.find((pull) => pull.headRef === entry.branch
          && (!pull.crossRepository || (!!entry.localOwner && pull.headOwner?.toLowerCase() === entry.localOwner.toLowerCase())));
        if (match) return match;
        if (entry.repos.length === 1 && i === 0) {
          const parent = await this.parentOf(github, repo);
          if (parent) repos.push(parent);
        }
      } catch (error) {
        if (!(error instanceof GitHubError) || !["not_found", "forbidden"].includes(error.kind)) throw error;
        failure = error;
      }
    }
    if (failure) throw failure;
    return null;
  }

  /** The repository a fork was made from, asked once: its pull requests are opened there. */
  private async parentOf(github: GitHubClient, repo: RepoRef): Promise<RepoRef | null> {
    const key = `${repo.owner}/${repo.repo}`.toLowerCase();
    const known = this.parents.get(key);
    if (known !== undefined) return known;
    const { parent } = await github.repository(repo.owner, repo.repo);
    const found = parent ? { owner: parent.owner, repo: parent.repo } : null;
    this.parents.set(key, found);
    return found;
  }

  private remembered(): Record<string, { ids: string[]; at: number }> {
    const raw = this.deps.seen.get();
    const result: Record<string, { ids: string[]; at: number }> = Object.create(null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      const entry = value as { ids?: unknown; at?: unknown } | null;
      if (!entry || !Array.isArray(entry.ids) || typeof entry.at !== "number") continue;
      result[key] = { ids: entry.ids.filter((id): id is string => typeof id === "string"), at: entry.at };
    }
    return result;
  }

  private async report(pull: ReviewedPull, since: number): Promise<void> {
    const key = `${pull.owner}/${pull.repo}#${pull.number}`.toLowerCase();
    const store = this.remembered();
    const known = new Set(store[key]?.ids ?? []);
    const unseen = pull.reviews.filter((review) => !known.has(review.id));
    if (!unseen.length) return;
    const fresh = unseen.filter((review) => !review.mine && !review.repliesOnly && Date.parse(review.submittedAt) >= since);
    // Written down first, so a second window or a failure further on can't show the same review twice.
    store[key] = { ids: [...known, ...unseen.map((review) => review.id)].slice(-MAX_IDS), at: this.deps.now() };
    const kept = Object.entries(store).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_PULLS_REMEMBERED);
    await this.deps.seen.set(Object.fromEntries(kept));
    if (this.disposed || !this.deps.enabled()) return;
    if (fresh.length) this.wait = MIN_WAIT_MS;
    for (const review of fresh.slice(-MAX_NOTICES)) this.deps.notify(pull, review);
  }
}
