/* Connects the review watcher to VS Code: the git branches of this window, a sign-in that already exists,
   the notification and what its buttons do. */

import * as vscode from "vscode";
import { currentAirGap } from "../../airgapState.js";
import { recordFeatureUse } from "../../telemetry/featureUsage.js";
import { GitHubClient, type FetchLike, type HttpResponse } from "./github.js";
import { githubRemote, pushRepository } from "./remotes.js";
import type { ItemKind, RepoRef } from "./repoViewData.js";
import { findingsOf, fixPrompt, reviewSummary, type Review, type ReviewedPull } from "./reviewFindings.js";
import type { ReviewHost } from "./reviewPullRequest.js";
import { ReviewWatcher, type WatchedBranch } from "./reviewWatch.js";
import { HeadFollower, loadGitApi, type ApiRepository } from "./vscodeGit.js";

const SEEN_KEY = "andromity.reviewWatch.seen.v1";
const SETTING = "pullRequest.reviewNotifications";
const FIX = "Fix with Andromity";
const SHOW = "Show";
const fetchImpl: FetchLike = (url, init) => fetch(url, init) as unknown as Promise<HttpResponse>;

function watchedBranch(repo: ApiRepository): WatchedBranch | null {
  const head = repo.state.HEAD;
  if (!head?.name) return null;
  const pushedTo = pushRepository(repo.state);
  const repos: RepoRef[] = [];
  for (const entry of [githubRemote(repo.state, "upstream"), githubRemote(repo.state, "origin"), pushedTo]) {
    if (entry && !repos.some((known) => known.owner === entry.owner && known.repo === entry.repo)) repos.push(entry);
  }
  if (!repos.length) return null;
  return { root: repo.rootUri.fsPath, branch: head.name, commit: head.commit ?? null, repos, localOwner: pushedTo?.owner ?? null };
}

export interface ReviewNotificationDeps {
  host: ReviewHost;
  show(target: RepoRef & { kind: ItemKind; number: number }): void;
}

export function watchForReviews(context: vscode.ExtensionContext, deps: ReviewNotificationDeps): vscode.Disposable {
  const disposables: vscode.Disposable[] = [];
  const heads = new HeadFollower(() => watcher.changed());
  disposables.push(heads);

  const enabled = () => vscode.workspace.getConfiguration("andromity").get<boolean>(SETTING, true) === true && !currentAirGap().enabled;

  const branches = async (): Promise<WatchedBranch[]> => {
    const git = await loadGitApi();
    if ("problem" in git) return [];
    heads.follow(git.api.repositories);
    return git.api.repositories.map(watchedBranch).filter((entry): entry is WatchedBranch => !!entry);
  };

  const fix = async (pull: ReviewedPull, review: Review, branch: WatchedBranch): Promise<void> => {
    const here = (await branches()).some((entry) => entry.root === branch.root && entry.branch === branch.branch);
    if (!here) {
      void vscode.window.showInformationMessage(`Check out the branch of pull request #${pull.number} first, so the fixes go to the right place.`);
      return;
    }
    if (await deps.host.offerPrompt?.(fixPrompt(pull, pull.number, findingsOf(review), review.unread), `Fix review of #${pull.number}`, branch.root)) recordFeatureUse("prv_fix_review");
  };

  const notify = (pull: ReviewedPull, review: Review, branch: WatchedBranch): void => {
    recordFeatureUse("prv_review_notice");
    const buttons = findingsOf(review).length ? [FIX, SHOW] : [SHOW];
    void vscode.window.showInformationMessage(`Review finished on pull request #${pull.number}: ${reviewSummary(review)}`, ...buttons).then((choice) => {
      if (choice === FIX) return fix(pull, review, branch);
      if (choice === SHOW) deps.show({ owner: pull.owner, repo: pull.repo, kind: "pr", number: pull.number });
      return undefined;
    }).then(undefined, () => undefined);
  };

  const watcher = new ReviewWatcher({
    enabled,
    focused: () => vscode.window.state.focused,
    branches,
    github: async () => {
      try {
        const session = await vscode.authentication.getSession("github", ["repo"], { silent: true });
        return session?.accessToken ? new GitHubClient(session.accessToken, fetchImpl) : null;
      } catch {
        return null;
      }
    },
    seen: {
      get: () => context.globalState.get(SEEN_KEY),
      set: (value) => context.globalState.update(SEEN_KEY, value),
    },
    notify,
    now: () => Date.now(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  });

  disposables.push(
    vscode.window.onDidChangeWindowState(() => watcher.focusChanged()),
    vscode.authentication.onDidChangeSessions((event) => { if (event.provider.id === "github") watcher.accountChanged(); }),
    vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration(`andromity.${SETTING}`)) watcher.changed(); }),
  );
  watcher.start();
  return { dispose: () => { watcher.dispose(); while (disposables.length) disposables.pop()?.dispose(); } };
}
