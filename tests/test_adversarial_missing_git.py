"""Independent adversarial tests for running Andromity with no usable git program (commit ad66141).

Every missing-Git scenario runs in a child interpreter whose PATH has no git, with GitPython's environment
switches unset and a private config directory, so GitPython's import-time state cannot leak between tests and the
user's real configuration is never touched. Each child prints one JSON result that the tests inspect.

Expected failures (xfail, strict) are known gaps or real defects found by these tests in the design that keeps a working Git for good and
rechecks a missing one every MISSING_GIT_RECHECK_S; each states the correct behaviour.
"""
import asyncio
import json
import os
import shutil
import subprocess
import sys
import textwrap
import threading
import time
import types
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from andromity.core.git_ops import GIT_MISSING as GIT_MISSING_TEXT

SRC = os.environ.get("ADVERSARIAL_SRC") or str(Path(__file__).resolve().parents[1] / "src")
MARK = "@@RESULT@@"
BANNED = (
    "Bad git executable", "GIT_PYTHON_REFRESH", "GIT_PYTHON_GIT_EXECUTABLE", "Failed to initialize",
    "GitCommandNotFound", "Cmd('git')", "git.exc", "GitCommandError", "ImportError", "Traceback",
    "All git commands will error",
)
GIT_NAMES = ("git", "git.exe", "git.cmd", "git.bat", "git.com")
REAL_GIT = shutil.which("git")

PRELUDE = '''
import asyncio, json, os, shutil, sys, threading, types
P = json.loads(os.environ["CHILD_PARAMS"])
sys.path.insert(0, P["src"])
from andromity.config import config
assert os.path.normcase(str(config.config_dir)).startswith(os.path.normcase(P["cfg"])), config.config_dir
result = {}
import_attempts = []


class _CountGitImports:
    @staticmethod
    def find_spec(name, path=None, target=None):
        if name == "git":
            import_attempts.append(1)
        return None


sys.meta_path.insert(0, _CountGitImports)


def tree_digest(root):
    import hashlib
    digest = hashlib.sha256()
    for path in sorted(p for p in root.rglob("*")):
        digest.update(str(path.relative_to(root)).encode())
        if path.is_file():
            digest.update(path.read_bytes())
    return digest.hexdigest()


def emit():
    sys.stdout.flush()
    sys.stdout.write("\\n" + P["mark"] + json.dumps(result, default=str) + "\\n")
    sys.stdout.flush()
'''


def stripped_path(extra_dirs=()):
    kept = []
    for entry in os.environ.get("PATH", "").split(os.pathsep):
        if not entry or "git" in entry.lower():
            continue
        if any((Path(entry) / name).exists() for name in GIT_NAMES):
            continue
        kept.append(entry)
    return os.pathsep.join([*map(str, extra_dirs), *kept])


def child_env(tmp_path, params, path_dirs=(), env=None):
    home = tmp_path / "child_home"
    cfg = tmp_path / "child_cfg"
    home.mkdir(exist_ok=True)
    cfg.mkdir(exist_ok=True)
    base = {k: v for k, v in os.environ.items()
            if not k.startswith(("GIT_", "PYTHON", "ANDROMITY_")) and k.upper() not in ("PATH",)}
    base.update(
        PATH=stripped_path(path_dirs), ANDROMITY_CONFIG_DIR=str(cfg), ANDROMITY_NO_TELEMETRY="1",
        APPDATA=str(home), LOCALAPPDATA=str(home), USERPROFILE=str(home), HOME=str(home),
        CHILD_PARAMS=json.dumps({"src": SRC, "cfg": str(cfg), "mark": MARK, **params}),
        PYTHONIOENCODING="utf-8", PYTHONDONTWRITEBYTECODE="1",
    )
    base.update(env or {})
    return base


def run_child(tmp_path, body, params=None, path_dirs=(), env=None, cwd=None, timeout=150):
    script = tmp_path / "child_script.py"
    script.write_text(PRELUDE + textwrap.dedent(body) + "\nemit()\n", encoding="utf-8")
    proc = subprocess.run(
        [sys.executable, "-I", str(script)], cwd=str(cwd or tmp_path), env=child_env(tmp_path, params or {}, path_dirs, env),
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
    )
    assert proc.returncode == 0, f"child crashed ({proc.returncode}):\n{proc.stdout[-2000:]}\n{proc.stderr[-4000:]}"
    line = next((ln for ln in reversed(proc.stdout.splitlines()) if ln.startswith(MARK)), None)
    assert line, f"child printed no result:\n{proc.stdout[-2000:]}\n{proc.stderr[-2000:]}"
    return json.loads(line[len(MARK):]), proc


def leaks(value):
    text = json.dumps(value, default=str)
    return [word for word in BANNED if word.lower() in text.lower()]


def make_projects(base):
    projects = {}
    plain = base / "plain"
    plain.mkdir()
    projects["plain"] = plain

    handmade = base / "handmade"
    (handmade / ".git" / "objects").mkdir(parents=True)
    (handmade / ".git" / "refs" / "heads").mkdir(parents=True)
    (handmade / ".git" / "HEAD").write_text("ref: refs/heads/main\n")
    projects["handmade_git_dir"] = handmade

    gitfile = base / "gitfile"
    gitfile.mkdir()
    (gitfile / ".git").write_text("gitdir: ../elsewhere/.git/worktrees/x\n")
    projects["git_file"] = gitfile

    if REAL_GIT:
        real = base / "real"
        real.mkdir()
        env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
        for args in (["init", "-q"], ["config", "user.email", "t@example.com"], ["config", "user.name", "t"]):
            subprocess.run(["git", *args], cwd=real, check=True, capture_output=True, env=env)
        (real / "a.txt").write_text("alpha\nbeta\n")
        subprocess.run(["git", "add", "-A"], cwd=real, check=True, capture_output=True, env=env)
        subprocess.run(["git", "commit", "-qm", "init"], cwd=real, check=True, capture_output=True, env=env)
        projects["real_repo"] = real
    for path in projects.values():
        (path / "a.txt").exists() or (path / "a.txt").write_text("alpha\nbeta\n")
        (path / "b.txt").write_text("gamma\n")
    return projects


@pytest.fixture(scope="module")
def projects(tmp_path_factory):
    return make_projects(tmp_path_factory.mktemp("projects"))


def copied(projects, work):
    copies = {}
    for kind, source in projects.items():
        shutil.copytree(source, work / "p" / kind)
        copies[kind] = str(work / "p" / kind)
    return {"projects": copies}


def test_the_child_environment_really_has_no_git(tmp_path):
    result, _ = run_child(tmp_path, '''
        result["which"] = shutil.which("git")
        result["env"] = sorted(k for k in os.environ if k.startswith("GIT_"))
    ''')
    assert result["which"] is None, "cannot remove git from PATH on this machine; every missing-Git test below is void"
    assert result["env"] == []


TOOLS_BODY = r'''
    from andromity.core import git_ops, tools
    from pathlib import Path
    out = {}
    for kind, folder in P["projects"].items():
        root = Path(folder)
        before = tree_digest(root / ".git") if (root / ".git").exists() and (root / ".git").is_dir() else None
        os.chdir(root)
        config.set_trusted(str(root))
        for with_session in (False, True):
            session = types.SimpleNamespace(project_path=str(root), _turn_file_backups=None) if with_session else None
            tools.register_session(session)
            sub = "s" if with_session else "n"
            calls = {}
            calls["write_new"] = tools.execute_tool("write_file", {"path": f"{sub}/new.txt", "content": "one\ntwo\nthree\n"})
            calls["write_nested"] = tools.execute_tool("write_file", {"path": f"{sub}/deep/er/x.txt", "content": "x\n"})
            calls["write_unicode"] = tools.execute_tool("write_file", {"path": f"{sub}/caf\u00e9 \u2192 n\u00f8te.txt", "content": "\u00fc\n"})
            calls["overwrite"] = tools.execute_tool("write_file", {"path": "a.txt", "content": f"alpha-{sub}\nbeta\n"})
            calls["edit"] = tools.execute_tool("edit_file", {"path": f"{sub}/new.txt", "old_str": "two", "new_str": "TWO"})
            calls["edit_ws"] = tools.execute_tool("edit_file", {"path": f"{sub}/new.txt", "old_str": "  three  ", "new_str": "THREE"})
            calls["edit_multi"] = tools.execute_tool("edit_file_multi", {"path": f"{sub}/new.txt", "edits": [
                {"old_str": "one", "new_str": "ONE"}, {"old_str": "THREE", "new_str": "3"}]})
            calls["edit_lines"] = tools.execute_tool("edit_file", {"path": "a.txt", "old_str": "beta", "new_str": "BETA", "start_line": 1, "end_line": 2})
            calls["write_over_dir"] = tools.execute_tool("write_file", {"path": f"{sub}/deep", "content": "nope"})
            calls["grep"] = tools.execute_tool("grep_search", {"query": "ONE", "path": "."})
            calls["list"] = tools.execute_tool("list_dir", {"path": "."})
            files = {name: (root / rel).read_text(encoding="utf-8") if (root / rel).is_file() else None
                     for name, rel in (("new", f"{sub}/new.txt"), ("nested", f"{sub}/deep/er/x.txt"),
                                       ("unicode", f"{sub}/caf\u00e9 \u2192 n\u00f8te.txt"), ("a", "a.txt"))}
            out[f"{kind}:{sub}"] = {"calls": calls, "files": files,
                                    "snapshotted": bool(getattr(session, "_turn_snapshotted", False)) if session else None}
        tools.register_session(None)
        after = tree_digest(root / ".git") if before is not None else None
        out[f"{kind}:git_untouched"] = before == after
    result["out"] = out
    result["state"] = {"module": git_ops._git_state["module"] is not None, "negative": git_ops._git_state["missing_since"] is not None}
    result["git_imported"] = "git" in sys.modules
    result["import_attempts"] = len(import_attempts)
'''


@pytest.fixture(scope="module")
def tools_run(projects, tmp_path_factory):
    work = tmp_path_factory.mktemp("tools")
    result, _ = run_child(work, TOOLS_BODY, copied(projects, work))
    return result


PROJECT_KINDS = ["plain", "handmade_git_dir", "git_file", "real_repo"]
FILE_TOOL_CALLS = ["write_new", "write_nested", "write_unicode", "overwrite", "edit", "edit_ws", "edit_multi", "edit_lines"]


@pytest.mark.parametrize("kind", PROJECT_KINDS)
@pytest.mark.parametrize("mode", ["n", "s"])
def test_every_file_tool_succeeds_without_git(tools_run, kind, mode):
    if f"{kind}:{mode}" not in tools_run["out"]:
        pytest.skip("no git on the parent machine to build the real repository")
    run = tools_run["out"][f"{kind}:{mode}"]
    for name in FILE_TOOL_CALLS:
        assert run["calls"][name].startswith("Successfully"), (name, run["calls"][name])
    assert run["files"] == {"new": "ONE\nTWO\n3\n", "nested": "x\n", "unicode": "ü\n", "a": f"alpha-{mode}\nBETA\n"}


@pytest.mark.parametrize("kind", PROJECT_KINDS)
def test_no_tool_result_leaks_git_internals_without_git(tools_run, kind):
    if f"{kind}:n" not in tools_run["out"]:
        pytest.skip("no git on the parent machine to build the real repository")
    for mode in ("n", "s"):
        assert leaks(tools_run["out"][f"{kind}:{mode}"]["calls"]) == []


@pytest.mark.parametrize("kind", PROJECT_KINDS)
def test_without_git_nothing_inside_dot_git_is_touched(tools_run, kind):
    if f"{kind}:git_untouched" not in tools_run["out"]:
        pytest.skip("no git on the parent machine to build the real repository")
    assert tools_run["out"][f"{kind}:git_untouched"] is True


def test_without_git_no_pre_turn_snapshot_is_claimed(tools_run):
    for kind in PROJECT_KINDS:
        entry = tools_run["out"].get(f"{kind}:s")
        if entry:
            assert entry["snapshotted"] is False


def test_a_plainly_missing_git_never_attempts_to_import_gitpython(tools_run):
    assert tools_run["state"] == {"module": False, "negative": True}
    assert tools_run["git_imported"] is False
    assert tools_run["import_attempts"] == 0


RPC_BODY = r'''
    from pathlib import Path
    from andromity.server.rpc_handler import JsonRpcHandler
    from andromity.server.protocol import JsonRpcRequest
    notes = []
    handler = JsonRpcHandler(send_notification=lambda n: notes.append(n))

    async def call(method, **params):
        try:
            response = await asyncio.wait_for(handler.handle_request(JsonRpcRequest(id=1, method=method, params=params)), 40)
        except asyncio.TimeoutError:
            return {"hang": True}
        except BaseException as exc:
            return {"raised": type(exc).__name__ + ": " + str(exc)}
        return response.to_dict() if response else None

    async def main():
        out = {}
        for kind, folder in P["projects"].items():
            root = Path(folder)
            os.chdir(root)
            config.set_trusted(str(root))
            p = {"project_path": str(root)}
            r = {}
            info = await call("system.info")
            r["info_keys"] = sorted(info.get("result", {}))
            r["git_available"] = info.get("result", {}).get("git_available", "ABSENT")
            r["git_status"] = await call("git.status", **p)
            r["git_diff"] = await call("git.diff", **p)
            r["git_show_file"] = await call("git.show_file", path="a.txt", **p)
            r["git_file_diff"] = await call("git.file_diff", path="a.txt", **p)
            r["git_numstat"] = await call("git.diff_numstat", **p)
            r["git_revert_file"] = await call("git.revert_file", path="a.txt", **p)
            r["pr_provenance"] = await call("pr.provenance", **p)
            created = await call("session.create", name="adv", **p)
            sid = created["result"]["id"]
            session = handler._active_sessions[sid]
            session.add_message("user", content="please edit a.txt")
            session.add_message("assistant", content="done")
            session.undo_stack.append({"snapshot_hash": "a" * 40, "after_hash": "b" * 40, "msg_count": 0, "turn_index": 0})
            session.save()
            t = {"session_id": sid, "turn_index": 0, **p}
            r["turn_changes"] = await call("git.turn_changes", **t)
            r["turn_file_diff"] = await call("git.turn_file_diff", path="a.txt", **t)
            r["turn_revert_file"] = await call("git.turn_revert_file", path="a.txt", **t)
            r["receipt"] = await call("session.receipt", **t)
            r["receipt_notes"] = (r["receipt"].get("result") or {}).get("receipt", {}).get("notes")
            r["receipt_text"] = (r["receipt"].get("result") or {}).get("text")
            r["undo"] = await call("session.undo", session_id=sid, turn_index=0, **p)
            r["messages_after_failed_undo"] = len(session.messages)
            plain_id = (await call("session.create", name="adv2", **p))["result"]["id"]
            plain_session = handler._active_sessions[plain_id]
            plain_session.add_message("user", content="first")
            plain_session.add_message("assistant", content="one")
            plain_session.add_message("user", content="second")
            plain_session.add_message("assistant", content="two")
            r["undo_without_records"] = await call("session.undo", session_id=plain_id, turn_index=1, **p)
            r["messages_after_plain_undo"] = [m["content"] for m in plain_session.messages]
            out[kind] = r
        return out

    result["out"] = asyncio.run(main())
'''


@pytest.fixture(scope="module")
def rpc_run(projects, tmp_path_factory):
    work = tmp_path_factory.mktemp("rpc")
    result, _ = run_child(work, RPC_BODY, copied(projects, work))
    return result["out"]


RPC_CALLS = ["git_status", "git_diff", "git_show_file", "git_file_diff", "git_numstat", "git_revert_file",
             "pr_provenance", "turn_changes", "turn_file_diff", "turn_revert_file", "receipt", "undo"]


def rpc_kinds(rpc_run):
    return [k for k in PROJECT_KINDS if k in rpc_run]


def test_every_git_dependent_rpc_answers_cleanly_and_without_git_internals(rpc_run):
    for kind in rpc_kinds(rpc_run):
        for name in RPC_CALLS:
            answer = rpc_run[kind][name]
            assert answer is not None, (kind, name)
            assert "hang" not in answer and "raised" not in answer, (kind, name, answer)
            assert leaks(answer) == [], (kind, name, answer)
            assert answer["jsonrpc"] == "2.0" and answer["id"] == 1


def test_system_info_reports_git_unavailable_as_a_real_boolean(rpc_run):
    for kind in rpc_kinds(rpc_run):
        assert rpc_run[kind]["git_available"] is False, kind
        assert {"version", "tools_count", "git_available", "active_sessions"} <= set(rpc_run[kind]["info_keys"])


def test_git_status_says_it_is_not_a_repository_instead_of_failing(rpc_run):
    for kind in rpc_kinds(rpc_run):
        answer = rpc_run[kind]["git_status"]["result"]
        assert answer == {"is_git": False, "branch": None, "dirty": False, "files": []}, kind


def test_review_rpcs_without_git_name_git_as_the_cause(rpc_run):
    for kind in rpc_kinds(rpc_run):
        run = rpc_run[kind]
        messages = {
            "git_show_file": run["git_show_file"]["error"]["message"],
            "git_revert_file": run["git_revert_file"]["error"]["message"],
            "pr_provenance": run["pr_provenance"]["result"]["error"],
            "turn_changes": run["turn_changes"]["result"]["error"],
            "turn_revert_file": run["turn_revert_file"]["result"]["error"],
            "turn_file_diff": run["turn_file_diff"]["result"]["notice"],
        }
        for name, text in messages.items():
            assert "Git is not installed" in text and "git-scm.com/downloads" in text, (kind, name, text)
        assert run["git_diff"]["result"] == {"diff": ""}
        assert run["git_file_diff"]["result"] == {"diff": ""}
        assert run["git_numstat"]["result"] == {"files": {}}


def test_a_receipt_for_a_turn_recorded_with_git_still_opens_and_says_git_is_missing(rpc_run):
    for kind in rpc_kinds(rpc_run):
        run = rpc_run[kind]
        assert run["receipt"]["result"]["success"] is True, kind
        assert "Git is not installed, so changed files come from the agent's own edits only." in run["receipt_notes"]
        assert "Git is not installed" in run["receipt_text"]


def test_undo_of_a_turn_without_any_checkpoint_still_rolls_the_conversation_back_and_does_not_claim_a_file_restore(rpc_run):
    for kind in rpc_kinds(rpc_run):
        undo = rpc_run[kind]["undo_without_records"]["result"]
        assert undo["success"] is True and undo["turns_undone"] == 1, (kind, undo)
        assert undo["git_status"] == "Conversation restored; no file checkpoint available."
        assert rpc_run[kind]["messages_after_plain_undo"] == ["first", "one"]


def test_undo_of_a_turn_that_had_a_checkpoint_keeps_the_conversation_when_git_is_missing(rpc_run):
    for kind in rpc_kinds(rpc_run):
        undo = rpc_run[kind]["undo"]["result"]
        assert undo["success"] is False
        assert "No conversation messages were removed" in undo["error"]
        assert rpc_run[kind]["messages_after_failed_undo"] == 2


UNTRUSTED_BODY = r'''
    from pathlib import Path
    from andromity.core import tools
    from andromity.server.rpc_handler import JsonRpcHandler
    from andromity.server.protocol import JsonRpcRequest
    root = Path(P["project"])
    os.chdir(root)
    handler = JsonRpcHandler(send_notification=lambda n: None)

    async def call(method, **params):
        return (await asyncio.wait_for(handler.handle_request(JsonRpcRequest(id=1, method=method, params=params)), 40)).to_dict()

    async def main():
        out = {"trusted": config.is_trusted(str(root))}
        p = {"project_path": str(root)}
        for name, method, params in (("status", "git.status", p), ("diff", "git.diff", p), ("show", "git.show_file", {"path": "a.txt", **p}),
                                     ("revert", "git.revert_file", {"path": "a.txt", **p}), ("provenance", "pr.provenance", p),
                                     ("numstat", "git.diff_numstat", p), ("file_diff", "git.file_diff", {"path": "a.txt", **p})):
            out[name] = await call(method, **params)
        created = await call("session.create", name="adv", **p)
        sid = created["result"]["id"]
        session = handler._active_sessions[sid]
        session.add_message("user", content="hi")
        session.add_message("assistant", content="ok")
        for name, method, params in (("turn_changes", "git.turn_changes", {"session_id": sid, "turn_index": 0, **p}),
                                     ("receipt", "session.receipt", {"session_id": sid, "turn_index": 0, **p}),
                                     ("undo", "session.undo", {"session_id": sid, "turn_index": 0, **p})):
            out[name] = await call(method, **params)
        out["messages_after_undo"] = len(session.messages)
        out["write"] = tools.execute_tool("write_file", {"path": "should_not_exist.txt", "content": "x"})
        out["edit"] = tools.execute_tool("edit_file", {"path": "a.txt", "old_str": "alpha", "new_str": "ALPHA"})
        out["written"] = (root / "should_not_exist.txt").exists()
        out["a_file"] = (root / "a.txt").read_text()
        return out

    result["out"] = asyncio.run(main())
'''


@pytest.fixture(scope="module")
def untrusted_run(projects, tmp_path_factory):
    work = tmp_path_factory.mktemp("untrusted")
    plan = copied(projects, work)
    result, _ = run_child(work, UNTRUSTED_BODY, {"project": plan["projects"]["handmade_git_dir"]}, cwd=plan["projects"]["handmade_git_dir"])
    return result["out"]


def test_trust_is_decided_before_git_is_mentioned_in_an_untrusted_folder(untrusted_run):
    out = untrusted_run
    assert out["trusted"] is False
    for name in ("status", "diff", "show", "revert", "numstat", "file_diff"):
        assert "Trust this workspace" in out[name]["error"]["message"], (name, out[name])
    assert "Trust this workspace" in out["provenance"]["result"]["error"]
    assert "Trust this workspace" in out["turn_changes"]["result"]["error"]
    assert out["receipt"]["result"]["error"] == "Trust this workspace to read its receipts."
    assert out["undo"]["result"]["error"] == "Trust this workspace before undoing file changes."
    assert leaks(out) == []
    assert "Git is not installed" not in json.dumps(out)


def test_file_tools_stay_refused_in_an_untrusted_folder_without_git(untrusted_run):
    assert untrusted_run["written"] is False
    assert untrusted_run["a_file"] == "alpha\nbeta\n"
    for key in ("write", "edit"):
        assert untrusted_run[key].startswith("Error") and "trust" in untrusted_run[key].lower(), untrusted_run[key]
        assert leaks(untrusted_run[key]) == []


SCRIPTED = r'''
    from unittest.mock import patch
    from pathlib import Path
    from andromity.core.events import Done, TextDelta, ToolCallDelta, ToolCallEnd, ToolCallStart

    def scripted(calls):
        state = {"n": 0}

        async def stream(messages, tools=None, **kwargs):
            state["n"] += 1
            if state["n"] == 1 and calls:
                for call_id, name, args in calls:
                    yield ToolCallStart(tool_name=name, tool_id=call_id)
                    yield ToolCallDelta(tool_id=call_id, args_json_chunk=json.dumps(args))
                    yield ToolCallEnd(tool_id=call_id)
                yield Done()
            else:
                yield TextDelta(text="done")
                yield Done(usage={"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2})
        return stream

    AGENT_CALLS = [("c1", "write_file", {"path": "agent.txt", "content": "made by agent\n"}),
                   ("c2", "edit_file", {"path": "b.txt", "old_str": "gamma", "new_str": "GAMMA"}),
                   ("c3", "edit_file_multi", {"path": "a.txt", "edits": [{"old_str": "alpha", "new_str": "ALPHA"}]})]
'''

PROMPT_BODY = SCRIPTED + r'''
    from andromity.server.rpc_handler import JsonRpcHandler
    from andromity.server.protocol import JsonRpcRequest

    async def main():
        out = {}
        for kind, folder in P["projects"].items():
            root = Path(folder)
            os.chdir(root)
            config.set_trusted(str(root))
            before = tree_digest(root / ".git") if (root / ".git").is_dir() else None
            notes = []
            handler = JsonRpcHandler(send_notification=lambda n, notes=notes: notes.append((n.method, n.params)))
            with patch("andromity.core.agent.stream_completion", side_effect=scripted(AGENT_CALLS)):
                response = await asyncio.wait_for(handler.handle_request(JsonRpcRequest(id=1, method="agent.prompt", params={
                    "prompt": "go", "session_id": "adv-" + kind, "project_path": str(root), "mode": "full"})), 40)
                for _ in range(600):
                    if any(m == "agent/done" for m, _ in notes):
                        break
                    await asyncio.sleep(0.05)
            session = handler._active_sessions["adv-" + kind]
            out[kind] = {
                "response": response.to_dict(),
                "methods": [m for m, _ in notes],
                "tool_results": [p["result"] for m, p in notes if m == "agent/toolResult"],
                "done": [p for m, p in notes if m == "agent/done"],
                "agent_file": (root / "agent.txt").read_text(encoding="utf-8") if (root / "agent.txt").exists() else None,
                "a_file": (root / "a.txt").read_text(encoding="utf-8"),
                "b_file": (root / "b.txt").read_text(encoding="utf-8"),
                "undo_stack": len(session.undo_stack),
                "git_untouched": before is None or before == tree_digest(root / ".git"),
                "notes_leak": json.dumps([p for _, p in notes], default=str),
            }
        return out

    result["out"] = asyncio.run(main())
'''


@pytest.fixture(scope="module")
def prompt_run(projects, tmp_path_factory):
    work = tmp_path_factory.mktemp("prompt")
    result, _ = run_child(work, PROMPT_BODY, copied(projects, work))
    return result["out"]


def test_a_prompt_turn_runs_and_edits_files_without_git(prompt_run):
    for kind in PROJECT_KINDS:
        if kind not in prompt_run:
            continue
        run = prompt_run[kind]
        assert run["response"]["result"]["status"] == "started", (kind, run["response"])
        assert "agent/started" in run["methods"] and "agent/done" in run["methods"], (kind, run["methods"])
        assert run["done"][0]["outcome"] == "success", (kind, run["done"])
        assert run["agent_file"] == "made by agent\n", kind
        assert run["b_file"] == "GAMMA\n", kind
        assert run["a_file"] == "ALPHA\nbeta\n", kind
        assert all(r.startswith("Successfully") for r in run["tool_results"]), (kind, run["tool_results"])


def test_a_prompt_turn_without_git_leaks_nothing_and_leaves_no_checkpoint(prompt_run):
    for kind in PROJECT_KINDS:
        if kind not in prompt_run:
            continue
        assert leaks(prompt_run[kind]["notes_leak"]) == [], kind
        assert prompt_run[kind]["undo_stack"] == 0, kind
        assert prompt_run[kind]["git_untouched"] is True, kind


HEADLESS_BODY = SCRIPTED + r'''
    import contextlib, io
    from click.testing import CliRunner
    from andromity.cli import _finish_cli_turn, _run_async, _start_cli_turn, main
    from andromity.core.session import Session

    async def one(kind, folder):
        root = Path(folder)
        os.chdir(root)
        config.set_trusted(str(root))
        before = tree_digest(root / ".git") if (root / ".git").is_dir() else None
        entry = {}
        probe = Session(name="probe", project_path=str(root))
        entry["start_turn"] = await _start_cli_turn(probe)
        entry["finish_turn"] = await _finish_cli_turn(probe, None)
        buffer = io.StringIO()
        with patch("andromity.core.agent.stream_completion", side_effect=scripted(AGENT_CALLS)), contextlib.redirect_stdout(buffer):
            await asyncio.wait_for(_run_async("go", True, False, "builder"), 60)
        entry["stdout"] = buffer.getvalue()
        entry["agent_file"] = (root / "agent.txt").read_text(encoding="utf-8") if (root / "agent.txt").exists() else None
        entry["b_file"] = (root / "b.txt").read_text(encoding="utf-8")
        entry["git_untouched"] = before is None or before == tree_digest(root / ".git")
        session = Session(name="rcpt", project_path=str(root))
        session.add_message("user", content="edit a.txt")
        session.add_message("assistant", content="done")
        session.undo_stack.append({"snapshot_hash": "a" * 40, "after_hash": "b" * 40, "msg_count": 0, "turn_index": 0})
        session.save()
        runner = CliRunner()
        for flag in ([], ["--json"], ["--markdown"]):
            done = runner.invoke(main, ["receipt", session.id, "--project", str(root), *flag])
            entry["receipt" + "".join(flag)] = {"code": done.exit_code, "output": done.output,
                                                "exception": repr(done.exception) if done.exception else None}
        return entry

    async def run_all():
        return {kind: await one(kind, folder) for kind, folder in P["projects"].items()}

    result["out"] = asyncio.run(run_all())
'''


@pytest.fixture(scope="module")
def headless_run(projects, tmp_path_factory):
    work = tmp_path_factory.mktemp("headless")
    result, _ = run_child(work, HEADLESS_BODY, copied(projects, work))
    return result["out"]


def test_headless_run_does_not_crash_before_the_model_call_and_edits_files(headless_run):
    for kind in PROJECT_KINDS:
        if kind not in headless_run:
            continue
        run = headless_run[kind]
        assert run["start_turn"] is None and run["finish_turn"] is None, kind
        assert run["agent_file"] == "made by agent\n" and run["b_file"] == "GAMMA\n", kind
        assert "Tokens:" in run["stdout"], (kind, run["stdout"][-500:])
        assert "Receipt:" not in run["stdout"], kind
        assert leaks(run["stdout"]) == [], kind
        assert run["git_untouched"] is True, kind


def test_the_receipt_command_for_a_checkpointed_turn_works_without_git(headless_run):
    for kind in PROJECT_KINDS:
        if kind not in headless_run:
            continue
        for flag in ("receipt", "receipt--json", "receipt--markdown"):
            shown = headless_run[kind][flag]
            assert shown["code"] == 0 and shown["exception"] is None, (kind, flag, shown)
            assert "Git is not installed" in shown["output"], (kind, flag)
            assert leaks(shown["output"]) == [], (kind, flag)


TUI_BODY = SCRIPTED + r'''
    from andromity.tui.app import AndromityApp
    from andromity.tui.panels.chat import ChatMessage

    root = Path(P["project"])
    os.chdir(root)
    config.set_trusted(str(root))

    async def until(pilot, condition, steps=600):
        for _ in range(steps):
            if condition():
                return True
            await pilot.pause(0.01)
        return condition()

    def texts(app):
        return [str(m._content) for m in app.query(ChatMessage)]

    async def run():
        app = AndromityApp()
        out = {}
        async with app.run_test(size=(120, 35)) as pilot:
            await pilot.pause()
            while len(app.screen_stack) > 1:
                await pilot.press("escape")
                await pilot.pause()
            out["warned"] = await until(pilot, lambda: any("Git not found" in t for t in texts(app)), steps=600)
            await pilot.pause(0.5)
            out["after_startup"] = texts(app)
            with patch("andromity.core.agent.stream_completion", side_effect=scripted(AGENT_CALLS)):
                app.run_worker(app._stream_agent("go"), exclusive=False)
                out["finished"] = await until(pilot, lambda: (root / "agent.txt").exists() and (root / "b.txt").read_text() == "GAMMA\n"
                                              and not app._is_streaming and app._undo_stack, steps=1500)
            out["turn_checkpoint"] = [dict(c, prompt=None) for c in app._undo_stack]
            out["undo_stack_session"] = len(app.session.undo_stack)
            app._perform_confirmed_undo()
            out["undone"] = await until(pilot, lambda: not getattr(app, "_undo_in_progress", False) and not app._undo_stack, steps=1500)
            out["final"] = texts(app)
        out["agent_file"] = (root / "agent.txt").read_text(encoding="utf-8")
        return out

    result["out"] = asyncio.run(run())
'''


@pytest.fixture(scope="module")
def tui_run(projects, tmp_path_factory):
    work = tmp_path_factory.mktemp("tui")
    plan = copied(projects, work)
    result, _ = run_child(work, TUI_BODY, {"project": plan["projects"]["handmade_git_dir"]},
                          cwd=plan["projects"]["handmade_git_dir"])
    return result["out"]


def test_the_terminal_app_warns_exactly_once_that_git_is_missing(tui_run):
    assert tui_run["warned"] is True
    warnings = [t for t in tui_run["after_startup"] if "Git not found" in t]
    assert len(warnings) == 1
    assert "https://git-scm.com/downloads" in warnings[0]
    assert "Git initialized" not in "".join(tui_run["after_startup"])
    assert leaks(tui_run["after_startup"]) == []


def test_a_terminal_turn_without_git_edits_files_and_shows_no_git_internals(tui_run):
    assert tui_run["finished"] is True
    assert tui_run["agent_file"] == "made by agent\n"
    assert leaks(tui_run["final"]) == []
    assert tui_run["turn_checkpoint"][0]["snapshot_hash"] is None
    assert tui_run["undo_stack_session"] == 0


def test_terminal_undo_without_a_checkpoint_restores_the_conversation_without_crashing(tui_run):
    assert tui_run["undone"] is True
    assert not any("Undo stopped" in t for t in tui_run["final"]), tui_run["final"]


VARIANT_BODY = r'''
    import time
    from pathlib import Path
    from andromity.core import git_ops
    root = Path(P["project"])
    os.chdir(root)
    config.set_trusted(str(root))
    out = {"errors": []}
    import logging
    warnings = []

    class Collect(logging.Handler):
        def emit(self, record):
            warnings.append(record.getMessage())

    logging.getLogger("andromity.git_ops").addHandler(Collect())

    def guarded(label, fn):
        try:
            return fn()
        except BaseException as exc:
            out["errors"].append(f"{label}: {type(exc).__name__}: {exc}")
            return "RAISED"

    out["first_available"] = guarded("first", git_ops.git_available)
    out["repo_first"] = guarded("get_repo", lambda: git_ops.get_repo(root))
    out["attempts_first"] = len(import_attempts)
    started = time.time()
    for _ in range(40):
        guarded("avail", git_ops.git_available)
        guarded("repo", lambda: git_ops.get_repo(root))
        guarded("snap", lambda: git_ops.create_pre_edit_snapshot(root))
    out["elapsed"] = time.time() - started
    out["attempts_after"] = len(import_attempts)
    out["available_after"] = guarded("avail", git_ops.git_available)
    out["repo_after"] = guarded("repo", lambda: git_ops.get_repo(root))
    out["repo_cwd"] = guarded("repo_cwd", lambda: git_ops.get_repo())
    out["repo_missing_path"] = guarded("repo_missing", lambda: git_ops.get_repo(root / "nope" / "deeper"))
    out["snapshot_str"] = guarded("snap_str", lambda: git_ops.create_pre_edit_snapshot(str(root), target_files=["a.txt"]))
    out["without"] = guarded("without", lambda: git_ops.without_repository("custom reason"))
    out["missing_text"] = git_ops.GIT_MISSING
    try:
        git_ops.ensure_git_tracking(root)
        out["ensure"] = "NO ERROR"
    except BaseException as exc:
        out["ensure"] = [type(exc).__name__, str(exc)]
    out["state"] = {"module": git_ops._git_state["module"] is not None, "negative": git_ops._git_state["missing_since"] is not None}
    out["warnings"] = [w for w in warnings if "GitPython could not start" in w]
    out["known_missing"] = git_ops.git_known_missing()

    from andromity.core import tools
    out["write"] = tools.execute_tool("write_file", {"path": "v.txt", "content": "v\n"})
    from andromity.server.rpc_handler import JsonRpcHandler
    from andromity.server.protocol import JsonRpcRequest

    async def ask():
        handler = JsonRpcHandler(send_notification=lambda n: None)
        info = await handler.handle_request(JsonRpcRequest(id=1, method="system.info", params={}))
        status = await handler.handle_request(JsonRpcRequest(id=2, method="git.status", params={"project_path": str(root)}))
        return info.to_dict(), status.to_dict()

    info, status = asyncio.run(asyncio.wait_for(ask(), 60))
    out["info_git_available"] = info.get("result", {}).get("git_available", "ABSENT")
    out["status"] = status
    result["out"] = out
'''

THREADS_BODY = r'''
    import time
    from pathlib import Path
    from andromity.core import git_ops
    root = Path(P["project"])
    os.chdir(root)
    barrier = threading.Barrier(24)
    outcomes = []

    def worker(index):
        try:
            barrier.wait(10)
            outcomes.append([git_ops.get_repo(root), git_ops.git_available(), git_ops.create_pre_edit_snapshot(root),
                             git_ops.without_repository("x")])
        except BaseException as exc:
            outcomes.append(f"{type(exc).__name__}: {exc}")

    started = time.time()
    threads = [threading.Thread(target=worker, args=(i,)) for i in range(24)]
    [t.start() for t in threads]
    [t.join(60) for t in threads]
    result["out"] = {
        "alive": sum(t.is_alive() for t in threads), "count": len(outcomes), "elapsed": time.time() - started,
        "errors": [o for o in outcomes if isinstance(o, str)],
        "repos": [o[0] for o in outcomes if not isinstance(o, str)],
        "available": [o[1] for o in outcomes if not isinstance(o, str)],
        "snapshots": [o[2] for o in outcomes if not isinstance(o, str)],
        "without": sorted({o[3] for o in outcomes if not isinstance(o, str)}),
        "attempts": len(import_attempts), "state": dict(git_ops._git_state),
        "available_after": git_ops.git_available(),
        "attempts_after_more": (git_ops.get_repo(root), len(import_attempts))[1],
    }

    from andromity.core import tools
    config.set_trusted(str(root))
    writes = []
    start = threading.Barrier(16)
    (root / "par").mkdir()

    def writer(index):
        try:
            start.wait(10)
            wrote = tools.execute_tool("write_file", {"path": f"par/{index}.txt", "content": f"v{index}\n"})
            edited = tools.execute_tool("edit_file", {"path": f"par/{index}.txt", "old_str": f"v{index}", "new_str": f"E{index}"})
            writes.append((index, wrote, edited))
        except BaseException as exc:
            writes.append((index, f"{type(exc).__name__}: {exc}", ""))

    writers = [threading.Thread(target=writer, args=(i,)) for i in range(16)]
    [t.start() for t in writers]
    [t.join(60) for t in writers]
    result["out"]["writes"] = sorted(writes)
    result["out"]["written"] = {i: (root / "par" / f"{i}.txt").read_text() for i in range(16) if (root / "par" / f"{i}.txt").exists()}
'''


def _shim_dir(base, name):
    shims = base / name
    shims.mkdir(parents=True, exist_ok=True)
    if os.name == "nt":
        for script in ("git.bat", "git.cmd"):
            (shims / script).write_text("@echo fatal: git is broken\r\n@exit /b 1\r\n")
        return shims
    script = shims / "git"
    script.write_text("#!/bin/sh\necho 'fatal: git is broken'\nexit 1\n")
    script.chmod(0o755)
    return shims


def variant(name, base):
    """(extra PATH dirs, extra environment) that make git missing or broken in one specific way."""
    base.mkdir(parents=True, exist_ok=True)
    if "&" in name:
        merged_dirs, merged_env = [], {}
        for part in name.split("&"):
            dirs, env = variant(part, base)
            merged_dirs += dirs
            merged_env.update(env)
        return merged_dirs, merged_env
    if name.endswith("@git"):
        dirs, env = variant(name[:-len("@git")], base)
        return [*dirs, Path(REAL_GIT).parent], env
    if name == "no_git":
        return [], {}
    if name == "exe_nonexistent":
        return [], {"GIT_PYTHON_GIT_EXECUTABLE": str(base / "nope" / "git.exe")}
    if name == "exe_is_directory":
        (base / "gitdir").mkdir(exist_ok=True)
        return [], {"GIT_PYTHON_GIT_EXECUTABLE": str(base / "gitdir")}
    if name == "exe_is_text_file":
        (base / "notgit.txt").write_text("not a program\n")
        return [], {"GIT_PYTHON_GIT_EXECUTABLE": str(base / "notgit.txt")}
    if name == "exe_invalid_binary":
        (base / "badgit.exe").write_bytes(b"MZ this is not an executable\n" * 4)
        return [], {"GIT_PYTHON_GIT_EXECUTABLE": str(base / "badgit.exe")}
    if name == "exe_exits_nonzero":
        return [], {"GIT_PYTHON_GIT_EXECUTABLE": sys.executable}
    if name == "exe_slow_failure":
        stall = f'"{sys.executable}" -c "import sys, time; time.sleep(0.5); sys.exit(1)"'
        if os.name == "nt":
            slow = base / "slowgit.bat"
            slow.write_text(f"@echo off\r\n{stall}\r\nexit /b 1\r\n")
        else:
            slow = base / "slowgit"
            slow.write_text(f"#!/bin/sh\n{stall}\nexit 1\n")
            slow.chmod(0o755)
        return [], {"GIT_PYTHON_GIT_EXECUTABLE": str(slow)}
    if name == "path_shim_script":
        return [_shim_dir(base, "shims")], {}
    if name == "path_shim_binary":
        shims = base / "binshim"
        shims.mkdir(exist_ok=True)
        target = shims / ("git.exe" if os.name == "nt" else "git")
        shutil.copy(sys.executable, target)
        target.chmod(0o755)
        return [shims], {}
    if name == "exe_empty":
        return [], {"GIT_PYTHON_GIT_EXECUTABLE": ""}
    if name == "exe_valid_real_git":
        return [], {"GIT_PYTHON_GIT_EXECUTABLE": str(REAL_GIT)}
    if name == "exe_wrapped_in_quotes":
        return [], {"GIT_PYTHON_GIT_EXECUTABLE": '"' + str(Path(REAL_GIT or "git")) + '"'}
    if name == "exe_with_wildcards":
        return [], {"GIT_PYTHON_GIT_EXECUTABLE": "git*?<>|.exe"}
    if name == "exe_relative_nonexistent":
        return [], {"GIT_PYTHON_GIT_EXECUTABLE": os.path.join("..", "..", "no", "such", "git")}
    if name == "refresh_quiet_no_git":
        return [], {"GIT_PYTHON_REFRESH": "quiet"}
    if name == "refresh_warn_no_git":
        return [], {"GIT_PYTHON_REFRESH": "warn"}
    if name.startswith("refresh_") and "+" in name:
        mode, base_name = name[len("refresh_"):].split("+", 1)
        dirs, env = variant(base_name, base)
        return dirs, {**env, "GIT_PYTHON_REFRESH": mode}
    raise KeyError(name)


BAD_EXES = ["exe_nonexistent", "exe_is_directory", "exe_is_text_file", "exe_wrapped_in_quotes", "exe_with_wildcards",
            "exe_relative_nonexistent", "exe_invalid_binary", "exe_exits_nonzero", "exe_empty"]
NO_PROBE_VARIANTS = ["no_git", "refresh_quiet_no_git", "refresh_warn_no_git", "exe_valid_real_git", "exe_nonexistent", "exe_empty",
                     "exe_exits_nonzero", "refresh_quiet+exe_nonexistent"]
BAD_EXE_ON_PATH_VARIANTS = [name + "@git" for name in BAD_EXES]
PATH_BROKEN_VARIANTS = ["path_shim_script", "path_shim_binary"]
LENIENT_REFRESH_VARIANTS = ["refresh_quiet+exe_nonexistent@git", "refresh_warn+exe_nonexistent@git",
                            "refresh_quiet+exe_invalid_binary@git", "refresh_quiet+path_shim_script"]
PROBED_VARIANTS = BAD_EXE_ON_PATH_VARIANTS + PATH_BROKEN_VARIANTS + LENIENT_REFRESH_VARIANTS
ALL_VARIANTS = NO_PROBE_VARIANTS + PROBED_VARIANTS


def needs_real_git(name):
    return "@git" in name or "wrapped_in_quotes" in name or "valid_real_git" in name


@pytest.fixture(scope="module")
def variant_runs(projects, tmp_path_factory):
    names = [n for n in ALL_VARIANTS if REAL_GIT or not needs_real_git(n)]
    jobs = []
    for name in names:
        work = tmp_path_factory.mktemp("variant_" + name.replace("@", "_").replace("+", "_"))
        path_dirs, env = variant(name, work / "fake")
        jobs.append((name, work, path_dirs, env, copied(projects, work)))

    def go(job):
        name, work, path_dirs, env, plan = job
        project = plan["projects"]["handmade_git_dir"]
        return run_child(work, VARIANT_BODY, {"project": project}, path_dirs=path_dirs, env=env, cwd=project)[0]["out"]

    with ThreadPoolExecutor(max_workers=8) as pool:
        runs = dict(zip(names, pool.map(go, jobs)))

    def run(name):
        if name not in runs:
            pytest.skip("needs a real git on the parent machine")
        return runs[name]
    return run


@pytest.mark.parametrize("name", ALL_VARIANTS)
def test_missing_or_broken_git_never_raises_and_never_returns_a_repository(variant_runs, name):
    out = variant_runs(name)
    assert out["errors"] == [], out["errors"]
    assert out["repo_first"] is None and out["repo_after"] is None and out["repo_cwd"] is None
    assert out["repo_missing_path"] is None
    assert out["snapshot_str"] is None
    assert out["available_after"] is False
    assert out["state"] == {"module": False, "negative": True}
    assert out["known_missing"] is True


@pytest.mark.parametrize("name", ALL_VARIANTS)
def test_git_available_is_false_from_the_very_first_call(variant_runs, name):
    assert variant_runs(name)["first_available"] is False


@pytest.mark.parametrize("name", ALL_VARIANTS)
def test_missing_or_broken_git_is_probed_at_most_once_per_window_not_on_every_call(variant_runs, name):
    out = variant_runs(name)
    assert out["attempts_after"] == out["attempts_first"] <= 1
    assert len(out["warnings"]) == out["attempts_first"]
    assert out["elapsed"] < 10, "160 calls took %.1fs: something probes git each time" % out["elapsed"]


@pytest.mark.parametrize("name", ALL_VARIANTS)
def test_missing_or_broken_git_gives_actionable_messages_and_keeps_editing(variant_runs, name):
    out = variant_runs(name)
    assert out["without"] == out["missing_text"]
    assert out["ensure"] == ["RuntimeError", out["missing_text"]]
    assert out["write"] == "Successfully wrote to v.txt"
    assert out["info_git_available"] is False
    assert out["status"]["result"] == {"is_git": False, "branch": None, "dirty": False, "files": []}
    assert leaks([out["without"], out["ensure"], out["write"], out["status"]]) == []


@pytest.mark.parametrize("name", NO_PROBE_VARIANTS)
def test_without_a_git_program_on_path_gitpython_is_never_imported_whatever_the_executable_variable_says(variant_runs, name):
    out = variant_runs(name)
    assert out["attempts_first"] == 0 and out["attempts_after"] == 0 and out["warnings"] == []


@pytest.mark.parametrize("name", PROBED_VARIANTS)
def test_a_git_on_path_that_gitpython_cannot_start_is_tried_exactly_once_and_reported_once(variant_runs, name):
    out = variant_runs(name)
    assert out["attempts_first"] == 1 and out["attempts_after"] == 1
    assert out["warnings"] == ["GitPython could not start the git program"]


@pytest.mark.parametrize("name", LENIENT_REFRESH_VARIANTS)
def test_gitpython_told_to_stay_quiet_about_a_git_it_cannot_run_still_counts_as_unusable(variant_runs, name):
    out = variant_runs(name)
    assert out["first_available"] is False and out["repo_first"] is None and out["info_git_available"] is False
    assert out["ensure"] == ["RuntimeError", out["missing_text"]]


INFO_FIRST_BODY = r'''
    from pathlib import Path
    from andromity.server.rpc_handler import JsonRpcHandler
    from andromity.server.protocol import JsonRpcRequest
    root = Path(P["project"])
    os.chdir(root)
    config.set_trusted(str(root))

    async def ask(method, **params):
        handler = JsonRpcHandler(send_notification=lambda n: None)
        return (await handler.handle_request(JsonRpcRequest(id=1, method=method, params=params))).to_dict()

    async def go():
        first = (await ask("system.info"))["result"]["git_available"]
        await ask("git.status", project_path=str(root))
        later = (await ask("system.info"))["result"]["git_available"]
        return first, later

    result["out"] = dict(zip(("first", "later"), asyncio.run(go())))
'''


@pytest.fixture(scope="module")
def info_first_runs(projects, tmp_path_factory):
    names = [n for n in ["exe_exits_nonzero@git", "path_shim_script"] if REAL_GIT or not needs_real_git(n)]
    jobs = []
    for name in names:
        work = tmp_path_factory.mktemp("info_" + name.replace("@", "_"))
        path_dirs, env = variant(name, work / "fake")
        jobs.append((work, path_dirs, env, copied(projects, work)))

    def go(job):
        work, path_dirs, env, plan = job
        project = plan["projects"]["handmade_git_dir"]
        return run_child(work, INFO_FIRST_BODY, {"project": project}, path_dirs=path_dirs, env=env, cwd=project)[0]["out"]

    with ThreadPoolExecutor(max_workers=2) as pool:
        return dict(zip(names, pool.map(go, jobs)))


@pytest.mark.parametrize("name", ["exe_exits_nonzero@git", "path_shim_script"])
def test_a_fresh_engines_first_system_info_matches_what_later_calls_see(info_first_runs, name):
    if name not in info_first_runs:
        pytest.skip("needs a real git on the parent machine")
    out = info_first_runs[name]
    assert out["first"] is False
    assert out["later"] is False


@pytest.fixture(scope="module")
def thread_runs(projects, tmp_path_factory):
    runs = {}

    def run(name):
        if name not in runs:
            if needs_real_git(name) and not REAL_GIT:
                pytest.skip("needs a real git on the parent machine")
            work = tmp_path_factory.mktemp("threads_" + name.replace("@", "_"))
            path_dirs, env = variant(name, work / "fake")
            plan = copied(projects, work)
            result, _ = run_child(work, THREADS_BODY, {"project": plan["projects"]["handmade_git_dir"]},
                                  path_dirs=path_dirs, env=env, cwd=plan["projects"]["handmade_git_dir"])
            runs[name] = result["out"]
        return runs[name]
    return run


RACE_BODY = r'''
    from pathlib import Path
    from andromity.core import git_ops
    root = Path(P["project"])
    os.chdir(root)
    barrier = threading.Barrier(P["threads"])
    found = []

    def worker():
        barrier.wait(10)
        try:
            found.append(git_ops.get_repo(root))
        except BaseException as exc:
            found.append(f"{type(exc).__name__}: {exc}")

    threads = [threading.Thread(target=worker) for _ in range(P["threads"])]
    [t.start() for t in threads]
    [t.join(60) for t in threads]
    leaked = [f for f in found if f is not None]
    downstream = None
    if leaked and not isinstance(leaked[0], str):
        try:
            downstream = git_ops.status_entries(leaked[0])
        except BaseException as exc:
            downstream = f"{type(exc).__name__}: {exc}"[:300]
    result["out"] = {"leaked": len(leaked), "kinds": sorted({type(f).__name__ for f in leaked}), "downstream": downstream,
                     "attempts": len(import_attempts)}
'''


def race_jobs(projects, tmp_path_factory, label, variant_name, count, threads):
    if needs_real_git(variant_name) and not REAL_GIT:
        pytest.skip("needs a real git on the parent machine")
    jobs = []
    for index in range(count):
        work = tmp_path_factory.mktemp(f"{label}{index}")
        path_dirs, env = variant(variant_name, work / "fake")
        jobs.append((work, path_dirs, env, copied(projects, work), threads))

    def go(job):
        work, path_dirs, env, plan, threads = job
        project = plan["projects"]["handmade_git_dir"]
        return run_child(work, RACE_BODY, {"project": project, "threads": threads}, path_dirs=path_dirs, env=env, cwd=project)[0]["out"]

    with ThreadPoolExecutor(max_workers=count) as pool:
        return list(pool.map(go, jobs))


@pytest.fixture(scope="module")
def race_runs(projects, tmp_path_factory):
    return race_jobs(projects, tmp_path_factory, "race", "path_shim_script", 6, 24)


@pytest.fixture(scope="module")
def serial_import_run(projects, tmp_path_factory):
    return race_jobs(projects, tmp_path_factory, "serial", "exe_slow_failure@git", 1, 8)[0]


def test_concurrent_first_use_tries_to_start_gitpython_once_not_once_per_thread(serial_import_run):
    assert serial_import_run["attempts"] == 1, serial_import_run
    assert serial_import_run["leaked"] == 0


def test_concurrent_first_use_never_hands_out_a_repository_when_gitpython_cannot_start(race_runs):
    leaked = [run for run in race_runs if run["leaked"]]
    assert leaked == [], f"{len(leaked)} of {len(race_runs)} fresh engines returned a Repo from a failed GitPython import: {leaked[:2]}"
    assert [run["attempts"] for run in race_runs] == [1] * len(race_runs)


@pytest.mark.parametrize("name", ["no_git", "exe_exits_nonzero", "exe_exits_nonzero@git", "path_shim_script"])
def test_concurrent_get_repo_calls_from_threads_are_safe_and_bounded(thread_runs, name):
    out = thread_runs(name)
    assert out["alive"] == 0 and out["count"] == 24 and out["errors"] == []
    assert set(map(type, out["repos"])) == {type(None)}
    assert out["snapshots"] == [None] * 24
    assert out["available"] == [False] * 24
    assert out["available_after"] is False
    assert out["attempts_after_more"] == out["attempts"] == (1 if name in ("exe_exits_nonzero@git", "path_shim_script") else 0)
    assert out["elapsed"] < 60
    assert [w[1].startswith("Successfully") and w[2].startswith("Successfully") for w in out["writes"]] == [True] * 16, out["writes"]
    assert out["written"] == {str(i): f"E{i}\n" for i in range(16)}
    assert leaks(out["writes"]) == []


RPC_PRELUDE = r'''
    import time
    from pathlib import Path
    from andromity.core import git_ops
    from andromity.server.rpc_handler import JsonRpcHandler
    from andromity.server.protocol import JsonRpcRequest
    root = Path(P["project"])
    os.chdir(root)
    config.set_trusted(str(root))
    notes = []
    handler = JsonRpcHandler(send_notification=lambda n: notes.append((n.method, n.params)))

    async def rpc(method, **params):
        request = JsonRpcRequest(id=1, method=method, params={"project_path": str(root), **params})
        return (await asyncio.wait_for(handler.handle_request(request), 60)).to_dict()

    async def available():
        return (await rpc("system.info"))["result"]["git_available"]
'''

STATE_BODY = RPC_PRELUDE + r'''
    git_ops.MISSING_GIT_RECHECK_S = 1.5
    real_dir, stripped, mode = P["real_git_dir"], P["stripped"], P["mode"]
    with_git = real_dir + os.pathsep + stripped
    out = {"mode": mode}

    def snap():
        repo = git_ops.get_repo(root)
        return {"available": git_ops.git_available(), "repo": repo is not None,
                "snapshot": git_ops.create_pre_edit_snapshot(root, target_files=["a.txt"]) is not None,
                "without": git_ops.without_repository("reason"), "known_missing": git_ops.git_known_missing()}

    async def scenario():
        if mode == "installed_later":
            out["before"] = snap()
            os.environ["PATH"] = with_git
            out["inside_window"] = snap()
            time.sleep(1.7)
            out["after"] = snap()
            out["info"] = await available()
            out["status"] = await rpc("git.status")
        else:
            out["before"] = snap()
            out["info_before"] = await available()
            os.environ["PATH"] = stripped
            out["removed"] = snap()
            out["status_first"] = await rpc("git.status")
            out["info_after_failure"] = await available()
            out["status_second"] = await rpc("git.status")
            out["after_failure"] = snap()
            os.environ["PATH"] = with_git
            out["restored_inside_window"] = snap()
            time.sleep(1.7)
            out["recovered"] = snap()
            out["info_recovered"] = await available()
            out["status_recovered"] = await rpc("git.status")
        from andromity.core import tools
        out["write"] = tools.execute_tool("write_file", {"path": "late.txt", "content": "late\n"})
        out["write_exists"] = (root / "late.txt").exists()

    asyncio.run(scenario())
    result["out"] = out
'''

WHICH_BODY = r'''
    from pathlib import Path
    from andromity.core import git_ops
    root = Path(P["project"])
    calls = []
    real_which = shutil.which
    shutil.which = lambda *a, **k: (calls.append(a), real_which(*a, **k))[1]
    for _ in range(50):
        git_ops.get_repo(root)
    result["out"] = {"which_calls": len(calls)}
'''

MAP_BODY = RPC_PRELUDE + r'''
    git_ops.MISSING_GIT_RECHECK_S = 0.3
    stripped, with_git = P["stripped"], P["with_git"]
    calls = [("status", "git.status", {}), ("diff", "git.diff", {}), ("show_head", "git.show_file", {"path": "a.txt"}),
             ("show_index", "git.show_file", {"path": "a.txt", "ref": "INDEX"}), ("file_diff", "git.file_diff", {"path": "a.txt"}),
             ("numstat", "git.diff_numstat", {}), ("revert", "git.revert_file", {"path": "a.txt"})]

    async def go():
        out = {}
        for name, method, params in calls:
            os.environ["PATH"] = with_git
            time.sleep(0.4)
            before = git_ops.git_available()
            os.environ["PATH"] = stripped
            answer = await rpc(method, **params)
            out[name] = {"before": before, "answer": answer, "after": await available()}
        return out

    result["out"] = asyncio.run(go())
'''

GONE_AFTER_TURN_BODY = SCRIPTED + RPC_PRELUDE + r'''
    stripped = P["stripped"]

    async def go():
        out = {}
        with patch("andromity.core.agent.stream_completion", side_effect=scripted(AGENT_CALLS)):
            await rpc("agent.prompt", prompt="go", session_id="gone", mode="full")
            for _ in range(600):
                if any(m == "agent/done" for m, _ in notes):
                    break
                await asyncio.sleep(0.05)
        await asyncio.sleep(0.5)
        out["records"] = [{k: bool(v) for k, v in r.items() if k in ("snapshot_hash", "after_hash")}
                          for r in handler._active_sessions["gone"].undo_stack]
        os.environ["PATH"] = stripped
        turn = {"session_id": "gone", "turn_index": 0}
        out["turn_changes"] = (await rpc("git.turn_changes", **turn))["result"]["error"]
        out["turn_file_diff"] = (await rpc("git.turn_file_diff", path="agent.txt", **turn))["result"]["notice"]
        out["turn_revert_file"] = (await rpc("git.turn_revert_file", path="agent.txt", **turn))["result"]["error"]
        out["provenance"] = (await rpc("pr.provenance", base_ref="HEAD"))["result"]["error"]
        out["undo"] = (await rpc("session.undo", session_id="gone", turn_index=0))["result"]["error"]
        out["receipt"] = (await rpc("session.receipt", **turn))["result"]
        out["files"] = [(root / "agent.txt").exists(), (root / "b.txt").read_text()]
        return out

    result["out"] = asyncio.run(go())
'''

MID_TURN_BODY = SCRIPTED + RPC_PRELUDE + r'''
    stripped = P["stripped"]

    def removing_git(calls):
        state = {"n": 0}

        async def stream(messages, tools=None, **kwargs):
            state["n"] += 1
            if state["n"] == 1:
                for call_id, name, args in calls:
                    yield ToolCallStart(tool_name=name, tool_id=call_id)
                    yield ToolCallDelta(tool_id=call_id, args_json_chunk=json.dumps(args))
                    yield ToolCallEnd(tool_id=call_id)
                yield Done()
            else:
                os.environ["PATH"] = stripped
                yield TextDelta(text="done")
                yield Done(usage={"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2})
        return stream

    async def go():
        out = {}
        with patch("andromity.core.agent.stream_completion", side_effect=removing_git(AGENT_CALLS)):
            out["response"] = await rpc("agent.prompt", prompt="go", session_id="mid", mode="full")
            for _ in range(600):
                if any(m == "agent/done" for m, _ in notes):
                    break
                await asyncio.sleep(0.05)
        await asyncio.sleep(0.5)
        out["notes"] = json.dumps([p for m, p in notes], default=str)
        out["done"] = [p for m, p in notes if m == "agent/done"]
        out["files"] = [(root / "agent.txt").exists(), (root / "b.txt").read_text()]
        out["receipt"] = await rpc("session.receipt", session_id="mid", turn_index=0)
        out["undo"] = await rpc("session.undo", session_id="mid", turn_index=0)
        return out

    result["out"] = asyncio.run(go())
'''

DELETED_EXE_BODY = RPC_PRELUDE + r'''
    git_ops.MISSING_GIT_RECHECK_S = 0.3
    wrapper = Path(P["fake"])
    saved = wrapper.read_text()
    (root / "a.txt").write_text("changed\n")

    async def go():
        out = {"before": git_ops.git_available()}
        out["working_status"] = (await rpc("git.status"))["result"]["is_git"]
        out["working_file_diff"] = "changed" in json.dumps(await rpc("git.file_diff", path="a.txt"))
        out["working_info"] = await available()
        wrapper.unlink()
        out["file_diff_after_delete"] = await rpc("git.file_diff", path="a.txt")
        out["info_after_failure"] = await available()
        time.sleep(0.4)
        out["after_window"] = git_ops.git_available()
        out["info_after_window"] = await available()
        out["status_after_window"] = await rpc("git.status")
        wrapper.write_text(saved)
        time.sleep(0.4)
        out["recovered"] = git_ops.git_available()
        out["info_recovered"] = await available()
        out["status_recovered"] = (await rpc("git.status"))["result"]["is_git"]
        return out

    result["out"] = asyncio.run(go())
'''

CONFIGURED_BODY = RPC_PRELUDE + r'''
    async def go():
        repo = git_ops.get_repo(root)
        return {"which": shutil.which("git"), "available": git_ops.git_available(), "repo": repo is not None,
                "snapshot": git_ops.create_pre_edit_snapshot(root, target_files=["a.txt"]) is not None,
                "info": await available(), "status": await rpc("git.status"),
                "without": git_ops.without_repository("reason"), "info_after": await available(),
                "attempts": len(import_attempts)}

    result["out"] = asyncio.run(go())
'''

HEARTBEAT_BODY = RPC_PRELUDE + r'''
    async def go():
        gaps, running = [], {"on": True}

        async def beat():
            last = time.monotonic()
            while running["on"]:
                await asyncio.sleep(0.02)
                now = time.monotonic()
                gaps.append(now - last)
                last = now

        heart = asyncio.create_task(beat())
        await asyncio.sleep(0.1)
        answer = await rpc("git.status")
        running["on"] = False
        await heart
        return {"max_gap": max(gaps), "answer": answer}

    result["out"] = asyncio.run(go())
'''

BLOCKED_SPAWN_BODY = RPC_PRELUDE + r'''
    import git.cmd
    real_popen = git.cmd.safer_popen
    blocked = {"on": True}

    def spawn(*args, **kwargs):
        if blocked["on"]:
            raise PermissionError(13, "Access is denied")
        return real_popen(*args, **kwargs)

    async def go():
        out = {"before": git_ops.git_available()}
        git.cmd.safer_popen = spawn
        out["blocked"] = await rpc("git.status")
        blocked["on"] = False
        out["info_after"] = await available()
        out["unblocked"] = await rpc("git.status")
        return out

    result["out"] = asyncio.run(go())
'''


@pytest.fixture(scope="module")
def scenarios(projects, tmp_path_factory):
    """Every scenario that needs a real git on the parent machine, run together in separate child interpreters."""
    if not REAL_GIT:
        pytest.skip("needs a real git on the parent machine")
    real_dir = str(Path(REAL_GIT).parent)
    base = {"real_git_dir": real_dir, "stripped": stripped_path(), "with_git": real_dir + os.pathsep + stripped_path()}
    jobs = {}

    def add(label, body, extra=None, path_dirs=None, kind="real_repo", fake=False, env=None):
        work = tmp_path_factory.mktemp(label)
        project = copied(projects, work)["projects"][kind]
        params, env = {"project": project, **base, **(extra or {})}, dict(env or {})
        if fake:
            executable = _wrapper_git(work / "fake")
            params["fake"], env["GIT_PYTHON_GIT_EXECUTABLE"] = str(executable), str(executable)
        jobs[label] = (work, body, params, [real_dir] if path_dirs is None else path_dirs, env, project)

    add("installed_later", STATE_BODY, {"mode": "installed_later"}, path_dirs=[])
    add("removed_later", STATE_BODY, {"mode": "removed_later"})
    add("mapped", MAP_BODY)
    add("gone", GONE_AFTER_TURN_BODY)
    add("mid", MID_TURN_BODY)
    add("blocked", BLOCKED_SPAWN_BODY)
    add("deleted", DELETED_EXE_BODY, fake=True)
    add("configured", CONFIGURED_BODY, path_dirs=[], env={"GIT_PYTHON_GIT_EXECUTABLE": REAL_GIT})

    def go(job):
        work, body, params, dirs, env, project = job
        return run_child(work, body, params, path_dirs=dirs, env=env, cwd=project)[0]["out"]

    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        return dict(zip(jobs, pool.map(go, jobs.values())))


@pytest.fixture(scope="module")
def state_runs(scenarios):
    return lambda mode: scenarios[mode]


def test_git_installed_after_the_engine_started_is_picked_up_once_the_recheck_window_has_passed(state_runs):
    out = state_runs("installed_later")
    assert out["before"]["available"] is False and out["before"]["repo"] is False and out["before"]["snapshot"] is False
    assert out["before"]["known_missing"] is True
    assert out["inside_window"]["available"] is False, "a negative answer is meant to be remembered for the recheck window"
    assert out["after"]["available"] is True and out["after"]["repo"] is True and out["after"]["snapshot"] is True
    assert out["after"]["without"] == "reason" and out["after"]["known_missing"] is False
    assert out["info"] is True
    assert out["status"]["result"]["is_git"] is True
    assert out["write"].startswith("Successfully")


def test_git_removed_while_the_engine_runs_is_reported_cleanly_and_recovers_when_it_returns(state_runs):
    out = state_runs("removed_later")
    assert out["before"]["available"] is True and out["before"]["snapshot"] is True and out["info_before"] is True
    assert out["removed"]["snapshot"] is False
    assert out["status_first"]["error"]["message"] == GIT_MISSING_TEXT
    assert out["info_after_failure"] is False
    assert out["status_second"]["result"] == {"is_git": False, "branch": None, "dirty": False, "files": []}
    assert out["after_failure"]["available"] is False and out["after_failure"]["known_missing"] is True
    assert out["after_failure"]["without"] == GIT_MISSING_TEXT
    assert out["restored_inside_window"]["available"] is False
    assert out["recovered"]["available"] is True and out["recovered"]["repo"] is True and out["recovered"]["snapshot"] is True
    assert out["info_recovered"] is True and out["status_recovered"]["result"]["is_git"] is True
    assert out["write"].startswith("Successfully") and out["write_exists"] is True
    assert leaks(out) == []


def test_a_missing_git_is_probed_once_not_with_a_path_scan_on_every_call(projects, tmp_path_factory):
    work = tmp_path_factory.mktemp("which")
    plan = copied(projects, work)
    project = plan["projects"]["handmade_git_dir"]
    result, _ = run_child(work, WHICH_BODY, {"project": project}, cwd=project)
    assert result["out"]["which_calls"] == 1


@pytest.fixture(scope="module")
def mapped_runs(scenarios):
    return scenarios["mapped"]


@pytest.mark.parametrize("name", ["status", "diff", "show_head", "show_index", "file_diff", "numstat", "revert"])
def test_every_git_rpc_turns_a_vanished_git_into_the_missing_git_message_and_remembers_it(mapped_runs, name):
    entry = mapped_runs[name]
    assert entry["before"] is True
    assert entry["answer"]["error"]["message"] == GIT_MISSING_TEXT
    assert entry["after"] is False
    assert leaks(entry["answer"]) == []


@pytest.fixture(scope="module")
def gone_after_turn_run(scenarios):
    return scenarios["gone"]


def test_after_git_vanishes_turn_review_rpcs_stay_friendly_and_nothing_is_lost(gone_after_turn_run):
    out = gone_after_turn_run
    assert out["records"] == [{"snapshot_hash": True, "after_hash": True}]
    for key in ("turn_changes", "turn_file_diff", "turn_revert_file", "provenance", "undo"):
        assert leaks(out[key]) == [], (key, out[key])
    assert out["files"] == [True, "GAMMA\n"]
    assert out["receipt"]["success"] is True and leaks(out["receipt"]) == []


@pytest.mark.xfail(strict=True, reason="turn_changes, turn_file_diff, turn_revert_file, pr.provenance and session.undo catch every exception "
                                       "themselves, so a vanished Git never reaches handle_request's GitCommandNotFound mapping: the user "
                                       "reads 'Try again' / 'couldn't be matched' / 'checkpoint is incomplete' and system.info keeps saying "
                                       "git_available: true (rpc_handler.py:1216-1232 session.undo, 3366-3432 pr.provenance and the turn handlers)")
@pytest.mark.parametrize("key", ["turn_changes", "turn_file_diff", "turn_revert_file", "provenance", "undo"])
def test_after_git_vanishes_turn_review_rpcs_say_that_git_is_missing(gone_after_turn_run, key):
    assert "Git is not installed" in gone_after_turn_run[key]


@pytest.fixture(scope="module")
def mid_turn_run(scenarios):
    return scenarios["mid"]


def test_git_vanishing_in_the_middle_of_a_turn_does_not_break_the_turn_or_leak(mid_turn_run):
    out = mid_turn_run
    assert out["response"]["result"]["status"] == "started"
    assert out["done"] and out["done"][0]["outcome"] == "success"
    assert out["files"] == [True, "GAMMA\n"]
    assert leaks(out["notes"]) == []
    assert leaks(out["receipt"]) == [] and leaks(out["undo"]) == []
    assert out["undo"]["result"]["success"] is False and "preserved" in out["undo"]["result"]["error"]


def _wrapper_git(base):
    """A configured git executable that simply runs the real one, so it can be deleted and restored."""
    base.mkdir(parents=True, exist_ok=True)
    if os.name == "nt":
        wrapper = base / "wrapgit.bat"
        wrapper.write_text(f'@"{REAL_GIT}" %*\r\n')
    else:
        wrapper = base / "wrapgit"
        wrapper.write_text(f'#!/bin/sh\nexec "{REAL_GIT}" "$@"\n')
        wrapper.chmod(0o755)
    return wrapper


@pytest.fixture(scope="module")
def deleted_exe_run(scenarios):
    return scenarios["deleted"]


def test_a_configured_executable_that_vanishes_is_reported_once_a_command_needs_it_and_stays_missing_until_it_returns(deleted_exe_run):
    out = deleted_exe_run
    assert out["before"] is True and out["working_status"] is True and out["working_file_diff"] is True and out["working_info"] is True
    assert out["file_diff_after_delete"]["error"]["message"] == GIT_MISSING_TEXT
    assert out["info_after_failure"] is False
    assert out["after_window"] is False and out["info_after_window"] is False, "the recheck must refresh GitPython's executable"
    assert out["status_after_window"]["result"] == {"is_git": False, "branch": None, "dirty": False, "files": []}
    assert out["recovered"] is True and out["info_recovered"] is True and out["status_recovered"] is True
    assert leaks(out) == []


@pytest.fixture(scope="module")
def blocked_spawn_run(scenarios):
    return scenarios["blocked"]


@pytest.mark.xfail(strict=os.name == "nt", reason="on Windows GitPython reports any OSError from starting git (for example PermissionError "
                                                  "when security software blocks git.exe for a moment) as GitCommandNotFound; "
                                                  "handle_request then says Git is not installed and git_went_missing() switches every "
                                                  "Git feature off for 30 s although Git is installed (rpc_handler.py:565-575, "
                                                  "git_ops.py:82)")
def test_a_blocked_git_start_is_not_mistaken_for_an_uninstalled_git(blocked_spawn_run):
    out = blocked_spawn_run
    assert out["before"] is True
    assert "Git is not installed" not in out["blocked"]["error"]["message"]
    assert out["info_after"] is True
    assert out["unblocked"]["result"]["is_git"] is True


RECOVERY_BODY = RPC_PRELUDE + r'''
    git_ops.MISSING_GIT_RECHECK_S = 0.3

    async def go():
        out = {"first": git_ops.git_available()}
        if P["fix"] == "unset_env":
            os.environ.pop("GIT_PYTHON_GIT_EXECUTABLE", None)
        os.environ["PATH"] = P["with_git"]
        time.sleep(0.4)
        repo = git_ops.get_repo(root)
        out["second"] = git_ops.git_available()
        out["repo"] = repo is not None
        out["snapshot"] = git_ops.create_pre_edit_snapshot(root, target_files=["a.txt"]) is not None
        out["status"] = (await rpc("git.status"))["result"]["is_git"]
        return out

    result["out"] = asyncio.run(go())
'''

RECOVERY_CASES = [("path_shim_script", "path"), ("path_shim_binary", "path"), ("exe_exits_nonzero", "unset_env"),
                  ("exe_invalid_binary", "unset_env"), ("exe_nonexistent", "unset_env")]


@pytest.fixture(scope="module")
def recovery_runs(projects, tmp_path_factory):
    if not REAL_GIT:
        pytest.skip("needs a real git on the parent machine")
    real_dir = str(Path(REAL_GIT).parent)
    jobs = []
    for name, fix in RECOVERY_CASES:
        work = tmp_path_factory.mktemp("recover_" + name)
        path_dirs, env = variant(name, work / "fake")
        project = copied(projects, work)["projects"]["real_repo"]
        params = {"project": project, "fix": fix, "with_git": real_dir + os.pathsep + stripped_path()}
        jobs.append((work, params, path_dirs, env, project))

    def go(job):
        work, params, path_dirs, env, project = job
        return run_child(work, RECOVERY_BODY, params, path_dirs=path_dirs, env=env, cwd=project)[0]["out"]

    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        return dict(zip([name for name, _ in RECOVERY_CASES], pool.map(go, jobs)))


@pytest.mark.parametrize("name", [name for name, _ in RECOVERY_CASES])
def test_a_failed_gitpython_start_recovers_once_a_working_git_appears(recovery_runs, name):
    out = recovery_runs[name]
    assert out["first"] is False
    assert out["second"] is True and out["repo"] is True and out["snapshot"] is True and out["status"] is True


def test_a_git_given_only_by_gitpythons_executable_variable_is_reported_missing_consistently(scenarios):
    out = scenarios["configured"]
    assert out["which"] is None
    assert out["available"] is False and out["repo"] is False and out["snapshot"] is False
    assert out["info"] is False and out["info_after"] is False
    assert out["status"]["result"] == {"is_git": False, "branch": None, "dirty": False, "files": []}
    assert out["without"] == GIT_MISSING_TEXT
    assert out["attempts"] == 0
    assert leaks(out) == []


SHIM_CONFIGURED_BODY = RPC_PRELUDE + r'''
    git_ops.MISSING_GIT_RECHECK_S = 0.3

    async def go():
        out = {"first": git_ops.git_available(), "which": shutil.which("git")}
        repo = git_ops.get_repo(root)
        out["repo"] = repo is not None
        out["snapshot"] = git_ops.create_pre_edit_snapshot(root, target_files=["a.txt"]) is not None
        out["info"] = await available()
        status = await rpc("git.status")
        out["status_is_git"] = status.get("result", {}).get("is_git")
        out["status_error"] = status.get("error", {}).get("message")
        out["info_after"] = await available()
        time.sleep(0.4)
        out["available_after_window"] = git_ops.git_available()
        return out

    result["out"] = asyncio.run(go())
'''


@pytest.fixture(scope="module")
def shim_configured_run(projects, tmp_path_factory):
    work = tmp_path_factory.mktemp("shim_configured")
    path_dirs, env = variant("path_shim_script&exe_valid_real_git", work / "fake")
    project = copied(projects, work)["projects"]["real_repo"]
    return run_child(work, SHIM_CONFIGURED_BODY, {"project": project}, path_dirs=path_dirs, env=env, cwd=project)[0]["out"]


@pytest.mark.skipif(not REAL_GIT, reason="needs a real git")
@pytest.mark.xfail(strict=os.name == "nt", reason="the probe trusts shutil.which, which on Windows accepts git.bat/git.cmd from PATH, but "
                                                  "Andromity's own commands launch a literal `git` that CreateProcess cannot run from a "
                                                  ".bat/.cmd; with such a shim first on PATH and a valid GIT_PYTHON_GIT_EXECUTABLE (so "
                                                  "GitPython's refresh succeeds) git_available() is True, snapshots fail, git.status "
                                                  "answers 'Git is not installed', and the cycle repeats every recheck window "
                                                  "(git_ops.py:28-32)")
def test_a_path_program_that_the_commands_cannot_launch_is_not_counted_as_git(shim_configured_run):
    out = shim_configured_run
    assert out["first"] is False or (out["snapshot"] is True and out["status_is_git"] is True)
    assert not (out["available_after_window"] is True and out["status_is_git"] is not True)


@pytest.fixture(scope="module")
def heartbeat_run(projects, tmp_path_factory):
    work = tmp_path_factory.mktemp("heartbeat")
    if not REAL_GIT:
        pytest.skip("needs a real git on the parent machine")
    path_dirs, env = variant("exe_slow_failure@git", work / "fake")
    project = copied(projects, work)["projects"]["handmade_git_dir"]
    return run_child(work, HEARTBEAT_BODY, {"project": project}, path_dirs=path_dirs, env=env, cwd=project)[0]["out"]


@pytest.mark.xfail(strict=True, reason="the first probe (and every recheck after the 30 s window) runs on the event-loop thread inside "
                                       "_review_repo and the other synchronous get_repo() callers, so a git that is slow to fail "
                                       "(0.5 s here; seconds under antivirus; forever for a hung executable) freezes every RPC and "
                                       "every streaming notification while it is tried (rpc_handler.py:3286 get_repo, git_ops.py:28-62)")
def test_probing_git_does_not_freeze_the_event_loop(heartbeat_run):
    assert heartbeat_run["answer"]["result"]["is_git"] is False
    assert heartbeat_run["max_gap"] < 0.3, heartbeat_run["max_gap"]


def test_terminal_undo_note_names_missing_git(tui_run):
    note = next(t for t in tui_run["final"] if "File revert unavailable" in t)
    assert "no git repo" not in note and "Git is not installed" in note


@pytest.fixture
def fresh_state(monkeypatch):
    from andromity.core import git_ops
    monkeypatch.setitem(git_ops._git_state, "module", None)
    monkeypatch.setitem(git_ops._git_state, "missing_since", None)
    monkeypatch.delenv("GIT_PYTHON_GIT_EXECUTABLE", raising=False)
    return git_ops


@pytest.fixture
def import_attempts(monkeypatch):
    """Makes `import git` fail with the given exception and counts the attempts; no git program is ever started."""
    class Attempts(list):
        finder = None

    attempts = Attempts()

    class Finder:
        error: BaseException = ImportError("Failed to initialize: Bad git executable")

        @classmethod
        def find_spec(cls, name, path=None, target=None):
            if name == "git":
                attempts.append(1)
                raise cls.error
            return None

    monkeypatch.delitem(sys.modules, "git", raising=False)
    monkeypatch.setattr(sys, "meta_path", [Finder, *sys.meta_path])
    attempts.finder = Finder
    return attempts


class FakeGit(types.ModuleType):
    """Stands in for GitPython: counts refresh() calls and can fail them or report GIT_OK = False."""

    def __init__(self):
        super().__init__("git")
        self.GIT_OK = True
        self.refreshes = 0
        self.refresh_error = None
        self.refresh_delay = 0.0
        self.refresh = self._refresh

    def _refresh(self, path=None):
        self.refreshes += 1
        if self.refresh_delay:
            time.sleep(self.refresh_delay)
        if self.refresh_error is not None:
            raise self.refresh_error


@pytest.fixture
def fake_git(monkeypatch):
    module = FakeGit()
    monkeypatch.setitem(sys.modules, "git", module)
    return module


def test_a_negative_answer_is_remembered_for_the_window_and_checked_again_after_it(fresh_state, monkeypatch):
    looked = []
    monkeypatch.setattr(shutil, "which", lambda name: (looked.append(name), None)[1])
    monkeypatch.setattr(fresh_state, "MISSING_GIT_RECHECK_S", 0.2)
    assert [fresh_state.git_available() for _ in range(6)] == [False] * 6
    assert looked == ["git"] and fresh_state.git_known_missing() is True
    time.sleep(0.3)
    assert fresh_state.git_available() is False
    assert looked == ["git", "git"]
    assert [fresh_state.git_available() for _ in range(4)] == [False] * 4
    assert looked == ["git", "git"]


def test_a_working_git_is_remembered_and_never_probed_again(fresh_state, monkeypatch, fake_git):
    looked = []
    monkeypatch.setattr(shutil, "which", lambda name: (looked.append(name), "/bin/git")[1])
    assert fresh_state.git_available() is True
    monkeypatch.setattr(shutil, "which", lambda name: pytest.fail("PATH must not be scanned again"))
    assert [fresh_state.git_available() for _ in range(5)] == [True] * 5
    assert fresh_state.git_known_missing() is False and looked == ["git"] and fake_git.refreshes == 1


def test_asking_whether_git_is_known_to_be_missing_never_probes(fresh_state, monkeypatch, fake_git):
    monkeypatch.setattr(shutil, "which", lambda name: pytest.fail("known-missing must not probe"))
    assert fresh_state.git_known_missing() is False
    monkeypatch.setitem(fresh_state._git_state, "missing_since", time.monotonic())
    assert fresh_state.git_known_missing() is True
    assert fake_git.refreshes == 0


def test_going_missing_forgets_a_working_git_and_is_rechecked_after_the_window(fresh_state, monkeypatch, fake_git):
    present = {"path": "/bin/git"}
    monkeypatch.setattr(shutil, "which", lambda name: present["path"])
    monkeypatch.setattr(fresh_state, "MISSING_GIT_RECHECK_S", 0.2)
    assert fresh_state.git_available() is True
    present["path"] = None
    fresh_state.git_went_missing()
    assert fresh_state.git_known_missing() is True and fresh_state.git_available() is False
    assert fresh_state.without_repository("reason") == fresh_state.GIT_MISSING
    present["path"] = "/bin/git"
    assert fresh_state.git_available() is False, "still inside the window"
    time.sleep(0.3)
    assert fresh_state.git_available() is True and fresh_state.git_known_missing() is False


@pytest.mark.parametrize("value", [None, "", "/opt/custom/git", "git"])
def test_without_a_git_program_on_path_gitpython_is_never_touched_whatever_the_executable_variable_says(
        fresh_state, monkeypatch, fake_git, value):
    monkeypatch.setattr(shutil, "which", lambda name: None)
    monkeypatch.setattr(fresh_state, "MISSING_GIT_RECHECK_S", 0)
    if value is not None:
        monkeypatch.setenv("GIT_PYTHON_GIT_EXECUTABLE", value)
    fake_git.refresh_error = AssertionError("GitPython must not be refreshed when git is not on PATH")
    assert [fresh_state.git_available() for _ in range(3)] == [False] * 3
    assert fake_git.refreshes == 0


@pytest.mark.parametrize("value", [None, "", "/opt/custom/git"])
def test_without_a_git_program_on_path_gitpython_is_never_imported(fresh_state, monkeypatch, import_attempts, value):
    monkeypatch.setattr(shutil, "which", lambda name: None)
    if value is not None:
        monkeypatch.setenv("GIT_PYTHON_GIT_EXECUTABLE", value)
    assert fresh_state.git_available() is False and import_attempts == []


def test_the_executable_variable_never_stands_in_for_a_git_program_on_path(fresh_state, monkeypatch, import_attempts):
    seen = []
    monkeypatch.setattr(shutil, "which", lambda name: (seen.append(name), None)[1])
    monkeypatch.setenv("GIT_PYTHON_GIT_EXECUTABLE", "/opt/custom/git")
    assert fresh_state.git_available() is False
    assert seen == ["git"] and import_attempts == []


def test_a_loaded_gitpython_is_refreshed_before_every_check_so_a_vanished_executable_is_noticed(fresh_state, monkeypatch, fake_git, caplog):
    monkeypatch.setattr(shutil, "which", lambda name: "/bin/git")
    monkeypatch.setattr(fresh_state, "MISSING_GIT_RECHECK_S", 0.2)
    assert fresh_state.git_available() is True and fake_git.refreshes == 1
    assert [fresh_state.git_available() for _ in range(4)] == [True] * 4 and fake_git.refreshes == 1
    fresh_state.git_went_missing()
    fake_git.refresh_error = RuntimeError("Cmd('git') not found")
    time.sleep(0.3)
    with caplog.at_level("WARNING", logger="andromity.git_ops"):
        assert fresh_state.git_available() is False
    assert fake_git.refreshes == 2
    assert sum("GitPython could not start" in r.getMessage() for r in caplog.records) == 1
    fake_git.refresh_error = None
    time.sleep(0.3)
    assert fresh_state.git_available() is True and fake_git.refreshes == 3


@pytest.mark.parametrize("error", [RuntimeError("refresh failed"), OSError("spawn failed"), PermissionError("denied"),
                                   ImportError("gone")])
def test_any_failure_while_refreshing_gitpython_counts_as_git_being_unusable(fresh_state, monkeypatch, fake_git, caplog, error):
    monkeypatch.setattr(shutil, "which", lambda name: "/bin/git")
    fake_git.refresh_error = error
    with caplog.at_level("WARNING", logger="andromity.git_ops"):
        assert fresh_state.git_available() is False
        assert fresh_state.get_repo(Path.cwd()) is None and fresh_state.create_pre_edit_snapshot(Path.cwd()) is None
    assert fake_git.refreshes == 1
    assert fresh_state.git_known_missing() is True
    assert sum("GitPython could not start" in r.getMessage() for r in caplog.records) == 1


def test_gitpython_that_reports_git_not_ok_counts_as_unusable_and_recovers_when_it_is_ok_again(fresh_state, monkeypatch, fake_git, caplog):
    monkeypatch.setattr(shutil, "which", lambda name: "/bin/git")
    monkeypatch.setattr(fresh_state, "MISSING_GIT_RECHECK_S", 0.2)
    fake_git.GIT_OK = False
    with caplog.at_level("WARNING", logger="andromity.git_ops"):
        assert fresh_state.git_available() is False and fresh_state.get_repo(Path.cwd()) is None
    assert sum("GitPython could not start" in r.getMessage() for r in caplog.records) == 1
    fake_git.GIT_OK = True
    assert fresh_state.git_available() is False, "still inside the window"
    time.sleep(0.3)
    assert fresh_state.git_available() is True


def test_a_gitpython_without_refresh_or_git_ok_attributes_is_tolerated(fresh_state, monkeypatch, fake_git):
    monkeypatch.setattr(shutil, "which", lambda name: "/bin/git")
    del fake_git.refresh
    del fake_git.GIT_OK
    assert fresh_state.git_available() is True


def test_many_threads_asking_at_once_refresh_gitpython_only_once(fresh_state, monkeypatch, fake_git):
    monkeypatch.setattr(shutil, "which", lambda name: "/bin/git")
    fake_git.refresh_delay = 0.2
    barrier = threading.Barrier(16)
    answers = []

    def ask():
        barrier.wait(10)
        answers.append(fresh_state.git_available())

    threads = [threading.Thread(target=ask) for _ in range(16)]
    [t.start() for t in threads]
    [t.join(30) for t in threads]
    assert answers == [True] * 16 and fake_git.refreshes == 1


def test_each_failed_start_is_logged_once_and_the_next_one_waits_for_the_window(fresh_state, monkeypatch, caplog, import_attempts):
    monkeypatch.setattr(shutil, "which", lambda name: "/bin/git")
    monkeypatch.setattr(fresh_state, "MISSING_GIT_RECHECK_S", 0.2)
    with caplog.at_level("WARNING", logger="andromity.git_ops"):
        assert [fresh_state.get_repo(Path.cwd()) for _ in range(6)] == [None] * 6
        assert fresh_state.create_pre_edit_snapshot(Path.cwd()) is None
        with pytest.raises(RuntimeError, match="Git is not installed"):
            fresh_state.ensure_git_tracking(Path.cwd())
        assert len(import_attempts) == 1
        time.sleep(0.3)
        assert fresh_state.get_repo(Path.cwd()) is None
    assert len(import_attempts) == 2
    assert sum("GitPython could not start" in r.getMessage() for r in caplog.records) == 2


@pytest.mark.parametrize("error", [OSError("[WinError 1455] The paging file is too small"), PermissionError("denied"),
                                   RuntimeError("broken install"), AttributeError("partially initialised module"),
                                   ImportError("Failed to initialize: Bad git executable")])
def test_any_failure_to_import_gitpython_counts_as_git_being_unusable_and_is_logged_once(fresh_state, monkeypatch, import_attempts,
                                                                                         caplog, error):
    monkeypatch.setattr(shutil, "which", lambda name: "/bin/git")
    import_attempts.finder.error = error
    with caplog.at_level("WARNING", logger="andromity.git_ops"):
        assert fresh_state.get_repo(Path.cwd()) is None
        assert fresh_state.git_available() is False
        assert fresh_state.create_pre_edit_snapshot(Path.cwd()) is None
    assert len(import_attempts) == 1
    assert sum("GitPython could not start" in r.getMessage() for r in caplog.records) == 1


def test_only_a_command_not_found_error_counts_as_git_going_missing(fresh_state):
    import git.exc
    assert fresh_state.is_git_not_found(git.exc.GitCommandNotFound("git", "not found")) is True
    assert fresh_state.is_git_not_found(git.exc.GitCommandError("git status", 1)) is False
    assert fresh_state.is_git_not_found(FileNotFoundError("git")) is False
    assert fresh_state.is_git_not_found(ValueError("GitCommandNotFound")) is False


def _handler_that_raises(error):
    from andromity.server import rpc_handler

    async def failing(self, params):
        raise error

    class Handler(rpc_handler.JsonRpcHandler):
        rpc_adversarial_fail = failing

    return Handler(send_notification=lambda n: None)


def _call(handler, method="adversarial.fail", request_id=7):
    from andromity.server.protocol import JsonRpcRequest
    return asyncio.run(handler.handle_request(JsonRpcRequest(id=request_id, method=method, params={})))


def test_handle_request_maps_a_missing_git_command_to_the_clean_message_and_remembers_it(fresh_state, monkeypatch):
    import git.exc
    monkeypatch.setitem(fresh_state._git_state, "module", object())
    error = git.exc.GitCommandNotFound("git", FileNotFoundError("[WinError 2] C:\\Users\\someone\\secret\\git.exe"))
    response = _call(_handler_that_raises(error))
    assert response.error["message"] == fresh_state.GIT_MISSING
    assert fresh_state._git_state["module"] is None and fresh_state.git_known_missing() is True
    assert "someone" not in json.dumps(response.to_dict())


def test_handle_request_leaves_other_errors_alone_and_still_hides_paths_and_database_errors(fresh_state):
    import sqlite3
    plain = _call(_handler_that_raises(ValueError("choose a file")))
    assert plain.error["message"] == "choose a file" and fresh_state.git_known_missing() is False
    private = _call(_handler_that_raises(RuntimeError("failed at C:\\Users\\someone\\x")))
    assert "someone" not in private.error["message"] and "Internal server error" in private.error["message"]
    database = _call(_handler_that_raises(sqlite3.OperationalError("no such table")))
    assert "Internal server error" in database.error["message"]
    assert fresh_state.git_known_missing() is False


def test_a_notification_that_hits_a_missing_git_gets_no_answer_but_still_records_it(fresh_state, monkeypatch):
    import git.exc
    monkeypatch.setitem(fresh_state._git_state, "module", object())
    response = _call(_handler_that_raises(git.exc.GitCommandNotFound("git", "gone")), request_id=None)
    assert response is None
    assert fresh_state.git_known_missing() is True


def test_without_repository_keeps_the_reason_only_when_git_works(fresh_state, monkeypatch):
    monkeypatch.setitem(fresh_state._git_state, "missing_since", time.monotonic())
    assert fresh_state.without_repository("Not a Git repository.") == fresh_state.GIT_MISSING
    assert fresh_state.without_repository("") == fresh_state.GIT_MISSING
    monkeypatch.setitem(fresh_state._git_state, "missing_since", None)
    monkeypatch.setitem(fresh_state._git_state, "module", object())
    assert fresh_state.without_repository("Not a Git repository.") == "Not a Git repository."


@pytest.mark.skipif(not REAL_GIT, reason="needs a real git")
def test_with_git_present_repositories_snapshots_and_tracking_behave_as_before(fresh_state, tmp_path):
    repo_dir = tmp_path / "r"
    (repo_dir / "sub" / "deeper").mkdir(parents=True)
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
    for args in (["init", "-q"], ["config", "user.email", "t@example.com"], ["config", "user.name", "t"]):
        subprocess.run(["git", *args], cwd=repo_dir, check=True, capture_output=True, env=env)
    (repo_dir / "sub" / "f.txt").write_text("one\n")
    subprocess.run(["git", "add", "-A"], cwd=repo_dir, check=True, capture_output=True, env=env)
    subprocess.run(["git", "commit", "-qm", "init"], cwd=repo_dir, check=True, capture_output=True, env=env)
    assert fresh_state.git_available() is True
    repo = fresh_state.get_repo(repo_dir / "sub" / "deeper")
    assert repo is not None and Path(repo.working_tree_dir).resolve() == repo_dir.resolve()
    (repo_dir / "sub" / "f.txt").write_text("two\n")
    snapshot = fresh_state.create_pre_edit_snapshot(repo, target_files=["sub/f.txt"])
    assert snapshot and len(snapshot) == 40
    assert fresh_state.list_snapshots(repo)[0]["hash"] == snapshot
    repo.close()
    assert fresh_state.without_repository("reason") == "reason"


def _inside_a_repository(path):
    return subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=path, capture_output=True).returncode == 0


@pytest.fixture
def repo_free_dir(tmp_path):
    """A scratch folder that no enclosing git repository claims (the user's home folder may be one)."""
    import tempfile
    candidates = [tmp_path, Path(os.environ.get("PUBLIC", "")) if os.environ.get("PUBLIC") else None, Path("/tmp")]
    for base in filter(None, candidates):
        if not base.is_dir() or _inside_a_repository(base):
            continue
        folder = Path(tempfile.mkdtemp(prefix="andromity-adv-", dir=base))
        yield folder

        def writable(function, path, _info):
            os.chmod(path, 0o700)
            function(path)

        import gc
        import time
        for attempt in range(10):
            gc.collect()
            try:
                shutil.rmtree(folder, onerror=writable)
                break
            except OSError:
                time.sleep(0.5)
        return
    pytest.skip("every scratch location is inside a git repository")


@pytest.mark.skipif(not REAL_GIT, reason="needs a real git")
def test_with_git_present_tracking_initialises_a_plain_folder_once(fresh_state, repo_free_dir):
    assert fresh_state.get_repo(repo_free_dir) is None
    tracked, created = fresh_state.ensure_git_tracking(repo_free_dir)
    assert created is True and (repo_free_dir / ".git").is_dir() and (repo_free_dir / ".gitignore").is_file()
    tracked.close()
    again, created_again = fresh_state.ensure_git_tracking(repo_free_dir)
    assert created_again is False
    again.close()


def test_system_info_asks_git_off_the_event_loop_and_reports_a_bool(monkeypatch):
    from andromity.server import rpc_handler
    threads = []

    def fake():
        threads.append(threading.get_ident())
        return False

    monkeypatch.setattr(rpc_handler, "git_available", fake)

    async def go():
        handler = rpc_handler.JsonRpcHandler(send_notification=lambda n: None)
        return await handler.rpc_system_info({}), threading.get_ident()

    info, loop_thread = asyncio.run(go())
    assert info["git_available"] is False
    assert threads and threads[0] != loop_thread


def test_the_receipt_note_names_the_actual_cause(monkeypatch, tmp_path):
    from andromity.core import git_ops, receipt
    monkeypatch.setattr(git_ops, "get_repo", lambda path=None: None)
    for available, expected in ((False, "Git is not installed, so changed files come from the agent's own edits only."),
                                (True, "No git repository was found, so changed files come from the agent's own edits only.")):
        monkeypatch.setattr(git_ops, "git_available", lambda available=available: available)
        notes = []
        files, sealed = receipt._changed_files({"snapshot_hash": "a" * 40, "after_hash": "b" * 40}, tmp_path.resolve(), None,
                                               ["x.py", "dir/y.py"], notes)
        assert notes == [expected]
        assert [f["path"] for f in files] == ["x.py", "dir/y.py"] and sealed is False


def _run_terminal_git_check(monkeypatch, project):
    from andromity.tui.app import AndromityApp
    shown, errors = [], []

    class Chat:
        def add_system_message(self, text, **kwargs):
            shown.append(text)

    fake = types.SimpleNamespace(_project_path=str(project), call_from_thread=lambda fn, *a, **k: fn(*a, **k),
                                 query_one=lambda kind: Chat())
    monkeypatch.setattr(threading, "excepthook", lambda args: errors.append(args.exc_value))
    AndromityApp._check_git_tracking(fake)
    for thread in threading.enumerate():
        if thread.name == "git-check":
            thread.join(30)
    return shown, errors


def test_terminal_git_check_warns_and_does_not_try_to_initialise_when_git_is_missing(fresh_state, monkeypatch, tmp_path):
    monkeypatch.setattr(shutil, "which", lambda name: None)
    monkeypatch.setattr(fresh_state, "ensure_git_tracking", lambda path: pytest.fail("must not initialise a repository"))
    shown, errors = _run_terminal_git_check(monkeypatch, tmp_path)
    assert errors == [] and len(shown) == 1
    assert shown[0].startswith("[$warning]Git not found.[/] ") and shown[0].endswith(fresh_state.GIT_MISSING)
    assert not (tmp_path / ".git").exists()


@pytest.mark.skipif(not REAL_GIT, reason="needs a real git")
def test_terminal_git_check_offers_a_repository_and_never_creates_one(fresh_state, monkeypatch, repo_free_dir):
    from andromity.config import config
    monkeypatch.setattr(config, "is_trusted", lambda path: True)
    shown, errors = _run_terminal_git_check(monkeypatch, repo_free_dir)
    assert errors == [] and len(shown) == 1 and "/git-init" in shown[0] and "Git not found" not in shown[0]
    assert not (repo_free_dir / ".git").exists()
    monkeypatch.setattr(config, "is_trusted", lambda path: False)
    shown_untrusted, _ = _run_terminal_git_check(monkeypatch, repo_free_dir)
    assert shown_untrusted == [] and not (repo_free_dir / ".git").exists()


def test_terminal_git_check_warns_when_git_is_findable_but_gitpython_cannot_start_it(fresh_state, monkeypatch, tmp_path, import_attempts):
    monkeypatch.setattr(shutil, "which", lambda name: "/bin/git")
    shown, errors = _run_terminal_git_check(monkeypatch, tmp_path)
    assert errors == [] and len(shown) == 1
    assert shown[0].startswith("[$warning]Git not found.[/] ") and shown[0].endswith(fresh_state.GIT_MISSING)
    assert len(import_attempts) == 1


def test_terminal_git_check_warns_when_the_configured_executable_is_unusable(fresh_state, monkeypatch, tmp_path, import_attempts):
    monkeypatch.setenv("GIT_PYTHON_GIT_EXECUTABLE", str(tmp_path / "no" / "such" / "git"))
    shown, errors = _run_terminal_git_check(monkeypatch, tmp_path)
    assert errors == [] and len(shown) == 1 and "Git not found" in shown[0]


@pytest.mark.skipif(not REAL_GIT, reason="needs a real git")
def test_terminal_git_check_survives_the_app_closing_underneath_it(fresh_state, monkeypatch, repo_free_dir, caplog):
    from andromity.tui.app import AndromityApp
    errors = []

    def closed(*args, **kwargs):
        raise RuntimeError("app is gone")

    from andromity.config import config
    monkeypatch.setattr(config, "is_trusted", lambda path: True)
    fake = types.SimpleNamespace(_project_path=str(repo_free_dir), call_from_thread=closed, query_one=lambda kind: None)
    monkeypatch.setattr(threading, "excepthook", lambda args: errors.append(args.exc_value))
    AndromityApp._check_git_tracking(fake)
    for thread in threading.enumerate():
        if thread.name == "git-check":
            thread.join(30)
    assert errors == []
    assert any("Git check failed" in r.getMessage() for r in caplog.records)
    caplog.clear()


def _python_files():
    return sorted((Path(SRC) / "andromity").rglob("*.py"))


def _git_imports(tree):
    import ast
    found = []

    class Visitor(ast.NodeVisitor):
        def __init__(self):
            self.functions, self.type_checking = [], 0

        def visit_If(self, node):
            guarded = isinstance(node.test, ast.Name) and node.test.id == "TYPE_CHECKING"
            self.type_checking += guarded
            for child in node.body:
                self.visit(child)
            self.type_checking -= guarded
            for child in node.orelse:
                self.visit(child)

        def visit_FunctionDef(self, node):
            self.functions.append(node)
            self.generic_visit(node)
            self.functions.pop()

        visit_AsyncFunctionDef = visit_FunctionDef

        def _record(self, node, module):
            if module == "git" or module.startswith("git."):
                found.append((node.lineno, self.functions[-1] if self.functions else None, bool(self.type_checking)))

        def visit_Import(self, node):
            for alias in node.names:
                self._record(node, alias.name)

        def visit_ImportFrom(self, node):
            if node.level == 0:
                self._record(node, node.module or "")

    Visitor().visit(tree)
    return found


def test_only_git_ops_and_git_review_import_gitpython_and_never_at_module_level():
    import ast
    importers = {}
    for path in _python_files():
        hits = _git_imports(ast.parse(path.read_text(encoding="utf-8")))
        if hits:
            importers[path.name] = hits
    assert set(importers) == {"git_ops.py", "git_review.py"}, set(importers)
    for name, hits in importers.items():
        for line, function, type_checking in hits:
            assert function is not None or type_checking, f"{name}:{line} imports GitPython at module level"


def test_every_function_that_imports_gitpython_either_takes_a_repo_or_asks_the_guard_first():
    import ast
    tree = ast.parse((Path(SRC) / "andromity" / "core" / "git_ops.py").read_text(encoding="utf-8"))
    for line, function, type_checking in _git_imports(tree):
        if type_checking:
            continue
        if function.name == "_start_gitpython":
            continue
        params = {a.arg for a in function.args.args}
        calls_guard = any(isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in ("_gitpython", "git_available")
                          for n in ast.walk(function))
        assert params & {"repo", "repo_or_path"} or calls_guard, f"git_ops.py:{line} {function.name} can reach GitPython with no repo and no guard"


def test_every_no_repository_message_in_the_rpc_handler_goes_through_the_guard():
    import ast
    tree = ast.parse((Path(SRC) / "andromity" / "server" / "rpc_handler.py").read_text(encoding="utf-8"))
    parents = {child: node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
    seen = 0
    for node in ast.walk(tree):
        if (isinstance(node, ast.Constant) and isinstance(node.value, str)
                and ("git repository" in node.value.lower() or "repository is unavailable" in node.value.lower())):
            seen += 1
            call = parents[node]
            assert isinstance(call, ast.Call) and getattr(call.func, "id", "") == "without_repository", \
                f"rpc_handler.py:{node.lineno} says '{node.value[:40]}' without checking whether Git is the cause"
    assert seen >= 5


REGRESSION_BODY = SCRIPTED + r'''
    from andromity.core import git_ops, tools
    from andromity.server.rpc_handler import JsonRpcHandler
    from andromity.server.protocol import JsonRpcRequest

    async def main():
        out = {}
        for kind, folder in P["projects"].items():
            if kind != "real_repo":
                continue
            root = Path(folder)
            os.chdir(root)
            config.set_trusted(str(root))
            notes = []
            handler = JsonRpcHandler(send_notification=lambda n, notes=notes: notes.append((n.method, n.params)))

            async def call(method, **params):
                return (await asyncio.wait_for(handler.handle_request(JsonRpcRequest(id=1, method=method, params=params)), 60)).to_dict()

            entry = {"info": (await call("system.info"))["result"]["git_available"]}
            with patch("andromity.core.agent.stream_completion", side_effect=scripted(AGENT_CALLS)):
                await call("agent.prompt", prompt="go", session_id="reg-" + kind, project_path=str(root), mode="full")
                for _ in range(900):
                    if any(m == "agent/done" for m, _ in notes):
                        break
                    await asyncio.sleep(0.05)
            await asyncio.sleep(0.5)
            session = handler._active_sessions["reg-" + kind]
            entry["records"] = [{k: bool(v) for k, v in r.items() if k in ("snapshot_hash", "after_hash")} for r in session.undo_stack]
            entry["after_agent"] = {"agent": (root / "agent.txt").exists(), "a": (root / "a.txt").read_text(), "b": (root / "b.txt").read_text()}
            entry["status"] = (await call("git.status", project_path=str(root)))["result"]
            entry["receipt"] = (await call("session.receipt", session_id="reg-" + kind, turn_index=0, project_path=str(root)))
            entry["turn_changes"] = (await call("git.turn_changes", session_id="reg-" + kind, turn_index=0, project_path=str(root)))
            entry["undo"] = await call("session.undo", session_id="reg-" + kind, turn_index=0, project_path=str(root))
            entry["after_undo"] = {"agent": (root / "agent.txt").exists(), "a": (root / "a.txt").read_text(), "b": (root / "b.txt").read_text()}
            out[kind] = entry
        return out

    result["out"] = asyncio.run(main())
'''


@pytest.mark.skipif(not REAL_GIT, reason="needs a real git")
def test_with_git_present_a_prompt_turn_still_snapshots_seals_a_receipt_and_undoes(projects, tmp_path_factory):
    work = tmp_path_factory.mktemp("regression")
    real_dir = str(Path(REAL_GIT).parent)
    plan = copied(projects, work)
    result, _ = run_child(work, REGRESSION_BODY, plan, path_dirs=[real_dir])
    for kind in ("real_repo",):
        entry = result["out"][kind]
        assert entry["info"] is True, kind
        assert entry["records"] == [{"snapshot_hash": True, "after_hash": True}], (kind, entry["records"])
        assert entry["after_agent"] == {"agent": True, "a": "ALPHA\nbeta\n", "b": "GAMMA\n"}, kind
        assert entry["status"]["is_git"] is True, kind
        assert entry["receipt"]["result"]["success"] is True, (kind, entry["receipt"])
        assert not any("Git is not installed" in n for n in entry["receipt"]["result"]["receipt"]["notes"]), kind
        assert entry["turn_changes"]["result"]["success"] is True, (kind, entry["turn_changes"])
        assert entry["undo"]["result"]["success"] is True, (kind, entry["undo"])
        assert entry["after_undo"] == {"agent": False, "a": "alpha\nbeta\n", "b": "gamma\n"}, kind


def test_undo_error_names_missing_git_and_keeps_its_reassurance(rpc_run):
    for kind in rpc_kinds(rpc_run):
        error = rpc_run[kind]["undo"]["result"]["error"]
        assert error == GIT_MISSING_TEXT + " No conversation messages were removed.", kind


def test_revert_error_names_missing_git_and_still_says_no_files_were_changed(rpc_run):
    for kind in rpc_kinds(rpc_run):
        assert rpc_run[kind]["git_revert_file"]["error"]["message"] == GIT_MISSING_TEXT + " No files were changed.", kind
