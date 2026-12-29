// Reviews with more comments than are read, and Fix on branches whose names use more than letters and dashes.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { installVscodeStub } from "./helpers/prVscodeStub.js";

installVscodeStub();
const data = require("../src/integrations/pullRequest/repoViewData.js") as typeof import("../src/integrations/pullRequest/repoViewData.js");
const { findingsOf, fixPrompt, reviewSummary, readReviewedPulls } = require("../src/integrations/pullRequest/reviewFindings.js") as typeof import("../src/integrations/pullRequest/reviewFindings.js");
const { RepoViewController } = require("../src/panels/repoView/repoViewController.js") as typeof import("../src/panels/repoView/repoViewController.js");

const REPO = { owner: "acme", repo: "app" };

function review(count: number, totalCount: number | undefined, body: string, state = "COMMENTED") {
  const comments = Array.from({ length: count }, (_, i) => ({ path: "src/a.ts", line: i + 1, originalLine: i + 1, replyTo: null, body }));
  const raw = { repository: { pullRequests: { nodes: [{ number: 7, headRefName: "feature", isCrossRepository: false, headRepositoryOwner: { login: "acme" }, reviews: { nodes: [{
    id: "PRR_1", state, submittedAt: "2026-12-25T10:05:00Z", body: "", viewerDidAuthor: false, author: { login: "reviewer" },
    comments: { ...(totalCount === undefined ? {} : { totalCount }), nodes: comments },
  }] } }] } } };
  return readReviewedPulls(raw, REPO)[0].reviews[0];
}

const promptOf = (r: ReturnType<typeof review>) => fixPrompt(REPO, 7, findingsOf(r), r.unread);
const numbered = (prompt: string) => (prompt.match(/^Finding \d+/gm) ?? []).length;

describe("a review with more comments than are read", () => {
  it("counts every comment in the summary and says how many more are on GitHub", () => {
    const r = review(50, 63, "**High**: the total is wrong", "CHANGES_REQUESTED");
    assert.equal(reviewSummary(r), "changes requested, 50 High, 13 more");
    assert.equal(numbered(promptOf(r)), 50);
    assert.match(promptOf(r), /\n13 more findings are on GitHub\.$/);
    assert.equal(reviewSummary(review(50, 51, "the total is wrong")), "51 comments");
    assert.match(promptOf(review(50, 51, "fine")), /\n1 more finding is on GitHub\.$/);
  });

  it("adds the unread comments to those the prompt's length limit leaves out", () => {
    const prompt = promptOf(review(50, 80, "x".repeat(3000)));
    const shown = numbered(prompt);
    assert.ok(shown > 0 && shown < 50, `shown ${shown}`);
    assert.ok(prompt.endsWith(`\n${80 - shown} more findings are on GitHub.`), prompt.slice(-80));
  });

  it("works without totalCount, and claims nothing unread when every comment was read", () => {
    for (const total of [undefined, 3]) {
      const r = review(3, total, "**Low**: rename this");
      assert.equal(reviewSummary(r), "3 Low");
      assert.doesNotMatch(promptOf(r), /on GitHub\.$/);
    }
  });
});

async function fixOn(branch: string) {
  const offered: string[] = [];
  const notes: string[] = [];
  const pr = {
    __typename: "PullRequest", number: 7, title: "PR 7", state: "OPEN", isDraft: false, url: "https://github.com/acme/app/pull/7",
    updatedAt: "2026-11-01T10:00:00Z", authorAssociation: "CONTRIBUTOR", author: { login: "ada" }, headRefName: branch, baseRefName: "main",
    isCrossRepository: false, headRepositoryOwner: { login: "acme" }, comments: { totalCount: 1 }, labels: { nodes: [] },
    reviewDecision: null, reviewRequests: { nodes: [] }, lastCommit: { nodes: [] },
  };
  const hub = {
    async viewer() { return "ada"; },
    async repository(owner: string, repo: string) { return { owner, repo }; },
    async graphql(query: string, vars: any) {
      if (query === data.COUNT_QUERY) return { search: { issueCount: 1 } };
      if (query === data.SEARCH_QUERY) return { search: { issueCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: /is:pr/.test(vars.q) ? [pr] : [] } };
      if (query === data.BRANCH_QUERY) return { repository: { pullRequests: { nodes: vars.head === branch ? [pr] : [] } } };
      return { repository: { pullRequest: {
        ...pr, body: "", additions: 1, deletions: 1, changedFiles: 1, commitCount: { totalCount: 1 }, mergeStateStatus: "CLEAN",
        comments: { nodes: [] }, latestReviews: { nodes: [] }, closingIssuesReferences: { nodes: [] },
        reviewThreads: { nodes: [{ id: "t1", path: "src/a.ts", line: 3, isResolved: false, isOutdated: false,
          comments: { nodes: [{ author: { login: "reviewer" }, authorAssociation: "NONE", body: "High: the total is wrong", createdAt: "2026-11-01T10:00:00Z" }] } }] },
      } } };
    },
  };
  const c = new RepoViewController({
    post: () => {},
    github: async () => hub as any,
    repositories: async () => [{ owner: "acme", repo: "app", label: "acme/app", root: "/work/app", branch, localOwner: "acme" }],
    pickRepository: async () => null,
    host: { offerPrompt: async (prompt: string) => { offered.push(prompt); return true; } } as any,
    startReview: async () => {},
    errorText: () => "error",
    airGap: () => false,
    openExternal: async () => {},
    copy: async () => {},
    notify: (text) => { notes.push(text); },
    track: () => {},
    now: () => 1_000_000,
  });
  await c.start();
  await c.select(7);
  await c.fix(7, ["t1"]);
  return { offered: offered.length, notes };
}

describe("Fix on the checked out branch, whatever its name", () => {
  for (const branch of ["feature/#42", "fix/naïve-total", "a+b@c", `feature/${"x".repeat(230)}`]) {
    it(`offers the fix on ${branch.slice(0, 24)} (${branch.length} characters)`, async () => {
      const got = await fixOn(branch);
      assert.equal(got.offered, 1, got.notes.join(" | "));
    });
  }

  it("offers the fix on a branch named with an emoji that carries a variation selector", async () => {
    const got = await fixOn("chore/\u2699\ufe0f-config");
    assert.equal(got.offered, 1, `the branch is checked out, but: ${got.notes.join(" | ")}`);
  });

  it("only refuses, without failing, on a name longer than GitHub allows", async () => {
    const got = await fixOn(`feature/${"x".repeat(600)}`);
    assert.equal(got.offered, 0);
    assert.equal(got.notes.length, 1);
  });
});
