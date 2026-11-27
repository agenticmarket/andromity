"""The last seven days of work, summed from the records Andromity keeps for turn receipts.

Every number is written by code from stored sessions: file and line counts from each turn's snapshot stats, check
runs and stopped commands from its tool log, time from its start and end stamps. Nothing is asked of a model and git
never runs. Prompts and command output are read only as far as needed to tell how a tool call ended.
"""

from __future__ import annotations

import copy
import json
import os
import posixpath
import re
import sqlite3
import threading
import time
from collections import OrderedDict
from datetime import date, datetime, time as day_time, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from andromity.core.debug_log import get_logger
from andromity.core.receipt import (
    MAX_EXAMPLE_COMMANDS,
    redact,
    summarize_turn_calls,
    turn_has_receipt,
    visible,
)
from andromity.core.session import valid_tool_gates
from andromity.core.session_context import message_text, prompt_as_written, shorten
from andromity.core.turn_changes import MAX_STATS
from andromity.core.usage_tracker import UsageTracker

log = get_logger("week_summary")

WINDOW_DAYS = 7
ACTIVITY_DAYS = 126
MAX_SESSIONS = 200
MAX_TURNS = 1500
MAX_TURNS_PER_SESSION = 300
MAX_PATHS = 20000
MAX_SENSITIVE = 2000
MAX_SECONDS = 8.0
MAX_TURN_SECONDS = 24 * 3600
MAX_TITLE_CHARS = 80
MAX_NAME_CHARS = 40
MAX_EXAMPLE_CHARS = 60
MAX_PROJECT_NAMES = 6
MAX_COUNT = 10_000_000
MAX_ARGUMENT_CHARS = 20_000
CACHE_SECONDS = 600
SESSION_CACHE_SIZE = 300
KEY_CHUNK = 400
PLAN_APPROVED_PREFIX = "The plan has been approved by the user."
GENERIC_NAMES = ("new-session", "main session", "new session", "untitled")

_TURN_KEY = re.compile(r"[0-9a-f]{32}")
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")
_LOCK = threading.Lock()
_summary_cache: Dict[str, Any] = {"key": None, "at": 0.0, "value": None}
_session_cache: "OrderedDict[Tuple[str, str, str], Dict[str, Any]]" = OrderedDict()

_MESSAGES_SQL = """
SELECT turn_key, role, tool_call_id, tool_calls, ts, model,
       CASE WHEN role = 'user' THEN substr(content, 1, 4000)
            WHEN role = 'tool' AND length(content) > 800 THEN substr(content, 1, 400) || substr(content, -400)
            WHEN role = 'tool' THEN content END AS content
FROM session_messages
WHERE session_id = ? AND role != 'system' AND turn_key IN ({marks})
ORDER BY seq
"""


def _count(value: Any) -> Optional[int]:
    return min(value, MAX_COUNT) if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def _stamp(value: Any) -> Optional[datetime]:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _text(value: Any, limit: int) -> str:
    return shorten(visible(redact(" ".join(str(value or "").split()))), limit)


def _json(raw: Any, kind: type) -> Any:
    if not isinstance(raw, (str, bytes)) or not raw:
        return kind()
    try:
        parsed = json.loads(raw)
    except (ValueError, RecursionError):
        return kind()
    return parsed if isinstance(parsed, kind) else kind()


def _project_name(project_path: str) -> str:
    parts = [part for part in re.split(r"[\\/]+", str(project_path or "")) if part]
    return _text(parts[-1], MAX_NAME_CHARS) if parts else ""


def _project_key(project_path: str) -> str:
    return os.path.normcase(os.path.normpath(str(project_path or "")))


def _file_key(path: str) -> str:
    return posixpath.normpath(path.replace("\\", "/"))


def _local_midnight(day: date) -> datetime:
    """Midnight of a calendar day on this computer, with the daylight-saving offset that day really has."""
    return datetime.combine(day, day_time.min).astimezone()


def _window(now: datetime, local: bool = False) -> Tuple[datetime, datetime]:
    first = (now - timedelta(days=WINDOW_DAYS - 1)).date()
    start = _local_midnight(first) if local else datetime.combine(first, day_time.min, tzinfo=now.tzinfo)
    return start, now


def _slim_calls(calls: List[Any]) -> List[Dict[str, Any]]:
    """Tool calls keeping only the short arguments a summary reads, so file contents are never held for long."""
    slim: List[Dict[str, Any]] = []
    for call in calls:
        if not isinstance(call, dict):
            continue
        function = call.get("function") if isinstance(call.get("function"), dict) else {}
        raw = function.get("arguments", call.get("arguments"))
        args = raw if isinstance(raw, dict) else _json(raw, dict)
        kept: Dict[str, Any] = {}
        for key, value in args.items():
            if not isinstance(key, str) or isinstance(value, (dict, list)):
                continue
            if isinstance(value, str) and len(value) > MAX_ARGUMENT_CHARS:
                if key != "command":
                    continue
                value = value[:MAX_ARGUMENT_CHARS]
            kept[key] = value
        slim.append({"id": call.get("id"), "type": "function",
                     "function": {"name": function.get("name") or call.get("name"), "arguments": kept}})
    return slim


def _turn_messages(conn: sqlite3.Connection, session_id: str, keys: List[str]) -> Dict[str, List[Dict[str, Any]]]:
    """The messages of the given turns, grouped by turn key, read one row at a time. Long tool results keep only their
    start and end, and tool calls keep only their short arguments."""
    grouped: Dict[str, List[Dict[str, Any]]] = {}
    for start in range(0, len(keys), KEY_CHUNK):
        chunk = keys[start:start + KEY_CHUNK]
        for row in conn.execute(_MESSAGES_SQL.format(marks=",".join("?" * len(chunk))), [session_id, *chunk]):
            message: Dict[str, Any] = {"role": row["role"], "ts": row["ts"]}
            if row["content"] is not None:
                message["content"] = row["content"]
            if row["tool_call_id"]:
                message["tool_call_id"] = row["tool_call_id"]
            if row["model"]:
                message["model"] = row["model"]
            if row["tool_calls"]:
                calls = _slim_calls(_json(row["tool_calls"], list))
                if calls:
                    message["tool_calls"] = calls
            grouped.setdefault(row["turn_key"], []).append(message)
    return grouped


def _title(window: List[Dict[str, Any]], session_name: str) -> str:
    prompt = next((prompt_as_written(message_text(m)) for m in window if m.get("role") == "user"), "")
    if prompt.startswith(PLAN_APPROVED_PREFIX) or len(prompt.strip()) < 3:
        prompt = "" if session_name.strip().lower() in GENERIC_NAMES else session_name
    return _text(prompt, MAX_TITLE_CHARS) or "Untitled task"


def _turn_files(record: Dict[str, Any]) -> Tuple[List[str], int, int, int]:
    """Paths, lines added, lines removed and the count of files known only by number, from the turn's own stats.
    A path listed twice counts once, and files past the stats cap are taken from the turn's sealed count."""
    stats = record.get("file_stats")
    sealed = _count(record.get("files_changed"))
    if not isinstance(stats, list):
        return [], 0, 0, sealed or 0
    paths: List[str] = []
    seen: Set[str] = set()
    added = removed = 0
    for row in stats[:MAX_STATS]:
        if not isinstance(row, dict) or not isinstance(row.get("path"), str) or not row["path"]:
            continue
        key = _file_key(row["path"])
        if key in seen:
            continue
        seen.add(key)
        paths.append(key)
        added += _count(row.get("additions")) or 0
        removed += _count(row.get("deletions")) or 0
    return paths, added, removed, max(0, (sealed or 0) - len(paths))


def _digest_turn(record: Dict[str, Any], window: Optional[List[Dict[str, Any]]], gates: Dict[str, str],
                 session_name: str, ended: datetime) -> Dict[str, Any]:
    started = _stamp(record.get("started_at"))
    seconds = int((ended - started).total_seconds()) if started is not None and ended >= started else 0
    seconds = min(max(seconds, 0), MAX_TURN_SECONDS)
    paths, added, removed, unknown = _turn_files(record)
    facts: Dict[str, Any] = {"check_runs": 0, "test_runs": 0, "tests_ran": False, "tests_green": False,
                             "tests_failed": False, "stopped": 0, "stopped_examples": [], "sensitive_files": []}
    plans = 0
    title = _text(session_name, MAX_TITLE_CHARS) or "Untitled task"
    if window:
        facts = summarize_turn_calls(window, gates, record.get("gates") is not True)
        first = next((m for m in window if m.get("role") == "user"), None)
        plans = int(first is not None and message_text(first).startswith(PLAN_APPROVED_PREFIX))
        title = _title(window, session_name)
    return {
        "ended": ended.isoformat(),
        "ended_at": ended.timestamp(),
        "seconds": seconds,
        "paths": paths,
        "unknown_files": unknown,
        "added": added,
        "removed": removed,
        "plans": plans,
        "title": title,
        "examples": [_text(example, MAX_EXAMPLE_CHARS) for example in facts["stopped_examples"]],
        "sensitive": [_text(name, MAX_TITLE_CHARS) for name in facts["sensitive_files"]],
        **{key: facts[key] for key in ("check_runs", "test_runs", "tests_ran", "tests_green", "tests_failed",
                                       "stopped")},
    }


def _digest_session(conn: sqlite3.Connection, row: sqlite3.Row, start: datetime, end: datetime,
                    deadline: float) -> Dict[str, Any]:
    """The finished turns of one session that ended inside the window; corrupt stored data yields none. `complete`
    is false when the tool log could not be read in time or at all, and `capped` when older turns were left out."""
    stack = _json(row["undo_stack"], list)
    kept = stack[-MAX_TURNS_PER_SESSION:]
    records = [r for r in kept if turn_has_receipt(r)]
    oldest = _stamp(records[0].get("ended_at")) if records else None
    capped = len(stack) > MAX_TURNS_PER_SESSION and (oldest is None or oldest >= start)
    inside: List[Tuple[Dict[str, Any], datetime]] = []
    for record in records:
        ended = _stamp(record.get("ended_at"))
        if ended is not None and start <= ended <= end:
            inside.append((record, ended))
    keys = [r["turn_key"] for r, _ in inside if isinstance(r.get("turn_key"), str) and _TURN_KEY.fullmatch(r["turn_key"])]
    project_path = str(row["project_path"] or "")
    gates = valid_tool_gates(_json(row["session_metadata"], dict).get("tool_gates"))
    complete = True
    windows: Dict[str, List[Dict[str, Any]]] = {}
    if keys:
        if time.monotonic() < deadline:
            try:
                windows = _turn_messages(conn, row["id"], keys)
            except sqlite3.Error:
                complete = False
        else:
            complete = False
    turns = []
    for record, ended in inside:
        key = record.get("turn_key")
        turns.append(_digest_turn(record, windows.get(key) if isinstance(key, str) else None, gates,
                                  str(row["name"] or ""), ended))
    return {"project_key": _project_key(project_path), "project_name": _project_name(project_path), "turns": turns,
            "complete": complete, "capped": capped}


def _cached_digest(conn: sqlite3.Connection, row: sqlite3.Row, start: datetime, end: datetime,
                   deadline: float) -> Dict[str, Any]:
    key = (row["id"], str(row["updated_at"]), start.isoformat())
    cached = _session_cache.get(key)
    if cached is not None:
        _session_cache.move_to_end(key)
        return cached
    digest = _digest_session(conn, row, start, end, deadline)
    if digest["complete"]:
        _session_cache[key] = digest
        while len(_session_cache) > SESSION_CACHE_SIZE:
            _session_cache.popitem(last=False)
    return digest


def _rows(conn: sqlite3.Connection, ids: List[str]) -> List[sqlite3.Row]:
    rows: List[sqlite3.Row] = []
    for start in range(0, len(ids), KEY_CHUNK):
        chunk = ids[start:start + KEY_CHUNK]
        rows.extend(conn.execute(
            "SELECT id, name, project_path, updated_at, undo_stack, session_metadata FROM sessions "
            f"WHERE id IN ({','.join('?' * len(chunk))}) AND (parent_session IS NULL OR parent_session = '')",
            chunk).fetchall())
    return rows


def _child_ids(conn: sqlite3.Connection, ids: List[str]) -> Set[str]:
    children: Set[str] = set()
    for start in range(0, len(ids), KEY_CHUNK):
        chunk = ids[start:start + KEY_CHUNK]
        children.update(row[0] for row in conn.execute(
            f"SELECT id FROM sessions WHERE id IN ({','.join('?' * len(chunk))}) "
            "AND parent_session IS NOT NULL AND parent_session != ''", chunk))
    return children


def _busy_seconds(intervals: List[Tuple[float, float]]) -> int:
    """Time when at least one turn was running, so turns in parallel sessions are not counted twice."""
    total = 0.0
    current: Optional[List[float]] = None
    for begin, finish in sorted(intervals):
        if current is None or begin > current[1]:
            if current is not None:
                total += current[1] - current[0]
            current = [begin, finish]
        else:
            current[1] = max(current[1], finish)
    if current is not None:
        total += current[1] - current[0]
    return int(total)


def _combine(digests: Iterable[Dict[str, Any]], budget: int, window_start: float) -> Dict[str, Any]:
    totals = {key: 0 for key in ("added", "removed", "check_runs", "test_runs", "tasks_with_tests", "tasks_tests_green",
                                 "plans_approved", "stopped", "tasks", "unknown_files")}
    paths: Set[Tuple[str, str]] = set()
    sensitive: Set[Tuple[str, str]] = set()
    intervals: List[Tuple[float, float]] = []
    projects: Dict[str, str] = {}
    examples: List[str] = []
    biggest: Optional[Dict[str, Any]] = None
    biggest_rank: Tuple[int, int, str] = (-1, -1, "")
    truncated = False
    for digest in digests:
        truncated = truncated or digest["capped"] or not digest["complete"]
        for turn in digest["turns"]:
            if totals["tasks"] >= budget:
                truncated = True
                break
            totals["tasks"] += 1
            for key, source in (("added", "added"), ("removed", "removed"), ("check_runs", "check_runs"),
                                ("test_runs", "test_runs"), ("plans_approved", "plans"), ("stopped", "stopped"),
                                ("unknown_files", "unknown_files")):
                totals[key] += turn[source]
            if turn["tests_ran"]:
                totals["tasks_with_tests"] += 1
                totals["tasks_tests_green"] += int(turn["tests_green"])
            if turn["seconds"]:
                intervals.append((max(turn["ended_at"] - turn["seconds"], window_start), turn["ended_at"]))
            files = len(turn["paths"]) + turn["unknown_files"]
            if files:
                projects.setdefault(digest["project_key"], digest["project_name"])
            for path in turn["paths"]:
                key = (digest["project_key"], path)
                if key in paths:
                    continue
                if len(paths) >= MAX_PATHS:
                    truncated = True
                    break
                paths.add(key)
            for name in turn["sensitive"]:
                if len(sensitive) < MAX_SENSITIVE:
                    sensitive.add((digest["project_key"], name))
            for example in turn["examples"]:
                if example and example not in examples and len(examples) < MAX_EXAMPLE_COMMANDS:
                    examples.append(example)
            rank = (files, turn["added"] + turn["removed"], turn["ended"])
            if files and rank > biggest_rank:
                biggest_rank = rank
                biggest = {
                    "title": turn["title"],
                    "files": files,
                    "tests": ("green" if turn["tests_green"] else "failed" if turn["tests_failed"]
                              else "unknown" if turn["tests_ran"] else "none"),
                    "seconds": turn["seconds"] or None,
                    "project": digest["project_name"],
                }
        if totals["tasks"] >= budget and truncated:
            break
    return {**totals, "seconds": _busy_seconds(intervals), "sensitive_kept": len(sensitive), "paths": paths,
            "projects": projects, "examples": examples, "biggest": biggest, "truncated": truncated}


def _activity(daily: Dict[str, Dict[str, Any]], now: datetime) -> Dict[str, Dict[str, int]]:
    """Tokens and sessions per UTC day for the last ACTIVITY_DAYS days, as the Usage tab groups them."""
    today = now.astimezone(timezone.utc).date()
    oldest = (today - timedelta(days=ACTIVITY_DAYS)).isoformat()
    out: Dict[str, Dict[str, int]] = {}
    for day, entry in daily.items():
        if isinstance(day, str) and _DAY.fullmatch(day) and day >= oldest and isinstance(entry, dict):
            out[day] = {"tokens": _count(entry.get("tokens")) or 0, "count": _count(entry.get("count")) or 0}
    return out


def _compute(now: datetime, summary: Any, local: bool = False) -> Dict[str, Any]:
    from andromity.core.db import get_conn, init_schema

    start, end = _window(now, local)
    deadline = time.monotonic() + MAX_SECONDS
    since = (start - timedelta(days=1)).astimezone(timezone.utc).isoformat()
    candidates = [s.session_id for s in summary.sessions if (s.updated_at or s.created_at or "") >= since]
    init_schema()
    conn = get_conn()
    digests: List[Dict[str, Any]] = []
    sessions = 0
    truncated = False
    try:
        children = _child_ids(conn, candidates)
        ids = [session_id for session_id in candidates if session_id not in children]
        truncated = len(ids) > MAX_SESSIONS
        ids = ids[:MAX_SESSIONS]
        order = {session_id: position for position, session_id in enumerate(ids)}
        for row in sorted(_rows(conn, ids), key=lambda r: order[r["id"]]):
            updated = _stamp(row["updated_at"])
            sessions += int(updated is not None and updated >= start)
            if time.monotonic() >= deadline:
                truncated = True
                continue
            digests.append(_cached_digest(conn, row, start, end, deadline))
    except sqlite3.Error:
        log.warning("Could not read stored sessions for the weekly summary.")
        truncated = True
    combined = _combine(digests, MAX_TURNS, start.timestamp())
    truncated = truncated or combined["truncated"]
    names = sorted({name for name in combined["projects"].values() if name})
    files = len(combined["paths"]) + combined["unknown_files"]
    return {
        "success": True,
        "window": {"start": start.date().isoformat(), "end": end.date().isoformat(), "days": WINDOW_DAYS},
        "sessions": sessions,
        "tasks": combined["tasks"],
        "files_changed": files,
        "projects": len(combined["projects"]),
        "project_names": names[:MAX_PROJECT_NAMES],
        "lines_added": combined["added"],
        "lines_removed": combined["removed"],
        "check_runs": combined["check_runs"],
        "test_runs": combined["test_runs"],
        "tasks_with_tests": combined["tasks_with_tests"],
        "tasks_tests_green": combined["tasks_tests_green"],
        "agent_seconds": combined["seconds"],
        "plans_approved": combined["plans_approved"],
        "risky_stopped": combined["stopped"],
        "risky_examples": combined["examples"],
        "sensitive_kept": combined["sensitive_kept"],
        "biggest": combined["biggest"],
        "activity": _activity(summary.daily_activity, now),
        "activity_days": ACTIVITY_DAYS,
        "truncated": truncated,
    }


def week_summary(now: Optional[datetime] = None) -> Dict[str, Any]:
    """The seven days up to now (local time, today included): receipts-based totals plus per-day activity.

    Cached while no session has changed, and bounded in sessions, turns and time; a bound that was hit is reported
    as `truncated`, and such a result is not cached. Each caller gets its own copy. Never raises: a failure comes
    back as `success: False` with a message safe to show."""
    local = now is None
    moment = now or datetime.now().astimezone()
    if moment.tzinfo is None:
        moment = moment.astimezone()
    try:
        with _LOCK:
            summary = UsageTracker().get_summary(time_range="all")
            newest = summary.sessions[0].updated_at if summary.sessions else ""
            key = (moment.date().isoformat(), local, len(summary.sessions), newest, summary.total_tokens)
            if _summary_cache["key"] == key and time.monotonic() - _summary_cache["at"] < CACHE_SECONDS:
                return copy.deepcopy(_summary_cache["value"])
            value = _compute(moment, summary, local)
            if not value["truncated"]:
                _summary_cache.update({"key": key, "at": time.monotonic(), "value": value})
            return copy.deepcopy(value)
    except Exception:
        log.exception("Weekly summary failed")
        return {"success": False, "error": "Your week could not be loaded. Try again in a moment."}


def clear_week_cache() -> None:
    with _LOCK:
        _summary_cache.update({"key": None, "at": 0.0, "value": None})
        _session_cache.clear()
