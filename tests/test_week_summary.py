import json
import threading
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from andromity.core import week_summary as week
from andromity.core.db import get_conn
from andromity.core.receipt import is_test_command, summarize_turn_calls
from andromity.core.session import Session
from andromity.core.usage_tracker import UsageTracker
from andromity.server.rpc_handler import JsonRpcHandler

NOW = datetime.now().astimezone()
BEFORE, AFTER = "a" * 40, "b" * 40


@pytest.fixture(autouse=True)
def _fresh_cache(monkeypatch):
    monkeypatch.setattr(UsageTracker, "_is_test_or_temp_session", staticmethod(lambda *args, **kwargs: False))
    week.clear_week_cache()
    yield
    week.clear_week_cache()


def _stats(*rows):
    return [{"path": path, "status": "M", "additions": added, "deletions": deleted, "binary": False}
            for path, added, deleted in rows]


def _turn(session, index, prompt, calls=(), ended=None, seconds=120, stats=(), gates=None):
    """Adds one finished turn the way the engine records it: messages carrying a turn key, then a checkpoint."""
    key = uuid.uuid4().hex
    session.turn_key = key
    session.add_message("user", content=prompt)
    for call_id, name, args, result in calls:
        session.add_message("assistant", tool_calls=[
            {"id": call_id, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}],
            model="test/model-x")
        session.add_message("tool", content=result, tool_call_id=call_id, name=name)
    for call_id, kind in (gates or {}).items():
        session.record_tool_gate(call_id, kind)
    session.turn_key = None
    ended = ended or NOW
    session.undo_stack.append({
        "snapshot_hash": BEFORE, "after_hash": AFTER, "msg_count": 0, "turn_index": index, "turn_key": key,
        "anchored": True, "gates": True, "started_at": (ended - timedelta(seconds=seconds)).isoformat(),
        "ended_at": ended.isoformat(), "file_stats": list(stats),
    })


def _session(tmp_path, sid, project="alpha", name="Add sign-in"):
    root = tmp_path / project
    root.mkdir(exist_ok=True)
    return Session(name=name, session_id=sid, project_path=str(root))


def _shell(call_id, command, result="ok"):
    return (call_id, "shell_exec", {"command": command}, result)


def test_empty_history_is_a_calm_zero(tmp_path):
    result = week.week_summary(NOW)
    assert result["success"] is True
    assert result["sessions"] == 0 and result["tasks"] == 0 and result["files_changed"] == 0
    assert result["biggest"] is None and result["activity"] == {} and result["project_names"] == []
    assert result["window"]["days"] == 7
    assert result["window"]["end"] == NOW.date().isoformat()
    assert result["window"]["start"] == (NOW - timedelta(days=6)).date().isoformat()


def test_sums_receipt_facts_across_sessions_and_projects(tmp_path):
    first = _session(tmp_path, "week-a", "alpha", "Add sign-in")
    _turn(first, 0, "Add GitHub sign-in to the dashboard", stats=_stats(("a.py", 10, 2), ("b.py", 5, 0)), calls=[
        _shell("c1", "pytest -q", "1 failed\n[exit code 1]"),
        _shell("c2", "pytest -q"),
        _shell("c3", "ruff check ."),
        _shell("c4", "rm -rf build"),
        ("c5", "read_file", {"path": ".env"}, "TOOL BLOCKED"),
    ], gates={"c4": "blocked", "c5": "blocked"}, seconds=300, ended=NOW - timedelta(minutes=30))
    _turn(first, 1, "The plan has been approved by the user. Proceed with execution of the todos in order.",
          stats=_stats(("a.py", 3, 1)), seconds=60, ended=NOW - timedelta(minutes=10))
    first.save()
    second = _session(tmp_path, "week-b", "beta", "Fix bug")
    _turn(second, 0, "Fix the parser", stats=_stats(("a.py", 1, 1)), calls=[
        _shell("d1", "npm test", "boom\n[exit code 1]"),
        _shell("d2", "git push --force origin main", "TOOL REJECTED BY USER"),
        _shell("d3", "npm install left-pad", "TOOL REJECTED BY USER"),
    ], gates={"d2": "declined", "d3": "declined"}, seconds=30, ended=NOW - timedelta(minutes=2))
    second.save()

    result = week.week_summary(NOW)

    assert result["sessions"] == 2 and result["tasks"] == 3
    assert result["files_changed"] == 3
    assert sorted(result["project_names"]) == ["alpha", "beta"] and result["projects"] == 2
    assert (result["lines_added"], result["lines_removed"]) == (19, 4)
    assert result["check_runs"] == 4 and result["test_runs"] == 3
    assert result["tasks_with_tests"] == 2 and result["tasks_tests_green"] == 1
    assert result["agent_seconds"] == 390
    assert result["plans_approved"] == 1
    assert result["risky_stopped"] == 2
    assert sorted(result["risky_examples"]) == ["git push --force origin main", "rm -rf build"]
    assert result["sensitive_kept"] == 1
    assert result["biggest"] == {"title": "Add GitHub sign-in to the dashboard", "files": 2, "tests": "green",
                                 "seconds": 300, "project": "alpha"}
    assert result["truncated"] is False


def test_tests_count_as_green_only_when_every_test_command_ended_passing(tmp_path):
    session = _session(tmp_path, "week-t")
    _turn(session, 0, "one", stats=_stats(("a.py", 1, 0)), calls=[
        _shell("t1", "pytest tests/a"), _shell("t2", "pytest tests/b", "x\n[exit code 1]"), _shell("t3", "pytest tests/a")])
    _turn(session, 1, "two", stats=_stats(("b.py", 1, 0)), calls=[
        _shell("u1", "pytest", "x\n[exit code 1]"), _shell("u2", "pytest")])
    session.save()
    result = week.week_summary(NOW)
    assert result["tasks_with_tests"] == 2 and result["tasks_tests_green"] == 1


def test_turns_outside_the_window_are_left_out(tmp_path):
    session = _session(tmp_path, "week-old")
    _turn(session, 0, "old", stats=_stats(("old.py", 50, 5)), ended=NOW - timedelta(days=9))
    _turn(session, 1, "edge", stats=_stats(("edge.py", 7, 0)), ended=NOW - timedelta(days=6))
    _turn(session, 2, "recent", stats=_stats(("new.py", 3, 0)), ended=NOW - timedelta(hours=1))
    session.save()
    result = week.week_summary(NOW)
    assert result["tasks"] == 2 and result["files_changed"] == 2 and result["lines_added"] == 10


def test_sessions_from_before_receipts_count_for_activity_but_not_for_outcomes(tmp_path):
    session = _session(tmp_path, "week-legacy")
    session.add_message("user", content="old style turn")
    session.add_message("assistant", content="done")
    session.undo_stack.append({"snapshot_hash": BEFORE, "after_hash": AFTER, "msg_count": 0, "turn_index": 0})
    session.token_total = 4000
    session.save()
    result = week.week_summary(NOW)
    assert result["sessions"] == 1 and result["tasks"] == 0 and result["files_changed"] == 0
    day = session.updated_at[:10]
    assert result["activity"][day] == {"tokens": 4000, "count": 1}


def test_sealed_counts_stand_in_when_a_turn_has_no_file_stats(tmp_path):
    session = _session(tmp_path, "week-sealed")
    _turn(session, 0, "sealed only")
    del session.undo_stack[0]["file_stats"]
    session.undo_stack[0]["files_changed"] = 4
    session.save()
    result = week.week_summary(NOW)
    assert result["files_changed"] == 4 and result["lines_added"] == 0
    assert result["biggest"]["files"] == 4


def test_works_without_git_installed(tmp_path, monkeypatch):
    session = _session(tmp_path, "week-nogit")
    _turn(session, 0, "no git here", stats=_stats(("a.py", 2, 1)), calls=[_shell("g1", "pytest")])
    session.save()
    monkeypatch.setenv("PATH", "")
    result = week.week_summary(NOW)
    assert result["success"] is True and result["tasks"] == 1 and result["files_changed"] == 1


def test_a_session_without_a_turn_checkpoint_is_only_activity(tmp_path):
    session = _session(tmp_path, "week-nogit-session")
    session.add_message("user", content="hello")
    session.token_total = 10
    session.save()
    result = week.week_summary(NOW)
    assert result["sessions"] == 1 and result["tasks"] == 0 and result["biggest"] is None


def test_corrupt_stored_data_never_raises(tmp_path):
    good = _session(tmp_path, "week-good")
    _turn(good, 0, "fine", stats=_stats(("a.py", 1, 0)))
    good.save()
    bad = _session(tmp_path, "week-bad")
    bad.add_message("user", content="x")
    bad.save()
    junk = [
        "{not json", "[1, 2, 3]", json.dumps([{"turn_index": True, "snapshot_hash": BEFORE, "after_hash": AFTER}]),
        json.dumps([{"turn_index": 0, "snapshot_hash": BEFORE, "after_hash": AFTER, "ended_at": "yesterday-ish",
                     "file_stats": "oops"}]),
        json.dumps([{"turn_index": 0, "snapshot_hash": BEFORE, "after_hash": AFTER, "ended_at": NOW.isoformat(),
                     "started_at": 12, "turn_key": "z" * 32, "file_stats": [None, 3, {"path": 5},
                     {"path": "p.py", "additions": -4, "deletions": True}]}]),
    ]
    conn = get_conn()
    for index, undo_stack in enumerate(junk):
        conn.execute("UPDATE sessions SET undo_stack = ?, session_metadata = ? WHERE id = ?",
                     (undo_stack, "[]" if index % 2 else "{broken", "week-bad"))
        week.clear_week_cache()
        result = week.week_summary(NOW)
        assert result["success"] is True
        assert result["files_changed"] >= 1
    assert result["lines_added"] == 1


def test_naive_and_utc_clocks_are_accepted(tmp_path):
    assert week.week_summary(datetime.now())["success"] is True
    assert week.week_summary(datetime.now(timezone.utc))["success"] is True


def test_huge_history_is_bounded_and_reported(tmp_path, monkeypatch):
    session = _session(tmp_path, "week-huge")
    for index in range(40):
        _turn(session, index, f"turn {index}", stats=_stats((f"f{index}.py", 1, 0)), calls=[_shell(f"h{index}", "pytest")])
    session.save()
    monkeypatch.setattr(week, "MAX_TURNS", 10)
    result = week.week_summary(NOW)
    assert result["tasks"] == 10 and result["truncated"] is True
    week.clear_week_cache()
    monkeypatch.setattr(week, "MAX_TURNS", 1500)
    monkeypatch.setattr(week, "MAX_TURNS_PER_SESSION", 15)
    assert week.week_summary(NOW)["tasks"] == 15


def test_a_slow_read_stops_at_the_time_limit(tmp_path, monkeypatch):
    for index in range(3):
        session = _session(tmp_path, f"week-slow-{index}", f"p{index}")
        _turn(session, 0, "x", stats=_stats(("a.py", 1, 0)))
        session.save()
    monkeypatch.setattr(week, "MAX_SECONDS", -1.0)
    result = week.week_summary(NOW)
    assert result["success"] is True and result["truncated"] is True and result["tasks"] == 0


def test_strings_for_the_screen_are_capped_and_made_visible(tmp_path):
    hostile = "<img src=x onerror=alert(1)>" + "\u202e" + "A" * 500
    session = _session(tmp_path, "week-hostile", "p" * 100 + "&b", name="n" * 500)
    _turn(session, 0, hostile, stats=_stats(("a.py", 1, 0)), calls=[
        _shell("x1", "rm -rf '" + "z" * 400 + "'"),
    ], gates={"x1": "blocked"})
    session.save()
    result = week.week_summary(NOW)
    title = result["biggest"]["title"]
    assert len(title) <= week.MAX_TITLE_CHARS and "\u202e" not in title
    assert all(len(name) <= week.MAX_NAME_CHARS for name in result["project_names"])
    assert len(result["biggest"]["project"]) <= week.MAX_NAME_CHARS
    assert all(len(example) <= week.MAX_EXAMPLE_CHARS for example in result["risky_examples"])
    assert len(result["risky_examples"]) == 1


def test_a_plan_approval_prompt_does_not_become_the_task_title(tmp_path):
    session = _session(tmp_path, "week-plan", name="Build the importer")
    _turn(session, 0, week.PLAN_APPROVED_PREFIX + " Proceed.", stats=_stats(("a.py", 1, 0)))
    session.save()
    assert week.week_summary(NOW)["biggest"]["title"] == "Build the importer"


def test_the_result_is_cached_until_a_session_changes(tmp_path, monkeypatch):
    session = _session(tmp_path, "week-cache")
    _turn(session, 0, "one", stats=_stats(("a.py", 1, 0)))
    session.save()
    calls = []
    original = week._compute
    monkeypatch.setattr(week, "_compute", lambda *args: calls.append(1) or original(*args))
    first = week.week_summary(NOW)
    assert week.week_summary(NOW) == first and len(calls) == 1
    _turn(session, 1, "two", stats=_stats(("b.py", 2, 0)))
    session.save()
    assert week.week_summary(NOW)["files_changed"] == 2 and len(calls) == 2


def test_unchanged_sessions_are_not_read_again(tmp_path, monkeypatch):
    for index in range(2):
        session = _session(tmp_path, f"week-reuse-{index}", f"r{index}")
        _turn(session, 0, "x", stats=_stats(("a.py", 1, 0)))
        session.save()
    reads = []
    original = week._digest_session
    monkeypatch.setattr(week, "_digest_session", lambda *args: reads.append(args[1]["id"]) or original(*args))
    week.week_summary(NOW)
    assert len(reads) == 2
    session = Session.load_by_id("week-reuse-0", str(tmp_path / "r0"))
    _turn(session, 1, "y", stats=_stats(("b.py", 1, 0)))
    session.save()
    week.week_summary(NOW)
    assert reads[2:] == ["week-reuse-0"]


def test_subagent_sessions_are_not_counted_as_tasks(tmp_path):
    parent = _session(tmp_path, "week-parent")
    _turn(parent, 0, "parent", stats=_stats(("a.py", 1, 0)))
    parent.save()
    child = _session(tmp_path, "week-child")
    child.parent_session = "week-parent"
    _turn(child, 0, "child", stats=_stats(("z.py", 9, 9)))
    child.save()
    result = week.week_summary(NOW)
    assert result["tasks"] == 1 and result["lines_added"] == 1


def test_activity_uses_the_usage_tabs_utc_days_and_stays_within_18_weeks(tmp_path):
    session = _session(tmp_path, "week-activity")
    session.token_total = 5000
    session.add_message("user", content="hi")
    session.save()
    conn = get_conn()
    old = (datetime.now(timezone.utc) - timedelta(days=200)).isoformat()
    conn.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (old, "week-activity"))
    assert week.week_summary(NOW)["activity"] == {}
    week.clear_week_cache()
    recent = (datetime.now(timezone.utc) - timedelta(days=100)).isoformat()
    conn.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (recent, "week-activity"))
    assert week.week_summary(NOW)["activity"] == {recent[:10]: {"tokens": 5000, "count": 1}}


def test_is_test_command_separates_tests_from_other_checks():
    for command in ("pytest -q", "python -m pytest tests", "npm test", "npm run test:unit", "go test ./...", "cargo test",
                    "npx vitest run", "yarn test --watch=false", "cd app && jest"):
        assert is_test_command(command), command
    for command in ("ruff check .", "npm run lint", "tsc -p .", "cargo build", "npm run build", "ls", "echo pytest", ""):
        assert not is_test_command(command), command


def test_summarize_turn_calls_reads_outcomes_from_the_harness_not_the_output():
    window = [
        {"role": "assistant", "tool_calls": [{"id": "1", "function": {"name": "shell_exec", "arguments": '{"command": "pytest"}'}}]},
        {"role": "tool", "tool_call_id": "1", "content": "all good\n[exit code 0]"},
        {"role": "assistant", "tool_calls": [{"id": "2", "function": {"name": "shell_exec", "arguments": '{"command": "pytest"}'}}]},
        {"role": "tool", "tool_call_id": "2", "content": "boom\n[exit code 2]"},
    ]
    facts = summarize_turn_calls(window, {}, False)
    assert facts["test_runs"] == 2 and facts["tests_ran"] and not facts["tests_green"]
    assert summarize_turn_calls(None, {}, False)["tests_ran"] is False


@pytest.mark.asyncio
async def test_the_rpc_runs_off_the_event_loop_and_never_raises(tmp_path, monkeypatch):
    session = _session(tmp_path, "week-rpc")
    _turn(session, 0, "rpc", stats=_stats(("a.py", 1, 0)))
    session.save()
    seen = []
    original = week._compute
    monkeypatch.setattr(week, "_compute", lambda *args: seen.append(threading.current_thread()) or original(*args))
    handler = JsonRpcHandler(lambda notification: None)
    result = await handler.rpc_usage_week({})
    assert result["success"] is True and result["tasks"] == 1
    assert seen and seen[0] is not threading.main_thread()
    week.clear_week_cache()

    def explode(*args):
        raise RuntimeError("C:\\Users\\someone\\secret.db is locked")

    monkeypatch.setattr(week, "_compute", explode)
    failed = await handler.rpc_usage_week({})
    assert failed == {"success": False, "error": "Your week could not be loaded. Try again in a moment."}
