// The last three fixes: dividers under the nesting cap, the order of pull requests, and which repository a Fix is for.
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { installVscodeStub, vscodeStub, resetState, state } from "./helpers/prVscodeStub.js";

installVscodeStub();
const { ChatViewProvider } = require("../src/providers/ChatViewProvider.js");
const { readable, BRANCH_REVIEWS_QUERY, readReviewedPulls } = require("../src/integrations/pullRequest/reviewFindings.js") as typeof import("../src/integrations/pullRequest/reviewFindings.js");
const data = require("../src/integrations/pullRequest/repoViewData.js") as typeof import("../src/integrations/pullRequest/repoViewData.js");

describe("dividers and the nesting cap", () => {
  it("guard: a hidden definition on the line after any spaced divider stays hidden", () => {
    const rule = (mark: string) => `${mark} `.repeat(30).trim();
    const shown: string[] = [];
    for (const mark of ["-", "*", "_"]) {
      for (const [open, next] of [["", ""], ["   ", ""], ["> ", "> "], ["> > ", "> > "], [">", ">"], ["- ", "  "], ["1. ", "   "], ["> - ", ">   "], ["+ ", "  "]]) {
        const out = readable(`${open}${rule(mark)}\n${next}[//]: # (SECRET)\n\nVisible.`);
        if (out.includes("SECRET") || !out.includes("Visible.") || out.includes("\ue000")) shown.push(JSON.stringify(open + mark));
      }
    }
    assert.deepEqual(shown, []);
  });

  it("guard: nested-looking lines in a code block come out as written", () => {
    const code = "```\n" + [">".repeat(30) + " PDB " + ">".repeat(30), "- ".repeat(26) + "x", "> ".repeat(20) + "- - -", "1. ".repeat(12) + "y"].join("\n") + "\n```";
    assert.equal(readable(code), code);
  });

  it("guard: deep nesting and almost-dividers of 20,000 characters stay within 300 ms", () => {
    const fill = (unit: string) => unit.repeat(Math.ceil(20_000 / unit.length)).slice(0, 20_000);
    const bodies = [
      ("- ".repeat(24) + "x\n" + "y\n".repeat(10_000)), ("- ".repeat(6) + "x\n" + "y\n".repeat(10_000)), ("> - ".repeat(3) + "x\n" + "y\n".repeat(10_000)),
      fill("- "), fill("- ") + "x", fill("- - - - - - - - x\n"), fill("> > > > > - - -\n"), "- - " + " ".repeat(19_000) + "x", fill("- ".repeat(5) + "* * *\ny\n"),
    ];
    for (const body of bodies) {
      const start = process.hrtime.bigint();
      readable(body.slice(0, 20_000));
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      assert.ok(ms < 300, `${JSON.stringify(body.slice(0, 24))} took ${ms.toFixed(0)} ms`);
    }
  });
});

describe("two pull requests from one branch", () => {
  it("the watcher and the pull request view pick the same one", () => {
    const node = (number: number) => ({ __typename: "PullRequest", number, url: `https://github.com/acme/app/pull/${number}`, title: "t", state: "OPEN", headRefName: "feature", isCrossRepository: false, headRepositoryOwner: { login: "acme" }, author: { login: "ada" }, reviews: { nodes: [] } });
    // As GitHub answers: oldest first, unless the query asks for the most recently updated first. #9 was updated last.
    const answer = (query: string) => ({ repository: { pullRequests: { nodes: /orderBy: \{ field: UPDATED_AT, direction: DESC \}/.test(query) ? [node(9), node(3)] : [node(3), node(9)] } } });
    const watched = readReviewedPulls(answer(BRANCH_REVIEWS_QUERY), { owner: "acme", repo: "app" })[0].number;
    const inView = data.readBranchPulls(answer(data.BRANCH_QUERY), { owner: "acme", repo: "app" })[0].number;
    assert.equal(inView, watched, `the notification is about #${watched}, but the view offers Fix only on #${inView}`);
  });
});

describe("which repository a Fix is for", () => {
  const work = path.resolve("/work/app");
  let chats = 0;
  beforeEach(() => { resetState(); chats = 0; });

  async function offer(folder: string | null, root: string | null | undefined) {
    (vscodeStub.workspace as any).workspaceFolders = folder === null ? undefined : [{ uri: { fsPath: folder } }, { uri: { fsPath: path.resolve("/work/other") } }];
    const provider: any = new ChatViewProvider({ fsPath: "ext" } as any);
    const posted: unknown[] = [];
    provider._view = {};
    provider._openForOffer = async () => { chats++; return "s1"; };
    provider._postToWebview = (message: unknown) => posted.push(message);
    const accepted: boolean = await provider.reviewHost().offerPrompt("p", "t", root);
    assert.equal(posted.length, accepted ? 1 : 0);
    return accepted;
  }

  it("guard: a repository elsewhere, a sibling with the same start and the window's second folder are refused with a message", async () => {
    for (const root of [path.resolve("/work/other"), path.resolve("/work/app-two"), path.resolve("/work/ap"), path.resolve("/elsewhere/app"), ...(process.platform === "win32" ? ["Z:\\work\\app"] : [])]) {
      assert.equal(await offer(work, root), false, root);
    }
    assert.equal(chats, 0, "a chat was opened for a refused prompt");
    assert.equal(state.infos.length, process.platform === "win32" ? 5 : 4);
  });

  it("guard: the same folder, inside, around, a folder named with two dots, and no folder or no root are accepted", async () => {
    const cases: [string | null, string | null | undefined][] = [
      [work, work], [work, work + path.sep], [work, path.join(work, "vendor", "lib")], [work, path.join(work, "..cache", "repo")],
      [path.join(work, "packages", "web"), work], [work, null], [work, undefined], [null, path.resolve("/elsewhere")],
      ...(process.platform === "win32" ? [["C:\\Work\\App", "c:\\work\\app"], ["C:\\Work\\App\\web", "c:\\work\\app"], ["C:\\repo", "C:\\"]] as [string, string][] : []),
    ];
    for (const [folder, root] of cases) assert.equal(await offer(folder, root), true, `${folder} <- ${root}`);
    assert.deepEqual(state.infos, []);
  });
});
