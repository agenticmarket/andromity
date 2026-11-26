import json
import sqlite3
import sys
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone, tzinfo

import pytest

from andromity.core import week_summary as week
from andromity.core.db import get_conn
from andromity.core.receipt import is_test_command, summarize_turn_calls
from andromity.core.session import Session
from andromity.core.usage_tracker import UsageTracker
from andromity.server.protocol import JsonRpcRequest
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


def _turn(session, index, prompt, calls=(), ended=None, seconds=120, stats=(), gates=None, extra=None):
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
        "ended_at": ended.isoformat(), "file_stats": list(stats), **(extra or {}),
    })


def _session(tmp_path, sid, project="alpha", name="Add sign-in"):
    root = tmp_path / project
    root.mkdir(exist_ok=True)
    return Session(name=name, session_id=sid, project_path=str(root))


def _shell(call_id, command, result="ok"):
    return (call_id, "shell_exec", {"command": command}, result)


def _window_for(command, result="all good"):
    return [
        {"role": "assistant", "tool_calls": [{"id": "1", "function": {"name": "shell_exec",
                                                                     "arguments": json.dumps({"command": command})}}]},
        {"role": "tool", "tool_call_id": "1", "content": result},
    ]


def _one_session(tmp_path, sid="adv", prompt="Task", calls=(), stats=None, gates=None, **kwargs):
    session = _session(tmp_path, sid)
    _turn(session, 0, prompt, calls=calls, stats=_stats(("a.py", 1, 0)) if stats is None else stats, gates=gates, **kwargs)
    session.save()
    return session


class _EasternTime(tzinfo):
    """US Eastern rules for 2026: DST from 8 March 02:00 to 1 November 02:00."""

    def _offset(self, naive):
        start, end = datetime(2026, 3, 8, 2), datetime(2026, 11, 1, 2)
        return timedelta(hours=-4) if start <= naive.replace(tzinfo=None) < end else timedelta(hours=-5)

    def utcoffset(self, dt):
        return self._offset(dt)

    def dst(self, dt):
        return self._offset(dt) + timedelta(hours=5)

    def tzname(self, dt):
        return "EDT" if self.dst(dt) else "EST"

    def fromutc(self, dt):
        naive = dt.replace(tzinfo=None)
        guess = naive - timedelta(hours=5)
        return (guess + timedelta(hours=1) if datetime(2026, 3, 8, 7) <= naive < datetime(2026, 11, 1, 6) else guess).replace(tzinfo=self)


EASTERN = _EasternTime()


@pytest.mark.parametrize("command", [
    'git commit -m "fix the login; pytest now passes"',
    'echo "done && pytest passed"',
    'git commit -m "Add tests\n\npytest runs in CI"',
    "cat > requirements.txt <<EOF\npytest\nrequests\nEOF",
    'gh pr create --title "x" --body "Ran:\npytest -q"',
])
def test_text_inside_quotes_or_heredocs_is_not_a_test_run(command):
    assert not is_test_command(command), command


@pytest.mark.parametrize("command", [
    "mvn verify -DskipTests",
    "mvn test -Dmaven.test.skip=true",
    "pytest --collect-only",
    "pytest --version",
    "pytest --help",
    "cargo test --no-run",
    "jest --listTests",
])
def test_commands_that_skip_or_only_list_tests_are_not_test_runs(command):
    assert not is_test_command(command), command


@pytest.mark.parametrize("command", [
    "npm run test:lint", "npm run test:types", "yarn test:lint", "pnpm test:typecheck",
])
def test_scripts_named_after_lint_or_types_are_not_tests(command):
    assert not is_test_command(command), command


@pytest.mark.parametrize("command", [
    "echo pytest", "npm run test-lint", 'git commit -m "pytest"', "pip install pytest", "which pytest", "cat pytest.ini",
    "npm install --save-dev jest", "yarn add jest", "ruff check . && echo pytest", "make check", "cargo build",
    "npm run lint", "tsc -p .", "grep -r pytest .", "rm pytest.ini", "python -m pip install pytest",
])
def test_commands_that_only_mention_a_test_tool_are_not_test_runs(command):
    assert not is_test_command(command), command


@pytest.mark.parametrize("command", [
    "pytest", "PYTEST_ADDOPTS=-x python -m pytest", "CI=1 pytest -q", ".venv/Scripts/python.exe -m pytest tests",
    "C:\\Python312\\Scripts\\pytest.exe", "cd app && npm test", "./node_modules/.bin/jest", "go test ./...",
    "python3 -m unittest", "npx jest", "bundle exec rspec",
])
def test_ordinary_test_runs_are_recognised(command):
    assert is_test_command(command), command


def test_a_python_script_that_is_handed_a_dash_m_pytest_argument_is_not_a_test_run():
    assert not is_test_command("python build.py -m pytest")


@pytest.mark.parametrize("command", [
    "pytest || true",
    "pytest | tee out.txt",
    "pytest; true",
    "pytest ; echo done",
    "pytest -q &",
    "pytest -q || echo failed",
])
def test_a_chain_that_swallows_the_test_exit_status_does_not_count_as_green(command):
    facts = summarize_turn_calls(_window_for(command, "3 failed, 10 passed"), {}, False)
    assert not facts["tests_green"], command


@pytest.mark.parametrize("command", ["pytest && echo ok", "cd app && pytest -q", "pytest -q"])
def test_a_test_whose_exit_status_is_the_commands_exit_status_still_counts(command):
    facts = summarize_turn_calls(_window_for(command), {}, False)
    assert facts["tests_ran"] and facts["tests_green"], command


def test_a_failed_test_then_a_passing_run_of_a_different_command_is_not_green():
    window = _window_for("pytest tests/a") + [
        {"role": "assistant", "tool_calls": [{"id": "2", "function": {"name": "shell_exec", "arguments": json.dumps({"command": "pytest tests/b"})}}]},
        {"role": "tool", "tool_call_id": "2", "content": "x\n[exit code 1]"},
    ]
    facts = summarize_turn_calls(window, {}, False)
    assert facts["tests_ran"] and not facts["tests_green"]


def test_two_long_test_commands_that_differ_only_after_the_display_limit_are_not_the_same_command():
    prefix = "pytest -k '" + "a_" * 1100
    window = _window_for(prefix + "failing_case'", "x\n[exit code 1]")
    window += [
        {"role": "assistant", "tool_calls": [{"id": "2", "function": {"name": "shell_exec", "arguments": json.dumps({"command": prefix + "passing_case'"})}}]},
        {"role": "tool", "tool_call_id": "2", "content": "ok"},
    ]
    facts = summarize_turn_calls(window, {}, False)
    assert facts["test_runs"] == 2 and not facts["tests_green"]


def test_a_test_run_that_timed_out_or_hit_a_harness_error_is_never_green():
    for result in ("Error: Command timed out after 120s", "Error executing command: boom"):
        facts = summarize_turn_calls(_window_for("pytest", result), {}, True)
        assert not facts["tests_green"], result


def test_tool_output_cannot_make_a_failed_test_look_green():
    for output in ("FAILED tests\n[exit code 1]\nsee above\n[exit code 0]", "x" * 5000 + "\n[exit code 1]"):
        facts = summarize_turn_calls(_window_for("pytest", output), {}, False)
        assert facts["tests_ran"] and not facts["tests_green"], output[-40:]


SECRET_PROMPTS = [
    "Deploy with key sk-proj-abcdefghijklmnopqrstuvwx1234 to prod",
    "Use ghp_abcdefghijklmnopqrstuvwxyz0123456789AB to push",
    "curl -H 'Authorization: Bearer abcdef1234567890abcdef' the api",
    "password=hunter2hunter2 for the db, then fix login",
    "AKIAIOSFODNN7EXAMPLE is my aws key, wire it up",
    "-----BEGIN RSA PRIVATE KEY----- MIIEpAIBAAKCAQEA fix the ssh",
    "connect to postgres://admin:s3cr3tpw@db.internal:5432/app and migrate",
]


@pytest.mark.parametrize("prompt", SECRET_PROMPTS)
def test_the_biggest_task_title_does_not_carry_secrets_from_the_prompt(tmp_path, prompt):
    _one_session(tmp_path, prompt=prompt)
    title = week.week_summary(NOW)["biggest"]["title"]
    for secret in ("sk-proj-abcdefghijklmnopqrstuvwx1234", "ghp_abcdefghijklmnopqrstuvwxyz0123456789AB",
                   "abcdef1234567890abcdef", "hunter2hunter2", "AKIAIOSFODNN7EXAMPLE", "MIIEpAIBAAKCAQEA", "s3cr3tpw"):
        assert secret not in title, (secret, title)


SECRET_COMMANDS = [
    ("rm -rf / --password hunter2hunter2", "hunter2hunter2"),
    ("curl -X DELETE https://u:s3cr3tpw@api.example.com/x", "s3cr3tpw"),
    ("curl -H 'Authorization: Bearer abcdef1234567890abcdef' -X DELETE https://api.example.com/x", "abcdef1234567890abcdef"),
    ("export AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY && rm -rf build", "wJalrXUtnFEMI"),
    ("API_TOKEN=abcd1234efgh5678 rm -rf build", "abcd1234efgh5678"),
    ("mysql -u root -pSuperSecretPw1 -e 'drop database prod'", "SuperSecretPw1"),
    ("git push --force https://ghp_abcdefghijklmnopqrstuvwxyz0123456789AB@github.com/x/y.git", "ghp_abcdefghijklmnopqrstuvwxyz0123456789AB"),
    ("docker login -u me -p dockerhubsecret99 && docker rm -f web", "dockerhubsecret99"),
    ("rm -rf build #token=sk-abcdefghijklmnopqrstuvwxyz", "sk-abcdefghijklmnopqrstuvwxyz"),
]


@pytest.mark.parametrize("command,secret", SECRET_COMMANDS)
def test_risky_command_examples_never_show_a_secret(tmp_path, command, secret):
    _one_session(tmp_path, calls=[_shell("c1", command, "TOOL BLOCKED")], gates={"c1": "blocked"})
    result = week.week_summary(NOW)
    assert result["risky_stopped"] == 1
    assert all(secret not in example for example in result["risky_examples"]), result["risky_examples"]


HIDDEN = ["\u202e", "\u2066", "\u2069", "\u200b", "\ufeff", "\u061c", "\u00ad", "\u2028", "\x00", "\x1b[31m", "\U000e0041",
          "\u180e", "\u3164", "\u2800", "\u17b4", "\u17b5", "\ufe0f", "\u202a", "\u200f"]


@pytest.mark.parametrize("char", HIDDEN, ids=[f"U+{ord(c[0]):04X}" for c in HIDDEN])
def test_hidden_and_direction_changing_characters_never_reach_any_shown_string(tmp_path, char):
    hostile = "Fix " + char + "login"
    session = _session(tmp_path, "adv-hidden", "proj", name=hostile)
    _turn(session, 0, hostile, stats=_stats(("a.py", 1, 0)), calls=[_shell("x1", "rm -rf build" + char + " dist")],
          gates={"x1": "blocked"})
    session.save()
    get_conn().execute("UPDATE sessions SET project_path = ? WHERE id = ?", ("D:/work/proj" + char + "x", "adv-hidden"))
    result = week.week_summary(NOW)
    shown = [result["biggest"]["title"], result["biggest"]["project"], *result["project_names"], *result["risky_examples"]]
    assert len(shown) >= 4
    for text in shown:
        assert char not in text, (repr(char), text)


def test_a_turn_with_more_files_than_the_stats_cap_is_not_silently_undercounted(tmp_path):
    from andromity.core.turn_changes import MAX_STATS

    rows = _stats(*[(f"gen/f{i}.py", 1, 0) for i in range(MAX_STATS)])
    session = _session(tmp_path, "adv-big")
    _turn(session, 0, "Regenerate the client", stats=rows, extra={"files_changed": MAX_STATS * 4})
    session.save()
    result = week.week_summary(NOW)
    assert result["files_changed"] >= MAX_STATS * 4 or result["truncated"], result["files_changed"]


def test_turns_dropped_by_the_per_session_cap_are_reported_as_truncated(tmp_path, monkeypatch):
    session = _session(tmp_path, "adv-cap")
    for index in range(12):
        _turn(session, index, f"turn {index}", stats=_stats((f"f{index}.py", 1, 0)))
    session.save()
    monkeypatch.setattr(week, "MAX_TURNS_PER_SESSION", 5)
    result = week.week_summary(NOW)
    assert result["tasks"] == 5
    assert result["truncated"] is True


def test_paths_dropped_by_the_path_cap_are_reported_as_truncated(tmp_path, monkeypatch):
    session = _session(tmp_path, "adv-paths")
    for index in range(10):
        _turn(session, index, f"turn {index}", stats=_stats((f"f{index}.py", 1, 0)))
    session.save()
    monkeypatch.setattr(week, "MAX_PATHS", 3)
    result = week.week_summary(NOW)
    assert result["files_changed"] <= 3 and result["truncated"] is True or result["files_changed"] == 10


def test_a_file_edited_in_many_turns_and_sessions_of_one_project_counts_once(tmp_path):
    for sid in ("adv-x", "adv-y"):
        session = _session(tmp_path, sid, "alpha")
        for index in range(3):
            _turn(session, index, f"t{index}", stats=_stats(("src/app.py", 2, 1), (f"only_{sid}_{index}.py", 1, 0)))
        session.save()
    result = week.week_summary(NOW)
    assert result["files_changed"] == 1 + 6
    assert result["lines_added"] == 6 * 2 + 6


def test_the_same_path_in_two_projects_is_two_files(tmp_path):
    for project in ("alpha", "beta"):
        session = _session(tmp_path, f"adv-{project}", project)
        _turn(session, 0, "t", stats=_stats(("README.md", 1, 0)))
        session.save()
    assert week.week_summary(NOW)["files_changed"] == 2


@pytest.mark.skipif(sys.platform != "win32", reason="case-insensitive project folders")
def test_one_project_spelled_two_ways_is_one_project(tmp_path):
    root = tmp_path / "Alpha"
    root.mkdir()
    first = Session(name="one", session_id="adv-s1", project_path=str(root))
    second = Session(name="two", session_id="adv-s2", project_path=str(root).replace("\\", "/").lower() + "/")
    for session in (first, second):
        _turn(session, 0, "t", stats=_stats(("src/app.py", 1, 0)))
        session.save()
    result = week.week_summary(NOW)
    assert result["projects"] == 1 and result["files_changed"] == 1


@pytest.mark.parametrize("spellings", [("src/app.py", "./src/app.py"), ("src/app.py", "src\\app.py"), ("src/app.py", "src//app.py")])
def test_one_file_written_two_ways_counts_once(tmp_path, spellings):
    session = _session(tmp_path, "adv-spell")
    for index, path in enumerate(spellings):
        _turn(session, index, f"t{index}", stats=_stats((path, 1, 0)))
    session.save()
    assert week.week_summary(NOW)["files_changed"] == 1


def test_duplicate_rows_for_one_file_in_a_turn_count_the_lines_once(tmp_path):
    session = _session(tmp_path, "adv-dup")
    _turn(session, 0, "t", stats=_stats(("a.py", 5, 2), ("a.py", 5, 2)))
    session.save()
    result = week.week_summary(NOW)
    assert result["files_changed"] == 1
    assert (result["lines_added"], result["lines_removed"]) == (5, 2)


def test_subagent_sessions_are_not_counted_as_sessions(tmp_path):
    parent = _session(tmp_path, "adv-parent")
    _turn(parent, 0, "t", stats=_stats(("a.py", 1, 0)))
    parent.save()
    for index in range(3):
        child = _session(tmp_path, f"adv-child-{index}")
        child.parent_session = "adv-parent"
        child.add_message("user", content="sub task")
        child.save()
    assert week.week_summary(NOW)["sessions"] == 1


def test_subagent_sessions_do_not_use_up_the_session_budget(tmp_path, monkeypatch):
    parent = _session(tmp_path, "adv-parent")
    _turn(parent, 0, "t", stats=_stats(("a.py", 1, 0)), ended=NOW - timedelta(hours=3))
    parent.save()
    conn = get_conn()
    conn.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", ((NOW - timedelta(hours=3)).astimezone(timezone.utc).isoformat(), "adv-parent"))
    for index in range(5):
        child = _session(tmp_path, f"adv-child-{index}")
        child.parent_session = "adv-parent"
        child.add_message("user", content="sub task")
        child.save()
    monkeypatch.setattr(week, "MAX_SESSIONS", 3)
    assert week.week_summary(NOW)["tasks"] == 1


def test_sealed_counts_are_not_added_on_top_of_listed_files_for_the_same_turn(tmp_path):
    session = _session(tmp_path, "adv-sealed")
    _turn(session, 0, "t", stats=_stats(("a.py", 1, 0), ("b.py", 1, 0)), extra={"files_changed": 2})
    session.save()
    assert week.week_summary(NOW)["files_changed"] == 2


@pytest.mark.parametrize("value", [10 ** 400, -1, True, False, None, float("nan"), float("inf"), "7", [7], {"n": 7}, 1e30])
def test_hostile_numbers_in_file_stats_never_raise_or_go_negative(tmp_path, value):
    session = _session(tmp_path, "adv-num")
    _turn(session, 0, "t", stats=[{"path": "a.py", "additions": value, "deletions": value}])
    session.save()
    result = week.week_summary(NOW)
    assert result["success"] is True
    for key in ("lines_added", "lines_removed", "files_changed", "agent_seconds"):
        assert 0 <= result[key] <= week.MAX_COUNT * 300, key
    json.dumps(result, allow_nan=False)


@pytest.mark.parametrize("started,ended", [
    ("9999-12-31T23:59:59+00:00", None),
    ("0001-01-01T00:00:00+14:00", None),
    ("not a date", None),
    (None, None),
    (12345, None),
    ("2000-01-01T00:00:00", None),
    ("", None),
])
def test_hostile_timestamps_never_raise_and_time_stays_within_the_per_turn_cap(tmp_path, started, ended):
    session = _session(tmp_path, "adv-time")
    _turn(session, 0, "t", stats=_stats(("a.py", 1, 0)))
    session.undo_stack[0]["started_at"] = started
    session.save()
    result = week.week_summary(NOW)
    assert result["success"] is True and result["tasks"] == 1
    assert 0 <= result["agent_seconds"] <= week.MAX_TURN_SECONDS


def test_a_turn_that_ended_before_it_started_adds_no_time_but_is_still_a_task(tmp_path):
    session = _session(tmp_path, "adv-skew")
    _turn(session, 0, "t", stats=_stats(("a.py", 1, 0)), seconds=-500)
    session.save()
    result = week.week_summary(NOW)
    assert result["tasks"] == 1 and result["agent_seconds"] == 0
    assert result["biggest"]["seconds"] is None


def test_agent_time_is_not_more_than_the_week_it_is_reported_for(tmp_path):
    for index in range(10):
        session = _session(tmp_path, f"adv-overlap-{index}", f"p{index}")
        _turn(session, 0, "long", stats=_stats(("a.py", 1, 0)), seconds=20 * 3600, ended=NOW - timedelta(hours=1))
        session.save()
    result = week.week_summary(NOW)
    assert result["agent_seconds"] <= week.WINDOW_DAYS * 24 * 3600, result["agent_seconds"] / 3600


@pytest.mark.parametrize("column,value", [
    ("undo_stack", "{not json"), ("undo_stack", "null"), ("undo_stack", "[" * 60),
    ("undo_stack", "[" * 100000), ("session_metadata", "[" * 100000), ("session_metadata", '{"tool_gates": "x"}'),
    ("session_metadata", '{"tool_gates": {"c1": "bogus", "c2": 5, "": "blocked"}}'), ("undo_stack", "[" * 100000 + "]" * 100000),
], ids=["undo-broken", "undo-null", "undo-nested-60", "undo-nested-100k", "meta-nested-100k", "meta-gates-string",
        "meta-gates-bogus", "undo-balanced-100k"])
def test_corrupt_columns_never_raise(tmp_path, column, value):
    _one_session(tmp_path, "adv-corrupt", calls=[_shell("c1", "pytest")])
    get_conn().execute(f"UPDATE sessions SET {column} = ? WHERE id = ?", (value, "adv-corrupt"))
    result = week.week_summary(NOW)
    assert result["success"] is True
    json.dumps(result, allow_nan=False)


def test_corrupt_tool_calls_json_never_raises_and_does_not_lose_the_turn(tmp_path):
    _one_session(tmp_path, "adv-tc", calls=[_shell("c1", "pytest")])
    conn = get_conn()
    conn.execute("UPDATE session_messages SET tool_calls = ? WHERE session_id = ? AND tool_calls IS NOT NULL", ("{broken", "adv-tc"))
    result = week.week_summary(NOW)
    assert result["success"] is True and result["tasks"] == 1


def test_tool_call_arguments_of_the_wrong_type_never_raise(tmp_path):
    session = _session(tmp_path, "adv-args")
    _turn(session, 0, "t", stats=_stats(("a.py", 1, 0)))
    key = session.undo_stack[0]["turn_key"]
    session.messages.append({"role": "assistant", "turn_key": key, "ts": NOW.isoformat(), "tool_calls": [
        {"id": "z1", "function": {"name": "shell_exec", "arguments": json.dumps({"command": ["rm", "-rf", "/"]})}},
        {"id": "z2", "function": {"name": "shell_exec", "arguments": json.dumps({"command": 12})}},
        {"id": "z3", "function": {"name": ["x"], "arguments": 5}},
        "junk", None, {"id": 5},
    ]})
    session.save()
    assert week.week_summary(NOW)["success"] is True


def test_the_window_starts_at_local_midnight_six_days_back_even_across_a_dst_change(monkeypatch):
    now = datetime(2026, 3, 11, 12, 0, tzinfo=EASTERN)
    expected = datetime(2026, 3, 5, 0, 0, tzinfo=EASTERN).astimezone(timezone.utc)
    assert week._window(now)[0].astimezone(timezone.utc) == expected
    monkeypatch.setattr(week, "_local_midnight", lambda day: datetime.combine(day, datetime.min.time(), tzinfo=EASTERN))
    on_this_machine = now.astimezone(timezone(now.utcoffset()))
    assert week._window(on_this_machine, local=True)[0].astimezone(timezone.utc) == expected


def test_the_default_window_asks_the_computer_for_local_midnight():
    start, _ = week._window(datetime.now().astimezone(), local=True)
    first = (datetime.now() - timedelta(days=week.WINDOW_DAYS - 1)).date()
    assert start == datetime.combine(first, datetime.min.time()).astimezone()


def test_a_turn_from_the_eighth_local_day_is_left_out_after_a_dst_change(tmp_path):
    now = datetime(2026, 3, 11, 12, 0, tzinfo=EASTERN)
    machine_now = now
    session = _session(tmp_path, "adv-dst")
    late_on_the_eighth_day = datetime(2026, 3, 4, 23, 30, tzinfo=EASTERN)
    _turn(session, 0, "just outside", stats=_stats(("old.py", 1, 0)), ended=late_on_the_eighth_day)
    _turn(session, 1, "just inside", stats=_stats(("new.py", 1, 0)), ended=datetime(2026, 3, 5, 0, 30, tzinfo=EASTERN))
    session.save()
    conn = get_conn()
    conn.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (machine_now.astimezone(timezone.utc).isoformat(), "adv-dst"))
    result = week.week_summary(machine_now)
    assert result["tasks"] == 1 and result["lines_added"] == 1


@pytest.mark.parametrize("offset_hours", [-12, -5, 0, 5.5, 14])
def test_the_window_edge_is_exact_in_any_offset(tmp_path, offset_hours):
    zone = timezone(timedelta(hours=offset_hours))
    now = datetime(2026, 11, 24, 15, 0, tzinfo=zone)
    first_midnight = datetime(2026, 11, 18, 0, 0, tzinfo=zone)
    sid = f"adv-edge-{str(offset_hours).replace('.', '_').replace('-', 'm')}"
    session = _session(tmp_path, sid)
    _turn(session, 0, "a second early", stats=_stats(("old.py", 1, 0)), ended=first_midnight - timedelta(seconds=1))
    _turn(session, 1, "on the dot", stats=_stats(("new.py", 1, 0)), ended=first_midnight)
    session.save()
    get_conn().execute("UPDATE sessions SET updated_at = ? WHERE id = ?",
                       (now.astimezone(timezone.utc).isoformat(), sid))
    result = week.week_summary(now)
    assert result["tasks"] == 1 and result["files_changed"] == 1
    assert result["window"] == {"start": "2026-11-18", "end": "2026-11-24", "days": 7}


def test_a_cached_answer_is_never_served_on_another_day(tmp_path):
    session = _session(tmp_path, "adv-day")
    _turn(session, 0, "six days ago", stats=_stats(("a.py", 1, 0)), ended=NOW - timedelta(days=6, minutes=-1))
    session.save()
    first = week.week_summary(NOW)
    next_day = week.week_summary(NOW + timedelta(days=1))
    assert first["tasks"] == 1
    assert next_day["tasks"] == 0 and next_day["window"]["end"] == (NOW + timedelta(days=1)).date().isoformat()


def test_a_deleted_session_leaves_the_numbers_at_once(tmp_path):
    _one_session(tmp_path, "adv-gone")
    assert week.week_summary(NOW)["tasks"] == 1
    get_conn().execute("DELETE FROM sessions WHERE id = ?", ("adv-gone",))
    assert week.week_summary(NOW)["tasks"] == 0


def test_a_session_edited_in_place_by_another_process_is_noticed(tmp_path):
    _one_session(tmp_path, "adv-edit", calls=[_shell("c1", "pytest")])
    assert week.week_summary(NOW)["test_runs"] == 1
    session = Session.load_by_id("adv-edit", str(tmp_path / "alpha"))
    _turn(session, 1, "more", stats=_stats(("b.py", 1, 0)))
    session.save()
    assert week.week_summary(NOW)["tasks"] == 2


def test_a_resumed_old_session_with_no_new_tokens_is_noticed(tmp_path):
    session = _one_session(tmp_path, "adv-resume")
    session.token_total = 0
    session.save()
    assert week.week_summary(NOW)["tasks"] == 1
    _turn(session, 1, "no tokens used", stats=_stats(("b.py", 1, 0)))
    session.save()
    assert week.week_summary(NOW)["tasks"] == 2


def test_the_value_handed_out_cannot_be_changed_by_a_caller_and_poison_the_cache(tmp_path):
    _one_session(tmp_path, "adv-share", calls=[_shell("c1", "rm -rf build", "TOOL BLOCKED")], gates={"c1": "blocked"})
    first = week.week_summary(NOW)
    first["tasks"] = 999
    first["risky_examples"].append("injected")
    second = week.week_summary(NOW)
    assert second["tasks"] == 1 and "injected" not in second["risky_examples"]


def test_concurrent_calls_compute_once_and_agree(tmp_path, monkeypatch):
    _one_session(tmp_path, "adv-conc", calls=[_shell("c1", "pytest")])
    computed = []
    original = week._compute

    def slow(*args):
        computed.append(threading.get_ident())
        time.sleep(0.2)
        return original(*args)

    monkeypatch.setattr(week, "_compute", slow)
    results, errors = [], []

    def run():
        try:
            results.append(week.week_summary(NOW))
        except BaseException as exc:
            errors.append(exc)

    threads = [threading.Thread(target=run) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert not errors and len(results) == 8
    assert len(computed) == 1
    assert all(result == results[0] for result in results)


def test_a_failed_message_read_is_reported_as_truncated(tmp_path, monkeypatch):
    _one_session(tmp_path, "adv-lock", calls=[_shell("c1", "pytest")])

    def locked(*args, **kwargs):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(week, "_turn_messages", locked)
    result = week.week_summary(NOW)
    assert result["success"] is True
    assert result["test_runs"] == 0
    assert result["truncated"] is True


def test_a_transient_message_read_error_does_not_stay_cached_for_the_session(tmp_path, monkeypatch):
    _one_session(tmp_path, "adv-flaky", calls=[_shell("c1", "pytest")])
    original = week._turn_messages
    state = {"fail": True}

    def flaky(*args, **kwargs):
        if state["fail"]:
            raise sqlite3.OperationalError("database is locked")
        return original(*args, **kwargs)

    monkeypatch.setattr(week, "_turn_messages", flaky)
    week.week_summary(NOW)
    state["fail"] = False
    week._summary_cache.update({"key": None, "at": 0.0, "value": None})
    assert week.week_summary(NOW)["test_runs"] == 1


def test_a_deadline_that_passes_while_the_last_session_is_read_is_reported(tmp_path, monkeypatch):
    _one_session(tmp_path, "adv-late", calls=[_shell("c1", "pytest")])
    monkeypatch.setattr(week, "MAX_SECONDS", 0.05)
    original = week._json

    def slow_json(raw, kind):
        if kind is list:
            time.sleep(0.15)
        return original(raw, kind)

    monkeypatch.setattr(week, "_json", slow_json)
    result = week.week_summary(NOW)
    assert result["test_runs"] == 0
    assert result["truncated"] is True


def test_a_result_cut_short_by_the_time_limit_is_not_kept_as_if_it_were_complete(tmp_path, monkeypatch):
    _one_session(tmp_path, "adv-short", calls=[_shell("c1", "pytest")])
    monkeypatch.setattr(week, "MAX_SECONDS", -1.0)
    assert week.week_summary(NOW)["truncated"] is True
    monkeypatch.setattr(week, "MAX_SECONDS", 8.0)
    week._summary_cache.update({"key": None, "at": 0.0, "value": None})
    result = week.week_summary(NOW)
    assert result["tasks"] == 1 and result["truncated"] is False


def test_the_slow_summary_of_one_session_cannot_hold_the_cache_lock_past_the_budget(tmp_path):
    for index in range(3):
        _one_session(tmp_path, f"adv-many-{index}")
    started = time.monotonic()
    week.week_summary(NOW)
    assert time.monotonic() - started < week.MAX_SECONDS


def test_a_huge_tool_call_payload_is_not_read_whole_into_memory(tmp_path):
    import tracemalloc

    session = _session(tmp_path, "adv-payload")
    big = "x" * 1_000_000
    calls = [(f"w{index}", "write_file", {"path": f"f{index}.txt", "content": big}, "ok") for index in range(12)]
    _turn(session, 0, "write many large files", stats=_stats(("a.py", 1, 0)), calls=calls)
    session.save()
    week.clear_week_cache()
    tracemalloc.start()
    result = week.week_summary(NOW)
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert result["tasks"] == 1
    assert peak < 12 * 1_000_000, f"peak {peak / 1e6:.1f} MB while reading 12 MB of tool call arguments"


@pytest.mark.parametrize("command", [
    "x" * 20000,
    "-u a:" * 4000,
    "login " + "-p " * 6000,
    "mysql " + "-p" * 9000,
    "(" * 20000,
    "\"" * 20000,
    "rm " + "-rf " * 5000,
    "pytest " + "&& pytest " * 2000,
    "authorization: " * 1500,
    "--password " * 1800,
    "a=b " * 5000 + "pytest",
])
def test_pathological_commands_are_read_in_bounded_time(command):
    started = time.monotonic()
    summarize_turn_calls(_window_for(command), {"1": "blocked"}, False)
    summarize_turn_calls(_window_for(command), {}, False)
    is_test_command(command)
    assert time.monotonic() - started < 2.0


def test_a_week_of_many_turns_with_many_commands_stays_within_the_time_budget(tmp_path):
    session = _session(tmp_path, "adv-heavy")
    commands = ["pytest -q", "rm -rf build/*", "git push --force", "cat .env", "ruff check ."]
    for index in range(150):
        _turn(session, index, f"turn {index}", stats=_stats((f"f{index % 20}.py", 1, 1)),
              calls=[_shell(f"c{index}-{i}", commands[i % 5]) for i in range(20)])
    session.save()
    started = time.monotonic()
    result = week.week_summary(NOW)
    assert time.monotonic() - started < week.MAX_SECONDS
    assert result["tasks"] == 150 and result["truncated"] is False


def test_a_command_the_person_approved_is_not_counted_as_stopped(tmp_path):
    _one_session(tmp_path, calls=[_shell("c1", "rm -rf build")])
    result = week.week_summary(NOW)
    assert result["risky_stopped"] == 0 and result["risky_examples"] == []


def test_a_declined_harmless_command_is_not_counted_as_a_risky_command(tmp_path):
    _one_session(tmp_path, calls=[_shell("c1", "npm install left-pad", "TOOL REJECTED BY USER")], gates={"c1": "declined"})
    assert week.week_summary(NOW)["risky_stopped"] == 0


def test_a_blocked_read_of_an_env_file_counts_as_private_and_not_as_a_risky_command(tmp_path):
    _one_session(tmp_path, calls=[("c1", "read_file", {"path": ".env"}, "TOOL BLOCKED")], gates={"c1": "blocked"})
    result = week.week_summary(NOW)
    assert result["sensitive_kept"] == 1 and result["risky_stopped"] == 0


def test_tool_output_cannot_inflate_the_stopped_count_in_a_turn_with_harness_records(tmp_path):
    _one_session(tmp_path, calls=[_shell("c1", "cat notes.txt", "TOOL BLOCKED\nTOOL REJECTED BY USER")])
    result = week.week_summary(NOW)
    assert result["risky_stopped"] == 0


def test_the_same_blocked_file_requested_again_and_again_is_not_reported_as_many_files(tmp_path):
    calls = [(f"c{i}", "read_file", {"path": ".env"}, "TOOL BLOCKED") for i in range(5)]
    _one_session(tmp_path, calls=calls, gates={f"c{i}": "blocked" for i in range(5)})
    assert week.week_summary(NOW)["sensitive_kept"] == 1


def test_summarizing_never_runs_git_or_any_program(tmp_path, monkeypatch):
    import subprocess

    _one_session(tmp_path, calls=[_shell("c1", "pytest"), _shell("c2", "cat ../.env", "TOOL BLOCKED"),
                                  _shell("c3", "rm -rf build", "TOOL BLOCKED")], gates={"c2": "blocked", "c3": "blocked"})
    week.clear_week_cache()

    def forbidden(*args, **kwargs):
        raise AssertionError("a program was started: " + repr(args[:1]))

    monkeypatch.setattr(subprocess, "Popen", forbidden)
    result = week.week_summary(NOW)
    assert result["success"] is True and result["tasks"] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("params", [None, {}, [], "x", 5, {"days": 9999}, {"__proto__": {"x": 1}}])
async def test_usage_week_ignores_whatever_params_it_is_given(tmp_path, params):
    _one_session(tmp_path, "adv-rpc")
    handler = JsonRpcHandler(lambda notification: None)
    response = await handler.handle_request(JsonRpcRequest(id=1, method="usage.week", params=params))
    assert response is not None and response.error is None
    assert response.result["success"] is True and response.result["window"]["days"] == 7
    json.dumps(response.result, allow_nan=False)


@pytest.mark.asyncio
async def test_usage_week_does_not_block_the_event_loop_while_it_works(tmp_path, monkeypatch):
    import asyncio

    _one_session(tmp_path, "adv-loop")
    original = week._compute

    def slow(*args):
        time.sleep(0.5)
        return original(*args)

    monkeypatch.setattr(week, "_compute", slow)
    ticks = []

    async def heartbeat():
        for _ in range(8):
            await asyncio.sleep(0.05)
            ticks.append(time.monotonic())

    handler = JsonRpcHandler(lambda notification: None)
    await asyncio.gather(handler.rpc_usage_week({}), heartbeat())
    assert len(ticks) == 8
    assert max(b - a for a, b in zip(ticks, ticks[1:])) < 0.3


@pytest.mark.asyncio
async def test_usage_week_error_text_never_carries_paths_or_sql(tmp_path, monkeypatch):
    def explode(*args):
        raise sqlite3.OperationalError("no such table: sessions at C:\\Users\\someone\\andromity.db")

    monkeypatch.setattr(week, "_compute", explode)
    handler = JsonRpcHandler(lambda notification: None)
    response = await handler.handle_request(JsonRpcRequest(id=2, method="usage.week", params={}))
    text = json.dumps(response.result if response.error is None else response.error, default=str)
    assert "Users" not in text and "sessions" not in text and "sqlite" not in text.lower()


def test_a_test_command_the_person_declined_is_not_a_green_run(tmp_path):
    _one_session(tmp_path, calls=[_shell("c1", "pytest", "TOOL REJECTED BY USER")], gates={"c1": "declined"})
    result = week.week_summary(NOW)
    assert result["test_runs"] == 0 and result["tasks_with_tests"] == 0


def test_a_declined_test_command_stays_declined_after_the_gate_record_is_trimmed(tmp_path):
    from andromity.core.session import MAX_TOOL_DECISIONS

    session = _session(tmp_path, "adv-trim")
    _turn(session, 0, "run the tests", stats=_stats(("a.py", 1, 0)), calls=[_shell("old", "pytest", "TOOL REJECTED BY USER")],
          gates={"old": "declined"})
    for index in range(MAX_TOOL_DECISIONS):
        session.record_tool_gate(f"later-{index}", "blocked")
    session.save()
    result = week.week_summary(NOW)
    assert result["tasks_tests_green"] == 0 and result["test_runs"] == 0


@pytest.mark.parametrize("command", [
    "uv run pytest -q", "poetry run pytest", "python3.11 -m pytest", "env CI=1 pytest", "npx --yes jest", "pnpm exec vitest run",
])
def test_common_test_runner_wrappers_are_recognised_so_the_card_never_says_no_tests_ran(command):
    assert is_test_command(command), command


@pytest.mark.xfail(strict=True, reason="product decision: the card counts files the way receipts do, and receipts "
                                       "list a rename as a deletion and an addition")
def test_a_pure_rename_is_one_file_and_no_lines_changed(tmp_path):
    session = _session(tmp_path, "adv-rename")
    blob = "c" * 40
    rows = [
        {"path": "old/name.py", "status": "D", "additions": 0, "deletions": 40, "binary": False, "before_blob": blob, "after_blob": None},
        {"path": "new/name.py", "status": "A", "additions": 40, "deletions": 0, "binary": False, "before_blob": None, "after_blob": blob},
    ]
    _turn(session, 0, "Move the module", stats=rows)
    session.save()
    result = week.week_summary(NOW)
    assert result["files_changed"] == 1
    assert (result["lines_added"], result["lines_removed"]) == (0, 0)
