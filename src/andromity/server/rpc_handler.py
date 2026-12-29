import asyncio
from andromity.core.turn_changes import public_file_stats
import concurrent.futures
import hashlib
import inspect
import json
import logging
import os
import sys
import time
import traceback
import uuid
import weakref
from copy import deepcopy
from contextlib import aclosing, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional, Set

from andromity import __version__
from andromity.core.images import STORED_IMAGE_NAME, prompt_images, stored_image_uri
from andromity.core.session_context import background_context as _background_context, message_text as _message_text, \
    prompt_as_written, shorten as _shorten
from andromity.core.tools import collab_action
from andromity.core.security import classify_allowed_command
from andromity.config import config, get_config_dir
from andromity.core.agent import Agent, note_images_skipped, only_unreadable_images

READ_ONLY_TOOLS = {
    # Core read-only filesystem & search inspection
    "read_file", "view_file", "find_files", "grep_search", "list_dir",
    # Shell background process inspection
    "shell_read", "shell_list",
    # Tool discovery
    "list_tools",
    # Planning & interactive tools (safe non-code-mutating)
    "write_plan", "update_plan_step", "ask_questions", "ask_question", "suggest_next_step",
    # Session & multi-agent coordination read-only tools
    "session_list", "session_read_messages", "session_inbox", "shared_state_get", "read_handoff",
}
REVIEW_UNATTENDED_TOOLS = {
    "read_file", "view_file", "find_files", "grep_search", "list_dir",
    "write_plan", "update_plan_step", "suggest_next_step", "ask_question", "ask_questions",
}
SESSION_DRIVING_TOOLS = {
    "session_send_message", "session_ask_question", "session_broadcast",
    "shared_state_set", "write_handoff",
}
_MODE_RANK = {"safe": 0, "trust": 1, "full": 2, "yolo": 3}
CRON_SEED_PRESET_NAMES = {"Run Tests & Verify Build", "Daily Code Health & TODO Scanner"}
CRON_RUN_BUSY_MESSAGE = "This scheduled run is still in progress. You can continue the chat when it finishes."
from andromity.core.events import (
    Done,
    ImagesSkipped,
    InputApplied,
    HandoffWritten,
    LLMCallEnd,
    LLMCallStart,
    NextStepSuggested,
    PlanApprovalRequired,
    PlanUpdated,
    SessionAnswerReceived,
    SessionMessageReceived,
    SessionQuestionReceived,
    SharedStateChanged,
    StreamEvent,
    SubAgentDone,
    SubAgentFailed,
    SubAgentProgress,
    SubAgentSpawned,
    TextDelta,
    ThinkingDelta,
    ToolCallDelta,
    ToolCallEnd,
    ToolCallStart,
    ToolResult,
)
from andromity.core.git_ops import (
    create_pre_edit_snapshot,
    create_repository,
    has_repository,
    repository_can_be_offered,
    RepositoryRefusal,
    GIT_MISSING,
    git_available,
    git_went_missing,
    is_git_not_found,
    without_repository,
    get_repo,
    restore_snapshot,
    list_snapshots,
    get_git_status,
)
from andromity.core.identity import identity_id, local_identity
from andromity.core.receipt import (
    ReceiptUnavailable,
    build_receipt,
    close_turn_record,
    receipt_turns,
    render_markdown,
    render_text,
    seal_receipt,
    sealed_counts,
    start_turn_record,
    turn_started,
)
from andromity.core.models import (
    MODEL_CATALOG,
    get_context_limit_for_model,
    fetch_live_models_sync,
    get_cached_live_models,
)
from andromity.core.session import Session, is_compaction_summary
from andromity.server.runtime import SessionRuntime
from andromity.server.protocol import (
    AGENT_BUSY,
    INTERNAL_ERROR,
    INVALID_PARAMS,
    METHOD_NOT_FOUND,
    SESSION_NOT_FOUND,
    JsonRpcNotification,
    RpcRefusal,
    JsonRpcRequest,
    JsonRpcResponse,
)

log = logging.getLogger("andromity.server")

MCP_START_RETRY_AFTER_S = 30.0
NOBODY_TO_APPROVE = {"approved": False, "reason": "The client that could approve this has disconnected."}

MODEL_REFRESH_FAILURES = {
    "no_key": "No API key set.",
    "auth_error": "Key rejected.",
    "rate_limit": "Rate limited. Try again shortly.",
    "timeout": "Couldn't reach provider.",
    "offline": "Couldn't reach provider.",
    "provider_unavailable": "The provider is unavailable. Try again later.",
    "not_found": "This endpoint has no model list.",
    "airgap": "Blocked by air-gap mode.",
    "bad_response": "The provider sent an unexpected response.",
    "empty": "The provider returned no models.",
    "unsupported": "This provider doesn't publish a model list.",
}


def _undo_limit_error(available: int, summarized: bool) -> str:
    """Why undo can't reach back as far as asked."""
    turns = f"{available} turn{'' if available == 1 else 's'}"
    if summarized:
        reach = f"Only the last {turns} can be undone. " if available else ""
        return reach + ("Earlier turns were summarized when the conversation was compacted, so they can't be "
                        "undone from here.")
    return f"There {'is' if available == 1 else 'are'} only {turns} to undo."


def _undone_prompt(message: Dict[str, Any], storage_dir: Any) -> Dict[str, Any]:
    """The prompt an undo removed, for putting it back in the input: its text and its images as data URIs."""
    content = message.get("content")
    if isinstance(content, list):
        content = "".join(str(part.get("text") or "") for part in content if isinstance(part, dict))
    return {"text": prompt_as_written(str(content or "")), "images": prompt_images(message, storage_dir)}


def _refers_to_image(session: Session, name: str) -> bool:
    messages = [*session.messages, *(getattr(session, "compacted_history", None) or [])]
    return any(isinstance(m, dict) and isinstance(m.get("image_files"), list) and name in m["image_files"]
               for m in messages)


def _undo_limit_error(available: int, summarized: bool) -> str:
    """Why undo can't reach back as far as asked."""
    turns = f"{available} turn{'' if available == 1 else 's'}"
    if summarized:
        reach = f"Only the last {turns} can be undone. " if available else ""
        return reach + ("Earlier turns were summarized when the conversation was compacted, so they can't be "
                        "undone from here.")
    return f"There {'is' if available == 1 else 'are'} only {turns} to undo."


_STOP_EXECUTOR = concurrent.futures.ThreadPoolExecutor(max_workers=2, thread_name_prefix="andromity-stop")


def _stop_commands(session_ids: List[str]) -> None:
    from andromity.core.tools import stop_session_commands
    for sid in dict.fromkeys(session_ids):
        stop_session_commands(sid)



class JsonRpcHandler:
    """Core RPC Handler managing agent execution, sessions, tools, and multi-client sync."""

    def __init__(self, send_notification: Optional[Callable[[JsonRpcNotification], Any]] = None):
        self.send_notification = send_notification
        self._active_sessions: Dict[str, Session] = {}
        self._running_tasks: Dict[str, asyncio.Task] = {}
        self._title_tasks: Dict[str, Set[asyncio.Task]] = {}
        self._stop_requested: "weakref.WeakSet[asyncio.Task]" = weakref.WeakSet()
        self._turns_started: "weakref.WeakSet[asyncio.Task]" = weakref.WeakSet()
        self._runtime = SessionRuntime()
        self._closed = False
        self._airgap_listener = self._watch_airgap_blocks()
        self._pending_approvals: Dict[str, Any] = {}
        self._pending_questions: Dict[str, Any] = {}
        self._pending_plan_approvals: Dict[str, asyncio.Future] = {}
        self._cron_schedulers: Dict[str, Any] = {}
        self._cron_live_sessions: Dict[str, Session] = {}
        self._cron_tasks: set = set()
        self._active_agents: Dict[str, Any] = {}
        self._pending_process_notices: Dict[str, List[str]] = {}
        self._input_queues: Dict[str, Any] = {}
        self._input_locks: Dict[str, asyncio.Lock] = {}
        self._last_prompt_requests: Dict[str, Dict[str, Any]] = {}
        self._git_mutating_roots: Set[str] = set()
        self._mcp_manager: Optional[Any] = None
        self._mcp_started: bool = False
        self._mcp_start_tasks: Dict[str, asyncio.Task] = {}
        self._mcp_start_failures: Dict[str, tuple[float, str]] = {}
        self._user_killed_processes: Set[str | tuple[str, str]] = set()
        self._model_refreshes: Dict[tuple[str, str], "asyncio.Future[Dict[str, Any]]"] = {}
        try:
            self._loop: Optional[asyncio.AbstractEventLoop] = asyncio.get_running_loop()
        except RuntimeError:
            self._loop = None
        from andromity.core.session_bus import SessionBus
        self._session_bus = SessionBus.get_instance()
        self._session_bus.subscribe(self._on_session_bus_event)
        from andromity.core import tools as _tools_mod
        _tools_mod.register_process_started_callback(self._on_process_started)
        _tools_mod.register_process_exited_callback(self._on_process_exited)

    def close(self) -> None:
        """Stop listening and sending for a client that has gone. Its turns still finish, except those that
        wait for an approval nobody can give any more: they are cancelled."""
        self._closed = True
        self.send_notification = None
        self._session_bus.unsubscribe(self._on_session_bus_event)
        from andromity.core import airgap_guard, tools as _tools_mod
        _tools_mod.unregister_process_started_callback(self._on_process_started)
        _tools_mod.unregister_process_exited_callback(self._on_process_exited)
        airgap_guard.remove_listener(self._airgap_listener)
        for scheduler in self._cron_schedulers.values():
            scheduler.stop()
        for session_id, decision, *_ in list(self._pending_approvals.values()):
            if not decision.done():
                self._stop_turn(self._running_tasks.get(session_id))
                decision.set_result(NOBODY_TO_APPROVE)

    def _stop_turn(self, task: Optional[asyncio.Task]) -> bool:
        """Cancel a turn that is still running. One cancel per turn: a second would interrupt the turn's own cleanup
        (its closing snapshot and save). task.cancelling() can't tell, since a timeout inside the turn cancels
        and uncancels the task itself."""
        if task is None or task.done():
            return False
        if task not in self._stop_requested:
            self._stop_requested.add(task)
            task.cancel()
        return True

    def _on_session_bus_event(self, event: StreamEvent):
        if self._closed:
            return
        if isinstance(event, SessionMessageReceived):
            self.notify("session/messageReceived", {
                "from_session": event.from_session,
                "to_session": event.to_session,
                "from_session_id": getattr(event, "from_session_id", ""),
                "to_session_id": getattr(event, "to_session_id", ""),
                "content": event.content,
                "message_type": event.message_type,
                "timestamp": event.timestamp,
            })
        elif isinstance(event, SessionQuestionReceived):
            self.notify("session/questionReceived", {
                "question_id": event.question_id,
                "from_session": event.from_session,
                "to_session": event.to_session,
                "from_session_id": getattr(event, "from_session_id", ""),
                "to_session_id": getattr(event, "to_session_id", ""),
                "question": event.question,
                "timestamp": event.timestamp,
            })
            to_sid = getattr(event, "to_session_id", "")
            if to_sid:
                from andromity.core.session_bus import question_wake_prompt
                auto_prompt = question_wake_prompt(event.from_session, event.question_id, event.question)
                asyncio.create_task(self._handle_auto_awake(
                    target_session_id=to_sid,
                    from_session=event.from_session,
                    from_session_id=getattr(event, "from_session_id", ""),
                    prompt_content=auto_prompt,
                    trigger_type="question",
                    question_id=event.question_id,
                ))
        elif isinstance(event, SessionAnswerReceived):
            self.notify("session/answerReceived", {
                "question_id": event.question_id,
                "from_session": event.from_session,
                "to_session": event.to_session,
                "from_session_id": getattr(event, "from_session_id", ""),
                "to_session_id": getattr(event, "to_session_id", ""),
                "answer": event.answer,
                "timestamp": event.timestamp,
            })
        elif isinstance(event, SharedStateChanged):
            self.notify("session/sharedStateChanged", {
                "key": event.key,
                "value": event.new_value,
                "author_session": event.author_session,
                "timestamp": event.timestamp,
            })
        elif isinstance(event, HandoffWritten):
            from andromity.core.session_bus import SessionBus, handoff_wake_prompt
            h_id = getattr(event, "handoff_id", getattr(event, "phase", ""))
            to_sess = getattr(event, "to_session", "")
            from_sid = getattr(event, "from_session_id", "")
            to_sid = getattr(event, "to_session_id", "") or (
                SessionBus.get_instance().resolve_session_id(to_sess, from_sid or None) if to_sess else None
            )
            summary = getattr(event, "task_summary", getattr(event, "summary", ""))
            self.notify("session/handoffWritten", {
                "handoff_id": h_id,
                "phase": getattr(event, "phase", ""),
                "status": getattr(event, "status", ""),
                "from_session": event.from_session,
                "from_session_id": from_sid,
                "to_session": to_sess,
                "to_session_id": to_sid or "",
                "task_summary": summary,
                "timestamp": event.timestamp,
            })
            if to_sid:
                auto_prompt = handoff_wake_prompt(event.from_session, getattr(event, "phase", h_id), summary)
                asyncio.create_task(self._handle_auto_awake(
                    target_session_id=to_sid,
                    from_session=event.from_session,
                    from_session_id=from_sid,
                    prompt_content=auto_prompt,
                    trigger_type="handoff",
                ))

    def _on_process_started(self, info: dict):
        if self._loop and self._loop.is_running():
            self._loop.call_soon_threadsafe(self.notify, "process/started", info)
        else:
            self.notify("process/started", info)

    def _on_process_exited(self, info: dict):
        if self._loop and self._loop.is_running():
            self._loop.call_soon_threadsafe(self._handle_process_exit_threadsafe, info)
        else:
            self._handle_process_exit_threadsafe(info)

    def _handle_process_exit_threadsafe(self, info: dict):
        self.notify("process/exited", info)
        session_id = info.get("session_id")
        pid_str = info.get("process_id", "")
        scoped_pid = (session_id, pid_str)
        was_user_killed = scoped_pid in self._user_killed_processes or pid_str in self._user_killed_processes
        if was_user_killed:
            self._user_killed_processes.discard(pid_str)
            self._user_killed_processes.discard(scoped_pid)
        # An exit that shell_bg already returned to the agent needs no wake-up turn.
        if session_id and not info.get("reported_to_agent"):
            exit_code = info.get("exit_code", 0)
            cmd_str = info.get("command", "")
            if was_user_killed:
                prompt_content = (
                    f"[User Action]: Background process '{pid_str}' (Command: `{cmd_str}`) "
                    f"was manually stopped by the user."
                )
            else:
                prompt_content = (
                    f"[Background Process Notification]:\n"
                    f"Process '{pid_str}' (Command: `{cmd_str}`) has finished with exit code {exit_code}.\n"
                    f"Use shell_read('{pid_str}') to review its final output if needed."
                )
            self._queue_process_notice(session_id, prompt_content)

    # Several processes often end together (the user stops them all), and a notice can arrive
    # while a turn is running. Collect a session's notices briefly so the agent gets one message,
    # and steer it into a running turn rather than dropping it.
    PROCESS_NOTICE_DELAY = 0.75

    def _queue_process_notice(self, session_id: str, notice: str) -> None:
        pending = self._pending_process_notices.setdefault(session_id, [])
        pending.append(notice)
        if len(pending) > 1:
            return  # a flush for this session is already scheduled
        coro = self._flush_process_notices(session_id)
        try:
            asyncio.get_running_loop().create_task(coro)
        except RuntimeError:
            if self._loop and self._loop.is_running():
                asyncio.run_coroutine_threadsafe(coro, self._loop)
            else:
                self._pending_process_notices.pop(session_id, None)
                coro.close()

    async def _flush_process_notices(self, session_id: str) -> None:
        await asyncio.sleep(self.PROCESS_NOTICE_DELAY)
        notices = self._pending_process_notices.pop(session_id, [])
        if not notices:
            return
        content = "\n\n".join(notices)
        task = self._running_tasks.get(session_id)
        if task and not task.done():
            try:
                session = self._get_or_load_session(session_id)
                await self.rpc_agent_submit({**self._wake_params(session, content), "delivery": "steer"})
            except Exception as e:
                log.warning("Could not deliver background process notice to running session %s: %s", session_id, e)
            return
        await self._handle_auto_awake(
            target_session_id=session_id,
            from_session="bg_processes",
            from_session_id="",
            prompt_content=content,
            trigger_type="process_exit",
        )

    def _wake_params(self, session: Any, prompt_content: str) -> Dict[str, Any]:
        """Turn settings for a turn nobody typed: the session's own mode capped at TRUST, its profile and model."""
        own_mode = (getattr(session, "permission_mode", "") or "safe").lower()
        wake_mode = own_mode if _MODE_RANK.get(own_mode, 0) <= _MODE_RANK["trust"] else "trust"
        params: Dict[str, Any] = {
            "session_id": session.id,
            "prompt": prompt_content,
            "project_path": session.project_path,
            "is_auto_wake": True,
            "mode": wake_mode,
            "profile": getattr(session, "profile", "") or "builder",
        }
        if getattr(session, "provider", "") and getattr(session, "model", ""):
            params["provider"] = session.provider
            params["model"] = session.model
        return params

    async def _handle_auto_awake(
        self,
        target_session_id: str,
        from_session: str,
        from_session_id: str,
        prompt_content: str,
        trigger_type: str = "question",
        question_id: Optional[str] = None,
    ):
        """Evaluate auto-wake rules, circuit breaker, and dispatch reactive turn if allowed."""
        if not target_session_id or self._closed:
            return

        session = self._active_sessions.get(target_session_id)
        if not session:
            try:
                session = self._get_or_load_session(target_session_id)
            except Exception as e:
                log.warning("Auto-wake: failed to load target session %s: %s", target_session_id, e)
                return

        # 1. If session is already actively executing a turn, do not auto-wake
        if session.id in self._running_tasks and not self._running_tasks[session.id].done():
            log.info("Auto-wake: session %s is already running a turn; skipping wake.", session.id)
            return

        if not config.is_trusted(session.project_path):
            log.info("Auto-wake: session %s is in an untrusted folder; skipping wake.", session.id)
            return

        # 2. Check watching / auto-wake eligibility
        status = getattr(session, "status", "idle")
        if status not in ("watching", "idle", "cancelled", "error", "interrupted"):
            log.info("Auto-wake: session %s status is '%s'; skipping wake.", session.id, status)
            return

        # 3. Check Circuit Breaker (Max consecutive auto-wakes)
        max_auto_wakes = int(config.get("collaboration", "max_auto_wakes", 2))
        current_wakes = getattr(session, "consecutive_auto_wakes", 0)

        if current_wakes >= max_auto_wakes:
            session.set_status("paused_limit_reached")
            session.save()
            log.warning("Auto-wake circuit breaker tripped for session %s (count=%s, max=%s)", session.id, current_wakes, max_auto_wakes)
            self.notify("session/autoWakeLimitReached", {
                "session_id": session.id,
                "current_wakes": current_wakes,
                "max_auto_wakes": max_auto_wakes,
                "from_session": from_session,
                "from_session_id": from_session_id,
                "question_id": question_id,
            })
            self.notify("session/updated", {
                "session_id": session.id,
                "status": "paused_limit_reached",
                "consecutive_auto_wakes": current_wakes,
                "collaborators": getattr(session, "collaborators", []),
            })
            return

        # 4. Increment circuit breaker counter and record collaborator link
        session.consecutive_auto_wakes = current_wakes + 1
        if trigger_type != "process_exit":
            if not hasattr(session, "collaborators") or session.collaborators is None:
                session.collaborators = []
            if from_session and from_session not in session.collaborators:
                session.collaborators.append(from_session)
        session.save()

        # Update sender's collaborators as well for bidirectional UI link
        if from_session_id:
            sender = self._active_sessions.get(from_session_id)
            if sender:
                if not hasattr(sender, "collaborators") or sender.collaborators is None:
                    sender.collaborators = []
                if session.name and session.name not in sender.collaborators:
                    sender.collaborators.append(session.name)
                    sender.save()
                    self.notify("session/updated", {
                        "session_id": sender.id,
                        "collaborators": sender.collaborators,
                    })

        log.info("Auto-waking session %s from '%s' (%s/%s auto-wakes)", session.id, from_session, session.consecutive_auto_wakes, max_auto_wakes)

        # Notify UI of auto-wake activity
        self.notify("session/updated", {
            "session_id": session.id,
            "status": "running",
            "consecutive_auto_wakes": session.consecutive_auto_wakes,
            "collaborators": session.collaborators,
        })

        try:
            await self._start_wake_turn(session, prompt_content)
        except Exception as e:
            log.exception("Auto-wake execution failed for session %s: %s", session.id, e)
            session.set_status("idle")
            self.notify("session/updated", {"session_id": session.id, "status": "idle"})

    async def _start_wake_turn(self, session: Any, prompt_content: str) -> None:
        # Dispatch the turn with the target's own settings. Without them the turn would fall back to
        # global defaults, so a SAFE/planner session could be woken as a FULL/YOLO builder by another
        # session's content. Woken turns are also capped at TRUST because the content is not the user's.
        own_mode = (getattr(session, "permission_mode", "") or "safe").lower()
        wake_params = self._wake_params(session, prompt_content)
        await self.rpc_agent_prompt(wake_params)
        if wake_params["mode"] != own_mode:
            # rpc_agent_prompt stores the mode it ran with; keep the user's own choice for their next prompt.
            session.permission_mode = own_mode
            session.save()

    def notify(self, method: str, params: Dict[str, Any]):
        """Send a JSON-RPC notification to the client in a thread-safe manner."""
        params = self._runtime.observe(method, params)
        send = self.send_notification
        if not send:
            return
        notif = JsonRpcNotification(method=method, params=params)
        res = send(notif)
        if inspect.isawaitable(res):
            try:
                loop = asyncio.get_running_loop()
                loop.create_task(res)
            except RuntimeError:
                if self._loop and self._loop.is_running():
                    asyncio.run_coroutine_threadsafe(res, self._loop)
                else:
                    try:
                        res.close()
                    except Exception:
                        pass

    async def handle_request(self, request: JsonRpcRequest) -> Optional[JsonRpcResponse]:
        """Dispatch a single JSON-RPC request to its corresponding handler."""
        method_name = request.method.replace(".", "_").replace("/", "_")
        handler = getattr(self, f"rpc_{method_name}", None)

        if handler is None:
            if request.is_notification():
                return None
            return JsonRpcResponse.err(
                request.id,
                METHOD_NOT_FOUND,
                f"Method '{request.method}' not found",
            )

        try:
            result = await handler(request.params)
            if request.is_notification():
                return None
            return JsonRpcResponse.ok(request.id, result)
        except asyncio.CancelledError:
            if request.is_notification():
                return None
            return JsonRpcResponse.err(request.id, -32000, "Request cancelled")
        except RpcRefusal as e:
            log.debug("RPC method %s declined: %s", request.method, e)
            if request.is_notification():
                return None
            return JsonRpcResponse.err(request.id, INTERNAL_ERROR, str(e))
        except Exception as e:
            log.exception("Error executing RPC method %s: %s", request.method, e)
            git_missing = is_git_not_found(e)
            if git_missing:
                git_went_missing()
            if request.is_notification():
                return None
            err_msg = str(e)
            if git_missing:
                err_msg = GIT_MISSING
            # Prevent leaking local system usernames, file paths, or raw DB operational queries
            elif (
                "OperationalError" in type(e).__name__
                or "sqlite3" in type(e).__name__.lower()
                or "\\Users\\" in err_msg
                or "/home/" in err_msg
                or "/Users/" in err_msg
            ):
                err_msg = f"Internal server error occurred while processing {request.method}."
            return JsonRpcResponse.err(
                request.id,
                INTERNAL_ERROR,
                err_msg,
            )

    async def rpc_process_kill(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Kill a background process started with shell_bg."""
        process_id = params.get("process_id", "")
        if not process_id:
            raise ValueError("process_id is required")
        from andromity.core.tools import shell_kill
        with self._process_session(params):
            self._user_killed_processes.add((params["session_id"], process_id) if params.get("session_id") else process_id)
            result = shell_kill(process_id)
        return {"status": "ok", "message": result, "process_id": process_id}

    async def rpc_process_read(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Read output from a running or exited background process."""
        process_id = params.get("process_id", "")
        lines = int(params.get("lines", 200))
        if not process_id:
            raise ValueError("process_id is required")
        from andromity.core.tools import shell_read
        with self._process_session(params):
            output = shell_read(process_id, lines=lines)
        return {"process_id": process_id, "output": output}

    @contextmanager
    def _process_session(self, params: Dict[str, Any]) -> Iterator[None]:
        """New clients address processes by their owning session; legacy calls remain supported."""
        sid = params.get("session_id")
        if not sid:
            yield
            return
        from andromity.core import tools
        session = self._get_or_load_session(sid, params.get("project_path"))
        if not config.is_trusted(session.project_path):
            raise PermissionError("Workspace is untrusted. Enable trust before managing background commands.")
        key = (str(Path(session.project_path).resolve()), params.get("process_id"))
        with tools._bg_lock:
            entry = tools._bg_processes.get(key)
            if entry is None or entry.get("session_id") != sid:
                raise ValueError("Background command is no longer available in this session.")
        token = tools._current_session_var.set(session)
        try:
            yield
        finally:
            tools._current_session_var.reset(token)

    async def rpc_process_list(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """List active background processes."""
        from andromity.core.tools import _bg_processes, _bg_lock, _bg_project_key
        proj_key = params.get("project_path") or _bg_project_key()
        with _bg_lock:
            entries = []
            for key, entry in _bg_processes.items():
                if isinstance(key, tuple):
                    pk, pid = key
                    if pk != proj_key and proj_key != "__global__":
                        continue
                else:
                    pid = key
                proc = entry["proc"]
                alive = proc.poll() is None
                entries.append({
                    "process_id": pid,
                    "pid": proc.pid,
                    "command": entry.get("cmd", ""),
                    "status": "running" if alive else f"exited ({proc.returncode})",
                    "started": entry.get("started", 0),
                    "elapsed": int(time.time() - entry.get("started", time.time())),
                    "session_id": entry.get("session_id", ""),
                })
        return {"processes": entries}

    # ── MCP Manager helpers ─────────────────────────────────────────────────
    def _get_mcp_manager(self, project_path: Optional[str] = None):
        """Return (and lazily create) the daemon's MCPClientManager."""
        if self._mcp_manager is not None:
            if project_path:
                try:
                    resolved = str(Path(project_path).resolve())
                    if resolved != str(Path(self._mcp_manager.project_path).resolve()):
                        self._mcp_manager.project_path = resolved
                        self._mcp_started = False
                except Exception:
                    pass
            return self._mcp_manager
        # Reuse global manager if TUI/tools already created one
        try:
            from andromity.core import tools as _tools_mod
            existing = getattr(_tools_mod, "_mcp_manager", None)
            if existing is not None:
                self._mcp_manager = existing
                if project_path:
                    try:
                        self._mcp_manager.project_path = str(Path(project_path).resolve())
                    except Exception:
                        pass
                return self._mcp_manager
        except Exception:
            pass
        from andromity.core.mcp import MCPClientManager
        pp = str(Path(project_path).resolve()) if project_path else str(Path.cwd().resolve())
        self._mcp_manager = MCPClientManager(pp)
        try:
            from andromity.core import tools as _tools_mod2
            _tools_mod2._mcp_manager = self._mcp_manager
        except Exception:
            pass
        return self._mcp_manager

    async def _ensure_mcp_started(self, project_path: Optional[str] = None):
        """Ensure the MCP manager has called start_all() once."""
        if not hasattr(self, "_mcp_start_lock") or self._mcp_start_lock is None:
            self._mcp_start_lock = asyncio.Lock()
        async with self._mcp_start_lock:
            if (self._mcp_manager is not None and project_path
                    and Path(project_path).resolve() != Path(self._mcp_manager.project_path).resolve()):
                await self._mcp_manager.stop_all()
            mgr = self._get_mcp_manager(project_path)
            if not self._mcp_started:
                try:
                    # A project switch invalidates live sessions, not just cached status.
                    if mgr.sessions:
                        await mgr.stop_all()
                    await mgr.start_all()
                    self._mcp_started = True
                except Exception as e:
                    log.warning("MCP start_all failed: %s", e)
                    raise
            return mgr

    @staticmethod
    def _mcp_project_key(project_path: Optional[str]) -> str:
        return str(Path(project_path).resolve()) if project_path else str(Path.cwd().resolve())

    def _started_mcp_manager(self, project_path: Optional[str]) -> Optional[Any]:
        mgr = self._mcp_manager
        if not self._mcp_started or mgr is None:
            return None
        if project_path and self._mcp_project_key(project_path) != self._mcp_project_key(mgr.project_path):
            return None
        return mgr

    def _mcp_start_failure(self, project_path: Optional[str]) -> Optional[str]:
        """Why the last background start for this project failed, while it is too recent to retry."""
        failed = self._mcp_start_failures.get(self._mcp_project_key(project_path))
        if failed and time.monotonic() - failed[0] < MCP_START_RETRY_AFTER_S:
            return failed[1]
        return None

    def start_mcp_soon(self, project_path: Optional[str] = None) -> Optional[asyncio.Task]:
        """Start MCP servers in the background once per project; callers never wait for them."""
        key = self._mcp_project_key(project_path)
        task = self._mcp_start_tasks.get(key)
        if task is not None and not task.done():
            return task
        if self._mcp_start_failure(project_path) is not None:
            return None
        task = asyncio.create_task(self._start_mcp_and_report(project_path, key))
        self._mcp_start_tasks[key] = task
        return task

    async def _start_mcp_and_report(self, project_path: Optional[str], key: str) -> None:
        try:
            mgr = await self._ensure_mcp_started(project_path)
        except Exception as e:
            log.debug("MCP background start failed: %s", e)
            self._mcp_start_failures[key] = (time.monotonic(), "MCP servers could not be started. Try again shortly.")
            return
        finally:
            self._mcp_start_tasks.pop(key, None)
        self._mcp_start_failures.pop(key, None)
        for name, status in list((mgr.server_status or {}).items()):
            try:
                self.notify("mcp/statusChanged", {"name": name, "status": dict(status)})
            except Exception as e:
                log.debug("MCP status notification failed: %s", e)

    # ── Session Methods ─────────────────────────────────────────────────────────

    def _get_or_load_session(self, session_id: Optional[str] = None, project_path: Optional[str] = None) -> Session:
        if not session_id:
            if self._active_sessions:
                return next(reversed(self._active_sessions.values()))
            session_id = str(uuid.uuid4())

        if session_id in self._active_sessions:
            return self._active_sessions[session_id]

        # A scheduled run in progress: serve the live object without caching it, so opening
        # it mid-run cannot pin a stale copy that later hides or overwrites the run.
        live_cron = self._cron_live_sessions.get(session_id)
        if live_cron is not None:
            return live_cron
        is_cron = session_id.startswith("cron-")

        loaded = Session.load_by_id(session_id, project_path)
        if loaded is None and is_cron:
            loaded = Session.load_by_id(session_id)
        if loaded:
            self._active_sessions[session_id] = loaded
            return loaded
        if is_cron:
            raise ValueError("This scheduled run's session was not found. It may have been deleted.")

        # 3. If not found on disk, create new session with this exact session_id
        short_id = session_id[:8] if session_id else "main"
        target_dir = Path(project_path).resolve() if project_path else Path.cwd().resolve()
        session = Session(name=f"session-{short_id}", project_path=str(target_dir), session_id=session_id)
        session.save()
        self._active_sessions[session_id] = session
        return session

    async def rpc_session_list(self, params: Dict[str, Any]) -> List[Dict[str, Any]]:
        project_path = params.get("project_path")
        include_subagents = bool(params.get("include_subagents", False))
        target_path = Path(project_path).resolve() if project_path else Path.cwd().resolve()

        sessions = []
        try:
            self._prune_empty_sessions(str(target_path))
            from andromity.core.session import Session, get_all_sessions
            raw_sessions = get_all_sessions(str(target_path), include_subagents=include_subagents)
            for s in raw_sessions:
                sessions.append({
                    "id": s.id,
                    "name": s.name,
                    "status": getattr(s, "status", "idle"),
                    "project_path": s.project_path,
                    "parent_session": getattr(s, "parent_session", None),
                    "updated_at": getattr(s, "updated_at", None),
                    "created_at": getattr(s, "created_at", None),
                    "message_count": len(s.messages),
                    "conversation_count": getattr(s, "conversation_count", len(s.messages)),
                    "token_total": getattr(s, "token_total", 0),
                    "context_tokens": getattr(s, "context_tokens", 0),
                    "cost_usd": getattr(s, "cost_usd", 0.0),
                    "provider": getattr(s, "provider", ""),
                    "model": getattr(s, "model", ""),
                })
        except Exception as e:
            log.warning("Session list from disk failed: %s", e)
            for sid, s in self._active_sessions.items():
                if not include_subagents and getattr(s, "parent_session", None):
                    continue
                sessions.append({
                    "id": s.id,
                    "name": s.name,
                    "status": getattr(s, "status", "idle"),
                    "project_path": s.project_path,
                    "parent_session": getattr(s, "parent_session", None),
                    "message_count": len(s.messages),
                    "token_total": getattr(s, "token_total", 0),
                    "context_tokens": getattr(s, "context_tokens", 0),
                    "cost_usd": getattr(s, "cost_usd", 0.0),
                })
        return sessions

    def _prune_empty_sessions(self, project_path: str, keep_id: Optional[str] = None) -> None:
        """Prune abandoned empty sessions (0 messages) for the project to prevent clutter."""
        try:
            import hashlib
            from andromity.core.db import get_conn, init_schema
            from andromity.core.session import normalize_project_path
            init_schema()
            conn = get_conn()
            phash = hashlib.sha256(normalize_project_path(project_path).encode()).hexdigest()[:16]
            rows = conn.execute(
                "SELECT id FROM sessions WHERE project_hash = ? AND (parent_session IS NULL OR parent_session = '') ORDER BY updated_at DESC",
                (phash,),
            ).fetchall()
            kept_one = False
            for r in rows:
                sid = r[0]
                if sid == keep_id:
                    kept_one = True
                    continue
                if sid in self._running_tasks and not self._running_tasks[sid].done():
                    continue
                active_sess = self._active_sessions.get(sid)
                if active_sess and len(active_sess.messages) > 0:
                    continue
                try:
                    cnt = conn.execute("SELECT COUNT(*) FROM session_messages WHERE session_id = ?", (sid,)).fetchone()[0]
                except Exception:
                    cnt = 1
                if cnt == 0:
                    # Allow at most 1 empty session to remain if keep_id is not specified
                    if keep_id is None and not kept_one:
                        kept_one = True
                        continue
                    if active_sess:
                        active_sess.delete()
                    else:
                        Session.delete_by_id(sid)
                    self._active_sessions.pop(sid, None)
            try:
                conn.commit()
            except Exception:
                pass
        except Exception as prune_err:
            log.warning("Auto-pruning empty sessions error: %s", prune_err)

    async def rpc_initialize(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """ACP (Agent Client Protocol) initialize handshake."""
        protocol_version = params.get("protocolVersion", 1)
        client_info = params.get("clientInfo", {})
        log.info("ACP handshake from %s (protocolVersion=%s)", client_info, protocol_version)
        return {
            "protocolVersion": protocol_version,
            "agentCapabilities": {
                "session": {
                    "streaming": True,
                    "resumption": True,
                },
                "tools": True,
            },
            "agentInfo": {
                "name": "Andromity",
                "version": __version__,
                "description": "Autonomous AI coding agent by AgenticMarket",
            },
        }

    async def rpc_session_new(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """ACP session/new handler."""
        cwd = params.get("cwd") or params.get("project_path") or str(Path.cwd().resolve())
        session = Session(name="JetBrains AI Assistant Session", project_path=cwd)
        session.save()
        self._active_sessions[session.id] = session
        return {"sessionId": session.id}

    async def rpc_session_prompt(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """ACP session/prompt handler."""
        session_id = params.get("sessionId") or params.get("session_id")
        prompt_raw = params.get("prompt", "")
        if isinstance(prompt_raw, list):
            prompt_text = "\n".join(
                b.get("text", "")
                for b in prompt_raw
                if isinstance(b, dict) and b.get("type") == "text"
            )
        else:
            prompt_text = str(prompt_raw)

        await self.rpc_agent_prompt({
            "session_id": session_id,
            "prompt": prompt_text,
        })
        return {"stopReason": "end_turn"}

    async def rpc_session_create(self, params: Dict[str, Any]) -> Dict[str, Any]:
        name = params.get("name", "new-session")
        project_path = params.get("project_path") or str(Path.cwd().resolve())
        session_id = params.get("session_id")

        self._prune_empty_sessions(project_path, keep_id=params.get("keep_id"))

        session = Session(name=name, project_path=project_path, session_id=session_id)
        session.save()
        self._active_sessions[session.id] = session
        return {
            "id": session.id,
            "name": session.name,
            "status": getattr(session, "status", "idle"),
            "project_path": session.project_path,
            "created_at": session.created_at,
        }

    async def rpc_session_get(self, params: Dict[str, Any]) -> Dict[str, Any]:
        session_id = params.get("session_id")
        project_path = params.get("project_path")
        session = self._get_or_load_session(session_id, project_path)
        runtime = self._runtime.snapshot(session.id)
        processes = await self.rpc_process_list({"project_path": session.project_path})
        runtime["processes"] = [p for p in processes["processes"] if p["session_id"] == session.id and p["status"] == "running"]
        task = self._running_tasks.get(session.id)
        runtime["is_running"] = (task is not None and not task.done()) or session.id in self._cron_live_sessions
        plan = getattr(session, "plan", None)
        if isinstance(plan, dict) and plan.get("status") == "pending" and not any(i["type"] == "plan_approval" for i in runtime["interactions"]):
            runtime["interactions"].append({"type": "plan_approval", "session_id": session.id, "plan": plan})
        return {
            "id": session.id,
            "name": session.name,
            "status": getattr(session, "status", "idle"),
            "is_running": runtime["is_running"],
            "runtime": runtime,
            "permission_mode": session.permission_mode,
            "profile": session.profile,
            "project_path": session.project_path,
            "messages": deepcopy(session.messages),
            "token_total": getattr(session, "token_total", 0),
            "context_tokens": getattr(session, "context_tokens", 0),
            "cost_usd": getattr(session, "cost_usd", 0.0),
            "usage_breakdown": getattr(session, "usage_breakdown", {}),
            "plan": deepcopy(plan),
            "compacted_history": getattr(session, "compacted_history", []),
            "model": getattr(session, "model", None) or getattr(getattr(self, "agent", None), "model_name", None) or getattr(getattr(self, "config", None), "model", None),
            "provider": getattr(session, "provider", None) or getattr(getattr(self, "agent", None), "provider_name", None) or getattr(getattr(self, "config", None), "provider", None),
            "collaborators": list(getattr(session, "collaborators", None) or []),
            "watching_for": getattr(session, "watching_for", None),
            "scheduled_run": self._scheduled_run_info(session),
            "started_from": deepcopy(getattr(session, "started_from", None)),
            "external_review": getattr(session, "external_review", None),
            "background_runs": deepcopy(getattr(session, "background_runs", None) or []),
            "receipt_turns": receipt_turns(session) if config.is_trusted(session.project_path) else [],
        }

    def _scheduled_run_info(self, session) -> Optional[Dict[str, Any]]:
        """Describe a scheduled (cron) run's session for the chat view; None for normal chats."""
        import re
        match = re.match(r"^cron-([A-Za-z0-9_\-]+)-\d+$", session.id or "")
        if not match:
            return None
        job_id = match.group(1)
        name = session.name[len("Cron: "):] if (session.name or "").startswith("Cron: ") else session.name
        mode = getattr(session, "permission_mode", None)
        if session.id not in self._cron_live_sessions:
            try:
                from andromity.core.cron import CronStore
                job = CronStore(session.project_path).get(job_id)
                if job is not None:
                    name, mode = job.name, job.mode
            except Exception:
                pass
        return {
            "job_id": job_id,
            "job_name": name,
            "mode": (mode or "safe").lower(),
            "running": session.id in self._cron_live_sessions,
        }

    async def rpc_session_delete(self, params: Dict[str, Any]) -> Dict[str, Any]:
        session_id = params.get("session_id")
        if not session_id:
            raise ValueError("session_id is required")
        from andromity.core.session import _validate_session_id
        try:
            valid_id = _validate_session_id(session_id)
        except ValueError:
            raise ValueError(f"Invalid session_id: {session_id!r}")

        task = self._running_tasks.get(valid_id)
        if task is not None and not task.done():
            return {"success": False, "error": "This chat is running. Stop it before deleting it."}
        session = self._active_sessions.get(valid_id)
        if session is not None:
            from andromity.core.subagent_orchestrator import kill_session_subagents
            stray = kill_session_subagents(session, "session_deleted")
            if stray:
                await asyncio.get_running_loop().run_in_executor(_STOP_EXECUTOR, _stop_commands, stray)
        if session is not None:
            session.delete()
        else:
            Session.delete_by_id(valid_id)
        self._active_sessions.pop(valid_id, None)
        return {"success": True, "session_id": valid_id}

    async def rpc_session_rename(self, params: Dict[str, Any]) -> Dict[str, Any]:
        session_id = params.get("session_id")
        name = params.get("name")
        if not session_id or not name:
            raise ValueError("session_id and name are required")
        session = self._get_or_load_session(session_id, params.get("project_path"))
        session.name = str(name).strip()
        session.save()
        self.notify("session/updated", {"session_id": session.id, "name": session.name})
        return {"success": True, "id": session.id, "name": session.name}

    def _context_estimate(self, session: Any, agent: Any = None) -> int:
        """Estimated size of the session's next request: system prompt, tool definitions and messages."""
        agent = agent or self._active_agents.get(session.id)
        try:
            from andromity.core.context_breakdown import context_breakdown
            return int(context_breakdown(
                session,
                profile=getattr(agent, "profile", None),
                provider=getattr(agent, "provider", None),
                model=getattr(agent, "model", None),
                tools=getattr(agent, "allowed_tools", None),
            )["estimated_tokens"])
        except Exception:
            from andromity.core.agent import _estimate_tokens
            return _estimate_tokens(session.messages)

    async def rpc_session_context(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Per-category estimate of the session's context window for the VS Code context popover."""
        from andromity.core.context_breakdown import context_breakdown
        session = self._get_or_load_session(params.get("session_id"), params.get("project_path"))
        agent = self._active_agents.get(session.id)
        return context_breakdown(
            session,
            profile=getattr(agent, "profile", None),
            provider=getattr(agent, "provider", None),
            model=getattr(agent, "model", None),
            tools=getattr(agent, "allowed_tools", None),
        )

    async def rpc_session_compact(self, params: Dict[str, Any]) -> Dict[str, Any]:
        session_id = params.get("session_id")
        if session_id in self._running_tasks and not self._running_tasks[session_id].done():
            return {"success": False, "error": f"Session {session_id} is currently running an active turn. Cancel or wait for it to finish."}
        session = self._get_or_load_session(session_id, params.get("project_path"))
        if not session:
            return {"success": False, "error": f"Session {session_id} not found"}

        non_system = [m for m in session.messages if m.get("role") != "system"]
        old_count = len(session.messages)

        # If nothing to compact (fewer than 3 user/assistant turns)
        if len(non_system) < 3:
            self.notify("session/compacted", {
                "session_id": session.id,
                "old_count": old_count,
                "message_count": old_count,
                "context_tokens": getattr(session, "context_tokens", 0),
                "skipped": True,
                "reason": "Conversation is already compact — not enough history to summarize.",
            })
            return {
                "success": True,
                "skipped": True,
                "reason": "Conversation is already compact — not enough history to summarize.",
                "old_count": old_count,
                "message_count": old_count,
                "context_tokens": getattr(session, "context_tokens", 0),
            }

        self.notify("session/compacting", {
            "session_id": session.id,
            "reason": f"Compacting {len(non_system)} messages to reduce token usage...",
        })

        model = getattr(session, "model", None) or config.get("default", "model", "claude-sonnet-4-6")
        provider = getattr(session, "provider", None) or config.get("default", "provider", "anthropic")
        agent = Agent(session=session, model=model, provider=provider)

        compact_error = None
        try:
            async for event in agent._compact_context(force=True):
                if hasattr(event, "text") and ("skipped" in event.text or "failed" in event.text):
                    compact_error = event.text.strip("* \n[]")
        except Exception as e:
            log.exception("Compaction failed: %s", e)
            compact_error = str(e)

        if compact_error:
            self.notify("session/compacted", {
                "session_id": session.id,
                "error": compact_error,
                "old_count": old_count,
                "message_count": len(session.messages),
                "context_tokens": getattr(session, "context_tokens", 0),
            })
            return {
                "success": False,
                "error": compact_error,
                "old_count": old_count,
                "message_count": len(session.messages),
                "context_tokens": getattr(session, "context_tokens", 0),
            }

        # The next request reports the real size (0 means unknown, as after automatic compaction);
        # until then clients show an estimate of the compacted context, flagged as one.
        session.context_tokens = 0
        session.save()
        estimate = self._context_estimate(session, agent)
        self.notify("session/updated", {
            "session_id": session.id,
            "name": session.name,
            "message_count": len(session.messages),
            "context_tokens": estimate,
            "context_estimated": True,
        })
        self.notify("session/compacted", {
            "session_id": session.id,
            "old_count": old_count,
            "message_count": len(session.messages),
            "context_tokens": estimate,
            "context_estimated": True,
        })
        return {
            "success": True,
            "old_count": old_count,
            "message_count": len(session.messages),
            "context_tokens": estimate,
            "context_estimated": True,
        }

    async def rpc_session_undo(self, params: Dict[str, Any]) -> Dict[str, Any]:
        session_id = params.get("session_id")
        if session_id in self._running_tasks and not self._running_tasks[session_id].done():
            return {"success": False, "error": f"Session {session_id} is currently running an active turn. Cancel or wait for it to finish."}
        session = self._get_or_load_session(session_id, params.get("project_path"))

        # Turns are counted from where they start in the conversation as it is now, so a compacted history
        # can't shift which turn is meant; the chat counts the same way, from the newest prompt back.
        starts = session.turn_starts()
        total_turns = len(starts)
        summarized = (any(is_compaction_summary(message) for message in session.messages)
                      or any(isinstance(record, dict) and record.get("compacted")
                             for record in getattr(session, "undo_stack", None) or []))
        if total_turns == 0 and not summarized:
            return {
                "success": True,
                "turns_undone": 0,
                "target_turn_index": 0,
                "popped_messages": 0,
                "git_status": "No turns to undo in session",
            }

        target_turn = params.get("turn_index")
        if target_turn is None:
            target_turn = params.get("target_turn_index")

        if params.get("turns_to_undo") is not None:
            turns_to_undo = max(1, int(params["turns_to_undo"]))
        elif target_turn is not None and total_turns:
            turns_to_undo = total_turns - max(0, min(int(target_turn), total_turns - 1))
        else:
            turns_to_undo = 1
        if turns_to_undo > total_turns:
            return {"success": False, "error": _undo_limit_error(total_turns, summarized)}
        target_turn_idx = total_turns - turns_to_undo
        cutoff = starts[target_turn_idx]

        if not config.is_trusted(session.project_path):
            return {"success": False, "error": "Trust this workspace before undoing file changes."}
        self._review_repo({"project_path": session.project_path}, mutate=True)
        records = session.turn_records_from(cutoff)
        repo = get_repo(Path(session.project_path))
        rollback_msg = "Conversation restored; no file checkpoint available."
        if records:
            if not repo:
                return {"success": False, "error": without_repository("The repository is unavailable.") + " No conversation messages were removed."}
            try:
                from andromity.core.git_ops import rollback_recorded_turns, run_restoration
                root = str(Path(repo.working_tree_dir).resolve())
                self._git_mutating_roots.add(root)
                try:
                    ok = await run_restoration(rollback_recorded_turns, repo, records, session.project_path)
                finally:
                    self._git_mutating_roots.discard(root)
            except Exception:
                log.exception("Turn rollback failed")
                ok = False
            if not ok:
                return {"success": False, "error": "Files changed after this turn or its checkpoint is incomplete. Review the changes before undoing; your conversation is preserved."}
            rollback_msg = "Restored snapshot " + records[0]["snapshot_hash"][:7]
        prompt = session.messages[cutoff] if cutoff < len(session.messages) else {}
        turns_undone, popped, _ = session.rollback_to_turn(target_turn_idx)
        try:
            undone_prompt = await asyncio.to_thread(_undone_prompt, prompt, getattr(session, "storage_dir", None))
        except Exception:
            log.exception("The undone prompt could not be read back")
            undone_prompt = None

        return {
            "success": True,
            "turns_undone": turns_undone,
            "target_turn_index": target_turn_idx,
            "popped_messages": popped,
            "git_status": rollback_msg,
            "undone_prompt": undone_prompt,
        }

    async def rpc_session_image(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """The full-size copy of an image sent with a prompt in this session, for viewing it."""
        name = params.get("name")
        session_id = params.get("session_id")
        unavailable = {"success": False, "error": "The full-size image is no longer available."}
        if not isinstance(name, str) or not STORED_IMAGE_NAME.fullmatch(name) or not isinstance(session_id, str):
            return unavailable
        session = self._active_sessions.get(session_id) or self._cron_live_sessions.get(session_id)
        if session is None:
            session = await asyncio.to_thread(Session.load_by_id, session_id, params.get("project_path"))
        if session is None or not _refers_to_image(session, name):
            return unavailable
        uri = await asyncio.to_thread(stored_image_uri, getattr(session, "storage_dir", None), name)
        return {"success": True, "uri": uri} if uri else unavailable

    async def _seal_receipt(self, session: Session, checkpoint: Dict[str, Any]) -> None:
        """Build the turn's receipt as it ends, keep its checksum so later copies can be checked against it, and
        tell clients how much needs a look."""
        try:
            receipt = await asyncio.to_thread(seal_receipt, session, checkpoint)
        except Exception as exc:
            log.debug("Receipt for turn %s not built: %s", checkpoint.get("turn_index"), exc)
            return
        if receipt is None:
            return
        session.save()
        self.notify("receipt/ready", {
            "session_id": session.id,
            "turn_index": checkpoint["turn_index"],
            "turn_key": checkpoint.get("turn_key"),
            **sealed_counts(checkpoint),
        })

    async def rpc_session_receipt(self, params: Dict[str, Any]) -> Dict[str, Any]:
        session_id = params.get("session_id")
        if not isinstance(session_id, str) or not session_id:
            return {"success": False, "error": "Choose a session to see its receipt."}
        turn = params.get("turn_index")
        if turn is not None and (isinstance(turn, bool) or not isinstance(turn, int) or turn < 0):
            return {"success": False, "error": "Choose a turn number from this session."}
        session = self._active_sessions.get(session_id) or Session.load_by_id(session_id, params.get("project_path"))
        if session is None:
            return {"success": False, "error": "That session was not found. It may have been deleted."}
        if not config.is_trusted(session.project_path):
            return {"success": False, "error": "Trust this workspace to read its receipts."}
        try:
            receipt = await asyncio.to_thread(build_receipt, session, turn)
        except ReceiptUnavailable as exc:
            return {"success": False, "error": str(exc)}
        viewer = await asyncio.to_thread(local_identity, session.project_path)
        turns = [entry["turn_index"] for entry in receipt_turns(session)]
        return {"success": True, "receipt": receipt, "text": render_text(receipt, viewer),
                "markdown": render_markdown(receipt), "viewer_id": identity_id(viewer), "turns": turns}

    async def rpc_session_sendMessage(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.session_bus import SessionBus
        bus = SessionBus.get_instance()
        from_id = params.get("from_session", "user")
        to_id = params.get("to_session")
        content = params.get("content", "")
        message_type = params.get("message_type", "chat")
        if not to_id:
            raise ValueError("to_session is required")
        ok = await bus.send_message(
            from_session_id=from_id,
            to_target=to_id,
            content=content,
            message_type=message_type,
        )
        return {"success": ok}

    async def rpc_session_askQuestion(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.session_bus import SessionBus
        bus = SessionBus.get_instance()
        from_id = params.get("from_session", "user")
        to_id = params.get("to_session")
        question = params.get("question", "")
        timeout = float(params.get("timeout", 60.0))
        if not to_id or not question:
            raise ValueError("to_session and question are required")
        answer = await bus.ask_question(
            from_session_id=from_id,
            to_target=to_id,
            question=question,
            timeout=timeout,
        )
        return {"success": True, "answer": answer}

    async def rpc_session_answerQuestion(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.session_bus import SessionBus
        bus = SessionBus.get_instance()
        from_id = params.get("from_session", "user")
        question_id = params.get("question_id")
        answer = params.get("answer", "")
        if not question_id:
            raise ValueError("question_id is required")
        success = bus.answer_question(
            from_session_id=from_id,
            question_id=question_id,
            answer=answer,
            answered_by_user=True,
        )
        return {"success": success}

    async def rpc_session_readMessages(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.session_bus import SessionBus
        bus = SessionBus.get_instance()
        session_id = params.get("session_id")
        max_count = int(params.get("max_count", 10))
        if not session_id:
            raise ValueError("session_id is required")
        msgs = bus.drain_mailbox(session_id, max_count=max_count)
        return {
            "messages": [
                {
                    "id": m.id,
                    "from_session": m.from_session_name,
                    "to_session": m.to_session_id,
                    "content": m.content,
                    "message_type": m.message_type,
                    "timestamp": m.created_at,
                }
                for m in msgs
            ]
        }

    async def rpc_session_getPendingQuestions(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.session_bus import SessionBus
        bus = SessionBus.get_instance()
        session_id = params.get("session_id")
        if not session_id:
            raise ValueError("session_id is required")
        questions = bus.get_pending_questions_for(session_id)
        return {"questions": questions}

    async def rpc_session_setWatching(self, params: Dict[str, Any]) -> Dict[str, Any]:
        session_id = params.get("session_id")
        target_session = params.get("target_session")
        reason = params.get("reason", "")
        if not session_id:
            raise ValueError("session_id is required")
        session = self._get_or_load_session(session_id)
        session.set_status("watching", watching_for={"target_session": target_session, "reason": reason})
        session.save()
        self.notify("session/updated", {
            "session_id": session.id,
            "status": "watching",
            "watching_for": session.watching_for,
            "consecutive_auto_wakes": getattr(session, "consecutive_auto_wakes", 0),
            "collaborators": getattr(session, "collaborators", []),
        })
        return {"success": True, "status": "watching"}

    async def rpc_session_resetAutoWake(self, params: Dict[str, Any]) -> Dict[str, Any]:
        session_id = params.get("session_id")
        if not session_id:
            raise ValueError("session_id is required")
        session = self._get_or_load_session(session_id)
        session.consecutive_auto_wakes = 0
        if session.status == "paused_limit_reached":
            session.set_status("watching")
        session.save()
        self.notify("session/updated", {
            "session_id": session.id,
            "status": session.status,
            "consecutive_auto_wakes": 0,
            "collaborators": getattr(session, "collaborators", []),
        })
        return {"success": True, "consecutive_auto_wakes": 0}

    async def rpc_session_startBackground(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Run a suggested next step in a new session without leaving the current one."""
        parent_id = params.get("parent_session_id")
        prompt = (params.get("prompt") or "").strip()
        if not parent_id or not prompt:
            raise ValueError("parent_session_id and prompt are required")
        parent = self._get_or_load_session(parent_id, params.get("project_path"))
        title = " ".join(str(params.get("title") or "").split())[:60] or Session.auto_name_from_message(prompt)
        child = Session(name=title, project_path=parent.project_path)
        child.started_from = {"session_id": parent.id, "name": parent.name, "pending": True}
        child.save()
        self._active_sessions[child.id] = child

        run = {
            "session_id": child.id, "title": title, "status": "running", "summary": "",
            "turn_index": len(parent.get_user_turn_indices()),
            "started_at": datetime.now(timezone.utc).isoformat(), "reported": False,
        }
        parent.background_runs = [*(getattr(parent, "background_runs", None) or []), run]
        parent.save()
        self.notify("session/backgroundStarted", {
            "parent_session_id": parent.id, "child_session_id": child.id, "title": title,
        })
        try:
            await self.rpc_agent_prompt({
                "session_id": child.id,
                "prompt": prompt + _background_context(parent),
                "project_path": parent.project_path,
                "profile": params.get("profile") or getattr(parent, "profile", "") or "builder",
                "model": params.get("model"),
                "provider": params.get("provider"),
                "mode": params.get("mode") or getattr(parent, "permission_mode", "safe"),
                "reasoning_effort": params.get("reasoning_effort"),
            })
        except Exception as e:
            log.warning("Background session %s could not start: %s", child.id, e)
            child.started_from["pending"] = False
            child.save()
            self._finish_background_run(parent, child.id, "error", "It could not start. Open it and send the prompt again.")
            return {"success": False, "session_id": child.id}
        return {"success": True, "session_id": child.id}

    def _report_background_run(self, session: Any) -> None:
        """When a background session's first run ends, tell the session that started it."""
        origin = getattr(session, "started_from", None)
        if not isinstance(origin, dict) or not origin.get("pending"):
            return
        origin["pending"] = False
        session.save()
        status = {"cancelled": "cancelled", "error": "error"}.get(getattr(session, "status", ""), "finished")
        summary = _message_text(next(
            (m for m in reversed(session.messages) if m.get("role") == "assistant" and _message_text(m)), {}
        ))
        try:
            parent = self._get_or_load_session(origin.get("session_id"))
        except Exception as e:
            log.info("Background session %s finished but its parent is gone: %s", session.id, e)
            return
        self._finish_background_run(parent, session.id, status, _shorten(summary, 300))

    def _finish_background_run(self, parent: Any, child_id: str, status: str, summary: str) -> None:
        runs = getattr(parent, "background_runs", None) or []
        run = next((r for r in runs if r.get("session_id") == child_id), None)
        if run is None:
            return
        run.update(status=status, summary=summary, finished_at=datetime.now(timezone.utc).isoformat())
        parent.save()
        self.notify("session/backgroundFinished", {
            "parent_session_id": parent.id, "child_session_id": child_id,
            "title": run.get("title", ""), "status": status, "summary": summary,
        })

    def _skip_unsent_prompt(self, session: Any, params: Dict[str, Any]) -> Dict[str, Any]:
        """A message of only images the model can't read: say so and end, with no agent, checkpoint or turn."""
        image_uris = params.get("image_uris") or []
        count = len(image_uris or params.get("images") or [])
        input_id = params.get("input_id")
        self.notify("agent/started", {
            "session_id": session.id, "prompt": params.get("prompt", ""), "input_id": input_id,
            "turn_index": len(session.get_user_turn_indices()), "image_uris": image_uris,
        })
        note_images_skipped(session.id)
        self.notify("agent/imagesSkipped", {
            "session_id": session.id, "count": count, "prompt_added": False, "steering": False, "input_id": input_id,
        })
        self.notify("agent/done", {
            "session_id": session.id, "usage": None, "outcome": "success",
            "token_total": getattr(session, "token_total", 0), "context_tokens": getattr(session, "context_tokens", 0),
            "cost_usd": getattr(session, "cost_usd", 0.0), "turn_files": [],
        })
        return {"status": "skipped", "session_id": session.id}

    @staticmethod
    def _with_background_results(session: Any, prompt: str) -> str:
        """Let the parent agent know what its background sessions finished since its last turn."""
        done = [r for r in (getattr(session, "background_runs", None) or [])
                if r.get("status") != "running" and not r.get("reported")]
        if not done:
            return prompt
        lines = []
        for run in done:
            run["reported"] = True
            outcome = {"finished": "finished", "cancelled": "was cancelled", "error": "failed"}.get(run.get("status"), "ended")
            lines.append(f'- "{run.get("title", "")}" {outcome}' + (f": {run['summary']}" if run.get("summary") else ""))
        session.save()
        return f"{prompt}\n\n---\n[Background sessions]\n" + "\n".join(lines)

    async def rpc_session_wakeForQuestion(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """The user asked this session to answer a pending question from another session now."""
        session_id = params.get("session_id")
        question_id = params.get("question_id")
        if not session_id or not question_id:
            raise ValueError("session_id and question_id are required")
        from andromity.core.session_bus import SessionBus, question_wake_prompt
        pending = next(
            (q for q in SessionBus.get_instance().get_pending_questions_for(session_id) if q["question_id"] == question_id),
            None,
        )
        if not pending:
            return {"success": False, "reason": "not_pending"}
        session = self._get_or_load_session(session_id)
        prompt = question_wake_prompt(pending["from_session"], question_id, pending["question"])
        # A click is the user's own go-ahead, so it clears the automatic-reply limit.
        session.consecutive_auto_wakes = 0
        task = self._running_tasks.get(session.id)
        if task and not task.done():
            session.save()
            await self.rpc_agent_submit({**self._wake_params(session, prompt), "delivery": "steer"})
            return {"success": True, "delivery": "steer"}
        if session.status == "paused_limit_reached":
            session.set_status("idle")
        session.save()
        await self._start_wake_turn(session, prompt)
        return {"success": True, "delivery": "started"}

    # ── Agent Execution & Streaming Methods ─────────────────────────────────────

    def _inputs(self, session_id: str):
        from andromity.core.inputs import InputQueue
        if session_id not in self._input_queues:
            self._input_queues[session_id] = InputQueue(
                session_id, lambda state: self.notify("agent/queueChanged", state))
        return self._input_queues[session_id]

    async def rpc_agent_queue(self, params: Dict[str, Any]) -> Dict[str, Any]:
        session = self._get_or_load_session(params.get("session_id"), params.get("project_path"))
        return {**self._inputs(session.id).snapshot(), "supported": True}

    async def rpc_agent_submit(self, params: Dict[str, Any]) -> Dict[str, Any]:
        session = self._get_or_load_session(params.get("session_id"), params.get("project_path"))
        sid = session.id
        if sid in self._cron_live_sessions:
            raise ValueError(CRON_RUN_BUSY_MESSAGE)
        async with self._input_locks.setdefault(sid, asyncio.Lock()):
            queue = self._inputs(sid)
            payload = {**params, "session_id": sid}
            item = queue.submit(payload, params.get("delivery", "queue"), params.get("request_id"))
            await self._start_pending(sid)
            return {"session_id": sid, "input_id": item.id, "status": item.status,
                    "queue": queue.snapshot()}

    async def rpc_agent_promote(self, params: Dict[str, Any]) -> Dict[str, Any]:
        sid = params["session_id"]
        async with self._input_locks.setdefault(sid, asyncio.Lock()):
            self._inputs(sid).promote(params["input_id"])
            await self._start_pending(sid)
            return self._inputs(sid).snapshot()

    async def rpc_agent_remove(self, params: Dict[str, Any]) -> Dict[str, Any]:
        queue = self._inputs(params["session_id"])
        queue.remove(params["input_id"])
        return queue.snapshot()

    async def rpc_agent_resume(self, params: Dict[str, Any]) -> Dict[str, Any]:
        sid = params["session_id"]
        async with self._input_locks.setdefault(sid, asyncio.Lock()):
            self._inputs(sid).resume()
            await self._start_pending(sid)
            return self._inputs(sid).snapshot()

    async def _start_pending(self, sid: str) -> None:
        # A message that starts no turn (only images the model can't read) lets the next one go at once.
        queue = self._inputs(sid)
        while True:
            task = self._running_tasks.get(sid)
            if task and not task.done():
                return
            item = queue.peek()
            if item is None:
                return
            payload = {**item.payload, "input_id": item.id}
            try:
                await self.rpc_agent_prompt(payload)
                queue.applied(item)
                from andromity.telemetry import send_feature_used
                send_feature_used("queue_dispatched", session_id=sid)
            except Exception:
                queue.pause()
                raise

    async def _finish_pending(self, sid: str, task: asyncio.Task) -> None:
        async with self._input_locks.setdefault(sid, asyncio.Lock()):
            if self._running_tasks.get(sid) is task:
                self._running_tasks.pop(sid, None)
            try:
                await self._start_pending(sid)
            except Exception:
                log.exception("Unable to start queued input for %s", sid)

    async def rpc_agent_retry(self, params: Dict[str, Any]) -> Dict[str, Any]:
        sid = params.get("session_id")
        session = self._get_or_load_session(sid, params.get("project_path"))
        sid = session.id
        async with self._input_locks.setdefault(sid, asyncio.Lock()):
            task = self._running_tasks.get(sid)
            if task and not task.done():
                raise ValueError("Wait for the current turn to finish before retrying.")
            previous = self._last_prompt_requests.get(sid)
            if previous is None:
                raise ValueError("This request is no longer available. Send the prompt again.")
            payload = {**previous, "session_id": sid}
            payload.pop("input_id", None)
            payload.pop("request_id", None)
            if params.get("strip_images"):
                payload.pop("images", None)
                payload["image_uris"] = []
                if payload.get("image_only") or not str(payload.get("prompt", "")).strip():
                    raise ValueError("This message only contains an image. Add a text prompt before retrying.")
            for key in ("model", "provider", "reasoning_effort"):
                if params.get(key):
                    payload[key] = params[key]
            # Retry never restores files or resumes messages paused after an error.
            return await self.rpc_agent_prompt(payload)

    def _forward_agent_event(self, session_id: str, session, agent, event) -> None:
        """Send the agent/* notifications for one streamed event. Shared by chat turns and
        scheduled runs, so an open chat renders both the same way."""
        if isinstance(event, TextDelta):
            if "[Context compacting" in event.text:
                self.notify("session/compacting", {
                    "session_id": session_id,
                    "reason": "Auto-compacting: context limit reached",
                })
            elif "*Context compacted successfully" in event.text:
                self.notify("session/compacted", {
                    "session_id": session_id,
                    "message_count": len(session.messages),
                    "compacted_history": getattr(session, "compacted_history", []),
                    "context_tokens": self._context_estimate(session, agent),
                    "context_estimated": True,
                })
            self.notify("agent/textDelta", {"session_id": session_id, "text": event.text})
            self.notify("session/update", {
                "sessionId": session_id,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {"type": "text", "text": event.text},
                },
            })
        elif isinstance(event, ThinkingDelta):
            self.notify("agent/thinkingDelta", {"session_id": session_id, "text": event.text})
            self.notify("session/update", {
                "sessionId": session_id,
                "update": {
                    "sessionUpdate": "agent_thought_chunk",
                    "content": {"type": "text", "text": event.text},
                },
            })
        elif isinstance(event, LLMCallStart):
            self.notify("waterfall/llmStart", {
                "session_id": session_id,
                "turn_id": event.turn_id,
                "model": event.model,
                "provider": event.provider,
                "prompt_tokens_est": event.prompt_tokens_est,
                "ts": getattr(event, "ts", 0.0) or time.time(),
            })
        elif isinstance(event, LLMCallEnd):
            self.notify("waterfall/llmEnd", {
                "session_id": session_id,
                "turn_id": event.turn_id,
                "ttfb_ms": event.ttfb_ms,
                "duration_ms": event.duration_ms,
                "prompt_tokens": event.prompt_tokens,
                "completion_tokens": event.completion_tokens,
                "total_tokens": event.total_tokens,
                "model": event.model,
                "ts": getattr(event, "ts", 0.0) or time.time(),
                "response": getattr(event, "response", "") or "",
                "thinking": getattr(event, "thinking", "") or "",
                "tool_calls": getattr(event, "tool_calls", []) or [],
            })
        elif isinstance(event, ToolCallStart):
            self.notify("agent/toolStart", {
                "session_id": session_id,
                "tool_id": event.tool_id,
                "tool_name": event.tool_name,
                "ts": time.time(),
            })
        elif isinstance(event, ToolCallDelta):
            self.notify("agent/toolDelta", {
                "session_id": session_id,
                "tool_id": event.tool_id,
                "chunk": event.args_json_chunk,
                "ts": time.time(),
            })
        elif isinstance(event, ToolCallEnd):
            self.notify("agent/toolEnd", {
                "session_id": session_id,
                "tool_id": event.tool_id,
                "ts": time.time(),
            })
        elif isinstance(event, ToolResult):
            self.notify("agent/toolResult", {
                "session_id": session_id,
                "tool_id": event.tool_id,
                "result": event.result,
                "duration_ms": getattr(event, "duration_ms", 0.0),
                "success": getattr(event, "success", True),
                "ts": getattr(event, "ts", 0.0) or time.time(),
            })
            try:
                plan_obj = session.load_plan_obj() if session else None
                if plan_obj:
                    self.notify("agent/planUpdated", {
                        "session_id": session_id,
                        "plan": getattr(plan_obj, "to_enriched_dict", plan_obj.to_dict)(),
                    })
            except Exception:
                pass
        elif isinstance(event, PlanApprovalRequired):
            plan_payload = event.plan
            if hasattr(plan_payload, "to_enriched_dict"):
                plan_payload = plan_payload.to_enriched_dict()
            elif hasattr(plan_payload, "to_dict"):
                plan_payload = plan_payload.to_dict()
            self.notify("agent/planApproval", {
                "session_id": session_id,
                "plan": plan_payload,
            })
        elif isinstance(event, PlanUpdated):
            plan_payload = event.plan
            if hasattr(plan_payload, "to_enriched_dict"):
                plan_payload = plan_payload.to_enriched_dict()
            elif hasattr(plan_payload, "to_dict"):
                plan_payload = plan_payload.to_dict()
            self.notify("agent/planUpdated", {
                "session_id": session_id,
                "plan": plan_payload,
            })
        elif isinstance(event, NextStepSuggested):
            self.notify("agent/nextStepSuggested", {
                "session_id": session_id,
                "question": event.question,
                "options": event.options,
                # The first option, as earlier clients read it.
                "title": event.title,
                "prompt": event.prompt,
                "new_session": event.new_session,
            })
        elif isinstance(event, SubAgentSpawned):
            self.notify("subagent/spawned", {
                "session_id": session_id,
                "agent_id": event.agent_id,
                "role": event.role,
                "model": event.model,
                "provider": event.provider,
                "task": event.task,
            })
        elif isinstance(event, SubAgentProgress):
            if event.event_type == "spawned":
                # Tool-path spawns only emit SubAgentProgress(type="spawned")
                # (run_stream, which emits SubAgentSpawned, is never used by
                # orchestrator.spawn). Surface it through the spawned channel
                # too so webview card creation gets model/provider/task.
                self.notify("subagent/spawned", {
                    "session_id": session_id,
                    "agent_id": event.agent_id,
                    "role": event.role,
                    "model": event.model,
                    "provider": event.provider,
                    "task": event.task,
                })
            elif event.event_type in ("completed", "done"):
                self.notify("subagent/done", {
                    "session_id": session_id,
                    "agent_id": event.agent_id,
                    "role": event.role,
                    "result": event.detail or "",
                    "duration_ms": getattr(event, "duration_ms", 0.0),
                })
            elif event.event_type in ("failed", "error", "killed", "timeout"):
                self.notify("subagent/failed", {
                    "session_id": session_id,
                    "agent_id": event.agent_id,
                    "role": event.role,
                    "error": event.detail or "Subagent execution failed",
                    "duration_ms": getattr(event, "duration_ms", 0.0),
                })
            self.notify("subagent/progress", {
                "session_id": session_id,
                "agent_id": event.agent_id,
                "role": event.role,
                "status": event.status,
                "event_type": event.event_type,
                "tool_id": event.tool_id,
                "delta_text": event.delta_text,
                "tool_name": event.tool_name,
                "tool_args": event.tool_args,
                "tool_result": event.tool_result,
                "detail": event.detail,
                "model": event.model,
                "provider": event.provider,
                "task": event.task,
                "duration_ms": getattr(event, "duration_ms", 0.0),
            })
        elif isinstance(event, SubAgentDone):
            self.notify("subagent/done", {
                "session_id": session_id,
                "agent_id": event.agent_id,
                "role": event.role,
                "result": event.result,
                "token_usage": event.token_usage,
                "duration_ms": event.duration_ms,
            })
        elif isinstance(event, SubAgentFailed):
            self.notify("subagent/failed", {
                "session_id": session_id,
                "agent_id": event.agent_id,
                "role": event.role,
                "error": event.error,
            })

    async def rpc_agent_prompt(self, params: Dict[str, Any]) -> Dict[str, Any]:
        prompt = params.get("prompt", "")
        if not prompt and not (params.get("images") or params.get("image_uris")):
            raise ValueError("prompt is required")

        project_path = params.get("project_path")
        session_id = params.get("session_id")
        session = self._get_or_load_session(session_id, project_path)
        session_id = session.id

        if session_id in self._cron_live_sessions:
            raise ValueError(CRON_RUN_BUSY_MESSAGE)
        if session_id in self._running_tasks and not self._running_tasks[session_id].done():
            raise RuntimeError(f"Session {session_id} is already running a turn.")
        prompt_repo = get_repo(Path(session.project_path))
        if prompt_repo and str(Path(prompt_repo.working_tree_dir).resolve()) in self._git_mutating_roots:
            raise ValueError("Wait for file restoration to finish before starting another turn.")
        model = params.get("model") or config.get("default", "model", "claude-sonnet-4-6")
        provider = params.get("provider") or config.get("default", "provider", "anthropic")
        if only_unreadable_images(prompt, params.get("image_uris") or params.get("images"),
                                  params.get("image_only"), provider, model):
            return self._skip_unsent_prompt(session, params)
        if prompt:
            prompt = self._with_background_results(session, prompt)

        if not params.get("is_auto_wake"):
            from copy import deepcopy
            self._last_prompt_requests[session_id] = deepcopy(params)

        is_auto_wake = bool(params.get("is_auto_wake", False))
        if not is_auto_wake:
            session.consecutive_auto_wakes = 0
            session.save()

        profile = params.get("profile") or config.get("default", "profile", "builder")
        session.profile = profile
        reasoning_effort = params.get("reasoning_effort") or config.get("default", "reasoning_effort", "auto")
        # Respect per-session mode passed from client, falling back to server default
        from andromity.core.subagent_orchestrator import normalize_mode, restrict_session_subagents
        mode = normalize_mode(params.get("mode") or config.get("default", "permission_mode", "safe"))
        from andromity.core.tools import carries_external_content, read_external_context, wrap_external_text
        external = read_external_context(params.get("external_context"))
        if external and not getattr(session, "external_review", None):
            session.external_review = external[0]
        elif not getattr(session, "external_review", None) and carries_external_content(session.messages):
            session.external_review = "github:"
        review_locked = bool(getattr(session, "external_review", None))
        if review_locked:
            mode, profile = "safe", "reviewer"
            session.profile = profile
        if external:
            prompt = f"{prompt}\n\n{wrap_external_text(*external)}"
        session.permission_mode = mode
        if not params.get("is_auto_wake"):
            # A woken turn is capped by content nobody typed; only the user's own choice lowers running sub-agents.
            restrict_session_subagents(session, mode)
        is_trusted_workspace = config.is_trusted(session.project_path)
        auto_approve = mode in ("full", "yolo")

        # Create callbacks for interactive approval and clarifying questions
        async def _on_tool_approval(tool_name: str, args: Dict[str, Any]) -> bool:
            # Collaboration calls are judged by what they do (read the inbox, send, ask, write state).
            t_lower = collab_action((tool_name or "").strip().lower(), args)
            prof_lower = (profile or "").strip().lower()

            # 1. Profile confinement check (hard gate: planner/reviewer cannot mutate files or execute shell)
            if prof_lower in ("planner", "reviewer") and t_lower in ("write_file", "edit_file", "edit_file_multi", "shell_exec", "shell_bg", "shell_kill"):
                log.warning("Tool '%s' blocked — profile %s is read-only", tool_name, profile)
                return (False, f"TOOL BLOCKED: Profile '{profile}' is restricted from executing mutating tool '{tool_name}'.")

            # 2. Untrusted workspace security check (hard fence: blocks writes across all modes)
            if not is_trusted_workspace:
                from andromity.core.tools import requires_workspace_trust
                if requires_workspace_trust(t_lower):
                    log.warning("Tool '%s' blocked — workspace %s is untrusted", tool_name, session.project_path)
                    return (False, "TOOL BLOCKED: Workspace is untrusted. Grant trust in Settings to permit workspace reads, writes, and commands.")

            # 3. YOLO / FULL mode auto-approves all actions once security gates pass
            if mode in ("full", "yolo"):
                return True

            from andromity.core.security import is_sensitive_path
            target_path = str(args.get("path", "") or args.get("target_path", "") or args.get("target_file", "") or args.get("file_path", ""))
            is_sensitive = is_sensitive_path(target_path, session.project_path) if target_path else False

            # 3. Read-only tools bypass approval UNLESS accessing sensitive credentials/keys
            if is_sensitive:
                needs_approval = True
            elif review_locked:
                # A chat holding someone else's text: only reading this folder and planning run without a person.
                if t_lower in REVIEW_UNATTENDED_TOOLS:
                    return True
                needs_approval = True
            elif t_lower in READ_ONLY_TOOLS:
                return True
            else:
                needs_approval = False

            # 4. Mode-specific evaluation (exact match with TUI app.py:549-617)
            if tool_name in ("write_file", "edit_file", "edit_file_multi"):
                from andromity.core.security import is_execution_control_path
                if mode == "safe":
                    needs_approval = True
                elif mode == "trust":
                    if is_sensitive or is_execution_control_path(target_path, session.project_path):
                        needs_approval = True
                    else:
                        return True

            elif t_lower in SESSION_DRIVING_TOOLS:
                # These reach other sessions, which may auto-wake and act on the content.
                if mode == "safe":
                    needs_approval = True

            elif tool_name in ("shell_exec", "shell_bg"):
                command = str(args.get("command", "")).strip()
                if mode == "safe":
                    needs_approval = True
                elif mode == "trust":
                    from andromity.core.security import is_command_allowlisted
                    global_allowed = config.get("default", "allowed_commands", []) or []
                    session_allowed = getattr(session, "allowed_commands", []) or []
                    allowed = list(set(global_allowed) | set(session_allowed))
                    if not is_command_allowlisted(command, allowed, session.project_path):
                        needs_approval = True

            elif tool_name == "shell_kill":
                if mode == "safe":
                    needs_approval = True

            elif tool_name == "spawn_subagent":
                if mode == "safe":
                    needs_approval = True

            elif tool_name in ("read_file", "view_file", "grep_search"):
                if is_sensitive:
                    needs_approval = True

            elif tool_name == "web_search":
                if mode == "safe":
                    needs_approval = True

            elif tool_name == "fetch_url":
                if mode == "safe":
                    needs_approval = True
                elif mode == "trust":
                    from andromity.core.security import is_domain_allowed
                    url = str(args.get("url", ""))
                    global_domains = config.get("default", "allowed_domains", []) or []
                    session_domains = getattr(session, "allowed_domains", []) or []
                    allowed_domains = list(global_domains) + list(session_domains)
                    if not is_domain_allowed(url, allowed_domains):
                        needs_approval = True

            elif tool_name.startswith("mcp__"):
                if mode == "safe":
                    needs_approval = True
                elif mode == "trust":
                    from andromity.core.security import mcp_tool_may_change
                    if mcp_tool_may_change(tool_name):
                        needs_approval = True

            if not needs_approval:
                return True

            if self._closed:
                self._stop_turn(self._running_tasks.get(session_id))
                return NOBODY_TO_APPROVE

            approval_id = str(uuid.uuid4())
            fut = asyncio.get_running_loop().create_future()
            self._pending_approvals[approval_id] = (session_id, fut, tool_name, args)

            self.notify("agent/toolApprovalRequired", {
                "session_id": session_id,
                "approval_id": approval_id,
                "tool_name": tool_name,
                "args": args,
            })

            try:
                decision = await fut
                return decision if isinstance(decision, dict) else bool(decision)
            finally:
                self._pending_approvals.pop(approval_id, None)
                self.notify("agent/interactionResolved", {"session_id": session_id, "interaction_id": approval_id})

        async def _on_questions(questions: List[Dict[str, Any]]) -> str:
            question_id = str(uuid.uuid4())
            fut = asyncio.get_running_loop().create_future()
            self._pending_questions[question_id] = (session_id, fut)

            self.notify("agent/askQuestions", {
                "session_id": session_id,
                "question_id": question_id,
                "questions": questions,
            })

            try:
                answer = await asyncio.wait_for(fut, timeout=900)
                return str(answer)
            except asyncio.TimeoutError:
                return "The user did not answer the questions within 15 minutes. Proceed with reasonable assumptions.If serious question wait to user send next message."
            finally:
                self._pending_questions.pop(question_id, None)
                self.notify("agent/interactionResolved", {"session_id": session_id, "interaction_id": question_id})

        # Auto-title session from first user prompt if still default
        if not is_auto_wake and (session.name in ("new-session", "Main Session") or session.name.startswith("Session ") or session.name.startswith("session-")):
            try:
                auto_name = Session.auto_name_from_message(prompt)
                if auto_name:
                    session.name = auto_name
                    session.save()
                    self.notify("session/updated", {"session_id": session.id, "name": session.name})
            except Exception:
                first_line = prompt.strip().split("\n")[0].strip()
                if first_line:
                    short_title = first_line[:32].strip()
                    if len(first_line) > 32:
                        short_title += "…"
                    session.name = short_title
                    session.save()
                    self.notify("session/updated", {"session_id": session.id, "name": session.name})
            # Trigger background AI LLM-powered title generation (TUI parity)
            try:
                title_task = asyncio.create_task(self._generate_ai_session_name(session, prompt, provider, model))
                self._title_tasks.setdefault(session.id, set()).add(title_task)
                title_task.add_done_callback(lambda done, sid=session.id: self._forget_title_task(sid, done))
            except Exception:
                pass

        agent = Agent(
            session=session,
            profile=profile,
            auto_approve=False,
            on_tool_approval=_on_tool_approval,
            on_questions=_on_questions,
            reasoning_effort=reasoning_effort,
            provider=provider,
            model=model,
            next_step_suggestions=bool(config.get("default", "next_step_suggestions", True)),
        )
        self._active_agents[session_id] = agent
        agent.input_queue = self._inputs(session_id)

        async def _run_stream():
            turn_checkpoint = None
            current = asyncio.current_task()
            if current is not None:
                self._turns_started.add(current)
            try:
                # Reset turn snapshot flag and take pre-turn snapshot
                session._turn_snapshotted = False
                session.turn_key = None
                try:
                    p_path = Path(session.project_path)
                    if not config.is_trusted(str(p_path)):
                        raise ValueError("Workspace is not trusted")
                    snap_hash = await asyncio.to_thread(create_pre_edit_snapshot, p_path)
                    if snap_hash:
                        session._turn_snapshotted = True
                        turn_checkpoint = start_turn_record(session, snap_hash)
                        session.save()
                    elif (repository_can_be_offered(p_path) and await asyncio.to_thread(git_available)
                          and not await asyncio.to_thread(has_repository, p_path)):
                        self.notify("git/noRepository", {"session_id": session_id, "project_path": str(p_path)})
                except Exception as snap_err:
                    log.debug("Pre-edit snapshot skipped: %s", snap_err)

                images = params.get("images")
                image_uris = params.get("image_uris")
                user_turn_idx = len(session.get_user_turn_indices()) if hasattr(session, "get_user_turn_indices") else 0
                self.notify("agent/started", {
                    "session_id": session_id,
                    "prompt": prompt,
                    "turn_index": user_turn_idx,
                    "input_id": params.get("input_id"),
                    "image_uris": image_uris or [],
                })
                session.set_status("running")
                async with aclosing(agent.run(prompt, images=images, image_uris=image_uris,
                                              image_only=bool(params.get("image_only")))) as events:
                    async for event in events:
                        if isinstance(event, InputApplied):
                            self.notify("agent/inputApplied", {
                                "session_id": session_id, "input_id": event.input_id,
                                "prompt": event.prompt, "image_uris": event.image_uris or [],
                                "turn_index": event.turn_index, "ts": time.time(),
                            })
                        elif isinstance(event, ImagesSkipped):
                            self.notify("agent/imagesSkipped", {
                                "session_id": session_id, "count": event.count,
                                "prompt_added": event.prompt_added, "steering": event.steering,
                                "input_id": event.input_id if event.steering else params.get("input_id"),
                            })
                        elif isinstance(event, Done):
                            if event.outcome != "success":
                                agent.input_queue.pause()
                            turn_files = self._extract_turn_files(session)
                            if turn_checkpoint:
                                turn_checkpoint.update(close_turn_record(session))
                                turn_checkpoint["after_hash"] = await asyncio.to_thread(create_pre_edit_snapshot, Path(session.project_path))
                                if turn_checkpoint["after_hash"]:
                                    from andromity.core.git_ops import checkpoint_changed_files
                                    turn_files = await asyncio.to_thread(checkpoint_changed_files,
                                        get_repo(Path(session.project_path)), turn_checkpoint, session.project_path)
                                try:
                                    from andromity.core.turn_changes import turn_file_stats
                                    turn_checkpoint["file_stats"] = await asyncio.to_thread(turn_file_stats,
                                        get_repo(Path(session.project_path)), turn_checkpoint, session.project_path)
                                except Exception:
                                    turn_checkpoint.pop("file_stats", None)
                            self.notify("agent/done", {
                                "session_id": session_id,
                                "usage": event.usage,
                                "outcome": event.outcome,
                                "error_action": event.error_action,
                                "error_type": event.error_type,
                                "token_total": getattr(session, "token_total", 0),
                                "context_tokens": getattr(session, "context_tokens", 0),
                                "cost_usd": getattr(session, "cost_usd", 0.0),
                                "turn_files": turn_files,
                                "turn_file_stats": public_file_stats((turn_checkpoint or {}).get("file_stats")),
                            })
                            if turn_checkpoint and turn_checkpoint.get("after_hash"):
                                await self._seal_receipt(session, turn_checkpoint)
                        else:
                            self._forward_agent_event(session_id, session, agent, event)

                if len(session.messages) <= 3 and (session.name in ("new-session", "Main Session") or session.name.startswith("Session ") or session.name.startswith("session-")):
                    try:
                        first_user_msg = next((m.get("content", "") for m in session.messages if m.get("role") == "user"), "")
                        if first_user_msg:
                            clean_words = [w for w in first_user_msg.replace("\n", " ").split(" ") if w.strip()]
                            if clean_words:
                                refined = " ".join(clean_words[:6])
                                if len(clean_words) > 6:
                                    refined += "…"
                                session.name = refined
                                session.save()
                                self.notify("session/updated", {
                                    "session_id": session.id,
                                    "name": session.name,
                                    "context_tokens": getattr(session, "context_tokens", 0),
                                    "token_total": getattr(session, "token_total", 0),
                                    "cost_usd": getattr(session, "cost_usd", 0.0),
                                })
                    except Exception as title_err:
                        log.debug("Auto-title refinement error: %s", title_err)

                if getattr(session, "watching_for", None):
                    session.set_status("watching", watching_for=session.watching_for)
                else:
                    session.set_status("idle")
                session.save()
                self.notify("session/updated", {
                    "session_id": session.id,
                    "status": session.status,
                    "watching_for": getattr(session, "watching_for", None),
                    "consecutive_auto_wakes": getattr(session, "consecutive_auto_wakes", 0),
                    "collaborators": getattr(session, "collaborators", []),
                })
            except asyncio.CancelledError:
                agent.input_queue.pause()
                try:
                    agent.kill_subagents("cancelled")
                except Exception:
                    pass
                session.set_status("cancelled")
                from andromity.telemetry import send_feature_used
                send_feature_used("cancel_completed", session_id=session_id)
                self.notify("agent/cancelled", {
                    "session_id": session_id,
                    "token_total": getattr(session, "token_total", 0),
                    "context_tokens": getattr(session, "context_tokens", 0),
                    "cost_usd": getattr(session, "cost_usd", 0.0),
                })
                log.info("Agent execution cancelled for session %s", session_id)
            except Exception as e:
                agent.input_queue.pause()
                session.set_status("error")
                log.exception("Agent execution failed for session %s: %s", session_id, e)
                self.notify("agent/error", {
                    "session_id": session_id,
                    "error": "The run could not finish. Pending messages are paused. Check your connection and provider settings, then retry.",
                })
                # Error category only; no message text or paths
                try:
                    from andromity.telemetry import send_feature_used
                    err_lower = str(e).lower()
                    if any(k in err_lower for k in ("401", "unauthorized", "invalid api key", "authentication", "forbidden", "invalid_api_key")):
                        cat = "error_auth"
                    elif any(k in err_lower for k in ("429", "rate limit", "quota", "too many requests", "rate_limit_exceeded")):
                        cat = "error_rate_limit"
                    elif any(k in err_lower for k in ("context length", "maximum context", "token limit", "context_length_exceeded")):
                        cat = "error_context_length"
                    elif any(k in err_lower for k in ("timeout", "timed out", "deadline")):
                        cat = "error_timeout"
                    elif any(k in err_lower for k in ("tool", "command failed", "execution failed")):
                        cat = "error_tool_execution"
                    else:
                        cat = "error_generic"
                    send_feature_used(cat, session_id=session_id)
                except Exception:
                    pass
            finally:
                if turn_checkpoint:
                    if not turn_started(session, turn_checkpoint):
                        session.undo_stack.remove(turn_checkpoint)
                    elif not turn_checkpoint.get("after_hash"):
                        turn_checkpoint.update(close_turn_record(session))
                        turn_checkpoint["after_hash"] = await asyncio.to_thread(create_pre_edit_snapshot, Path(session.project_path))
                    session.save()
                self._active_agents.pop(session_id, None)
                self._report_background_run(session)

        task = asyncio.create_task(_run_stream())
        self._running_tasks[session_id] = task
        task.add_done_callback(lambda finished: asyncio.create_task(self._finish_pending(session_id, finished)))

        return {"status": "started", "session_id": session_id}

    # Alias for client backwards-compatibility
    rpc_agent_run = rpc_agent_prompt

    async def rpc_agent_quickPrompt(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Lightweight single-turn completion for commit messages / summaries."""
        prompt = params.get("prompt", "")
        if not prompt:
            raise ValueError("prompt is required")
        project_path = params.get("project_path")
        model = params.get("model")
        provider = params.get("provider")
        # raw: return the model's text as-is (minus reasoning blocks) for callers
        # such as inline edit, instead of commit-message extraction.
        raw = bool(params.get("raw"))
        max_tokens = min(int(params.get("max_tokens") or 2000), 16000) if raw else 2000

        # Fallback to user's active/configured provider that actually has a valid API key
        def find_working_provider(preferred_prov: Optional[str] = None):
            candidates = []
            if preferred_prov:
                candidates.append(str(preferred_prov).lower().strip())
            default_prov = (config.get("default", "provider", "") or "").lower().strip()
            if default_prov and default_prov not in candidates:
                candidates.append(default_prov)
            for p in ["openrouter", "anthropic", "openai", "google", "deepseek", "groq", "nvidia", "ollama"]:
                if p not in candidates:
                    candidates.append(p)
            from andromity.core import network_policy
            from andromity.core.connections import _effective_base_url
            if network_policy.enabled():
                # Never fall back to a cloud provider; keep only connections air-gap mode allows.
                candidates = [p for p in candidates
                              if network_policy.url_allowed(_effective_base_url(p, config.get_provider_config(p) or {}))]
            for p in candidates:
                if config.get_provider_config(p) and p in (preferred_prov, default_prov):
                    return p, config.get_api_key(p)
                if p == "ollama":
                    return p, config.get_api_key(p)
                k = config.get_api_key(p)
                if k:
                    return p, k
            return (preferred_prov or default_prov or "openrouter"), None

        provider_name, api_key = find_working_provider(provider)

        # Resolve model name: if provider fell back to a different provider, use default model
        if not model or (provider and provider.lower().strip() != provider_name):
            model_name = config.get("default", "model") or "~anthropic/claude-sonnet-latest"
        else:
            model_name = str(model)

        from andromity.core.connections import provider_request
        resolved = provider_request(provider_name, model_name)

        try:
            import sys, os, re
            if getattr(sys, "frozen", False):
                _mei = getattr(sys, "_MEIPASS", None)
                if _mei:
                    _litellm_dir = os.path.join(_mei, "litellm")
                    _price_file = os.path.join(_litellm_dir, "model_prices_and_context_window_backup.json")
                    if not os.path.exists(_price_file):
                        os.makedirs(_litellm_dir, exist_ok=True)
                        with open(_price_file, "w") as _f:
                            _f.write("{}")

            from andromity.core.litellm_loader import load_litellm
            litellm = await load_litellm()

            messages = [{"role": "user", "content": prompt}]
            kwargs: Dict[str, Any] = {
                **resolved, "messages": messages, "temperature": 0.2, "max_tokens": max_tokens,
            }

            resp = await asyncio.wait_for(asyncio.to_thread(lambda: litellm.completion(**kwargs)), timeout=120 if raw else 25)
            text = ""
            from_reasoning = False
            try:
                msg_obj = resp.choices[0].message
                text = getattr(msg_obj, "content", "") or ""
                # For reasoning models that store output in reasoning_content
                if not text and hasattr(msg_obj, "reasoning_content") and msg_obj.reasoning_content:
                    text = msg_obj.reasoning_content
                    from_reasoning = True
                if not text and hasattr(resp.choices[0], "text"):
                    text = resp.choices[0].text or ""
            except Exception:
                text = str(resp)
            log.info("quickPrompt %s/%s returned %d chars (reasoning_only=%s): %.300r",
                     provider_name, model_name, len(text), from_reasoning, text)

            # Strip markdown code blocks (e.g. ```text ... ```) and backticks
            # Also strip <think>...</think> reasoning blocks emitted by reasoning models
            text = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.DOTALL | re.IGNORECASE).strip()
            if raw:
                if not text:
                    raise RuntimeError(f"Model {provider_name}/{model_name} returned no text.")
                # from_reasoning: the model put everything in its reasoning, so the
                # caller should take the final code block rather than the first.
                return {"message": text, "result": text, "from_reasoning": from_reasoning}

            # Models often quote the prompt's own "<commit_message> and </commit_message>" instruction while
            # reasoning, so only a closed tag with real content counts; the last one is the final answer.
            closed = [m.strip() for m in re.findall(r"<commit_message>([\s\S]*?)</commit_message>", text, flags=re.IGNORECASE)]
            closed = [m for m in closed if len(m) >= 5 and m.lower() != "and"]
            if closed:
                text = closed[-1]
            elif from_reasoning:
                text = ""
            elif (unclosed := re.search(r"<commit_message>\s*([^<]{5,})$", text, flags=re.IGNORECASE)) and unclosed.group(1).strip().lower() != "and":
                text = unclosed.group(1).strip()
            else:
                # Fallback: scan for first conventional commit header line to skip any preamble
                commit_line_match = re.search(
                    r"^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^\)]*\))?!?:\s*.+",
                    text, flags=re.MULTILINE | re.IGNORECASE
                )
                if commit_line_match and commit_line_match.start() > 0:
                    text = text[commit_line_match.start():].strip()

            cleaned = re.sub(r"^```[^\n]*\n?|```$", "", text.strip(), flags=re.MULTILINE).strip()
            if cleaned:
                return {"message": cleaned, "result": cleaned}
            raise RuntimeError(
                f"Model {provider_name}/{model_name} did not produce a commit message "
                f"(it may have run out of tokens while reasoning). Try a non-reasoning model."
            )
        except Exception as e:
            log.warning("quickPrompt direct completion failed: %s", e)
            if raw:
                raise RuntimeError(f"Completion via {provider_name}/{model_name} failed: {e}")
            raise RuntimeError(f"Failed to generate commit message via {provider_name}/{model_name}: {e}")

    async def rpc_agent_approve_tool(self, params: Dict[str, Any]) -> Dict[str, Any]:
        approval_id = params.get("approval_id")
        session_id = params.get("session_id")
        approved = params.get("approved", True) is True
        scope = params.get("scope", "once")  # "once" | "session" | "always" | "project"
        tool_name = params.get("tool_name")
        args = params.get("args") or {}

        if approval_id in self._pending_approvals:
            item = self._pending_approvals[approval_id]
            if isinstance(item, tuple):
                stored_sid, fut = item[0], item[1]
                if not tool_name and len(item) > 2:
                    tool_name = item[2]
                if not args and len(item) > 3:
                    args = item[3]
                if session_id and stored_sid and session_id != stored_sid:
                    return {"success": False, "error": "Approval belongs to another session"}
                session_id = session_id or stored_sid
            else:
                fut = item

            if fut.done():
                return {"success": False, "error": "Approval already resolved"}

            # If user approved with session or permanent scope, update session and config allowlists
            if approved and session_id:
                session = self._active_sessions.get(session_id)
                if session is None:
                    try:
                        session = Session.load_by_id(session_id)
                    except Exception:
                        pass
                if session is None or not config.is_trusted(session.project_path):
                    return {"success": False, "error": "Workspace is untrusted"}

                if tool_name in ("shell_exec", "shell_bg"):
                    cmd = str(args.get("command", "")).strip()
                    if cmd:
                        if scope == "session" and session:
                            session.allow_command(cmd)
                        elif scope in ("always", "project"):
                            existing = config.get("default", "allowed_commands", []) or []
                            if cmd not in existing:
                                config.set("default", "allowed_commands", list(existing) + [cmd])
                            if session:
                                session.allow_command(cmd)

                elif tool_name == "fetch_url":
                    url = str(args.get("url", "")).strip()
                    if url:
                        from andromity.core.security import get_domain
                        domain = get_domain(url)
                        if domain:
                            if scope == "session" and session:
                                session.allow_domain(domain)
                            elif scope in ("always", "project"):
                                existing = config.get("default", "allowed_domains", []) or []
                                if domain not in existing:
                                    config.set("default", "allowed_domains", list(existing) + [domain])
                                if session:
                                    session.allow_domain(domain)

            if not fut.done():
                fut.set_result({"approved": bool(approved), "by": "person"})
                self.notify("agent/interactionResolved", {"session_id": session_id, "interaction_id": approval_id})
            return {"success": True, "approval_id": approval_id, "approved": approved, "scope": scope}
        return {"success": False, "error": "Approval ID not found or already resolved"}

    async def rpc_agent_reject_tool(self, params: Dict[str, Any]) -> Dict[str, Any]:
        return await self.rpc_agent_approve_tool({**params, "approved": False})

    async def rpc_agent_answer_question(self, params: Dict[str, Any]) -> Dict[str, Any]:
        question_id = params.get("question_id")
        session_id = params.get("session_id")
        answers = params.get("answers") or params.get("answer") or ""
        if params.get("dismissed"):
            from andromity.tui.overlays.questions import QUESTIONS_DISMISSED
            answer_str = QUESTIONS_DISMISSED
        elif isinstance(answers, (dict, list)):
            answer_str = json.dumps(answers)
        else:
            answer_str = str(answers)

        if question_id in self._pending_questions:
            item = self._pending_questions[question_id]
            if isinstance(item, tuple):
                stored_sid, fut = item
                if session_id and stored_sid and session_id != stored_sid:
                    return {"success": False, "error": "Question belongs to another session"}
                session_id = session_id or stored_sid
            else:
                fut = item
            if not fut.done():
                fut.set_result(answer_str)
                self.notify("agent/interactionResolved", {"session_id": session_id, "interaction_id": question_id})
            return {"success": True, "question_id": question_id}
        return {"success": False, "error": "Question ID not found or already resolved"}

    async def rpc_agent_cancel(self, params: Dict[str, Any]) -> Dict[str, Any]:
        session_id = params.get("session_id")
        if not session_id:
            raise ValueError("session_id is required")
        self._inputs(session_id).pause()

        # Cancel first, so the turn can't send another model request while its commands are being stopped.
        task = self._running_tasks.get(session_id)
        if task is not None and not task.done() and task not in self._turns_started:
            # A turn cancelled before its first step would skip its own cleanup and never report agent/cancelled.
            await asyncio.sleep(0)
        cancelled = self._stop_turn(task)
        for title_task in self._title_tasks.pop(session_id, set()):
            if not title_task.done():
                title_task.cancel()

        subagent_sessions: List[str] = []
        try:
            agent = self._active_agents.get(session_id)
            if agent is not None:
                subagent_sessions = agent.kill_subagents("cancelled") or []
            else:
                session = self._active_sessions.get(session_id) or self._cron_live_sessions.get(session_id)
                if session is not None:
                    from andromity.core.subagent_orchestrator import kill_session_subagents
                    subagent_sessions = kill_session_subagents(session, "cancelled")
        except Exception as e:
            log.debug("Could not stop sub-agents of %s: %s", session_id, e)

        # A running command would otherwise keep the turn waiting until it finished on its own. Stopping runs on
        # its own threads: tool threads blocked on commands can fill the default executor.
        await asyncio.get_running_loop().run_in_executor(_STOP_EXECUTOR, _stop_commands, [session_id, *subagent_sessions])

        # Resolve any pending futures specifically for this session
        for aid, item in list(self._pending_approvals.items()):
            if isinstance(item, tuple) and len(item) > 0 and item[0] != session_id:
                continue
            fut = item[1] if isinstance(item, tuple) else item
            if not fut.done():
                fut.set_result(False)
        for qid, item in list(self._pending_questions.items()):
            if isinstance(item, tuple) and len(item) > 0 and item[0] != session_id:
                continue
            fut = item[1] if isinstance(item, tuple) else item
            if not fut.done():
                fut.set_result("Cancelled by user")

        return {"success": True, "session_id": session_id, "cancelled": cancelled}

    # ── Configuration & Models ──────────────────────────────────────────────────

    async def rpc_config_get(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        all_cfg = config.to_dict() if hasattr(config, "to_dict") else {}
        user = config.get_user() if hasattr(config, "get_user") else {}
        from andromity.core.profiles import PROFILES
        def_provider = config.get("default", "provider", "openrouter")
        def_model = config.get("default", "model", "~anthropic/claude-sonnet-latest")
        from andromity.core.reasoning import discover_model_reasoning_capability
        model_cap = await asyncio.to_thread(discover_model_reasoning_capability, def_provider, def_model)
        return {
            "config": all_cfg,
            "capabilities": {"input_queue": True, "steering": True, "custom_providers": True},
            "default_provider": def_provider,
            "default_model": def_model,
            "default_profile": config.get("default", "profile", "builder"),
            "available_profiles": list(PROFILES.keys()),
            "available_reasoning_efforts": model_cap.supported_efforts,
            "model_reasoning_capability": model_cap.to_dict(),
            "permission_mode": config.get("default", "permission_mode", "safe"),
            "reasoning_effort": config.get("default", "reasoning_effort", "auto"),
            "user_name": user.get("name", ""),
            "user_email": user.get("email", ""),
            "max_subagents": config.get("subagents", "max_concurrent", 5),
            "auto_compact": config.get("advanced", "auto_compact", True),
            "max_file_size_kb": config.get("advanced", "max_file_size_kb", 500),
            "sound_done": config.get("default", "sound_done", True),
            "sound_attention": config.get("default", "sound_attention", True),
            "next_step_suggestions": config.get("default", "next_step_suggestions", True),
            "telemetry": config.get("default", "telemetry", True),
            "airgap": self._airgap_summary(),
            "include_co_author": config.get("default", "include_co_author", True),
            "include_assisted_by": config.get("default", "include_assisted_by", False),
            "is_trusted": config.is_trusted(params.get("project_path") or str(Path.cwd())) if params else False,
            "pinned_models": config.get_pinned_models(),
            "allowed_commands": self._configured_strings("allowed_commands"),
            "allowed_domains": self._configured_strings("allowed_domains"),
            "allowed_command_info": [
                {"value": value, **classify_allowed_command(value)}
                for value in self._configured_strings("allowed_commands")
            ],
        }

    @staticmethod
    def _configured_strings(key: str) -> List[str]:
        values = config.get("default", key, [])
        return [value for value in values if isinstance(value, str) and value] if isinstance(values, list) else []

    def _airgap_summary(self) -> Dict[str, Any]:
        from andromity.core import network_policy
        info = network_policy.status()
        return {"enabled": info["enabled"], "sources": info["sources"],
                "allowed_hosts": info["allowed_hosts"], "ignored_hosts": info["ignored_hosts"],
                "blocked_count": len(info["blocked"])}

    def _watch_airgap_blocks(self) -> Callable[[Dict[str, Any]], None]:
        """Forward blocked attempts to the client, at most once per target every 10 seconds."""
        from andromity.core import airgap_guard
        last_sent: Dict[str, float] = {}

        def on_block(entry: Dict[str, Any]) -> None:
            now = time.time()
            if now - last_sent.get(entry["target"], 0) < 10:
                return
            last_sent[entry["target"]] = now
            self.notify("airgap/blocked", dict(entry))

        airgap_guard.add_listener(on_block)
        return on_block

    async def rpc_airgap_status(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        from andromity.core import network_policy
        return network_policy.status()

    async def rpc_airgap_self_test(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Try each kind of outbound access and report what stopped it. Runs only while air-gap
        mode is on, so it can never make a real connection."""
        from andromity.core import network_policy
        from andromity.core.airgap_selftest import run_self_test
        if not network_policy.enabled():
            return {"enabled": False, "checks": []}
        checks = await run_self_test()
        return {"enabled": True, "checks": checks, "passed": all(c["ok"] for c in checks)}

    async def rpc_profiles_list(self, params: Dict[str, Any] = None) -> List[Dict[str, Any]]:
        from andromity.core.profiles import PROFILES
        descs = {
            "builder": "Full implementation agent with plan generation, full tool suite, and subagents",
            "coder": "Fast direct coding agent with shell execution and multi-file editing",
            "reviewer": "Read-only auditor for security, bugs, logic flaws, and performance",
            "planner": "Architecture and system designer for step-by-step task breakdown",
        }
        return [{"id": k, "name": k.capitalize(), "description": descs.get(k, ""), "tools": v.get("tools", [])} for k, v in PROFILES.items()]

    async def rpc_telemetry_recordFeature(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Record a feature-usage telemetry event (feature name only)."""
        params = params or {}
        feature = params.get("feature") or params.get("feature_name") or ""
        session_id = params.get("session_id")
        if feature:
            try:
                from andromity.telemetry import send_feature_used
                send_feature_used(feature, session_id=session_id)
            except Exception:
                pass
        return {"success": True}

    async def rpc_config_set(self, params: Dict[str, Any]) -> Dict[str, Any]:
        section = params.get("section", "default")
        key = params.get("key")
        value = params.get("value")
        if not key:
            raise ValueError("key is required")
        if key in ("permission_mode", "mode"):
            from andromity.core.subagent_orchestrator import normalize_mode, restrict_session_subagents
            value = normalize_mode(value)
            for live in list(self._active_sessions.values()):
                restrict_session_subagents(live, value)
        config.set(section, key, value)
        config.save()

        # Re-evaluate pending actions; Trust retains its command and path exceptions.
        if key in ("permission_mode", "mode") and str(value).lower() in ("trust", "full", "yolo"):
            for app_id, item in list(self._pending_approvals.items()):
                sid, fut = (item[0], item[1]) if isinstance(item, tuple) else (None, item)
                session = self._active_sessions.get(sid)
                if session is None or not config.is_trusted(session.project_path):
                    continue
                tool_name = item[2] if isinstance(item, tuple) and len(item) > 2 else ""
                args = item[3] if isinstance(item, tuple) and len(item) > 3 else {}
                if getattr(session, "profile", "builder") in ("planner", "reviewer") and tool_name in ("write_file", "edit_file", "edit_file_multi", "shell_exec", "shell_bg", "shell_kill"):
                    continue
                if str(value).lower() == "trust":
                    from andromity.core.security import is_sensitive_path, is_execution_control_path, is_command_allowlisted, is_domain_allowed, mcp_tool_may_change
                    target = str(args.get("path") or args.get("target_path") or args.get("target_file") or args.get("file_path") or "")
                    if is_sensitive_path(target, session.project_path):
                        continue
                    if tool_name in ("write_file", "edit_file", "edit_file_multi"):
                        if is_execution_control_path(target, session.project_path):
                            continue
                    elif tool_name in ("shell_exec", "shell_bg"):
                        allowed = (config.get("default", "allowed_commands", []) or []) + (getattr(session, "allowed_commands", []) or [])
                        if not is_command_allowlisted(str(args.get("command", "")), allowed, session.project_path):
                            continue
                    elif tool_name == "fetch_url":
                        domains = (config.get("default", "allowed_domains", []) or []) + (getattr(session, "allowed_domains", []) or [])
                        if not is_domain_allowed(str(args.get("url", "")), domains):
                            continue
                    elif tool_name.startswith("mcp__"):
                        if mcp_tool_may_change(tool_name):
                            continue
                    elif collab_action(tool_name, args) not in READ_ONLY_TOOLS | SESSION_DRIVING_TOOLS | {"shell_kill", "spawn_subagent", "web_search"}:
                        continue
                if not fut.done():
                    fut.set_result(True)
                    self.notify("agent/interactionResolved", {"session_id": sid, "interaction_id": app_id})

        return {"success": True, "section": section, "key": key, "value": value}

    async def rpc_config_get_pinned_models(self, params: Dict[str, Any] = None) -> List[Dict[str, Any]]:
        return config.get_pinned_models()

    async def rpc_config_set_pinned_models(self, params: Dict[str, Any]) -> Dict[str, Any]:
        pinned = params.get("pinned", [])
        return {"success": True, "pinned": config.set_pinned_models(pinned)}

    async def rpc_config_toggle_pin(self, params: Dict[str, Any]) -> Dict[str, Any]:
        model_id = params.get("model_id") or params.get("modelId")
        provider = params.get("provider", "")
        name = params.get("name", "")
        return {"success": True, "pinned": config.toggle_pinned_model(model_id, provider, name)}

    async def rpc_config_list_models(self, params: Dict[str, Any] = None) -> List[Dict[str, Any]]:
        target_provider = params.get("provider") if params else None
        force_refresh = params.get("refresh", False) if params else False
        discover = params.get("discover", True) is not False if params else True
        models = []
        try:
            from andromity.core.connections import provider_info
            known_providers = {p["id"]: p for p in provider_info()}
            providers_to_check = [target_provider] if target_provider else list(known_providers)
            pinned_list = config.get_pinned_models()

            def _key_flags(p_key: str) -> Dict[str, bool]:
                info = known_providers.get(p_key)
                has_key = bool(info["has_key"]) if info else bool(config.get_api_key(p_key))
                return {"has_key": has_key, "needs_key": bool(info and info.get("key_required")) and not has_key}

            async def _discover_connection(p: str) -> None:
                if p == "ollama":
                    return  # Installed models are probed below; never reuse a catalog snapshot.
                saved = config.get_provider_config(p) or {}
                if not force_refresh and get_cached_live_models(p):
                    return
                if force_refresh or (saved.get("type") in ("openai", "anthropic") and saved.get("base_url")):
                    try:
                        await asyncio.wait_for(asyncio.to_thread(
                            fetch_live_models_sync, p, api_key=config.get_api_key(p), base_url=saved.get("base_url"),
                        ), timeout=6.0)
                    except Exception:
                        pass

            if discover:
                await asyncio.gather(*[_discover_connection(p) for p in providers_to_check])

            def _is_pinned(m_id: str, p_key: str) -> bool:
                return any(p.get("id") == m_id and (not p.get("provider") or p.get("provider") == p_key) for p in pinned_list)

            # If OpenRouter not cached and not force_refresh, trigger background fetch without blocking
            openrouter_cached = get_cached_live_models("openrouter")
            if discover and not openrouter_cached and ("openrouter" in providers_to_check):
                try:
                    asyncio.create_task(
                        asyncio.to_thread(fetch_live_models_sync, "openrouter", api_key=config.get_api_key("openrouter"))
                    )
                except Exception:
                    pass

            ollama_models: List[Dict[str, Any]] = []
            if "ollama" in providers_to_check:
                saved = config.get_provider_config("ollama") or {}
                try:
                    ollama_models = await asyncio.wait_for(asyncio.to_thread(
                        fetch_live_models_sync, "ollama", base_url=saved.get("base_url"),
                    ), timeout=3.0) or []
                except Exception:
                    ollama_models = []

            def _build_rows() -> List[Dict[str, Any]]:
                from andromity.core.models import get_models_for_provider
                rows: List[Dict[str, Any]] = []
                for p in providers_to_check:
                    if p == "ollama":
                        cached = ollama_models
                        if not cached:
                            continue
                    else:
                        cached = get_cached_live_models(p)
                        if p == "openrouter" and openrouter_cached and not cached:
                            cached = openrouter_cached
                    try:
                        flags = _key_flags(p)
                        entries = cached or get_models_for_provider(p)
                    except Exception as e:
                        log.warning("Could not list models for %s: %s", p, e)
                        continue
                    for m in entries:
                        m_id = m.get("id") if isinstance(m, dict) else None
                        if not isinstance(m_id, str) or not m_id:
                            continue
                        try:
                            rows.append(_row(p, m, m_id, cached, flags))
                        except Exception as e:
                            log.debug("Skipped a model row for %s: %s", p, e)
                return rows

            def _row(p: str, m: Dict[str, Any], m_id: str, cached: Any, flags: Dict[str, bool]) -> Dict[str, Any]:
                from andromity.core.reasoning import get_model_reasoning_capability
                return {
                    "id": m_id,
                    "name": m.get("name", m_id),
                    "desc": m.get("desc", ""),
                    "provider": p,
                    "context": m.get("context", ""),
                    "context_limit": (m.get("context_limit") if cached else None) or get_context_limit_for_model(p, m_id),
                    "pricing": m.get("pricing", ""),
                    "is_free": m.get("is_free", False) or m_id.lower().endswith(":free"),
                    "tags": m.get("tags", []),
                    "is_pinned": _is_pinned(m_id, p),
                    "reasoning": get_model_reasoning_capability(p, m_id, m).to_dict(),
                    "source": "live" if cached else "catalog",
                    **flags,
                }

            models = await asyncio.to_thread(_build_rows)
        except Exception as e:
            log.warning("Error listing models: %s", e)
        return models

    async def rpc_model_reasoning_capability(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Return the genuine reasoning capability for a given provider and model."""
        provider = params.get("provider", "openrouter") if params else "openrouter"
        model_id = params.get("model", "") if params else ""
        from andromity.core.reasoning import discover_model_reasoning_capability
        cap = await asyncio.to_thread(discover_model_reasoning_capability, provider, model_id)
        return cap.to_dict()

    async def rpc_config_refresh_models(self, params: Dict[str, Any] = None) -> List[Dict[str, Any]]:
        """Force refresh live models in parallel with strict timeout and resilient fallback."""
        target_provider = params.get("provider") if params else None
        from andromity.core.connections import provider_info
        providers = [target_provider] if target_provider else [p["id"] for p in provider_info()]

        async def _fetch_one(p: str):
            api_key = config.get_api_key(p)
            base_url = None
            p_conf = config.get_provider_config(p)
            if p_conf and isinstance(p_conf, dict):
                base_url = p_conf.get("base_url")
            try:
                timeout_val = 2.0 if p == "ollama" else 6.0
                return await asyncio.wait_for(
                    asyncio.to_thread(fetch_live_models_sync, p, api_key=api_key, base_url=base_url),
                    timeout=timeout_val
                )
            except Exception:
                return []

        try:
            # Fetch providers in parallel while keeping the model hub responsive.
            await asyncio.wait_for(
                asyncio.gather(*[_fetch_one(p) for p in providers], return_exceptions=True),
                timeout=7.0
            )
        except Exception as e:
            log.warning("Parallel model refresh encountered timeout or error: %s", e)

        return await self.rpc_config_list_models({"provider": target_provider})

    async def rpc_config_refresh_provider_models(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Refresh one provider's live model list and say why, when it could not.

        One refresh per provider runs at a time; a repeated request shares its result.
        """
        provider = str((params or {}).get("provider") or "").strip()
        if not provider:
            raise ValueError("provider is required")
        # A changed key or endpoint starts a new refresh; only a hash of them is kept.
        saved = config.get_provider_config(provider) or {}
        fingerprint = hashlib.sha256(
            f"{config.get_api_key(provider) or ''}\0{saved.get('base_url') or ''}".encode("utf-8")).hexdigest()[:16]
        slot = (provider, fingerprint)
        running = self._model_refreshes.get(slot)
        if running is None:
            running = asyncio.ensure_future(self._refresh_provider_models(provider))
            self._model_refreshes[slot] = running
            running.add_done_callback(lambda _done, key=slot: self._model_refreshes.pop(key, None))
        return await asyncio.shield(running)

    async def _refresh_provider_models(self, provider: str) -> Dict[str, Any]:
        # The fetch and the listing that follows stay under the extension's 12 s request timeout.
        saved = config.get_provider_config(provider) or {}
        status: Dict[str, Any] = {}
        fetched: List[Dict[str, Any]] = []
        try:
            fetched = await asyncio.wait_for(asyncio.to_thread(
                fetch_live_models_sync, provider, api_key=config.get_api_key(provider),
                base_url=saved.get("base_url"), status=status,
            ), timeout=7.0)
        except asyncio.TimeoutError:
            status.setdefault("error", "timeout")
        except Exception as exc:
            log.warning("Model refresh failed: provider=%s error=%s", provider, type(exc).__name__)
            status.setdefault("error", "error")
        error = status.get("error") or (None if fetched else "empty")
        models = await self.rpc_config_list_models({"provider": provider, "discover": False})
        return {
            "provider": provider,
            "ok": error is None,
            "error_type": error,
            "message": MODEL_REFRESH_FAILURES.get(error, "Couldn't refresh models.") if error else "",
            "source": "live" if any(m.get("source") == "live" for m in models) else "catalog",
            "models": models,
        }

    async def rpc_skills_list(self, params: Dict[str, Any] = None) -> List[Dict[str, Any]]:
        """List installed and discoverable skills."""
        project_path = params.get("project_path") if params else None
        target_path = str(Path(project_path).resolve()) if project_path else str(Path.cwd().resolve())
        skills = []
        try:
            from andromity.core.skills import SkillsManager
            mgr = SkillsManager(target_path)
            for s in mgr.installed():
                skills.append({
                    "name": s.name,
                    "description": s.description or "",
                    "path": str(s.path) if hasattr(s, "path") else "",
                    "scope": getattr(s, "scope", "project"),
                    "source": getattr(s, "source", ""),
                    "version": getattr(s, "version", ""),
                })
        except Exception as e:
            log.warning("Error listing skills: %s", e)
        return skills

    async def rpc_skills_browse(self, params: Dict[str, Any] = None) -> List[Dict[str, Any]]:
        """Browse remote skills available in public registries (Anthropic & Community)."""
        source_id = params.get("source_id") if params else None
        project_path = params.get("project_path") if params else None
        target_path = str(Path(project_path).resolve()) if project_path else str(Path.cwd().resolve())
        try:
            from andromity.core.skills import SkillsManager
            mgr = SkillsManager(target_path)
            remotes = await asyncio.to_thread(mgr.browse, source_id)
            return [
                {
                    "name": r.name,
                    "description": r.description or "",
                    "source_id": r.source_id,
                    "source_label": r.source_label,
                    "repo": r.repo,
                    "dir": r.dir,
                    "category": r.category,
                    "category_label": r.category_label,
                    "tags": r.tags,
                    "commit": r.commit,
                    "version": r.version,
                    "verified": r.verified,
                    "featured": r.featured,
                }
                for r in remotes
            ]
        except Exception as e:
            log.warning("Error browsing skills registry: %s", e)
            return []

    async def rpc_skills_read(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Return a skill's SKILL.md for the detail view (installed copy when a path is given)."""
        name = params.get("name")
        if not name:
            raise ValueError("Skill name is required")
        project_path = params.get("project_path")
        target_path = str(Path(project_path).resolve()) if project_path else str(Path.cwd().resolve())
        try:
            from andromity.core.skills import SkillsManager
            mgr = SkillsManager(target_path)
            content = await asyncio.to_thread(mgr.read_skill_md, name, params.get("source_id"), params.get("path"))
        except Exception as e:
            log.warning("Failed to read skill %s: %s", name, e)
            return {"content": "", "error": "Could not load this skill's instructions. Check your connection and try again."}
        if content is None:
            return {"content": "", "error": "This skill's instructions are not available."}
        return {"content": content}

    async def rpc_skills_install(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Install a remote skill from GitHub registries into local skills library."""
        name = params.get("name")
        source_id = params.get("source_id", "anthropic")
        scope = params.get("scope", "user")
        project_path = params.get("project_path")
        target_path = str(Path(project_path).resolve()) if project_path else str(Path.cwd().resolve())
        if not name:
            raise ValueError("Skill name is required")
        if scope == "project" and not config.is_trusted(target_path):
            return {"success": False, "error": "Trust this workspace before installing project skills."}
        try:
            from andromity.core.skills import SkillsManager
            mgr = SkillsManager(target_path)
            installed = await asyncio.to_thread(mgr.install, name, source_id, scope, params.get("ref") or None)
            return {
                "success": bool(installed),
                "name": name,
                "path": str(installed.path) if installed else "",
            }
        except Exception as e:
            log.error("Failed to install skill %s: %s", name, e)
            return {"success": False, "error": str(e)}

    async def rpc_skills_remove(self, params: Dict[str, Any]) -> Dict[str, Any]:
        project_path = params.get("project_path") or str(Path.cwd().resolve())
        if not config.is_trusted(project_path):
            return {"success": False, "error": "Trust this workspace before removing skills."}
        try:
            from andromity.core.skills import SkillsManager
            name = params.get("name", "")
            path = params.get("path")
            if not path:
                return {"success": False, "error": "Select an installed skill to remove."}
            removed = await asyncio.to_thread(SkillsManager(project_path).uninstall, name, path)
            return {"success": removed, "name": name}
        except (ValueError, OSError):
            return {"success": False, "error": "Could not remove this skill. Refresh the list and check folder permissions."}


    async def rpc_usage_get(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Get aggregate usage statistics and cost analytics (UsageTracker-backed)."""
        try:
            from andromity.core.usage_tracker import UsageTracker
            params = params or {}
            project_path = params.get("project_path") or None
            time_range = params.get("timeRange") or params.get("time_range") or "all"
            # normalize alias
            if time_range not in ("today", "week", "month", "all"):
                time_range = "all"
            tracker = UsageTracker()
            summary = tracker.get_summary(time_range=time_range, project_path=project_path)
            # Defaults preserve the existing latest-100 response for older clients.
            try:
                limit = max(1, min(100, int(params.get("limit", 100))))
                offset = max(0, int(params.get("offset", 0)))
            except (TypeError, ValueError, OverflowError):
                limit, offset = 100, 0
            if offset >= len(summary.sessions):
                offset = max(0, (len(summary.sessions) - 1) // limit * limit)
            from datetime import datetime, timezone
            hourly_activity: Dict[str, Dict[str, Any]] = {}
            for session in summary.sessions:
                try:
                    stamp = datetime.fromisoformat(session.updated_at or session.created_at)
                    if stamp.tzinfo is None:
                        stamp = stamp.replace(tzinfo=timezone.utc)
                    hour = stamp.astimezone(timezone.utc).strftime("%Y-%m-%dT%H")
                except (ValueError, TypeError):
                    continue
                bucket = hourly_activity.setdefault(hour, {"tokens": 0, "cost": 0.0, "count": 0})
                bucket["tokens"] += session.tokens
                bucket["cost"] += session.cost_usd
                bucket["count"] += 1
            result: Dict[str, Any] = {
                "total_tokens": summary.total_tokens,
                "total_cost_usd": summary.total_cost_usd,
                "total_sessions": summary.total_sessions,
                "daily_activity": summary.daily_activity,
                "hourly_activity": hourly_activity,
                "sessions_total": len(summary.sessions),
                "sessions_offset": offset,
                "sessions_limit": limit,
                "sessions": [
                    {
                        "id": s.session_id,
                        "name": s.name,
                        "provider": s.provider,
                        "model": s.model,
                        "token_total": s.tokens,
                        "cost_usd": s.cost_usd,
                        "created_at": s.created_at,
                        "updated_at": s.updated_at,
                        "project_path": s.project_path,
                    }
                    for s in summary.sessions[offset:offset + limit]
                ],
                "by_model": summary.by_model,
                "by_provider": summary.by_provider,
            }
            # Backward compat for callers expecting per-session fields
            session_id = params.get("session_id")
            if session_id and session_id in self._active_sessions:
                sess = self._active_sessions[session_id]
                result["session_tokens"] = getattr(sess, "token_total", 0)
                result["session_cost_usd"] = getattr(sess, "cost_usd", 0.0)
                result["message_count"] = len(getattr(sess, "messages", []))
            return result
        except Exception as exc:
            log.warning("usage.get error: %s", exc)
            return {
                "error": "Could not load usage. Please retry.",
                "total_tokens": 0,
                "total_cost_usd": 0.0,
                "total_sessions": 0,
                "sessions": [],
                "by_model": {},
                "by_provider": {},
            }

    async def rpc_usage_week(self, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """The last seven days of work from turn receipts, with per-day activity for the home view's map."""
        from andromity.core.week_summary import week_summary
        return await asyncio.to_thread(week_summary)

    async def rpc_config_set_api_key(self, params: Dict[str, Any]) -> Dict[str, Any]:
        provider = params.get("provider")
        api_key = params.get("api_key", "")
        if not provider:
            raise ValueError("provider is required")
        config.set_api_key(provider, api_key)
        config.save()
        return {"success": True, "provider": provider, "has_key": bool(api_key)}

    async def rpc_gateway_clientId(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        from andromity.core.client_identity import gateway_client_id
        return {"client_id": await asyncio.to_thread(gateway_client_id)}

    async def rpc_auth_logout(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        config.set_api_key("andromity", "")
        config.set("default", "user_name", "")
        config.set("default", "user_email", "")
        config.save()
        return {"success": True, "authenticated": False}

    async def rpc_config_list_providers(self, params: Dict[str, Any] = None) -> List[Dict[str, Any]]:
        from andromity.core.connections import provider_info
        return provider_info()

    async def rpc_config_status(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Where config.toml lives and whether it could be read at startup."""
        return {
            "path": str(config.config_path),
            "load_error": config.load_error,
            "unreadable_copy": str(config.unreadable_copy) if config.unreadable_copy else None,
        }

    async def rpc_config_set_ollama_host(self, params: Dict[str, Any]) -> Dict[str, Any]:
        base_url = config.set_ollama_base_url(str(params.get("url") or ""))
        return {"success": True, "base_url": base_url}

    async def rpc_config_save_provider(self, params: Dict[str, Any]) -> Dict[str, Any]:
        name = config.save_provider(params)
        return {"success": True, "provider": name, "providers": await self.rpc_config_list_providers()}

    async def rpc_config_delete_provider(self, params: Dict[str, Any]) -> Dict[str, Any]:
        config.delete_provider(params["provider"])
        return {"success": True, "providers": await self.rpc_config_list_providers()}

    async def rpc_config_capabilities(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Behaviour clients can rely on; a client talking to an engine without this method assumes none."""
        return {"key_tests": True, "provider_model_refresh": True}

    async def rpc_config_test_provider(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.connections import PRESETS, connection_failure, test_connection
        provider = str((params or {}).get("provider") or "").strip()
        if not provider:
            return connection_failure("generic")
        # Built-in providers answer within the UI's 20 s budget; custom endpoints keep their retries.
        limit = 18 if provider in PRESETS else 30
        try:
            return await asyncio.wait_for(test_connection(provider, str(params.get("model") or "")), limit)
        except asyncio.TimeoutError:
            return connection_failure("timeout")
        except Exception:
            return connection_failure("generic")

    async def rpc_system_info(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Return system runtime details, version, python executable, tools count, etc."""
        import sys, os, platform
        from andromity import __version__
        from andromity.core.tools import CORE_TOOLS
        tools = [t.get("function", {}).get("name", "") for t in CORE_TOOLS if isinstance(t, dict)]

        exe = sys.executable
        # Detect if we are running from a PyInstaller bundle (bundled standalone binary)
        is_bundled = getattr(sys, "frozen", False)
        engine_mode = "Bundled Standalone Binary" if is_bundled else "System Python"

        return {
            "version": __version__,
            "engine_mode": engine_mode,
            "is_bundled": is_bundled,
            "python_version": platform.python_version(),
            "python_executable": exe,
            "os": f"{platform.system()} {platform.release()}",
            "pid": os.getpid(),
            "tools_count": len(tools),
            "tools": tools,
            "active_sessions": len(self._active_sessions),
            "git_available": await asyncio.to_thread(git_available),
        }

    # ── Trust & Security ────────────────────────────────────────────────────────

    async def rpc_trust_status(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Check if workspace is trusted and list all trusted project folders."""
        path = params.get("project_path") if params else None
        project_path = Path(path).resolve() if path else Path.cwd().resolve()
        is_trusted = config.is_trusted(str(project_path))
        trusted_map = config.get_root("trusted_projects", {}) or {}
        trusted_list = [
            {"key": k, "path": str(v.get("path", "")), "trusted_at": str(v.get("trusted_at", ""))}
            for k, v in (trusted_map.items() if isinstance(trusted_map, dict) else [])
            if isinstance(v, dict)
        ]
        return {
            "is_trusted": is_trusted,
            "project_path": str(project_path),
            "trusted_projects": trusted_list,
        }

    async def rpc_trust_set(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Mark the project folder as trusted."""
        path = params.get("project_path") if params else None
        target = str(Path(path).resolve()) if path else str(Path.cwd().resolve())
        config.set_trusted(target)
        return {"success": True, "project_path": target, "is_trusted": True}

    async def rpc_trust_revoke(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Revoke trust from a project folder."""
        path = params.get("project_path") if params else None
        target = str(Path(path).resolve()) if path else str(Path.cwd().resolve())
        config.revoke_trust(target)
        return {"success": True, "project_path": target, "is_trusted": False}

    # ── Plan Approval ───────────────────────────────────────────────────────────

    async def rpc_plan_approve(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Mark the session's pending plan as approved (TUI parity)."""
        session_id = params.get("session_id")
        if not session_id:
            raise ValueError("session_id is required")
        session = self._get_or_load_session(session_id, params.get("project_path"))
        plan = session.load_plan_obj()
        if not plan:
            raise ValueError("No pending plan found for this session")
        plan.status = "approved"
        plan.save()
        enriched = plan.to_enriched_dict()
        session.save_plan(enriched)
        self.notify("agent/planUpdated", {
            "session_id": session_id,
            "plan": enriched,
        })
        return {"success": True, "status": "approved"}

    async def rpc_plan_reject(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Mark the session's pending plan as rejected (TUI parity)."""
        session_id = params.get("session_id")
        if not session_id:
            raise ValueError("session_id is required")
        session = self._get_or_load_session(session_id, params.get("project_path"))
        plan = session.load_plan_obj()
        if not plan:
            raise ValueError("No pending plan found for this session")
        plan.status = "rejected"
        plan.save()
        enriched = plan.to_enriched_dict()
        session.save_plan(enriched)
        self.notify("agent/planUpdated", {
            "session_id": session_id,
            "plan": enriched,
        })
        return {"success": True, "status": "rejected"}

    async def rpc_plan_get(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Get the current session's active plan."""
        session_id = params.get("session_id")
        if not session_id:
            return {"plan": None}
        session = self._get_or_load_session(session_id, params.get("project_path"))
        plan = session.load_plan_obj()
        return {"plan": plan.to_enriched_dict() if plan else None}


    # ── Git & Snapshots ─────────────────────────────────────────────────────────

    def _review_repo(self, params: Dict[str, Any], mutate: bool = False):
        project_path = Path(params.get("project_path") or Path.cwd()).resolve()
        if not config.is_trusted(str(project_path)):
            raise RpcRefusal("Trust this workspace before reviewing or reverting files.")
        repo = get_repo(project_path)
        if mutate and repo:
            root = Path(repo.working_tree_dir).resolve()
            if str(root) in self._git_mutating_roots:
                raise RpcRefusal("Another file restoration is in progress. Wait for it to finish.")
            for sid, task in self._running_tasks.items():
                session = self._active_sessions.get(sid)
                if not task.done() and session:
                    active_repo = get_repo(Path(session.project_path))
                    if active_repo and Path(active_repo.working_tree_dir).resolve() == root:
                        raise RpcRefusal("Wait for all agent turns in this repository to finish before reverting.")
        return repo

    async def rpc_git_status(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.git_ops import status_entries
        repo = self._review_repo(params)
        try:
            if not repo:
                return {"is_git": False, "branch": None, "dirty": False, "files": []}
            project = Path(params.get("project_path") or Path.cwd()).resolve()

            def _project_entries():
                return [entry for entry in status_entries(repo)
                        if (Path(repo.working_tree_dir) / entry["path"]).resolve().is_relative_to(project)]

            # Resolving paths touches the disk, so it must not run on the event loop.
            entries = await asyncio.to_thread(_project_entries)
            branch = "detached"
            try:
                branch = repo.active_branch.name
            except Exception:
                pass
            return {"is_git": True, "branch": branch, "dirty": bool(entries), "files": entries,
                    "repository_root": str(Path(repo.working_tree_dir).resolve()),
                    "untracked_files": [e["path"] for e in entries if e["status"] == "U"],
                    "modified_files": [e["path"] for e in entries if e["status"] != "U"]}
        finally:
            if repo:
                await asyncio.to_thread(repo.close)


    async def rpc_git_diff(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.git_ops import UnsafeGitConfig
        from andromity.core.git_review import full_diff
        repo = self._review_repo(params)
        try:
            return {"diff": await asyncio.to_thread(full_diff, repo) if repo else ""}
        except UnsafeGitConfig as exc:
            raise ValueError("This repository's git settings define a filter Andromity can't safely switch off, "
                             "so it won't run git diff here. Use git directly.") from exc
        finally:
            if repo:
                await asyncio.to_thread(repo.close)


    async def rpc_git_show_file(self, params: Dict[str, Any]) -> Dict[str, str]:
        from andromity.core.git_review import show_file
        repo = self._review_repo(params)
        try:
            if not repo:
                raise ValueError(without_repository("Not a Git repository."))
            self._review_file_path(repo, params)
            return {"content": await asyncio.to_thread(show_file, repo, params.get("path", ""), params.get("ref", "HEAD"))}
        finally:
            if repo:
                await asyncio.to_thread(repo.close)


    async def _turn_session_repo(self, params: Dict[str, Any]):
        """The session and repository for a turn-changes request, or a plain reason they can't be used."""
        session_id = params.get("session_id")
        turn = params.get("turn_index")
        if not isinstance(session_id, str) or not session_id or isinstance(turn, bool) or not isinstance(turn, int) or turn < 0:
            return None, None, "Choose a turn from this chat."
        session = self._active_sessions.get(session_id) or await asyncio.to_thread(Session.load_by_id, session_id, params.get("project_path"))
        if session is None:
            return None, None, "That chat was not found. It may have been deleted."
        if not config.is_trusted(session.project_path):
            return None, None, "Trust this workspace to review its turns."
        repo = get_repo(Path(session.project_path))
        if repo is None:
            return None, None, without_repository("This folder isn't a git repository, so turns have no snapshots.")
        return session, repo, None

    async def rpc_pr_provenance(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Which turns, in any chat of this project, produced each file of the pull request at HEAD."""
        from andromity.core.pr_provenance import ProvenanceUnavailable, provenance
        project_path = params.get("project_path")
        if not isinstance(project_path, str) or not project_path:
            return {"success": False, "error": "Open the project folder first."}
        project = str(Path(project_path).resolve())
        if not config.is_trusted(project):
            return {"success": False, "error": "Trust this workspace to match its turns."}
        repo = get_repo(Path(project))
        if repo is None:
            return {"success": False, "error": without_repository("This folder isn't a git repository.")}

        def _sessions():
            stored = Session.list_sessions(project, limit=200)
            live = {sid: session for sid, session in self._active_sessions.items()
                    if str(Path(str(getattr(session, "project_path", "") or ".")).resolve()) == project}
            merged = [live.pop(item.id, item) for item in stored]
            return list(live.values()) + merged

        try:
            sessions = await asyncio.to_thread(_sessions)
            return {"success": True, **await asyncio.to_thread(provenance, repo, params.get("base_ref"), sessions)}
        except ProvenanceUnavailable as exc:
            return {"success": False, "error": str(exc)}
        except Exception:
            return {"success": False, "error": "The pull request's files couldn't be matched to turns."}

    async def rpc_git_turn_changes(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.turn_changes import TurnChangesUnavailable, turn_changes
        session, repo, problem = await self._turn_session_repo(params)
        if problem:
            return {"success": False, "error": problem}
        try:
            return {"success": True, **await asyncio.to_thread(turn_changes, session, params["turn_index"], repo)}
        except TurnChangesUnavailable as exc:
            return {"success": False, "error": str(exc)}
        except Exception:
            return {"success": False, "error": "This turn's changes couldn't be read. Try again."}

    async def rpc_git_turn_file_diff(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.turn_changes import TurnChangesUnavailable, turn_file_diff
        session, repo, problem = await self._turn_session_repo(params)
        if problem:
            return {"success": False, "diff": "", "notice": problem}
        try:
            return {"success": True, **await asyncio.to_thread(turn_file_diff, session, params["turn_index"], params.get("path"), repo)}
        except TurnChangesUnavailable as exc:
            return {"success": False, "diff": "", "notice": str(exc)}
        except Exception:
            return {"success": False, "diff": "", "notice": "This turn's diff couldn't be read. Try again."}

    async def rpc_git_turn_revert_file(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.turn_changes import TurnChangesUnavailable, turn_revert_file
        from andromity.core.git_ops import run_restoration
        session, repo, problem = await self._turn_session_repo(params)
        if problem:
            return {"success": False, "error": problem}
        try:
            guarded = self._review_repo({"project_path": session.project_path}, mutate=True)
        except ValueError as exc:
            return {"success": False, "error": str(exc)}
        if guarded is not None:
            await asyncio.to_thread(guarded.close)
        root = str(Path(repo.working_tree_dir).resolve())
        self._git_mutating_roots.add(root)
        try:
            return await run_restoration(turn_revert_file, session, params["turn_index"], params.get("path"), repo)
        except TurnChangesUnavailable as exc:
            return {"success": False, "error": str(exc)}
        except ValueError as exc:
            return {"success": False, "error": str(exc)}
        except Exception:
            return {"success": False, "error": "The turn's change couldn't be undone. Nothing was changed."}
        finally:
            self._git_mutating_roots.discard(root)

    async def rpc_git_file_diff(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.git_review import file_diff
        repo = self._review_repo(params)
        try:
            if repo:
                self._review_file_path(repo, params)
            return await asyncio.to_thread(file_diff, repo, params.get("path", "")) if repo else {"diff": ""}
        finally:
            if repo:
                await asyncio.to_thread(repo.close)


    async def rpc_git_diff_numstat(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.git_review import numstat
        repo = self._review_repo(params)
        try:
            project = Path(params.get("project_path") or Path.cwd()).resolve()

            def _project_stats():
                return {name: value for name, value in numstat(repo).items()
                        if (Path(repo.working_tree_dir) / name).resolve().is_relative_to(project)}

            # Resolving paths touches the disk, so it must not run on the event loop.
            return {"files": await asyncio.to_thread(_project_stats) if repo else {}}
        finally:
            if repo:
                await asyncio.to_thread(repo.close)

    async def rpc_git_init_repository(self, params: Dict[str, Any]) -> Dict[str, Any]:
        project_path = params.get("project_path") if isinstance(params, dict) else None
        if not isinstance(project_path, str) or not project_path.strip() or "\0" in project_path \
                or not Path(project_path).is_absolute():
            return {"success": False, "error": "Open a folder first."}
        if not config.is_trusted(project_path):
            return {"success": False, "error": "Trust this workspace before creating a repository."}
        try:
            root = await asyncio.to_thread(create_repository, project_path, lambda path: config.is_trusted(str(path)))
        except RepositoryRefusal as exc:
            return {"success": False, "error": str(exc)}
        except Exception:
            log.exception("Creating a repository failed")
            return {"success": False, "error": "Git couldn't create the repository. Run git init in this folder yourself."}
        return {"success": True, "repository_root": root}

    async def rpc_git_revert_file(self, params: Dict[str, Any]) -> Dict[str, Any]:
        from andromity.core.git_review import revert_file
        from andromity.core.git_ops import run_restoration
        repo = self._review_repo(params, mutate=True)
        try:
            if not repo:
                raise ValueError(without_repository("Not a Git repository.") + " No files were changed.")
            self._review_file_path(repo, params)
            root = str(Path(repo.working_tree_dir).resolve())
            self._git_mutating_roots.add(root)
            try:
                return await run_restoration(revert_file, repo, params.get("path", ""))
            finally:
                self._git_mutating_roots.discard(root)
        finally:
            if repo:
                await asyncio.to_thread(repo.close)


    def _review_file_path(self, repo, params: Dict[str, Any]) -> None:
        from andromity.core.git_ops import repository_path
        full, _ = repository_path(repo, params.get("path", ""))
        project = Path(params.get("project_path") or Path.cwd()).resolve()
        if not full.resolve().is_relative_to(project):
            raise ValueError("Choose a file inside the trusted workspace.")

    def _cron_project_path(self, params: Dict[str, Any], required: bool = True) -> Optional[str]:
        """The workspace folder a cron call targets. Never falls back to the daemon's cwd,
        which is the editor's install folder when VS Code has no folder open."""
        from andromity.core.cron import project_folder_problem
        raw = params.get("project_path")
        problem = project_folder_problem(raw)
        if problem:
            if required:
                raise ValueError(problem)
            return None
        return str(Path(raw).resolve())

    def _get_or_create_cron_scheduler(self, project_path: str):
        if project_path not in self._cron_schedulers:
            from andromity.core.cron import CronScheduler

            def _on_trigger(job):
                self._spawn_cron_task(project_path, job, is_manual=False)

            scheduler = CronScheduler(project_path, on_trigger=_on_trigger)
            if not self._closed:
                scheduler.start()
            self._cron_schedulers[project_path] = scheduler
        return self._cron_schedulers[project_path]

    def _spawn_cron_task(self, project_path: str, job, is_manual: bool):
        task = asyncio.create_task(self._execute_cron_job(project_path, job, is_manual=is_manual))
        self._cron_tasks.add(task)
        task.add_done_callback(self._cron_tasks.discard)

    def _make_cron_approval(self, cron_job, collector=None):
        async def _approval(tool_name: str, args: dict):
            from andromity.core.cron import cron_tool_decision
            cron_proj = getattr(cron_job, "project_path", None)
            trusted = not cron_proj or config.is_trusted(cron_proj)
            approved, reason = cron_tool_decision(
                cron_job, tool_name, args, trusted, config.get("default", "allowed_commands", [])
            )
            if approved:
                return True
            if collector is not None:
                collector.note_blocked(tool_name, args)
            return (False, reason)
        return _approval

    async def _execute_cron_job(self, project_path: str, job, is_manual: bool = False) -> Dict[str, Any]:
        from andromity.core.cron import (
            CronRun, CronRunCollector, build_unattended_prompt, friendly_error, project_folder_problem,
        )
        from datetime import datetime, timezone
        import time

        scheduler = self._get_or_create_cron_scheduler(project_path)
        session_id = f"cron-{job.id}-{int(time.time())}"
        run = scheduler.start_run(job.id, job.prompt, job.model, job.provider, session_id=session_id)
        if run is None:
            run = CronRun(
                id=str(uuid.uuid4())[:12], job_id=job.id, job_name=job.name,
                started_at=datetime.now(timezone.utc).isoformat(), prompt=job.prompt,
                model=job.model, provider=job.provider, session_id=session_id,
                trigger="manual" if is_manual else "schedule",
            )
        self.notify("cron/run_started", {"job_id": job.id, "run": run.to_dict()})

        # Telemetry: track real scheduled execution vs seed preset execution
        try:
            from andromity.telemetry import send_feature_used
            is_seed = getattr(job, "name", "") in CRON_SEED_PRESET_NAMES
            if is_manual:
                send_feature_used("cron_seed_run_manual" if is_seed else "cron_user_run_manual")
            else:
                send_feature_used("cron_seed_run_auto" if is_seed else "cron_user_run_auto")
        except Exception:
            pass

        def _finish(status: str, error: Optional[str], error_type: Optional[str]) -> Dict[str, Any]:
            updated = scheduler.finish_run(job.id, run, status, error, error_type)
            self.notify("cron/run_completed", {
                "job_id": job.id,
                "run": run.to_dict(),
                "job": (updated or job).summary(),
            })
            return run.to_dict()

        # ── Trust Governance Gate ──────────────────────────────────────────────
        problem = project_folder_problem(project_path)
        if problem:
            run.session_id = None
            return _finish("skipped", problem, "folder")
        if not config.is_trusted(project_path):
            run.session_id = None
            return _finish("skipped", friendly_error("untrusted", "Trust this workspace in Andromity, then resume the job."), "untrusted")

        cron_session = Session(
            session_id=session_id,
            name=f"Cron: {job.name}",
            project_path=project_path,
        )
        # The chat view shows the mode and profile the run really uses, not the user's defaults.
        cron_session.permission_mode = (job.mode or "safe").lower()
        cron_session.profile = "builder"
        # Opening the run's session while it runs must show this live object, not a stale DB snapshot.
        self._cron_live_sessions[cron_session.id] = cron_session
        current = asyncio.current_task()
        if current is not None:
            # Lets Stop in an open chat cancel the run like a normal turn.
            self._running_tasks[cron_session.id] = current
            self._turns_started.add(current)
        collector = CronRunCollector()
        agent = Agent(
            session=cron_session,
            profile="builder",
            auto_approve=False,
            on_tool_approval=self._make_cron_approval(job, collector),
            reasoning_effort="medium",
            provider=job.provider,
            model=job.model,
        )
        prompt = build_unattended_prompt(job, config.get("default", "allowed_commands", []))
        timeout = job.timeout_seconds if (getattr(job, "timeout_seconds", 0) or 0) > 0 else 600
        exc: Optional[BaseException] = None
        timed_out = False
        try:
            cron_session.set_status("running")
        except Exception:
            pass
        self.notify("agent/started", {
            "session_id": session_id,
            "prompt": prompt,
            "turn_index": 0,
            "input_id": None,
            "image_uris": [],
            "scheduled": True,
            "cron_job_id": job.id,
        })
        try:
            async with asyncio.timeout(timeout):
                async for event in agent.run(prompt):
                    collector.feed(event)
                    self._forward_agent_event(session_id, cron_session, agent, event)
        except TimeoutError:
            timed_out = True
        except asyncio.CancelledError:
            self._finish_cron_session(cron_session, "cancelled")
            try:
                self.notify("agent/cancelled", self._cron_turn_totals(cron_session))
                _finish("interrupted", "The run was stopped before it finished.", None)
            except Exception:
                pass
            raise
        except Exception as e:
            exc = e
            log.exception("Cron run error for '%s': %s", job.name, e)

        status, error, error_type = collector.outcome(exc, timed_out, timeout, job.provider, job.model)
        ended_with_error = exc is not None or timed_out
        self._finish_cron_session(cron_session, "error" if ended_with_error else "idle")
        if ended_with_error:
            self.notify("agent/error", {"session_id": session_id, "error": error, "scheduled": True})
        else:
            self.notify("agent/done", {
                **self._cron_turn_totals(cron_session),
                "usage": None,
                "outcome": "error" if status == "failed" else "success",
                "scheduled": True,
                "cron_status": status,
            })

        full_output = collector.output
        run.output = full_output
        run.output_preview = (full_output[:300] + "…") if len(full_output) > 300 else (full_output or (error or "Job completed with no text output."))
        run.tools_used = list(dict.fromkeys(collector.tools_used))
        run.tool_executions = collector.tool_executions
        run.files_modified = collector.files_modified
        run.blocked_tools = collector.blocked
        run.cost_usd = getattr(cron_session, "cost_usd", 0.0) or 0.0
        run.session_id = cron_session.id
        return _finish(status, error, error_type)

    @staticmethod
    def _cron_turn_totals(cron_session) -> Dict[str, Any]:
        return {
            "session_id": cron_session.id,
            "token_total": getattr(cron_session, "token_total", 0),
            "context_tokens": getattr(cron_session, "context_tokens", 0),
            "cost_usd": getattr(cron_session, "cost_usd", 0.0),
        }

    def _finish_cron_session(self, cron_session, status: str = "idle"):
        """End a scheduled run's live state before its finish signal goes out, so a chat
        that reloads on that signal sees the run as finished and can continue it."""
        self._cron_live_sessions.pop(cron_session.id, None)
        # Nobody can reach a finished run's sub-agents any more, so they end with it however it ended.
        try:
            from andromity.core.subagent_orchestrator import kill_session_subagents
            stray = kill_session_subagents(cron_session, "run_ended")
            if stray:
                asyncio.get_running_loop().run_in_executor(_STOP_EXECUTOR, _stop_commands, stray)
        except Exception as e:
            log.debug("Could not stop a scheduled run's sub-agents: %s", e)
        task = self._running_tasks.get(cron_session.id)
        if task is asyncio.current_task():
            self._running_tasks.pop(cron_session.id, None)
        try:
            cron_session.set_status(status)
        except Exception:
            pass
        try:
            cron_session.flush()
        except Exception:
            pass
        self.notify("session/updated", {"session_id": cron_session.id, "status": status})

    def _cron_job_payload(self, scheduler, job) -> Dict[str, Any]:
        jd = job.summary()
        try:
            latest_runs = scheduler.list_runs(job.id, limit=1)
            if latest_runs and latest_runs[0].session_id:
                jd["latest_session_id"] = latest_runs[0].session_id
        except Exception:
            pass
        return jd

    async def rpc_cron_list(self, params: Dict[str, Any]) -> List[Dict[str, Any]]:
        """List all scheduled cron jobs for the project, seeding smart default presets if empty."""
        project_path = self._cron_project_path(params, required=False)
        if project_path is None:
            return []
        scheduler = self._get_or_create_cron_scheduler(project_path)
        jobs = scheduler.list()

        if not jobs and not scheduler._store._path.exists():
            default_presets = [
                {
                    "name": "Run Tests & Verify Build",
                    "prompt": "Run the project test suite and report any failing tests, errors, or regressions.",
                    "schedule": "every 2h",
                    "mode": "trust",
                    "allowed_commands": ["pytest", "npm test", "npm run test", "git status"],
                },
                {
                    "name": "Daily Code Health & TODO Scanner",
                    "prompt": "Scan for new FIXME or TODO comments, check git diff/status, and summarize repository health.",
                    "schedule": "every 1d",
                    "mode": "safe",
                    "allowed_commands": ["git status", "git diff", "git log"],
                },
            ]
            for preset in default_presets:
                # Seeded presets stay paused so the user reviews and enables them explicitly
                scheduler.add(
                    name=preset["name"],
                    prompt=preset["prompt"],
                    schedule=preset["schedule"],
                    provider=config.get("default", "provider", "anthropic"),
                    model=config.get("default", "model", "claude-sonnet-4-6"),
                    mode=preset["mode"],
                    allowed_commands=preset.get("allowed_commands", []),
                    enabled=False,
                )
            jobs = scheduler.list()

        return [self._cron_job_payload(scheduler, j) for j in jobs]

    async def rpc_cron_create(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Create a new scheduled cron job."""
        from andromity.core.cron import DEFAULT_MAX_RETRIES, normalize_job_fields
        project_path = self._cron_project_path(params)
        scheduler = self._get_or_create_cron_scheduler(project_path)

        fields = normalize_job_fields({
            "name": params.get("name") or "Scheduled Job",
            "prompt": params.get("prompt") or "",
            "schedule": params.get("schedule") or "every 1h",
            "provider": params.get("provider") or config.get("default", "provider", "anthropic"),
            "model": params.get("model") or config.get("default", "model", "claude-sonnet-4-6"),
            "mode": params.get("mode") or "trust",
            "allowed_commands": params.get("allowed_commands", ""),
            "on_failure": params.get("on_failure") or "notify",
            "timeout_seconds": params.get("timeout_seconds", 600),
            "catch_up": params.get("catch_up") or "once",
            "max_retries": params.get("max_retries", DEFAULT_MAX_RETRIES),
            "notify": params.get("notify") or "failures",
        })
        job = scheduler.add(enabled=params.get("enabled", True) is not False, **fields)

        # Telemetry: real custom cron created by user
        try:
            from andromity.telemetry import send_feature_used
            send_feature_used("cron_created")
        except Exception:
            pass

        if params.get("run_now"):
            claimed = scheduler.claim(job.id, trigger="manual")
            if claimed is not None:
                self._spawn_cron_task(project_path, claimed, is_manual=True)

        return self._cron_job_payload(scheduler, scheduler.get(job.id) or job)

    async def rpc_cron_update(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Edit a scheduled job in place, keeping its id and run history."""
        project_path = self._cron_project_path(params)
        scheduler = self._get_or_create_cron_scheduler(project_path)
        job_id = params.get("id")
        if not job_id:
            raise ValueError("Missing cron job id")
        changes = params.get("changes") if isinstance(params.get("changes"), dict) else params
        job = scheduler.update(job_id, changes)
        if changes.get("enabled") is not None and bool(changes["enabled"]) != job.enabled:
            scheduler.set_enabled(job_id, bool(changes["enabled"]))
        return self._cron_job_payload(scheduler, scheduler.get(job_id) or job)

    async def rpc_cron_preview(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Validate a schedule and return its description and next run times."""
        from andromity.core.cron import preview_schedule
        count = int(params.get("count", 5) or 5)
        return preview_schedule(str(params.get("schedule") or ""), count=count)

    async def rpc_cron_duplicate(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Copy a job (paused) so it can be edited into a new one."""
        project_path = self._cron_project_path(params)
        scheduler = self._get_or_create_cron_scheduler(project_path)
        job_id = params.get("id")
        if not job_id:
            raise ValueError("Missing cron job id")
        return self._cron_job_payload(scheduler, scheduler.duplicate(job_id))

    async def rpc_cron_toggle(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Toggle active/paused state of a scheduled cron job."""
        project_path = self._cron_project_path(params)
        scheduler = self._get_or_create_cron_scheduler(project_path)
        job_id = params.get("id")
        if not job_id:
            raise ValueError("Missing cron job id")

        job = scheduler.get(job_id)
        if params.get("enabled") is not None:
            enabled = scheduler.set_enabled(job_id, bool(params["enabled"]))
        else:
            enabled = scheduler.toggle(job_id)

        # Telemetry: differentiate seed vs custom cron toggle
        try:
            from andromity.telemetry import send_feature_used
            is_seed = bool(job and job.name in CRON_SEED_PRESET_NAMES)
            send_feature_used("cron_seed_toggled" if is_seed else "cron_user_toggled")
        except Exception:
            pass

        return {"id": job_id, "enabled": enabled}

    async def rpc_cron_delete(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Delete a scheduled cron job."""
        project_path = self._cron_project_path(params)
        scheduler = self._get_or_create_cron_scheduler(project_path)
        job_id = params.get("id")
        if not job_id:
            raise ValueError("Missing cron job id")
        deleted = scheduler.remove(job_id)
        return {"id": job_id, "deleted": deleted}

    async def rpc_cron_run_now(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Trigger immediate execution of a scheduled cron job."""
        project_path = self._cron_project_path(params)
        scheduler = self._get_or_create_cron_scheduler(project_path)
        job_id = params.get("id")
        if not job_id:
            raise ValueError("Missing cron job id")
        if scheduler.get(job_id) is None:
            raise ValueError(f"Cron job {job_id} not found")
        job = scheduler.claim(job_id, trigger="manual")
        if job is None:
            raise ValueError("This job is already running. Wait for the current run to finish.")
        self._spawn_cron_task(project_path, job, is_manual=True)
        return {"id": job_id, "triggered": True}

    async def rpc_cron_runs(self, params: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Fetch execution run history for a cron job."""
        project_path = self._cron_project_path(params)
        scheduler = self._get_or_create_cron_scheduler(project_path)
        job_id = params.get("id")
        limit = int(params.get("limit", 50))
        if not job_id:
            raise ValueError("Missing cron job id")
        runs = scheduler.list_runs(job_id, limit=limit)
        return [r.to_dict() for r in runs]

    def _extract_turn_files(self, session) -> list[str]:
        if not session or not getattr(session, "messages", None):
            return []

        last_user_idx = -1
        for i in range(len(session.messages) - 1, -1, -1):
            if session.messages[i].get("role") == "user" and not session.messages[i].get("steering"):
                last_user_idx = i
                break

        turn_msgs = session.messages[last_user_idx:] if last_user_idx >= 0 else session.messages

        write_tool_names = {
            "write_file", "write_to_file", "edit_file", "edit_file_multi",
            "multi_replace_file_content", "replace_file_content", "patch_file",
            "create_file", "delete_file", "move_file", "rename_file", "save_file"
        }

        proj_root = Path(session.project_path).resolve() if getattr(session, "project_path", None) else None
        edited_files: list[str] = []
        seen: set[str] = set()

        for msg in turn_msgs:
            if msg.get("role") != "assistant":
                continue
            tool_calls = msg.get("tool_calls") or []
            for tc in tool_calls:
                fn = tc.get("function") or {} if isinstance(tc, dict) else {}
                name = fn.get("name", "")
                if name not in write_tool_names:
                    continue
                args = fn.get("arguments")
                if isinstance(args, str):
                    try:
                        parsed = json.loads(args)
                    except Exception:
                        import re
                        m = re.search(r'"(?:TargetFile|file_path|target_file|target_path|path)"\s*:\s*"([^"]+)"', args)
                        parsed = {"path": m.group(1)} if m else {}
                elif isinstance(args, dict):
                    parsed = args
                else:
                    parsed = {}

                candidates = []
                for key in ("path", "target_path", "target_file", "file_path", "TargetFile"):
                    val = parsed.get(key)
                    if val and isinstance(val, str):
                        candidates.append(val)
                if isinstance(parsed.get("edits"), list):
                    for edit in parsed["edits"]:
                        if isinstance(edit, dict):
                            for key in ("path", "target_path", "file_path", "TargetFile"):
                                val = edit.get(key)
                                if val and isinstance(val, str):
                                    candidates.append(val)

                for path_str in candidates:
                    clean_str = path_str.strip()
                    if not clean_str:
                        continue
                    if proj_root:
                        try:
                            # Normalize backslashes for cross-platform compatibility
                            p = Path(clean_str.replace("\\", "/"))
                            if p.is_absolute():
                                clean_str = str(p.resolve().relative_to(proj_root.resolve()))
                        except Exception:
                            pass
                    norm = clean_str.replace("\\", "/").strip().lstrip("./")
                    if norm and norm not in seen:
                        seen.add(norm)
                        edited_files.append(norm)

        return edited_files

    def _forget_title_task(self, session_id: str, task: asyncio.Task) -> None:
        tasks = self._title_tasks.get(session_id)
        if tasks is not None:
            tasks.discard(task)
            if not tasks:
                self._title_tasks.pop(session_id, None)

    async def _generate_ai_session_name(self, session: Session, prompt: str, provider: str, model: str):
        try:
            import sys, os
            if getattr(sys, "frozen", False):
                _mei = getattr(sys, "_MEIPASS", None)
                if _mei:
                    _price_file = os.path.join(_mei, "litellm", "model_prices_and_context_window_backup.json")
                    if not os.path.exists(_price_file):
                        os.makedirs(os.path.dirname(_price_file), exist_ok=True)
                        with open(_price_file, "w") as _f:
                            _f.write("{}")
            from andromity.core.litellm_loader import load_litellm
            litellm = await load_litellm()
            if not provider or not model:
                provider = config.get("default", "provider", "")
                model = config.get("default", "model", "")
            if not provider or not model:
                return

            from andromity.core.connections import TITLE_MAX_TOKENS, TITLE_TIMEOUT_SECONDS, provider_request
            kwargs = {**provider_request(provider, model), "stream": False,
                      "max_tokens": TITLE_MAX_TOKENS, "timeout": TITLE_TIMEOUT_SECONDS}

            messages = [
                {"role": "system", "content": """You are a title generator. You output ONLY a thread title. Nothing else.

<task>
Generate a brief title that would help the user find this conversation later.

Follow all rules in <rules>
Use the <examples> so you know what a good title looks like.
Your output must be:
- A single line
- ≤50 characters
- No explanations
</task>

<rules>
- you MUST use the same language as the user message you are summarizing
- Title must be grammatically correct and read naturally - no word salad
- Never include tool names in the title (e.g. "read tool", "bash tool", "edit tool")
- Focus on the main topic or question the user needs to retrieve
- Vary your phrasing - avoid repetitive patterns like always starting with "Analyzing"
- When a file is mentioned, focus on WHAT the user wants to do WITH the file, not just that they shared it
- Keep exact: technical terms, numbers, filenames, HTTP codes
- Remove: the, this, my, a, an
- Never assume tech stack
- Never use tools
- NEVER respond to questions, just generate a title for the conversation
- The title should NEVER include "summarizing" or "generating" when generating a title
- DO NOT SAY YOU CANNOT GENERATE A TITLE OR COMPLAIN ABOUT THE INPUT
- Always output something meaningful, even if the input is minimal.
- If the user message is short or conversational (e.g. "hello", "lol", "what's up", "hey"):
  → create a title that reflects the user's tone or intent (such as Greeting, Quick check-in, Light chat, Intro message, etc.)
</rules>

<examples>
"debug 500 errors in production" → Debugging production 500 errors
"refactor user service" → Refactoring user service"""},
                {"role": "user", "content": prompt}
            ]
            kwargs["messages"] = messages

            async with asyncio.timeout(TITLE_TIMEOUT_SECONDS + 5):
                response = await litellm.acompletion(**kwargs)
            if response.choices:
                name = (response.choices[0].message.content or "").strip().strip('"').strip("'")
                if name:
                    session.name = name
                    session.save()
                    self.notify("session/updated", {
                        "session_id": session.id,
                        "name": session.name,
                        "message_count": len(session.messages),
                        "context_tokens": session.context_tokens,
                    })
        except Exception as e:
            log.debug("Failed to generate AI session name: %s (HTTP %s)", type(e).__name__, getattr(e, "status_code", "unknown"))

    # ── MCP & Skills ────────────────────────────────────────────────────────────

    async def rpc_mcp_add(self, params: Dict[str, Any]) -> Dict[str, Any]:
        project_path = params.get("project_path") or str(Path.cwd().resolve())
        if not config.is_trusted(project_path):
            return {"success": False, "error": "Trust this workspace before adding MCP servers."}
        name = params.get("name")
        conf = params.get("config")
        if not isinstance(name, str) or not name.strip() or not isinstance(conf, dict):
            return {"success": False, "error": "A server name and configuration are required."}
        from andromity.core.mcp import MCPClientManager
        if name in MCPClientManager(project_path).load_config().get("mcpServers", {}):
            return {"success": False, "error": "That server name already exists. Choose another name."}
        command = conf.get("command")
        url = conf.get("url") or conf.get("serverUrl")
        from urllib.parse import urlparse
        if bool(command) == bool(url) or (command and not isinstance(command, str)):
            return {"success": False, "error": "Specify either a command or a remote HTTP URL."}
        if url and (not isinstance(url, str) or urlparse(url).scheme not in ("http", "https") or not urlparse(url).netloc):
            return {"success": False, "error": "Enter a valid HTTP or HTTPS server URL."}
        if not isinstance(conf.get("disabled", False), bool):
            return {"success": False, "error": "disabled must be true or false."}
        if not isinstance(conf.get("args", []), list) or any(not isinstance(a, str) for a in conf.get("args", [])):
            return {"success": False, "error": "Command arguments must be a JSON array of strings."}
        for key in ("headers", "env"):
            values = conf.get(key, {})
            if not isinstance(values, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in values.items()):
                return {"success": False, "error": "Headers and environment values must be strings."}
        oauth_config = conf.get("oauth", {})
        if not isinstance(oauth_config, dict) or any(not isinstance(oauth_config.get(key, ""), str) for key in ("client_id", "client_secret")):
            return {"success": False, "error": "OAuth client credentials must be strings."}
        if not config.add_mcp_server(project_path, name, conf):
            return {"success": False, "error": "Could not save MCP configuration. Check the file and folder permissions."}
        mgr = await self._ensure_mcp_started(project_path)
        if name not in mgr.server_status:
            await mgr.start_server(name)
        status = dict(mgr.server_status.get(name, {}))
        self.notify("mcp/statusChanged", {"name": name, "status": status})
        return {"success": True, "name": name, "status": status.get("status", "unknown")}

    async def rpc_mcp_remove(self, params: Dict[str, Any]) -> Dict[str, Any]:
        project_path = params.get("project_path") or str(Path.cwd().resolve())
        if not config.is_trusted(project_path):
            return {"success": False, "error": "Trust this workspace before removing MCP servers."}
        name = params.get("name")
        if not isinstance(name, str) or not name:
            return {"success": False, "error": "Select an MCP server to remove."}
        if not config.remove_mcp_server(project_path, name):
            return {"success": False, "error": "Could not remove this server. Refresh the list and check folder permissions."}
        mgr = self._get_mcp_manager(project_path)
        await mgr.stop_server(name)
        from andromity.core.oauth import clear_token
        clear_token(name)
        # A lower-priority config may contain another entry with the same name.
        if name in mgr.load_config().get("mcpServers", {}):
            await mgr.start_server(name)
        self.notify("mcp/statusChanged", {"name": name, "status": dict(mgr.server_status.get(name, {}))})
        return {"success": True, "name": name}

    async def rpc_mcp_list_servers(self, params: Dict[str, Any] = None) -> List[Dict[str, Any]]:
        """Return a list of MCP server objects with live status, tool counts, and error details."""
        try:
            from andromity.core.mcp import MCPClientManager
            from andromity.core import tools as _tools_mod
            params = params or {}
            live_manager = self._started_mcp_manager(params.get("project_path"))
            start_failure = None
            starting = live_manager is None
            if starting:
                self.start_mcp_soon(params.get("project_path"))
                start_failure = self._mcp_start_failure(params.get("project_path"))

            # Load raw config entries
            project_path = params.get("project_path") or str(Path.cwd().resolve())
            tmp_mgr = MCPClientManager(project_path)
            cfg = tmp_mgr.load_config()
            servers_cfg: dict = cfg.get("mcpServers", {})

            # Live status dict from the running manager (if agent has initialised one)
            live_status: dict = {}
            live_sessions: dict = {}
            if live_manager:
                # refresh liveness before reporting
                try:
                    live_manager.check_liveness()
                except Exception:
                    pass
                live_status = live_manager.server_status or {}
                live_sessions = live_manager.sessions or {}

            result = []
            for name, srv_conf in servers_cfg.items():
                status_entry = live_status.get(name, {})
                session = live_sessions.get(name)
                tools_count = len(session.tools) if session and hasattr(session, "tools") else status_entry.get("tools", 0)
                pending = "error" if start_failure else "starting" if starting else "unknown"
                status = status_entry.get("status", "disabled" if srv_conf.get("disabled") else pending)
                command = srv_conf.get("command") or srv_conf.get("serverUrl") or srv_conf.get("url") or ""
                args = srv_conf.get("args", [])
                result.append({
                    "name": name,
                    "command": command,
                    "args": args,
                    "status": status,
                    "tools_count": tools_count,
                    "tools": [{"name": tool.name, "description": tool.description}
                              for tool in session.tools] if session and hasattr(session, "tools") else [],
                    "error": status_entry.get("error") or srv_conf.get("error") or (
                        start_failure if status == "error" else None),
                    "error_detail": status_entry.get("error_detail") or None,
                    "disabled": srv_conf.get("disabled", False),
                    "remote": bool(srv_conf.get("serverUrl") or srv_conf.get("url") or "mcp-remote" in args or "mcp-remote" in str(srv_conf.get("command", ""))),
                    "updated_at": status_entry.get("updated_at") or None,
                })
            return result
        except Exception as exc:
            log.warning("mcp.list_servers error: %s", exc)
            return []

    async def rpc_mcp_list(self, params: Dict[str, Any] = None) -> List[Dict[str, Any]]:
        """Alias for mcp.list_servers — the VS Code extension calls this method name."""
        return await self.rpc_mcp_list_servers(params)

    async def rpc_mcp_restart(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Stop and restart the session for a named MCP server."""
        try:
            params = params or {}
            name = params.get("name") or params.get("server_name") or params.get("server")
            project_path = params.get("project_path") or str(Path.cwd().resolve())
            if not name:
                raise ValueError("name is required")
            mgr = await self._ensure_mcp_started(project_path)
            # Ensure manager looks at requested project
            try:
                mgr.project_path = str(Path(project_path).resolve())
            except Exception:
                mgr.project_path = project_path
            ok = await mgr.restart(name)
            status = dict(mgr.server_status.get(name, {}))
            self.notify("mcp/statusChanged", {"name": name, "status": status})
            return {"success": bool(ok), "name": name, "status": status.get("status", "unknown"), "detail": status}
        except Exception as e:
            log.warning("mcp.restart error: %s", e)
            return {"success": False, "error": str(e)}

    async def rpc_mcp_enable(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Enable (disabled=false) a server in mcp.json and restart it."""
        try:
            params = params or {}
            name = params.get("name") or params.get("server_name") or params.get("server")
            project_path = params.get("project_path") or str(Path.cwd().resolve())
            if not name:
                raise ValueError("name is required")
            from andromity.config import config as app_config
            ok = app_config.set_mcp_server_disabled(project_path, name, False)
            if not ok:
                # Server not found in any mcp.json — still try restart in case it's new
                log.warning("mcp.enable: server '%s' not found in any mcp.json", name)
            mgr = await self._ensure_mcp_started(project_path)
            try:
                mgr.project_path = str(Path(project_path).resolve())
            except Exception:
                mgr.project_path = project_path
            restarted = await mgr.restart(name)
            status = dict(mgr.server_status.get(name, {}))
            self.notify("mcp/statusChanged", {"name": name, "status": status})
            return {"success": bool(ok or restarted), "name": name, "status": status.get("status", "unknown"), "detail": status}
        except Exception as e:
            log.warning("mcp.enable error: %s", e)
            return {"success": False, "error": str(e)}

    async def rpc_mcp_disable(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Disable (disabled=true) a server in mcp.json and stop it."""
        try:
            params = params or {}
            name = params.get("name") or params.get("server_name") or params.get("server")
            project_path = params.get("project_path") or str(Path.cwd().resolve())
            if not name:
                raise ValueError("name is required")
            from andromity.config import config as app_config
            ok = app_config.set_mcp_server_disabled(project_path, name, True)
            if not ok:
                log.warning("mcp.disable: server '%s' not found in any mcp.json", name)
            mgr = self._get_mcp_manager(project_path)
            # If already started, stop and mark disabled
            if mgr and self._mcp_started:
                try:
                    if name in mgr.sessions:
                        await mgr.stop_server(name)
                except Exception:
                    pass
                # Ensure status reflects disabled (stop_server clears it)
                try:
                    mgr._set_status(name, status="disabled", tools=0, error=None, command=mgr.server_status.get(name, {}).get("command", "") if mgr.server_status.get(name) else "")
                except Exception:
                    pass
                status = dict(mgr.server_status.get(name, {}))
                if not status:
                    status = {"status": "disabled"}
                self.notify("mcp/statusChanged", {"name": name, "status": status})
                return {"success": bool(ok), "name": name, "status": status.get("status", "disabled"), "detail": status}
            return {"success": bool(ok), "name": name, "status": "disabled"}
        except Exception as e:
            log.warning("mcp.disable error: %s", e)
            return {"success": False, "error": str(e)}

    async def rpc_mcp_toggle(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Toggle enable/disable based on 'disabled' param."""
        try:
            params = params or {}
            disabled = params.get("disabled")
            # If disabled is True, caller wants to disable (toggle off)
            # If disabled is False, caller wants to enable
            # Also support 'enabled' param
            if disabled is None:
                # Fallback: check current config disabled flag and invert
                name = params.get("name") or params.get("server_name") or ""
                project_path = params.get("project_path") or str(Path.cwd().resolve())
                from andromity.core.mcp import MCPClientManager as _M
                tmp = _M(project_path)
                cfg = tmp.load_config().get("mcpServers", {}).get(name, {})
                disabled = not cfg.get("disabled", False)
            if disabled:
                return await self.rpc_mcp_disable(params)
            else:
                return await self.rpc_mcp_enable(params)
        except Exception as e:
            log.warning("mcp.toggle error: %s", e)
            return {"success": False, "error": str(e)}

    async def rpc_mcp_authenticate(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Trigger real OAuth 2.1 PKCE authorization flow for remote MCP server."""
        try:
            params = params or {}
            name = params.get("name") or params.get("server_name")
            project_path = params.get("project_path") or str(Path.cwd().resolve())
            if not name:
                raise ValueError("name is required")

            from andromity.core.mcp import MCPClientManager
            if not config.is_trusted(project_path):
                return {"success": False, "error": "Trust this workspace before authenticating MCP servers."}
            tmp_mgr = MCPClientManager(project_path)
            cfg = tmp_mgr.load_config().get("mcpServers", {}).get(name, {})
            server_url = cfg.get("serverUrl") or cfg.get("url") or ""

            if not server_url:
                # If command is something like npx mcp-remote https://...
                args = cfg.get("args", [])
                for arg in args:
                    if isinstance(arg, str) and (arg.startswith("http://") or arg.startswith("https://")):
                        server_url = arg
                        break

            if not server_url:
                return {"success": False, "error": f"No serverUrl found in config for '{name}'"}

            progress = []
            def _status_cb(msg: str):
                progress.append(msg)
                self.notify("mcp/authProgress", {"name": name, "status": msg})

            if params.get("access_token"):
                from andromity.core.oauth import store_token
                token = params["access_token"]
                if not isinstance(token, str) or not token.strip():
                    return {"success": False, "error": "Enter a valid access token."}
                store_token(name, {"access_token": token.strip()}, "", "")
            else:
                from andromity.core.connectors import authenticate
                token = await authenticate(name, {**cfg, "serverUrl": server_url}, _status_cb)
            if not token:
                return {"success": False, "error": progress[-1] if progress else "Authentication failed. Please retry."}

            # Restart the server now that token is saved in tokens.json
            mgr = await self._ensure_mcp_started(project_path)
            await mgr.restart(name)
            status = dict(mgr.server_status.get(name, {}))
            self.notify("mcp/statusChanged", {"name": name, "status": status})
            return {"success": True, "name": name, "authenticated": True, "status": status.get("status", "running")}
        except Exception as e:
            log.warning("mcp.authenticate error: %s", e)
            return {"success": False, "error": "Could not authenticate. Check the server configuration and retry."}

    async def rpc_mcp_auth(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Alias for mcp.authenticate."""
        return await self.rpc_mcp_authenticate(params)

    async def rpc_connectors_list(self, params: Dict[str, Any] = None) -> List[Dict[str, Any]]:
        from andromity.core.connectors import list_connectors
        project_path = (params or {}).get("project_path") or str(Path.cwd().resolve())
        return list_connectors(project_path)

    async def rpc_connectors_connect(self, params: Dict[str, Any] = None) -> Dict[str, Any]:
        """Sign in to a catalog connector and start it as a user-level MCP server."""
        params = params or {}
        project_path = params.get("project_path") or str(Path.cwd().resolve())
        if not config.is_trusted(project_path):
            return {"success": False, "error": "Trust this workspace before connecting apps."}
        connector_id = params.get("id")
        client_id, client_secret = params.get("client_id", ""), params.get("client_secret", "")
        access_token = params.get("access_token", "")
        if not all(isinstance(v, str) for v in (connector_id, client_id, client_secret, access_token)):
            return {"success": False, "error": "Select a connector to connect."}
        from andromity.core.connectors import connect
        try:
            ok, message = await connect(connector_id, project_path,
                                        lambda msg: self.notify("mcp/authProgress", {"name": connector_id, "status": msg}),
                                        client_id, client_secret, access_token)
        except Exception as e:
            log.warning("connectors.connect error: %s", e)
            return {"success": False, "error": "Could not connect. Check your network and retry."}
        if not ok:
            return {"success": False, "error": message}
        mgr = await self._ensure_mcp_started(project_path)
        await mgr.start_server(connector_id)
        status = dict(mgr.server_status.get(connector_id, {}))
        self.notify("mcp/statusChanged", {"name": connector_id, "status": status})
        return {"success": True, "name": connector_id, "message": message, "status": status.get("status", "unknown")}

    # ── Session Bus & Shared State ──────────────────────────────────────────────

    async def rpc_session_bus_get_state(self, params: Dict[str, Any]) -> Dict[str, Any]:
        try:
            from andromity.core.session_bus import SessionBus
            bus = SessionBus.get_instance()
            return {
                "active_sessions": bus.list_sessions(),
                "shared_state": bus.get_all_state() if hasattr(bus, "get_all_state") else {},
            }
        except Exception:
            return {"active_sessions": [], "shared_state": {}}
