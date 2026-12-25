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
  /** Reviews already announced, shared by all windows. */
  seen: SeenStore;
  notify(pull: ReviewedPull, review: Review, branch: WatchedBranch): void;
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
/** How far this computer's clock may be from GitHub's. */
const CLOCK_TOLERANCE_MS = 10 * 60_000;
const BACKOFF = 1.5;
const MAX_BRANCHES = 3;
const MAX_PULLS_REMEMBERED = 100;
const MAX_IDS = 60;
const MAX_NOTICES = 3;
const BRANCH = /^[^\u0000-\u0020\u007f~^:?*[\\]{1,250}$/;

const branchKey = (entry: WatchedBranch) => `${entry.root}\n${entry.branch}`;

export class ReviewWatcher {
  private timer: unknown = null;
  private wait = MIN_WAIT_MS;
  private dueAt = 0;
  private delay = 0;
  private running = false;
  private again = false;
  private disposed = false;
  private position = "";
  private lastLook = Number.NEGATIVE_INFINITY;
  /** Counts sign-in changes, so an answer to the previous account is not held against the next one. */
  private account = 0;
  private limitedUntil = 0;
  private signInRefusedUntil = 0;
  /** Repository folders GitHub refused to show, and until when they are left alone. */
  private readonly refused = new Map<string, number>();
  /** When each branch was first looked at. Reviews found by that look were there before. */
  private readonly firstLook = new Map<string, number>();
  /** Reviews this window has dealt with, by pull request. */
  private readonly known = new Map<string, Set<string>>();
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
    // Never longer than first planned: the clock may have been set back.
    if (this.timer === null && !this.running) this.schedule(Math.max(1000, Math.min(this.delay, this.dueAt - this.deps.now())));
  }

  /** Another branch, a new commit or a changed setting: start again from the shortest wait. */
  changed(): void {
    if (this.disposed) return;
    this.wait = MIN_WAIT_MS;
    if (this.running) {
      this.again = true;
      return;
    }
    const wait = Math.max(FIRST_CHECK_MS, this.untilNextLook());
    // A look that is due sooner stays: steady commits must not keep putting it off.
    if (this.timer === null || this.dueAt - this.deps.now() > wait) this.schedule(wait);
  }

  /** Someone signed in or out of GitHub: earlier refusals no longer count. */
  accountChanged(): void {
    this.account++;
    this.signInRefusedUntil = 0;
    this.refused.clear();
    this.changed();
  }

  private cancel(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }

  private untilNextLook(): number {
    return Math.min(MIN_GAP_MS, this.lastLook + MIN_GAP_MS - this.deps.now());
  }

  private schedule(ms: number): void {
    this.cancel();
    if (this.disposed) return;
    const now = this.deps.now();
    const delay = Math.max(ms, Math.min(REFUSED_WAIT_MS, Math.max(this.limitedUntil, this.signInRefusedUntil) - now));
    this.delay = delay;
    this.dueAt = now + delay;
    if (!this.deps.focused()) return;
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      void this.check();
    }, delay);
  }

  async check(): Promise<void> {
    if (this.disposed) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    this.again = false;
    let next: number;
    try {
      next = await this.look();
    } catch {
      next = this.longer();
    } finally {
      this.running = false;
    }
    this.schedule(this.again ? Math.min(next, MIN_WAIT_MS) : next);
  }

  private mayAsk(): boolean {
    return !this.disposed && this.deps.enabled() && this.deps.focused();
  }

  private longer(): number {
    const now = this.wait;
    this.wait = Math.min(MAX_WAIT_MS, Math.round(this.wait * BACKOFF));
    return now;
  }

  /** Nobody was watching for a while, so what is there next time was there before. */
  private forget(): void {
    this.firstLook.clear();
    this.known.clear();
  }

  /** One look at GitHub. Returns how long to wait for the next one. */
  private async look(): Promise<number> {
    if (!this.deps.enabled()) {
      this.forget();
      return MAX_WAIT_MS;
    }
    if (!this.mayAsk()) return MAX_WAIT_MS;
    const branches = (await this.deps.branches()).filter((entry) => BRANCH.test(entry.branch)).slice(0, MAX_BRANCHES);
    // Git may still be looking for repositories; asking it again costs nothing.
    if (!branches.length) return MIN_WAIT_MS;
    const position = branches.map((entry) => `${branchKey(entry)}\n${entry.commit ?? ""}`).join("\n\n");
    if (position !== this.position) this.wait = MIN_WAIT_MS;
    this.position = position;
    const account = this.account;
    const github = await this.deps.github();
    if (!github) {
      this.forget();
      return MIN_WAIT_MS;
    }
    for (const entry of branches) {
      if (!this.mayAsk()) return Math.max(1000, this.untilNextLook());
      if (this.refusedFor(entry) > 0) continue;
      this.lastLook = this.deps.now();
      try {
        const pull = await this.pullOf(github, entry);
        if (!this.mayAsk()) return Math.max(1000, this.untilNextLook());
        this.report(entry, pull);
      } catch (error) {
        if (!this.noteFailure(error, entry, account)) return this.longer();
      }
    }
    const refusedFor = Math.min(...branches.map((entry) => this.refusedFor(entry)));
    return refusedFor > 0 ? refusedFor : this.longer();
  }

  private refusedFor(entry: WatchedBranch): number {
    return Math.min(REFUSED_WAIT_MS, (this.refused.get(entry.root) ?? 0) - this.deps.now());
  }

  /** Remembers a refusal. False when the other repositories would only fail the same way. */
  private noteFailure(error: unknown, entry: WatchedBranch, account: number): boolean {
    const now = this.deps.now();
    if (!(error instanceof GitHubError)) return true;
    switch (error.kind) {
      case "rate_limited":
        this.limitedUntil = now + Math.min(REFUSED_WAIT_MS, Math.max(MAX_WAIT_MS, (error.resetAt ?? 0) - now + 5000));
        return false;
      case "unauthorized":
        if (account === this.account) this.signInRefusedUntil = now + REFUSED_WAIT_MS;
        return false;
      case "sso": case "forbidden": case "not_found": case "oauth_restricted": case "invalid":
        if (account === this.account) this.refused.set(entry.root, now + REFUSED_WAIT_MS);
        return true;
      default:
        return true;
    }
  }

  private async pullOf(github: GitHubClient, entry: WatchedBranch): Promise<ReviewedPull | null> {
    let failure: unknown = null;
    let answered = false;
    const mine = entry.localOwner?.toLowerCase();
    const repos = entry.repos.slice(0, 2);
    for (let i = 0; i < repos.length; i++) {
      const repo = repos[i];
      if (!this.mayAsk()) return null;
      try {
        const pulls = readReviewedPulls(await github.graphql(BRANCH_REVIEWS_QUERY, { owner: repo.owner, repo: repo.repo, head: entry.branch }), repo);
        answered = true;
        const match = pulls.find((pull) => pull.headRef === entry.branch && (mine ? pull.headOwner?.toLowerCase() === mine : !pull.crossRepository));
        if (match) return match;
        if (entry.repos.length === 1 && i === 0 && this.mayAsk()) {
          const parent = await this.parentOf(github, repo);
          if (parent) repos.push(parent);
        }
      } catch (error) {
        if (!(error instanceof GitHubError) || !["not_found", "forbidden", "sso", "oauth_restricted"].includes(error.kind)) throw error;
        failure = error;
      }
    }
    if (failure && !answered) throw failure;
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

  private announced(): Record<string, { ids: string[]; at: number }> {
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

  private report(entry: WatchedBranch, pull: ReviewedPull | null): void {
    const watchedSince = this.firstLook.get(branchKey(entry));
    if (watchedSince === undefined) this.firstLook.set(branchKey(entry), this.deps.now());
    if (!pull) return;
    const key = `${pull.owner}/${pull.repo}#${pull.number}`.toLowerCase();
    let known = this.known.get(key);
    if (!known) {
      // A pull request opened while its branch was watched can already have a review that is news.
      known = new Set(pull.reviews.filter((review) => watchedSince === undefined || Date.parse(review.submittedAt) < watchedSince - CLOCK_TOLERANCE_MS).map((review) => review.id));
      this.known.set(key, known);
    }
    const store = this.announced();
    const told = new Set(store[key]?.ids ?? []);
    const fresh = pull.reviews.filter((review) => !known.has(review.id) && !told.has(review.id) && !review.mine && !review.repliesOnly);
    for (const review of pull.reviews) known.add(review.id);
    if (!fresh.length) return;
    store[key] = { ids: [...told, ...fresh.map((review) => review.id)].slice(-MAX_IDS), at: this.deps.now() };
    this.save(Object.fromEntries(Object.entries(store).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_PULLS_REMEMBERED)));
    this.wait = MIN_WAIT_MS;
    for (const review of fresh.slice(-MAX_NOTICES)) this.deps.notify(pull, review, entry);
  }

  /** Other windows learn what was announced. This one remembers it itself, so a failed write loses nothing. */
  private save(value: Record<string, { ids: string[]; at: number }>): void {
    try {
      void Promise.resolve(this.deps.seen.set(value)).then(undefined, () => undefined);
    } catch {
      return;
    }
  }
}
