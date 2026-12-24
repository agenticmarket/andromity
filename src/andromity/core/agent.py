import asyncio
import dataclasses
import json
import re
import sys
import time
from contextlib import aclosing
from pathlib import Path
from typing import AsyncGenerator, Dict, Any, Optional, Callable

from andromity.core.provider import (
    ERROR_KINDS, ERROR_SOURCES, sanitize_messages_for_api, stream_completion, wants_reasoning_history,
)
from andromity.core.call_ids import UniqueCallIds, used_call_ids
from andromity.core.identity import approver_record, local_identity
from andromity.core.session import Session, skipped_image_count, tool_gate_kind
from andromity.core.profiles import (
    filter_tools_for_profile, get_allowed_tools, get_system_prompt, load_project_instructions,
)
from andromity.core.tools import (
    COLLAB_ACTION_NAMES, COLLAB_TOOLS, CORE_TOOLS, ToolRegistry, collab_action, collaboration_available,
    execute_tool, parse_next_step, register_session, requires_workspace_trust,
)
from andromity.core.context_breakdown import AUTO_COMPACT_THRESHOLD
from andromity.core.inputs import PendingInput
from andromity.core.events import (
    StreamEvent, TextDelta, ThinkingDelta, ToolCallStart, ToolCallDelta, ToolCallEnd, Done, ToolResult, PlanApprovalRequired, PlanUpdated,
    LLMCallStart, LLMCallEnd, InputApplied, NextStepSuggested, ImagesSkipped
)
from andromity.core.debug_log import get_logger
from andromity.config import config

log = get_logger("agent")

_OUTWARD_TOOLS = {"web_search", "fetch_url", "session_answer_question"}

_COLLAB_ACTION_VERBS = {
    "session_send_message": "send messages to other sessions", "session_ask_question": "ask other sessions questions",
    "session_broadcast": "message every session", "session_answer_question": "answer other sessions",
    "session_list": "list sessions", "session_read_messages": "read its inbox", "session_watch": "wait for other sessions",
    "shared_state_get": "read shared state", "shared_state_set": "write shared state",
    "read_handoff": "read handoffs", "write_handoff": "write handoffs",
}


def _estimate_tokens(messages: list) -> int:
    """Estimate token count for messages including thinking and tool calls.

    Old code only counted ``content`` → severely undercounts when
    reasoning_effort=high/xhigh/max stores huge ``thinking`` blocks
    or when many tool calls are in history (tool args bloat).
    We count content + thinking + tool_calls args + tool result content.
    Uses len//4 heuristic (same as elsewhere) but covers all fields.
    """
    total = 0
    for m in messages:
        if not isinstance(m, dict):
            continue
        # content: str or list[content_parts] (vision)
        c = m.get("content")
        if isinstance(c, str):
            total += len(c) // 4
        elif isinstance(c, list):
            for part in c:
                if isinstance(part, dict):
                    total += len(str(part.get("text", ""))) // 4
                    # image_url parts are not text → ignore token-wise
                else:
                    total += len(str(part)) // 4
        elif c is not None:
            total += len(str(c)) // 4
        # thinking / reasoning stored separately by agent.run
        for key in ("thinking", "reasoning", "reasoning_content"):
            v = m.get(key)
            if isinstance(v, str) and v:
                total += len(v) // 4
        # tool_calls (assistant side)
        for tc in (m.get("tool_calls") or []):
            if not isinstance(tc, dict):
                continue
            fn = tc.get("function") or {}
            if isinstance(fn, dict):
                total += len(str(fn.get("name", ""))) // 4
                total += len(str(fn.get("arguments", ""))) // 4
        # tool result name + tool_call_id are tiny, counted for completeness
        if m.get("tool_call_id"):
            total += 2  # rough
    return total


def _with_skipped_images_note(content: Any, count: int) -> Any:
    """The user's message as sent to a model that was not given the images attached to it."""
    images, were, them = ("1 image", "was", "it") if count == 1 else (f"{count} images", "were", "them")
    note = (f"[The user attached {images} that {were} not sent to the assistant, so you cannot see {them}. "
            f"If the request depends on {them}, say so instead of guessing.]")
    if isinstance(content, list):
        return [*content, {"type": "text", "text": note}]
    text = content if isinstance(content, str) else ""
    return f"{text}\n\n{note}" if text.strip() else note


def model_supports_vision(provider: str, model: str) -> bool:
    """Best-effort check that a model accepts images.

    LiteLLM's supports_vision() is unreliable for routed/aggregator and
    local providers — it reports False for many OpenRouter vision models
    (e.g. dots-3-note supports images but supports_vision() says no). So
    we only block models known explicitly to be text-only (e.g. DeepSeek-R1,
    text-only Llama/Qwen) or direct providers reporting False.
    """
    litellm_model = f"{provider}/{model}" if model and "/" not in model else model
    if not litellm_model:
        return True

    m_lower = model.lower()
    # Explicit vision indicators
    vision_indicators = (
        "vision", "-vl", "vl-", "llava", "bakllava", "gemma3", "gemma-3",
        "minicpm", "pixtral", "omni", "gpt-4o", "gpt-4.1", "gpt-5",
        "claude-3", "claude-opus", "claude-sonnet", "claude-haiku", "gemini",
        "o1", "o3", "o4"
    )
    if any(vi in m_lower for vi in vision_indicators):
        return True

    # Explicit known text-only model families across all providers
    text_only_indicators = (
        "deepseek",
        "llama-3.1", "llama-3.2-1b", "llama-3.2-3b", "llama-3.3", "llama3.1", "llama3.3",
        "qwen2.5-coder", "qwen2.5-7b", "qwen2.5-14b", "qwen2.5-32b", "qwen2.5-72b",
        "mistral-large", "mistral-small", "codellama", "phi-4", "phi4"
    )
    if any(ti in m_lower for ti in text_only_indicators) and "vision" not in m_lower and "vl" not in m_lower:
        return False

    cfg = config.get_provider_config(provider) or {}
    routed_or_local = provider in ("openrouter", "ollama", "nvidia") \
        or (cfg.get("type") and cfg.get("type") != provider)
    if routed_or_local:
        return True
    from andromity.core.litellm_loader import loaded_litellm
    litellm = loaded_litellm()
    if litellm is None:
        return True
    try:
        return litellm.supports_vision(litellm_model) is not False
    except Exception:
        return True


def note_images_skipped(session_id: str) -> None:
    try:
        from andromity.telemetry import send_feature_used
        send_feature_used("image_skipped_no_vision", session_id=session_id)
    except Exception:
        pass


def _holds_no_text(text: Any, image_only: Any) -> bool:
    return bool(image_only) or not str(text or "").strip()


def only_unreadable_images(text: Any, images: Optional[list], image_only: Any, provider: str, model: str) -> bool:
    """Whether a message holds nothing but images the model can't read; such a message is not sent and adds no turn."""
    return bool(images) and _holds_no_text(text, image_only) and not model_supports_vision(provider, model)


_ERROR_FEATURE_NAMES = {
    "auth_error": "error_auth",
    "rate_limit": "error_rate_limit",
    "context_exceeded": "error_context_length",
    "timeout": "error_timeout",
}


DEFAULT_MAX_TOOL_ROUNDS = 200
KEEP_GOING = "Keep going"
STOP_HERE = "Stop here"


def _chose(answer: Any, option: str) -> bool:
    """Whether the answer to one question is exactly this option, bare or as the client's line "1. question: option"."""
    lines = [line.strip() for line in str(answer).splitlines() if line.strip()]
    if lines and lines[0].lower() == "user answers:":
        lines = lines[1:]
    if len(lines) != 1:
        return False
    line = lines[0]
    return line.lower() == option.lower() or re.fullmatch(r"1\. [^:]*: " + re.escape(option), line, re.IGNORECASE) is not None


def _max_tool_rounds() -> int:
    """How many tool rounds one user turn may take before the agent stops and reports.

    Without a bound, a model that answers every tool result with another tool call
    runs until the context fills: spend, edits and commands with nobody watching.
    """
    raw = config.get("default", "max_tool_rounds", DEFAULT_MAX_TOOL_ROUNDS)
    if isinstance(raw, bool):
        return DEFAULT_MAX_TOOL_ROUNDS
    try:
        value = int(raw)
    except (TypeError, ValueError, OverflowError):
        return DEFAULT_MAX_TOOL_ROUNDS
    return value if value > 0 else DEFAULT_MAX_TOOL_ROUNDS


def error_feature_name(error_type: Optional[str]) -> str:
    kind = (error_type or "generic").strip().lower()
    if kind.startswith("error_"):
        return kind
    return _ERROR_FEATURE_NAMES.get(kind, f"error_{kind}")


def error_detail_feature_name(error_detail: Optional[str]) -> Optional[str]:
    """`error_src_<source>_<kind>` for a provider error's coarse origin, or None when it is not one."""
    source, _, kind = (error_detail or "").strip().lower().partition("_")
    if source in ERROR_SOURCES and kind in ERROR_KINDS:
        return f"error_src_{source}_{kind}"
    return None


class Agent:
    def __init__(self, session: Session, profile: str = None, dry_run: bool = False,
                 auto_approve: bool = False, on_tool_approval: Optional[Callable] = None,
                 on_questions: Optional[Callable] = None, ctx_limit: int = 0,
                 reasoning_effort: Optional[str] = None,
                 provider: Optional[str] = None, model: Optional[str] = None,
                 next_step_suggestions: bool = False):
        self.session = session
        self.profile = profile or config.get("default", "profile", "builder")
        if self.session:
            self.session.profile = self.profile
        self.dry_run = dry_run
        self.auto_approve = auto_approve
        self.on_tool_approval = on_tool_approval
        self.on_questions = on_questions
        if not ctx_limit:
            try:
                from andromity.core.models import get_context_limit_for_model
                p = provider or config.get("default", "provider", "")
                m = model or config.get("default", "model", "")
                ctx_limit = get_context_limit_for_model(p, m) if (p and m) else 0
            except Exception:
                ctx_limit = 0
        self.ctx_limit = ctx_limit
        self.reasoning_effort = reasoning_effort if reasoning_effort is not None else config.get("default", "reasoning_effort", "auto")
        self.provider = provider
        self.model = model
        self.allowed_tools = filter_tools_for_profile(CORE_TOOLS, self.profile)
        # Only chats with someone to click a suggestion get the tool (not cron runs or one-shot CLI runs).
        self.next_step_suggestions = next_step_suggestions
        if not next_step_suggestions:
            self.allowed_tools = [t for t in self.allowed_tools if t["function"]["name"] != "suggest_next_step"]
        self._empty_retried = False
        self.max_tool_rounds = _max_tool_rounds()
        self._approver_identity: Optional[Dict[str, str]] = None
        # Set when the current turn carries pasted images (see run()).
        self._turn_image_parts = None
        from andromity.core.inputs import InputQueue
        self.input_queue = InputQueue(session.id)
        self._message_images: dict[int, tuple[dict, list]] = {}
        # Coarse tool-usage counters for session_end telemetry (no args stored)
        # Bind to session so multi-turn interactions retain cumulative tool activity
        if session is not None and not hasattr(session, "_tool_usage_counts"):
            session._tool_usage_counts = {"bash": 0, "file": 0, "web": 0}
        self._tool_usage_counts: Dict[str, int] = (
            session._tool_usage_counts if session is not None else {"bash": 0, "file": 0, "web": 0}
        )
        # Turn counter for telemetry (incremented per user message)
        self._turn_count: int = 0
        # Register session so plan tools can store plan in it
        register_session(session)
        
        # Initialize SubAgent orchestrator and SessionBus registration
        from andromity.core.subagent_orchestrator import SubAgentOrchestrator
        from andromity.core.session_bus import SessionBus

        previous = getattr(self.session, "_orchestrator", None)
        self.orchestrator = SubAgentOrchestrator(
            parent_session_id=self.session.id,
            project_path=self.session.project_path,
            permission_mode=getattr(self.session, "permission_mode", None) or config.get("default", "permission_mode", "safe"),
        )
        # Background sub-agents from earlier turns stay reachable, so Stop can end them too.
        earlier = [o for o in getattr(self.session, "_earlier_orchestrators", None) or []
                   if isinstance(o, SubAgentOrchestrator) and o.has_running()]
        if isinstance(previous, SubAgentOrchestrator) and previous.has_running():
            earlier.append(previous)
        self.session._earlier_orchestrators = earlier
        self.session._orchestrator = self.orchestrator

        try:
            SessionBus.get_instance().register(
                session_id=self.session.id,
                name=self.session.name,
                project_path=self.session.project_path,
                capabilities=[self.profile],
            )
        except Exception:
            pass

        self._install_system_prompt()

    def _model_id(self) -> str:
        provider = self.provider or config.get("default", "provider", "")
        model = self.model or config.get("default", "model", "")
        return f"{provider}/{model}".strip("/")

    def _install_system_prompt(self) -> None:
        self._prompt_model_id = self._model_id()
        self._prompt_trusted = self._workspace_trusted()
        self._prompt_instructions = load_project_instructions(self.session.project_path)
        sys_prompt = get_system_prompt(self.profile, project_path=self.session.project_path,
                                       model_id=self._prompt_model_id)
        if self._prompt_instructions:
            sys_prompt += "\n" + self._prompt_instructions

        deferred_catalog = ToolRegistry.get_instance().get_deferred_prompt_catalog()
        if deferred_catalog:
            sys_prompt += "\n\n" + deferred_catalog

        try:
            from andromity.core.skills import SkillsManager
            skills_block = SkillsManager(self.session.project_path).prompt_block()
            if skills_block:
                sys_prompt += "\n\n" + skills_block
        except Exception:
            pass

        if not self.session.messages:
            self.session.add_message("system", sys_prompt)
        elif self.session.messages[0]["role"] == "system":
            self.session.messages[0]["content"] = sys_prompt
            self.session.save()

    def _workspace_trusted(self) -> bool:
        return config.is_trusted(str(Path(self.session.project_path or Path.cwd()).resolve()))

    async def _approver(self) -> Dict[str, str]:
        if self._approver_identity is None:
            project = getattr(self.session, "project_path", None) if self.session else None
            self._approver_identity = approver_record(await asyncio.to_thread(local_identity, project))
        return self._approver_identity

    def _refresh_prompt_if_stale(self) -> None:
        """Rewrite the prompt when something it states has changed mid-session.

        The Assisted-by trailer names the model, trust decides the restricted-mode warning and
        whether project instructions load, and the agent or user may edit AGENTS.md between turns.
        """
        model_changed = (config.get("default", "include_assisted_by", False)
                         and self._model_id() != self._prompt_model_id)
        if (model_changed or self._workspace_trusted() != self._prompt_trusted
                or load_project_instructions(self.session.project_path) != self._prompt_instructions):
            self._install_system_prompt()

    def _messages_for_api(self) -> list:
        """Session messages to send to the provider this turn.

        When the current turn has pasted images, the plain-text user message
        stored in the session is swapped for the OpenAI-style content-parts
        list (text + image_url data URIs) on the fly — so session history and
        replay stay clean and compact. A message whose images were left out
        because the model can't read them says so after the user's text, and
        earlier images stay out once the model is switched to one that can't.
        """
        msgs = [
            {k: v for k, v in m.items() if k in ("role", "content", "tool_calls", "name", "tool_call_id")}
            for m in self.session.messages
        ]
        send_images = bool(self._message_images) and self._model_supports_vision()
        provider = self.provider or config.get("default", "provider", "")
        keep_reasoning = wants_reasoning_history(provider, self.model or config.get("default", "model", ""))
        for original, msg in zip(self.session.messages, msgs):
            if keep_reasoning and original.get("role") == "assistant" and original.get("thinking"):
                msg["reasoning_content"] = original["thinking"]
            entry = self._message_images.get(id(original)) if send_images else None
            if entry and entry[0] is original:
                msg["content"] = entry[1]
            if original.get("role") == "user" and (skipped := skipped_image_count(original)):
                msg["content"] = _with_skipped_images_note(msg.get("content"), skipped)
        live_ids = {id(message) for message in self.session.messages}
        self._message_images = {key: value for key, value in self._message_images.items() if key in live_ids}
        return sanitize_messages_for_api(msgs)

    def _apply_steering(self) -> list[StreamEvent]:
        events: list[StreamEvent] = []
        while (item := self.input_queue.peek(steering_only=True)) is not None:
            payload = item.payload
            prompt = payload.get("prompt", "")
            attached = payload.get("image_uris") or payload.get("images") or []
            skipped = len(attached) if attached and not self._model_supports_vision() else 0
            if skipped:
                note_images_skipped(self.session.id)
                if _holds_no_text(prompt, payload.get("image_only")):
                    events.append(ImagesSkipped(skipped, prompt_added=False, steering=True, input_id=item.id,
                                                images=list(attached)))
                    self.input_queue.applied(item)
                    continue
            uris = payload.get("image_uris") or []
            if not uris and payload.get("images"):
                from andromity.core.images import image_to_data_uri
                uris = [image_to_data_uri(image) for image in payload["images"]]
            image_files = None
            if skipped:
                from andromity.core.images import store_prompt_image
                storage_dir = getattr(self.session, "storage_dir", None)
                stored = [store_prompt_image(uri, storage_dir) for uri in uris]
                uris = [thumb for thumb, _ in stored]
                if any(name for _, name in stored):
                    image_files = [name for _, name in stored]
            self.session.add_message("user", content=prompt, images=uris or None, images_skipped=skipped or None,
                                     image_files=image_files, turn_id=getattr(self, "current_user_turn_id", None),
                                     steering=True)
            if uris and not skipped:
                parts = [
                    {"type": "text", "text": prompt},
                    *({"type": "image_url", "image_url": {"url": uri}} for uri in uris),
                ]
                message = self.session.messages[-1]
                self._message_images[id(message)] = (message, parts)
            events.append(InputApplied(item.id, prompt, uris, max(0, len(self.session.get_user_turn_indices()) - 1)))
            if skipped:
                events.append(ImagesSkipped(skipped, steering=True, input_id=item.id))
            self.input_queue.applied(item)
        return events

    def _model_supports_vision(self) -> bool:
        return model_supports_vision(self.provider or config.get("default", "provider", ""),
                                     self.model or config.get("default", "model", ""))

    def drops_message(self, text: Any, images: Optional[list], image_only: Any = False) -> bool:
        """Whether a message holds nothing but images this model can't read, so it is not sent and adds no turn."""
        return bool(images) and _holds_no_text(text, image_only) and not self._model_supports_vision()

    def steering_adds_input(self, item: PendingInput) -> bool:
        """Whether a message sent while the turn runs counts as a new instruction."""
        payload = item.payload
        return not self.drops_message(payload.get("prompt"), payload.get("image_uris") or payload.get("images"),
                                      payload.get("image_only"))

    async def _compact_context(self, force: bool = False) -> AsyncGenerator[StreamEvent, None]:
        if not force and not config.get("advanced", "auto_compact", True):
            return

        limit = self.ctx_limit
        if not limit:
            try:
                from andromity.core.models import get_context_limit_for_model
                p = self.provider or config.get("default", "provider", "")
                m = self.model or config.get("default", "model", "")
                limit = get_context_limit_for_model(p, m) if (p and m) else 0
                self.ctx_limit = limit
            except Exception:
                limit = 0

        msg_count = len(self.session.messages)

        # ── Decide whether compaction is needed ──────────────────────────
        compact_reason = ""

        if force:
            compact_reason = "manual compaction requested"
        elif limit > 0:
            current_tokens = getattr(self.session, "context_tokens", 0)
            if current_tokens <= 0:
                current_tokens = _estimate_tokens(self.session.messages)
            if current_tokens > limit * AUTO_COMPACT_THRESHOLD:
                limit_k = f"{limit / 1000:.0f}K" if limit < 1_000_000 else f"{limit / 1_000_000:.1f}M"
                pct = min(current_tokens / limit * 100, 100.0)
                compact_reason = f"context limit reached (~{pct:.0f}% of {limit_k} tokens)"

        if not compact_reason and msg_count > 1000:
            compact_reason = f"message count ceiling reached ({msg_count:,} messages)"

        if not compact_reason:
            return

        old_count = len(self.session.messages)
        non_system = [m for m in self.session.messages if m.get("role") != "system"]

        # Find clean conversation turn boundaries (start of user turns)
        user_indices = [i for i, m in enumerate(non_system) if m.get("role") == "user"]

        if len(user_indices) >= 2:
            # Keep the last 1 or 2 complete user turns
            keep_user_turns = 1 if (force or len(user_indices) <= 3) else 2
            split_idx = user_indices[-keep_user_turns]
            to_compact = non_system[:split_idx]
            keep_turns = non_system[split_idx:]
        elif len(non_system) > 2:
            split_idx = len(non_system) // 2
            while split_idx < len(non_system) and non_system[split_idx].get("role") == "tool":
                split_idx += 1
            to_compact = non_system[:split_idx]
            keep_turns = non_system[split_idx:]
        else:
            to_compact = []
            keep_turns = non_system

        # Extra guard: keep_turns must never start with a 'tool' role message
        while keep_turns and keep_turns[0].get("role") == "tool":
            to_compact.append(keep_turns.pop(0))

        if not to_compact:
            yield TextDelta(text="*[Context compaction skipped — not enough history to compact]*\n\n")
            return

        yield TextDelta(text=f"\n*[Context compacting — {compact_reason}]*\n\n")

        lines = []
        for m in to_compact:
            if not m or not isinstance(m, dict):
                continue
            role = m.get("role", "unknown") or "unknown"
            content = m.get("content", "") or ""
            if content:
                lines.append(f"{role.upper()}: {str(content)[:300]}")
            for tc in (m.get("tool_calls") or []):
                if not tc or not isinstance(tc, dict):
                    continue
                fn = tc.get("function") or {}
                if isinstance(fn, dict):
                    fn_name = fn.get("name") or "unknown"
                    fn_args = str(fn.get("arguments") or "")[:100]
                    lines.append(f"TOOL CALL: {fn_name}({fn_args})")
        transcript_snippet = "\n".join(lines)[:20000]

        system_msg = self.session.messages[0] if (self.session.messages and isinstance(self.session.messages[0], dict) and self.session.messages[0].get("role") == "system") else None
        summary_prompt = [
            {"role": "system", "content": "You are a concise summarizer. Produce a dense summary of the conversation so far, preserving key facts, user goals, and current progress."},
            {"role": "user", "content": f"Summarize this conversation snippet concisely for context preservation:\n\n{transcript_snippet}"}
        ]

        summary_text = ""
        compaction_kwargs = {}
        if self.provider:
            compaction_kwargs["provider_name"] = self.provider
        if self.model:
            compaction_kwargs["model"] = self.model

        try:
            async with aclosing(stream_completion(summary_prompt, **compaction_kwargs)) as events:
                async for event in events:
                    if isinstance(event, TextDelta):
                        summary_text += event.text
        except Exception as e:
            log.warning("Compaction summary stream failed: %s", e)
            yield TextDelta(text=f"*[Context compaction failed: {e}]*\n\n")
            return

        if not summary_text.strip():
            yield TextDelta(text="*[Context compaction skipped — summary generation returned empty]*\n\n")
            return

        preserved_history = [m for m in self.session.messages if m.get("role") != "system"]
        if not hasattr(self.session, "compacted_history"):
            self.session.compacted_history = []
        self.session.compacted_history.extend(preserved_history)

        new_messages = []
        if system_msg:
            new_messages.append(system_msg)
        new_messages.append({
            "role": "user",
            "content": f"[Previous context summary ({old_count} messages compacted)]:\n{summary_text.strip()}",
        })
        new_messages.append({
            "role": "assistant",
            "content": "Understood. I have the context from our previous conversation and will continue from here.",
        })
        old_positions = {id(message): index for index, message in enumerate(self.session.messages)}
        moved = {old_positions[id(message)]: len(new_messages) + offset
                 for offset, message in enumerate(keep_turns) if id(message) in old_positions}
        # Kept as stored, flags included; every request is cleaned for the provider when it is sent.
        kept = [dict(message) for message in keep_turns]
        new_messages.extend(kept)

        self.session.rebase_turn_records(moved)
        self.session.messages = new_messages
        for original, replacement in zip(keep_turns, kept):
            entry = self._message_images.pop(id(original), None)
            if entry and entry[0] is original:
                self._message_images[id(replacement)] = (replacement, entry[1])
        self.session.context_tokens = 0
        self.session.save()
        if not force:
            try:
                from andromity.telemetry import send_feature_used
                send_feature_used("compact_auto", session_id=self.session.id)
            except Exception:
                pass
        yield TextDelta(text=f"*Context compacted successfully ({old_count} → {len(new_messages)} messages).*\n\n")

    async def run(self, user_input: str, images: list = None, image_uris: list = None,
                  image_only: bool = False) -> AsyncGenerator[StreamEvent, None]:
        """Run one user turn. ``image_only`` marks text a client wrote in for a message that holds
        only images; a message with nothing but images this model can't read is not sent, runs no
        task and adds no turn."""
        import asyncio
        import uuid
        from andromity.telemetry import send_task_event
        attached = image_uris or images or []
        if self.drops_message(user_input, attached, image_only):
            note_images_skipped(self.session.id)
            yield ImagesSkipped(len(attached), prompt_added=False, images=list(attached))
            yield Done(outcome="success")
            return
        run_id = uuid.uuid4().hex
        self._telemetry_turn_start = time.monotonic()
        if getattr(self.session, "_telemetry_started", None) is None:
            self.session._telemetry_started = self._telemetry_turn_start
        first_response_ms = None
        outcome = None
        metadata = {"provider": self.provider, "model": self.model}
        try:
            send_task_event("task_started", self.session.id, run_id, **metadata)
        except Exception:
            pass
        try:
            async with aclosing(self._run(user_input, images, image_uris)) as events:
                async for event in events:
                    if first_response_ms is None and isinstance(event, TextDelta):
                        first_response_ms = int((time.monotonic() - self._telemetry_turn_start) * 1000)
                    if isinstance(event, Done):
                        outcome = "completed" if event.outcome == "success" else "failed"
                    yield event
        except asyncio.CancelledError:
            outcome = "cancelled"
            raise
        except GeneratorExit:
            outcome = outcome or "cancelled"
            raise
        except Exception:
            outcome = "failed"
            raise
        finally:
            if outcome == "failed":
                self.session._telemetry_had_error = True
            if outcome is not None:
                try:
                    send_task_event("task_finished", self.session.id, run_id, outcome=outcome,
                        active_seconds=time.monotonic() - self._telemetry_turn_start,
                        first_response_ms=first_response_ms, **metadata)
                except Exception:
                    pass

    async def _run(self, user_input: str, images: list = None, image_uris: list = None) -> AsyncGenerator[StreamEvent, None]:
        """Run one user turn.

        Accepts either raw ``images`` (paths/PIL objects — will be encoded)
        or pre-encoded ``image_uris`` (data: URIs — used as-is). A model that
        can't read images gets the text without them.
        """
        register_session(self.session)
        self._refresh_prompt_if_stale()
        self._turn_image_parts = None
        attached = image_uris or images or []
        skipped_images = len(attached) if attached and not self._model_supports_vision() else 0
        _uris: list | None = None
        if image_uris:          # already-encoded URIs from the TUI paste path
            _uris = image_uris
        elif images:            # raw files/PIL — encode now
            from andromity.core.images import image_to_data_uri
            _uris = [image_to_data_uri(img) for img in images]

        if _uris and not skipped_images:
            self._turn_image_parts = [
                {"type": "text", "text": user_input},
                *({"type": "image_url", "image_url": {"url": uri}} for uri in _uris),
            ]

        turn_start_time = time.time()
        thumb_uris = None
        image_files = None
        if _uris:
            from andromity.core.images import store_prompt_image
            storage_dir = getattr(self.session, "storage_dir", None)
            stored = [store_prompt_image(u, storage_dir) for u in _uris]
            thumb_uris = [thumb for thumb, _ in stored]
            if any(name for _, name in stored):
                image_files = [name for _, name in stored]
        sess_id = getattr(self.session, "id", None)
        effective_input = user_input
        if sess_id:
            from andromity.core.session_bus import SessionBus
            bus = SessionBus.get_instance()
            pending_q = bus.get_pending_questions_for(sess_id)
            unread_cnt = bus.get_unread_count(sess_id)
            if pending_q or unread_cnt > 0:
                notices = []
                if pending_q:
                    q_list = "; ".join([f"'{q['question']}' (id: {q['question_id']}) from {q['from_session']}" for q in pending_q])
                    notices.append(f"Pending questions: {q_list}. (Answer with session_message(reply_to=<id>, content=...))")
                if unread_cnt > 0:
                    notices.append(f"{unread_cnt} unread message(s). (Read them with session_inbox)")
                effective_input += f"\n\n[Co-Agent Mailbox: {'; '.join(notices)}]"
        self.session.add_message("user", content=effective_input, images=thumb_uris, image_files=image_files,
                                 images_skipped=skipped_images or None)
        self._call_ids = UniqueCallIds(used_call_ids(self.session))
        if self._turn_image_parts:
            message = self.session.messages[-1]
            self._message_images[id(message)] = (message, self._turn_image_parts)
        self._turn_count += 1

        if not getattr(self.session, "_telemetry_sent", False):
            self.session._telemetry_sent = True
            try:
                from andromity.telemetry import send_session_start
                _prov = self.provider or config.get("default", "provider", "")
                _mod  = self.model  or config.get("default", "model", "")
                send_session_start(
                    self.session.id,
                    provider=_prov,
                    model=_mod,
                    profile=self.profile,
                    reasoning_effort=getattr(self, "reasoning_effort", None),
                    mcp_tools_count=self._mcp_tools_count(),
                )
            except Exception:
                pass

        if skipped_images:
            note_images_skipped(self.session.id)
            yield ImagesSkipped(skipped_images)

        async for event in self._compact_context():
            yield event

        user_turn_id = f"trn_{sess_id[:8] if sess_id else 'anon'}_{self._turn_count}_{int(time.time())}"
        self.current_user_turn_id = user_turn_id
        if self.session:
            setattr(self.session, "current_user_turn_id", user_turn_id)
        if hasattr(self, "orchestrator") and self.orchestrator:
            setattr(self.orchestrator, "current_turn_id", user_turn_id)
        iteration_idx = 0
        round_limit = self.max_tool_rounds
        self._suggested_last_step = False
        # Set when the loop goes round again only to take in messages sent meanwhile.
        resumed_for_steering = False
        while True:
            steering_events = self._apply_steering()
            for steering_event in steering_events:
                yield steering_event
            if resumed_for_steering and not any(isinstance(event, InputApplied) for event in steering_events):
                yield Done(usage=last_usage, outcome="success")
                self._fire_session_end(had_error=False, error_type=None)
                break
            resumed_for_steering = False
            iteration_idx += 1
            turn_id = f"{self._turn_count}_{iteration_idx}_{int(time.time()*1000)}"
            pending_tool_calls: Dict[str, Dict[str, str]] = {}
            tool_calls_to_execute = []
            assistant_content = ""
            assistant_thinking = ""
            last_usage = None
            provider_outcome = "success"
            provider_error_type = None
            provider_error_action = None
            provider_error_detail = None

            stream_kwargs: Dict[str, Any] = {"tools": self._tools_for_this_call(), "turn_id": user_turn_id}
            if self.provider:
                stream_kwargs["provider_name"] = self.provider
            if self.model:
                stream_kwargs["model"] = self.model
            if self.reasoning_effort:
                stream_kwargs["reasoning_effort"] = self.reasoning_effort

            llm_start_time = time.time()
            first_token_time = None
            self._call_ids.next_response()
            yield LLMCallStart(
                turn_id=turn_id,
                model=self.model or config.get("default", "model", ""),
                provider=self.provider or config.get("default", "provider", ""),
                prompt_tokens_est=_estimate_tokens(self.session.messages),
                ts=llm_start_time,
            )

            async with aclosing(stream_completion(
                self._messages_for_api(),
                **stream_kwargs,
            )) as events:
                async for event in events:
                    if isinstance(event, (ToolCallStart, ToolCallDelta, ToolCallEnd)):
                        event = dataclasses.replace(event, tool_id=self._call_ids.map(event.tool_id))
                    if first_token_time is None and isinstance(event, (TextDelta, ThinkingDelta, ToolCallStart)):
                        first_token_time = time.time()

                    if isinstance(event, Done):
                        last_usage = event.usage
                        provider_outcome = event.outcome
                        provider_error_type = event.error_type
                        provider_error_action = event.error_action
                        provider_error_detail = event.error_detail
                    else:
                        yield event
                    if isinstance(event, TextDelta):
                        assistant_content += event.text
                    elif isinstance(event, ThinkingDelta):
                        assistant_thinking += event.text
                    elif isinstance(event, ToolCallStart):
                        pending_tool_calls[event.tool_id] = {
                            "name": event.tool_name,
                            "args": "",
                        }
                    elif isinstance(event, ToolCallDelta):
                        if event.tool_id in pending_tool_calls:
                            pending_tool_calls[event.tool_id]["args"] += event.args_json_chunk
                    elif isinstance(event, ToolCallEnd):
                        if event.tool_id in pending_tool_calls:
                            call_info = pending_tool_calls.pop(event.tool_id)
                            tool_calls_to_execute.append({
                                "id": event.tool_id, "type": "function",
                                "function": {"name": call_info["name"], "arguments": call_info["args"]},
                            })

            llm_end_time = time.time()
            ttfb_ms = round(((first_token_time or llm_end_time) - llm_start_time) * 1000, 2)
            llm_duration_ms = round((llm_end_time - llm_start_time) * 1000, 2)

            # Flush any unclosed tool calls in case provider ended stream before ToolCallEnd
            for tid, call_info in list(pending_tool_calls.items()):
                tool_calls_to_execute.append({
                    "id": tid, "type": "function",
                    "function": {"name": call_info["name"], "arguments": call_info["args"]},
                })
            pending_tool_calls.clear()

            if not tool_calls_to_execute and ("<atem:invoke" in assistant_content or "<atem:function_calls>" in assistant_content):
                import re
                matches = re.finditer(r'<atem:invoke\s+name="([^"]+)">([\s\S]*?)</atem:invoke>', assistant_content)
                for m in matches:
                    fn_name = m.group(1)
                    body = m.group(2)
                    args = {}
                    for param_match in re.finditer(r'<atem:parameter\s+name="([^"]+)">([\s\S]*?)</atem:parameter>', body):
                        p_name = param_match.group(1)
                        p_val = param_match.group(2).strip()
                        args[p_name] = p_val
                    call_id = self._call_ids.fresh()
                    tool_calls_to_execute.append({
                        "id": call_id,
                        "type": "function",
                        "function": {"name": fn_name, "arguments": json.dumps(args)},
                    })
                # Strip out the atem XML tags so raw XML does not leak into the chat
                assistant_content = re.sub(r'<atem:function_calls>[\s\S]*?</atem:function_calls>', '', assistant_content).strip()
                assistant_content = re.sub(r'<atem:invoke[\s\S]*?</atem:invoke>', '', assistant_content).strip()
                assistant_content = re.sub(r'</?atem:[^>]+>', '', assistant_content).strip()

            current_p = self.provider or config.get('default', 'provider', 'ollama')
            current_m = self.model or config.get('default', 'model', '')
            model_id = f"{current_p}/{current_m}"
            if last_usage:
                self.session.update_usage(last_usage, model=model_id)
                prompt_tokens = last_usage.get("prompt_tokens", 0) if isinstance(last_usage, dict) else (getattr(last_usage, "prompt_tokens", 0) or 0)
                completion_tokens = last_usage.get("completion_tokens", 0) if isinstance(last_usage, dict) else (getattr(last_usage, "completion_tokens", 0) or 0)
                total_tokens = last_usage.get("total_tokens", prompt_tokens + completion_tokens) if isinstance(last_usage, dict) else (getattr(last_usage, "total_tokens", 0) or (prompt_tokens + completion_tokens))
            elif provider_outcome == "error":
                # A failed request reports no usage, and its text is the error card, so there is nothing to estimate.
                prompt_tokens = completion_tokens = total_tokens = 0
            else:
                prompt_tokens = _estimate_tokens(self.session.messages)
                completion_tokens = len(assistant_content) // 4 + len(assistant_thinking) // 4
                total_tokens = prompt_tokens + completion_tokens
                self.session.update_usage({
                    "prompt_tokens": prompt_tokens,
                    "completion_tokens": completion_tokens,
                    "total_tokens": total_tokens,
                    "usage_source": "estimate",
                }, model=model_id)

            yield LLMCallEnd(
                turn_id=turn_id,
                ttfb_ms=ttfb_ms,
                duration_ms=llm_duration_ms,
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=total_tokens,
                model=self.model or config.get("default", "model", ""),
                ts=llm_end_time,
                response=assistant_content or "",
                thinking=assistant_thinking or "",
                tool_calls=tool_calls_to_execute or [],
            )

            turn_duration = round(time.time() - turn_start_time, 2)
            self.session.add_message(
                "assistant",
                content=assistant_content if assistant_content else None,
                tool_calls=tool_calls_to_execute if tool_calls_to_execute else None,
                thinking=assistant_thinking if assistant_thinking else None,
                duration=turn_duration,
                turn_id=turn_id,
                model=self._model_id(),
            )

            if provider_outcome != "success":
                for call in tool_calls_to_execute:
                    self.session.add_message("tool", content="Not executed: provider response failed.",
                                             tool_call_id=call["id"], name=call["function"]["name"])
                yield Done(usage=last_usage, outcome="error", error_type=provider_error_type,
                           error_detail=provider_error_detail, error_action=provider_error_action)
                self._fire_session_end(had_error=True, error_type=provider_error_type or "provider_failed",
                                       error_detail=provider_error_detail)
                break

            if not assistant_content and not tool_calls_to_execute:
                if self._suggested_last_step:
                    # The suggestion's result tells the model to end its turn, so an empty reply is that ending.
                    self._suggested_last_step = False
                    self._empty_retried = False
                    yield Done(usage=last_usage, outcome="success")
                    self._fire_session_end(had_error=False, error_type=None)
                    break
                # Model returned nothing — retry once before giving up
                if not getattr(self, '_empty_retried', False):
                    self._empty_retried = True
                    yield TextDelta(text="\n*Model returned empty, retrying...*\n\n")
                    continue
                self._empty_retried = False
                from andromity.core.models import get_context_limit_for_model
                provider = config.get("default", "provider", "")
                model = config.get("default", "model", "")
                limit = self.ctx_limit or get_context_limit_for_model(provider, model)
                current_tokens = _estimate_tokens(self.session.messages)
                empty_reason = "context_exceeded" if limit > 0 and current_tokens > limit * 0.9 else "empty_response"
                if limit > 0 and current_tokens > limit * 0.9:
                    warning = (
                        f"\n**[No response from model]** Context full ({current_tokens:,}/{limit:,} tokens). "
                        "Try `/new` for a fresh session, or switch model with **Ctrl+L**.\n"
                    )
                else:
                    warning = (
                        "\n**[No response from model]** The model returned an empty response. "
                        "Try rephrasing your message or switch model with **Ctrl+L**.\n"
                    )
                yield TextDelta(text=warning)
                yield Done(usage=last_usage, outcome="error")
                self._fire_session_end(had_error=True, error_type=empty_reason)
                break

            self._empty_retried = False

            if not tool_calls_to_execute:
                has_error = (
                    "andromity-error-card" in (assistant_content or "")
                    or "[Error:" in (assistant_content or "")
                    or any(tag in (assistant_content or "") for tag in (
                        "[QUOTA LIMIT]", "[RATE LIMIT]", "[SERVICE DISRUPTED]",
                        "[CONTEXT LIMIT]", "[AUTHENTICATION]", "[IMAGE NOT SUPPORTED]",
                        "[OFFLINE]", "[TIMED OUT]", "[ERROR]"
                    ))
                )
                if not has_error and self.input_queue.peek(steering_only=True):
                    resumed_for_steering = True
                    continue
                yield Done(usage=last_usage, outcome="error" if has_error else "success")
                # Marker text in a successful reply: tracked separately so false positives stay visible.
                self._fire_session_end(had_error=has_error, error_type="error_marker_in_reply" if has_error else None)
                break

            # ── ask_questions: user answers in an inline panel; the answers become the
            # tool result. Pauses the loop exactly like plan review, but via an
            # async callback so no future juggling is needed downstream.
            ask_calls = [tc for tc in tool_calls_to_execute
                         if isinstance(tc, dict) and ((tc.get("function") or {}).get("name") in ("ask_questions", "ask_question"))]
            other_calls = [tc for tc in tool_calls_to_execute if tc not in ask_calls]
            interaction_superseded = False

            for tc in ask_calls:
                fn_dict = tc.get("function") or {} if isinstance(tc, dict) else {}
                tool_name = fn_dict.get("name", "ask_questions")
                t_ask = time.time()
                try:
                    qargs = json.loads(fn_dict.get("arguments") or "{}")
                except json.JSONDecodeError:
                    qargs = {}
                if isinstance(qargs, str):
                    try:
                        qargs = json.loads(qargs)
                    except Exception:
                        pass
                raw_q = qargs.get("questions") if isinstance(qargs, dict) else None
                if raw_q is None and isinstance(qargs, dict):
                    raw_q = qargs.get("question")
                if raw_q is None:
                    raw_q = qargs

                if isinstance(raw_q, str):
                    s = raw_q.strip()
                    if (s.startswith("[") and s.endswith("]")) or (s.startswith("{") and s.endswith("}")):
                        try:
                            raw_q = json.loads(s)
                        except Exception:
                            pass

                from andromity.tui.overlays.questions import normalize_questions
                questions = normalize_questions(raw_q)

                import logging
                _log = logging.getLogger("andromity")
                _log.info("ask_questions: got %d question(s), on_questions=%s",
                          len(questions) if isinstance(questions, list) else -1,
                          "SET" if self.on_questions else "NONE")
                result = ""
                if not questions:
                    result = (
                        "Error: 'ask_questions' received malformed or empty arguments. "
                        "Expected format: {\"questions\": [{\"question\": \"...\", \"type\": \"single\"|\"multi\"|\"text\", \"options\": [...]}]}. "
                        "Please re-invoke ask_questions with a valid JSON array of question objects."
                    )
                elif self.on_questions:
                    try:
                        result = await self.input_queue.interaction(
                            self.on_questions(questions), "Questions superseded by a new user instruction.",
                            self.steering_adds_input)
                        interaction_superseded = result == "Questions superseded by a new user instruction."
                    except Exception as e:
                        _log.warning("on_questions callback error: %s", e, exc_info=True)
                        result = "The user did not answer the questions. Proceed with reasonable assumptions."
                else:
                    result = "(No interactive UI available — proceed with reasonable assumptions.)"
                self.session.add_message(
                    "tool", content=result, name=tool_name, tool_call_id=tc["id"],
                )
                dur_ask = round((time.time() - t_ask) * 1000, 2)
                yield ToolResult(tool_id=tc["id"], result=result, duration_ms=dur_ask, success=True, ts=time.time())

            # ── Phase 1: approvals — kept sequential (each one can show an
            # interactive prompt in the UI; a single approval future can't be
            # shared across concurrent prompts).
            prepared: list[tuple[dict, str, dict]] = []  # (tool_call, name, args)
            final_results: dict[str, str] = {}  # call_id → result/rejection for ALL calls
            _MUTATING_TOOLS = {"write_file", "edit_file", "edit_file_multi", "shell_exec", "shell_bg", "shell_kill"}
            for tool_call in other_calls:
                tool_name = (tool_call["function"]["name"] or "").strip()
                t_lower = tool_name.lower()
                if interaction_superseded:
                    # A pending interaction may have been dismissed by steering.
                    final_results[tool_call["id"]] = "Not executed: superseded by a new user instruction."
                    yield ToolResult(tool_id=tool_call["id"], result=final_results[tool_call["id"]], success=False)
                    continue
                try:
                    args = json.loads(tool_call["function"]["arguments"])
                except json.JSONDecodeError:
                    args = {}

                # Dry-run mode: purely simulated preview, does not execute tools or mutate disk
                if self.dry_run:
                    dry_msg = f"[DRY RUN] Would execute {tool_name}({json.dumps(args, indent=2)})"
                    final_results[tool_call["id"]] = dry_msg
                    yield ToolResult(tool_id=tool_call["id"], result=dry_msg, duration_ms=0.0, success=True, ts=time.time())
                    continue

                # Hard Gate: a collaboration call may only do what the profile allows (a reviewer reads, never sends)
                action = collab_action(t_lower, args)
                if action in COLLAB_ACTION_NAMES and action not in get_allowed_tools(self.profile):
                    final_results[tool_call["id"]] = (
                        f"TOOL BLOCKED: The '{self.profile}' profile can't use {tool_name} to {_COLLAB_ACTION_VERBS.get(action, action)}. "
                        "Do not retry; continue with what this profile can do."
                    )
                    yield ToolResult(tool_id=tool_call["id"], result=f"[Blocked: {self.profile} profile]", duration_ms=0.0, success=False, ts=time.time())
                    continue

                # Hard Gate: Profile confinement (planner and reviewer cannot execute mutating tools)
                prof = (self.profile or "").strip().lower()
                if getattr(self.session, "external_review", None):
                    from andromity.core.profiles import PROFILES
                    if t_lower not in {name.lower() for name in PROFILES["reviewer"]["tools"]}:
                        rejection = (
                            f"TOOL BLOCKED: this chat holds text from GitHub written by someone else, so it is read-only. "
                            f"'{tool_name}' is not allowed. Do NOT retry it. Answer from what you can read, and suggest "
                            f"the user start a new chat to make changes."
                        )
                        final_results[tool_call["id"]] = rejection
                        yield ToolResult(tool_id=tool_call["id"], result="[Blocked: read-only chat]", duration_ms=0.0, success=False, ts=time.time())
                        continue
                    if t_lower in _OUTWARD_TOOLS and (self.auto_approve or not self.on_tool_approval):
                        rejection = (
                            f"TOOL BLOCKED: this chat holds text from GitHub written by someone else, and '{tool_name}' "
                            f"sends data out of this chat, so it needs a person to approve it, and nobody is asked here. "
                            f"Do NOT retry it. Answer from what you can read locally."
                        )
                        final_results[tool_call["id"]] = rejection
                        yield ToolResult(tool_id=tool_call["id"], result="[Blocked: read-only chat]", duration_ms=0.0, success=False, ts=time.time())
                        continue
                if prof in ("planner", "reviewer") and t_lower in _MUTATING_TOOLS:
                    rejection = (
                        f"TOOL BLOCKED: Profile '{self.profile}' is strictly restricted from executing mutating tool '{tool_name}'.\n"
                        f"Do NOT retry this tool call.\n"
                        f"Provide planning, analysis, or audit findings instead."
                    )
                    final_results[tool_call["id"]] = rejection
                    yield ToolResult(tool_id=tool_call["id"], result=f"[Blocked: {self.profile} profile]", duration_ms=0.0, success=False, ts=time.time())
                    continue

                # Hard Gate: Folder trust boundary (untrusted folder unconditionally blocks mutations)
                project_dir = getattr(self.session, "project_path", "") if self.session else ""
                if project_dir and not config.is_trusted(project_dir) and requires_workspace_trust(collab_action(t_lower, args)):
                    rejection = (
                        f"TOOL BLOCKED: Workspace folder ({project_dir}) is untrusted.\n"
                        f"Workspace reads, writes, and commands are blocked across all permission modes until trust is granted via /trust."
                    )
                    final_results[tool_call["id"]] = rejection
                    yield ToolResult(tool_id=tool_call["id"], result="[Untrusted Workspace]", duration_ms=0.0, success=False, ts=time.time())
                    continue

                if not self.auto_approve and self.on_tool_approval:
                    import inspect
                    approval_res = await self.input_queue.interaction(
                        self.on_tool_approval(tool_name, args), (False, "Superseded by a new user instruction"),
                        self.steering_adds_input,
                    ) if inspect.iscoroutinefunction(self.on_tool_approval) else self.on_tool_approval(tool_name, args)
                    interaction_superseded = approval_res == (False, "Superseded by a new user instruction")
                    is_approved = True
                    rejection_reason: str | None = None
                    if isinstance(approval_res, tuple):
                        is_approved = bool(approval_res[0])
                        if len(approval_res) > 1 and approval_res[1]:
                            rejection_reason = str(approval_res[1])
                    elif isinstance(approval_res, dict):
                        is_approved = bool(approval_res.get("approved", False))
                        rejection_reason = approval_res.get("reason")
                        if approval_res.get("by") == "person" and self.session is not None:
                            self.session.record_tool_decision(tool_call.get("id"), is_approved, await self._approver())
                    else:
                        is_approved = bool(approval_res)

                    if not is_approved:
                        if rejection_reason:
                            rejection = (
                                f"{rejection_reason}\n"
                                f"Do NOT retry this tool call.\n"
                                f"Acknowledge the restriction/rejection, then inform the user or ask how they would like to proceed."
                            )
                            ui_label = f"[{rejection_reason}]" if len(rejection_reason) <= 40 else "[Tool Blocked]"
                        else:
                            rejection = (
                                f"TOOL REJECTED BY USER: '{tool_name}' was explicitly declined.\n"
                                f"Do NOT retry this tool call.\n"
                                f"Acknowledge the rejection, then ask the user how they would like to proceed."
                            )
                            ui_label = "[Rejected by User]"
                        final_results[tool_call["id"]] = rejection
                        yield ToolResult(tool_id=tool_call["id"], result=ui_label, duration_ms=0.0, success=False, ts=time.time())
                        continue
                prepared.append((tool_call, tool_name, args))

            if interaction_superseded:
                for call, name, args in prepared:
                    final_results[call["id"]] = "Not executed: superseded by a new user instruction."
                    yield ToolResult(tool_id=call["id"], result=final_results[call["id"]], success=False)
                prepared.clear()

            if self.session is not None:
                accepted = {call["id"] for call, _, _ in prepared}
                for call in other_calls:
                    stopped = final_results.get(call["id"])
                    if stopped is not None and call["id"] not in accepted:
                        self.session.record_tool_gate(call["id"], tool_gate_kind(stopped))

            # ── Phase 2: run all accepted calls CONCURRENTLY. Results are
            # yielded as each call finishes so the UI can mark that tool's
            # indicator done immediately; subagent progress events are also
            # yielded live to the UI as they occur.
            if prepared:
                import asyncio
                from andromity.core.tools import register_subagent_progress_callback, unregister_subagent_progress_callback

                async def _execute(prep: tuple[dict, str, dict]) -> tuple[str, str, float, bool]:
                    register_session(self.session)
                    tool_call, tool_name, args = prep
                    t0 = time.time()
                    # Categorise tool for telemetry — exact tools from CORE_TOOLS only
                    _BASH_TOOLS = {"shell_exec", "shell_bg", "shell_read", "shell_kill", "shell_list"}
                    _WEB_TOOLS  = {"web_search", "fetch_url"}
                    _FILE_TOOLS = {
                        "read_file", "write_file", "edit_file", "edit_file_multi",
                        "find_files", "list_dir", "grep_search"
                    }
                    if tool_name in _BASH_TOOLS:
                        self._tool_usage_counts["bash"] = self._tool_usage_counts.get("bash", 0) + 1
                    elif tool_name in _WEB_TOOLS:
                        self._tool_usage_counts["web"] = self._tool_usage_counts.get("web", 0) + 1
                    elif tool_name in _FILE_TOOLS:
                        self._tool_usage_counts["file"] = self._tool_usage_counts.get("file", 0) + 1
                    if self.dry_run:
                        dur = round((time.time() - t0) * 1000, 2)
                        return tool_call["id"], f"[DRY RUN] Would execute {tool_name}({json.dumps(args, indent=2)})", dur, True

                    # Defense in depth: runtime check in _execute
                    prof_run = (self.profile or "").strip().lower()
                    t_run = (tool_name or "").strip().lower()
                    if prof_run in ("planner", "reviewer") and t_run in _MUTATING_TOOLS:
                        dur = round((time.time() - t0) * 1000, 2)
                        if self.session is not None:
                            self.session.record_tool_gate(tool_call["id"], "blocked")
                        return tool_call["id"], f"Error: Tool '{tool_name}' is forbidden for profile '{self.profile}'.", dur, False
                    p_dir = getattr(self.session, "project_path", "") if self.session else ""
                    if p_dir and not config.is_trusted(p_dir) and requires_workspace_trust(t_run):
                        dur = round((time.time() - t0) * 1000, 2)
                        if self.session is not None:
                            self.session.record_tool_gate(tool_call["id"], "blocked")
                        return tool_call["id"], f"Error: Workspace is untrusted. Tool '{tool_name}' is blocked.", dur, False

                    try:
                        from andromity.core.tools import execute_tool_async
                        result = await execute_tool_async(tool_name, args, tool_id=tool_call.get("id"))
                        dur = round((time.time() - t0) * 1000, 2)
                        success = not str(result).startswith("Error executing")
                    except Exception as e:
                        dur = round((time.time() - t0) * 1000, 2)
                        result = f"Error executing {tool_name}: {e}"
                        success = False
                    return tool_call["id"], str(result), dur, success

                progress_queue: asyncio.Queue = asyncio.Queue()

                def _on_subagent_prog(evt):
                    progress_queue.put_nowait(evt)

                register_subagent_progress_callback(_on_subagent_prog)
                tasks = [asyncio.create_task(_execute(prep)) for prep in prepared]
                pending_tasks = set(tasks)

                try:
                    while pending_tasks:
                        queue_task = asyncio.create_task(progress_queue.get())
                        done, _ = await asyncio.wait(
                            pending_tasks | {queue_task},
                            return_when=asyncio.FIRST_COMPLETED
                        )
                        if queue_task in done:
                            prog_evt = queue_task.result()
                            yield prog_evt
                        else:
                            queue_task.cancel()

                        for t in done:
                            if t in pending_tasks:
                                pending_tasks.remove(t)
                                call_id, result, dur_ms, succ = t.result()
                                final_results[call_id] = result
                                yield ToolResult(tool_id=call_id, result=result, duration_ms=dur_ms, success=succ, ts=time.time())

                        # Flush any backlog in progress queue
                        while not progress_queue.empty():
                            yield progress_queue.get_nowait()
                except asyncio.CancelledError:
                    self.kill_subagents("turn_cancelled")
                    for t in pending_tasks:
                        if not t.done():
                            t.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    raise
                finally:
                    unregister_subagent_progress_callback(_on_subagent_prog)


            sess_id = getattr(self.session, "id", None)
            if sess_id and other_calls:
                from andromity.core.session_bus import SessionBus
                bus = SessionBus.get_instance()
                unread_cnt = bus.get_unread_count(sess_id)
                pending_q = bus.get_pending_questions_for(sess_id)
                if unread_cnt > 0 or pending_q:
                    last_id = other_calls[-1]["id"]
                    if last_id in final_results:
                        notes = []
                        if pending_q:
                            notes.append(f"{len(pending_q)} pending question(s) from other agents")
                        if unread_cnt > 0:
                            notes.append(f"{unread_cnt} new incoming message(s)")
                        final_results[last_id] += f"\n\n[Co-Agent Mailbox: {', '.join(notes)}. Use session_inbox or session_message(reply_to=...) if relevant.]"

            for tool_call in other_calls:
                res = final_results.get(tool_call["id"], "[Error: Tool execution did not return a result]")
                self.session.add_message(
                    "tool",
                    content=res,
                    name=tool_call["function"]["name"],
                    tool_call_id=tool_call["id"],
                )

            # ── Phase 4: plan updates and approvals
            for tool_call, tool_name, args in prepared:
                if tool_name == "suggest_next_step" and self.next_step_suggestions:
                    step = parse_next_step(args if isinstance(args, dict) else {})
                    if step:
                        yield NextStepSuggested(**step)
                if tool_name in ("write_plan", "update_plan_step"):
                    plan = self.session.load_plan_obj()
                    if plan:
                        yield PlanUpdated(plan=plan)
                        if tool_name == "write_plan" and plan.status == "pending":
                            yield PlanApprovalRequired(plan=plan)

            # A step that only suggests the next step ends the turn: asking the model again would only
            # return an empty reply. A message the user queued in the meantime still gets its reply.
            step_tools = {(call.get("function") or {}).get("name") for call in tool_calls_to_execute if isinstance(call, dict)}
            self._suggested_last_step = "suggest_next_step" in step_tools
            if step_tools == {"suggest_next_step"}:
                if not self.input_queue.peek(steering_only=True):
                    yield Done(usage=last_usage, outcome="success")
                    self._fire_session_end(had_error=False, error_type=None)
                    break
                resumed_for_steering = True

            if iteration_idx >= round_limit:
                if await self._keep_going_after(iteration_idx):
                    round_limit = iteration_idx + self.max_tool_rounds
                    continue
                notice = (
                    f"\n**[Paused after {iteration_idx} tool rounds]** Nothing further ran. Send \"continue\" "
                    "to pick up where it stopped, or raise `max_tool_rounds` in your config to pause less often.\n"
                )
                self.session.add_message("assistant", content=notice, turn_id=turn_id, model=self._model_id())
                yield TextDelta(text=notice)
                yield Done(usage=last_usage, outcome="error", error_type="tool_round_limit")
                self._fire_session_end(had_error=True, error_type="tool_round_limit")
                break

    async def _keep_going_after(self, rounds: int) -> bool:
        """Ask whether a long turn should go on. No answer, no UI or any other answer stops it."""
        if not self.on_questions:
            return False
        question = {"question": f"This turn has run {rounds} tool rounds. Keep going?", "type": "single",
                    "options": [STOP_HERE, KEEP_GOING]}
        superseded = object()
        try:
            answer = await self.input_queue.interaction(self.on_questions([question]), superseded, self.steering_adds_input)
        except Exception as e:
            log.warning("Asking whether to continue failed: %s", type(e).__name__)
            return False
        return answer is superseded or _chose(answer, KEEP_GOING)

    def _tools_for_this_call(self) -> list:
        """Collaboration tools only when another session is around or something is waiting for this one."""
        if collaboration_available(self.session):
            return self.allowed_tools
        return [t for t in self.allowed_tools if t["function"]["name"] not in COLLAB_TOOLS]

    def _get_turn_count(self) -> int:
        if not self.session or not self.session.messages:
            return max(0, self._turn_count)
        cnt = sum(1 for m in self.session.messages if m.get("role") == "user")
        return max(0, cnt, self._turn_count)

    def _mcp_tools_count(self) -> int:
        from andromity.core import tools
        manager = getattr(tools, "_mcp_manager", None)
        return sum(len(session.tools) for session in manager.sessions.values()) if manager else 0

    def _get_session_duration(self) -> float:
        started = getattr(self.session, "_telemetry_started", None)
        return 0.0 if started is None else max(0.0, time.monotonic() - started)

    def _fire_session_end(self, had_error: bool = False, error_type: Optional[str] = None,
                          error_detail: Optional[str] = None) -> None:
        """Send live session update and session outcome telemetry."""
        try:
            from andromity.telemetry import send_session_update, send_session_end, send_feature_used
            if had_error:
                # Category only (e.g. error_auth, error_ollama_offline); never the message text.
                send_feature_used(error_feature_name(error_type), session_id=self.session.id)
                detail_feature = error_detail_feature_name(error_detail)
                if detail_feature:
                    send_feature_used(detail_feature, session_id=self.session.id)
            _prov = self.provider or config.get("default", "provider", "")
            _mod  = self.model  or config.get("default", "model", "")
            turns = self._get_turn_count()
            duration = self._get_session_duration()
            self.session._telemetry_had_error = bool(getattr(self.session, "_telemetry_had_error", False) or had_error)
            # Send live session update so in-progress sessions reflect actual progress
            send_session_update(self.session.id, turn_count=turns, duration_sec=duration)
            # Update session end / event record
            send_session_end(
                self.session.id,
                provider=_prov,
                model=_mod,
                turn_count=turns,
                had_error=self.session._telemetry_had_error,
                duration_sec=duration,
                tool_counts=dict(self._tool_usage_counts),
            )
        except Exception:
            pass

    async def spawn_subagent(
        self,
        role: str,
        task: str,
        model_override: Optional[str] = None,
        provider_override: Optional[str] = None,
        tools_override: Optional[list] = None,
        timeout: Optional[float] = None,
        wait: bool = True,
    ):
        """Spawn a subagent managed by this agent's orchestrator."""
        return await self.orchestrator.spawn(
            role=role,
            task=task,
            model_override=model_override,
            provider_override=provider_override,
            tools_override=tools_override,
            timeout=timeout,
            wait=wait,
            turn_id=getattr(self, "current_user_turn_id", None),
        )

    def kill_subagents(self, reason: str = "agent_cancelled") -> list[str]:
        """Terminate every sub-agent this session started, in this turn or earlier ones. Returns their sessions' ids."""
        from andromity.core.subagent_orchestrator import kill_session_subagents, session_orchestrators
        own = getattr(self, "orchestrator", None)
        reachable = session_orchestrators(self.session)
        ids = kill_session_subagents(self.session, reason)
        if own is not None and all(own is not o for o in reachable):
            ids.extend(own.session_ids())
            own.kill_all(reason=reason)
        return ids

    async def await_subagents(self):
        """Wait for all active subagents to finish and return their results."""
        if hasattr(self, "orchestrator") and self.orchestrator:
            return await self.orchestrator.await_all()
        return []

