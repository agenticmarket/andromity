import asyncio
import contextvars
import errno
import functools
import inspect
import ipaddress
import json
import math
import os
import re
import socket
import ssl
from pathlib import Path
from typing import AsyncGenerator, List, Dict, Any, Iterable, Optional, Tuple
from urllib.parse import urlsplit

from andromity.config import config
from andromity.core.debug_log import get_logger
from andromity.core.events import (
    StreamEvent, TextDelta, ThinkingDelta, ToolCallStart, ToolCallDelta, ToolCallEnd, Done
)

log = get_logger("provider")

# OpenRouter groups requests into one app by HTTP-Referer. These must match the
# gateway (gateway-worker OPENROUTER_APP_HEADERS) so BYOK and gateway traffic share one app.
OPENROUTER_APP_HEADERS = {
    "HTTP-Referer": "https://andromity.agenticmarket.dev",
    "X-Title": "Andromity",
    "X-OpenRouter-Title": "Andromity",
}


class ProviderStalledError(Exception):
    """Raised by the first-token watchdog when a provider sends no chunk at all
    within the watchdog window (upstream queued/overloaded; keep-alive comments
    defeat the client read timeout, so nothing else aborts the request)."""

    def __init__(self, timeout: float):
        super().__init__(f"no first token within {timeout:.0f}s")
        self.timeout = timeout


class ProviderRejectedError(Exception):
    """A request the provider refused that LiteLLM retried with fewer params and then dropped without raising."""

    def __init__(self, message: str, status_code: Optional[int]):
        super().__init__(message)
        self.status_code = status_code


_rejections: contextvars.ContextVar[Optional[List[BaseException]]] = contextvars.ContextVar(
    "andromity_provider_rejections", default=None)


def _record_unprocessable_rejections() -> None:
    """LiteLLM swallows a 422 when drop_params is on; record it so the turn can report the provider's answer."""
    try:
        from litellm.llms.openai import openai as openai_llm
    except Exception:
        return
    original = getattr(openai_llm, "drop_params_from_unprocessable_entity_error", None)
    if not callable(original) or getattr(original, "_records_rejections", False):
        return

    @functools.wraps(original)
    def recording(e, data):
        seen = _rejections.get()
        if seen is not None:
            seen.append(e)
        kept = original(e, data)
        if isinstance(kept, dict) and isinstance(data, dict) and kept.keys() == data.keys():
            raise e
        return kept

    recording._records_rejections = True
    openai_llm.drop_params_from_unprocessable_entity_error = recording


def _status_named(value: Any) -> Optional[int]:
    """The HTTP status an error code or type given as a word stands for."""
    name = _identifier(value) or ""
    if name in _CREDIT_CODES:
        return 402
    if name in _RATE_CODES:
        return 429
    return next((status for status, names in _NAMED_STATUSES if name in names), None)


def _stream_error(error: Any) -> Tuple[int, Dict[str, Any]]:
    """The status an OpenRouter stream error stands for, and its words, code and type without anything it echoes."""
    error = error if isinstance(error, dict) else {"message": error if isinstance(error, str) else ""}
    code, kind = error.get("code"), error.get("type")
    status = _as_status(code) or _status_named(code) or _status_named(kind) or 502
    words = _upstream_message(error) or redact_credentials(" ".join(_said(error).split())) or _UNREADABLE_REPLY
    return status, {"message": words, "code": code, "type": kind}


def _read_openrouter_stream_errors() -> None:
    """LiteLLM needs a numeric code and every usual field in an event, and otherwise reports its own HTTP 400."""
    try:
        from litellm.llms.openrouter.chat.transformation import OpenRouterChatCompletionStreamingHandler as Handler
        from litellm.llms.openrouter.common_utils import OpenRouterException
    except Exception:
        return
    original = getattr(Handler, "chunk_parser", None)
    if not callable(original) or getattr(original, "_reads_errors", False):
        return

    @functools.wraps(original)
    def reading(self, chunk):
        if isinstance(chunk, dict) and chunk.get("error"):
            status, body = _stream_error(chunk["error"])
            failure = OpenRouterException(message=body["message"], status_code=status, headers={})
            failure.body = body
            raise failure
        try:
            return original(self, chunk)
        except OpenRouterException as e:
            raise OpenRouterException(message=_UNREADABLE_REPLY, status_code=502, headers={}) from e

    reading._reads_errors = True
    Handler.chunk_parser = reading


def _rejection_error(seen: List[BaseException]) -> ProviderRejectedError:
    last = seen[-1] if seen else None
    body = getattr(last, "body", None)
    said = _said(body) if isinstance(body, dict) else ""
    text = said or (body if isinstance(body, str) else "")
    status = http_status(last) if last is not None else None
    return ProviderRejectedError(text.strip() or "The provider returned no response.", status)


def _format_stall_text(provider_name: str, model: str, timeout: float, reasoning_hidden: bool = False) -> str:
    if reasoning_hidden:
        return (
            f"\n**[Provider stalled]** {provider_name}/{model} sent nothing within {timeout:.0f}s. "
            "This model does not show its reasoning while it thinks, so it may still have been working.\n"
            "• Lower the effort for this task and try again.\n"
            "• Or switch model with /model.\n"
        )
    return (
        f"\n**[Provider stalled]** {provider_name}/{model} sent nothing within {timeout:.0f}s "
        "(upstream queued or overloaded).\n"
        "• Try again — queued requests usually clear quickly.\n"
        "• Or switch model with /model.\n"
    )


FIRST_TOKEN_TIMEOUT = 60.0
LOCAL_FIRST_TOKEN_TIMEOUT = 600.0
HIDDEN_REASONING_DEFAULT_WINDOW = 300.0
HIDDEN_REASONING_WINDOWS = {
    "minimal": 120.0, "low": 120.0, "medium": 300.0, "high": 600.0, "xhigh": 900.0, "max": 900.0,
}
ANTHROPIC_CACHE_POINTS = (
    {"location": "message", "role": "system"},
    {"location": "message", "index": -1},
)


def _sent_effort(kwargs: Dict[str, Any]) -> Optional[str]:
    """The effort level the request itself carries, or None when it leaves the provider's default."""
    output_config = kwargs.get("output_config") if isinstance(kwargs.get("output_config"), dict) else {}
    extra_body = kwargs.get("extra_body") if isinstance(kwargs.get("extra_body"), dict) else {}
    reasoning = extra_body.get("reasoning") if isinstance(extra_body.get("reasoning"), dict) else {}
    generation = extra_body.get("generationConfig") if isinstance(extra_body.get("generationConfig"), dict) else {}
    thinking_config = generation.get("thinkingConfig") if isinstance(generation.get("thinkingConfig"), dict) else {}
    if reasoning.get("enabled") is False or thinking_config.get("thinkingBudget") == 0:
        return "off"
    for value in (kwargs.get("reasoning_effort"), output_config.get("effort"), reasoning.get("effort"),
                  thinking_config.get("thinkingLevel")):
        if isinstance(value, str) and value.strip():
            return value.strip().lower()
    return None


def _hidden_reasoning_window(provider_name: str, kwargs: Dict[str, Any], capability: Any) -> Optional[float]:
    """Seconds a request may stay silent while its model reasons out of sight.

    None when the request does not reason, or its reasoning streams back as it happens.
    """
    from andromity.core.effort import ReasoningMode
    thinking = kwargs.get("thinking")
    if isinstance(thinking, dict) and (thinking.get("type") in ("disabled", "enabled")
                                       or thinking.get("display") == "summarized"):
        return None
    sent = _sent_effort(kwargs)
    if sent in ("off", "none"):
        return None
    window = HIDDEN_REASONING_WINDOWS.get(sent or "", HIDDEN_REASONING_DEFAULT_WINDOW)
    mode = getattr(capability, "mode", None)
    if provider_name == "anthropic":
        if isinstance(thinking, dict):
            return window
        if mode == ReasoningMode.NONE or getattr(capability, "request_format", "") == "anthropic_budget":
            return None
        documented = "documentation" in (getattr(capability, "source", "") or "")
        return window if getattr(capability, "thinks_by_default", False) or not documented else None
    if mode not in (ReasoningMode.MANDATORY, ReasoningMode.TOGGLEABLE, ReasoningMode.CONFIGURABLE, ReasoningMode.ROUTER):
        return None
    return window


def _is_local_base_url(base_url: Optional[str]) -> bool:
    """True for localhost and loopback addresses such as 127.0.0.1 and ::1."""
    if not base_url:
        return False
    try:
        host = (urlsplit(base_url if "//" in base_url else f"//{base_url}").hostname or "").lower()
    except ValueError:
        return False
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


STREAM_CLOSE_TIMEOUT = 0.5
ABANDONED_CLOSE_LIMIT = 30.0
_closing_tasks: set[asyncio.Task] = set()
_UNSET = object()


async def _call_close(close: Any) -> None:
    try:
        result = close()
        if inspect.isawaitable(result):
            await result
    except Exception as exc:
        log.debug("Closing the provider stream failed: %s", exc)


def _start_close(close: Any, context: contextvars.Context) -> asyncio.Task:
    loop = asyncio.get_running_loop()
    task = loop.create_task(_call_close(close), context=context)
    limit = loop.call_later(ABANDONED_CLOSE_LIMIT, task.cancel)
    _closing_tasks.add(task)

    def finished(done: asyncio.Task) -> None:
        limit.cancel()
        _closing_tasks.discard(done)

    task.add_done_callback(finished)
    return task


def _adopt(context: contextvars.Context) -> None:
    for var, value in context.items():
        if var.get(_UNSET) is not value:
            var.set(value)


async def _close_stream(*targets: Any) -> None:
    """Close each target with aclose() or close(), each in its own task, so one stuck close can't
    block another and a Stop interrupts only the wait. The wait ends after STREAM_CLOSE_TIMEOUT; a
    close still running is left to finish (and cancelled after ABANDONED_CLOSE_LIMIT). Context
    variables the closes set reach the caller only when every close finished within the wait."""
    closers = [close for close in (getattr(t, "aclose", None) or getattr(t, "close", None) for t in targets)
               if callable(close)]
    if not closers:
        return
    context = contextvars.copy_context()
    closing = [_start_close(close, context) for close in closers]
    try:
        _, pending = await asyncio.wait(closing, timeout=STREAM_CLOSE_TIMEOUT)
    finally:
        if all(task.done() for task in closing):
            _adopt(context)
    if pending:
        log.warning("The provider stream did not close within %.1fs; left it closing in the background.",
                    STREAM_CLOSE_TIMEOUT)


async def _guarded_chunks(stream: Any, timeout: Optional[float], idle_chunk_timeout: Optional[float]):
    iterator = None
    try:
        iterator = stream.__aiter__()
        wait = timeout
        while True:
            try:
                if wait is not None and wait <= 0:
                    raise TimeoutError
                async with asyncio.timeout(wait):
                    chunk = await iterator.__anext__()
            except TimeoutError:
                if wait is None:
                    raise
                raise ProviderStalledError(wait)
            except StopAsyncIteration:
                return
            wait = idle_chunk_timeout
            yield chunk
    finally:
        await _close_stream(iterator if iterator is not stream else None, stream)


class _GuardedStream:
    def __init__(self, stream: Any, timeout: Optional[float], idle_chunk_timeout: Optional[float]):
        self._stream = stream
        self._chunks = _guarded_chunks(stream, timeout, idle_chunk_timeout)
        self._started = False

    def __aiter__(self) -> "_GuardedStream":
        return self

    async def __anext__(self) -> Any:
        self._started = True
        return await self._chunks.__anext__()

    async def aclose(self) -> None:
        started, self._started = self._started, True
        await self._chunks.aclose()
        if not started:
            await _close_stream(self._stream)


def _first_token_guard(stream: Any, timeout: Optional[float],
                       idle_chunk_timeout: Optional[float] = 60.0) -> _GuardedStream:
    """Pass stream chunks through unchanged, raising ProviderStalledError if the first chunk
    or any subsequent chunk stalls for longer than timeout / idle_chunk_timeout seconds.
    The wrapped stream is closed once however the guard ends: exhausted, stalled, failed,
    cancelled, or closed by its consumer, even before its first read."""
    return _GuardedStream(stream, timeout, idle_chunk_timeout)


def _ensure_litellm_stub():
    """Ensure litellm price file exists in frozen PyInstaller environments so import never throws FileNotFoundError."""
    try:
        import sys, os
        candidates = []
        if getattr(sys, "frozen", False):
            mei = getattr(sys, "_MEIPASS", None)
            if mei:
                candidates.append(os.path.join(mei, "litellm"))
        temp_dir = os.environ.get("TEMP") or os.environ.get("TMP") or "/tmp"
        if os.path.exists(temp_dir):
            for entry in os.listdir(temp_dir):
                if entry.startswith("_MEI"):
                    candidates.append(os.path.join(temp_dir, entry, "litellm"))
        for d in candidates:
            try:
                target = os.path.join(d, "model_prices_and_context_window_backup.json")
                if not os.path.exists(target):
                    os.makedirs(d, exist_ok=True)
                    with open(target, "w", encoding="utf-8") as f:
                        f.write("{}")
            except Exception:
                pass
    except Exception:
        pass

_ensure_litellm_stub()


def sanitize_messages_for_api(messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Sanitize and repair a chat message sequence to ensure full compliance with
    OpenAI / OpenRouter API requirements.

    1. Strips non-standard keys (e.g. 'thinking', 'duration', 'images', 'turn_id').
    2. Ensures every 'tool' message directly follows the 'assistant' message that called it.
    3. Drops orphaned 'tool' messages that have no preceding assistant tool_calls.
    4. Re-orders tool responses if displaced, and synthesizes tool responses for any
       unfulfilled tool_calls (e.g. if a turn was cancelled mid-execution).
    5. Drops assistant messages with neither text nor tool_calls. Sent last they read as a
       prefill, which newer Anthropic models reject; anywhere else providers reject empty content.
    """
    if not messages:
        return []

    allowed_keys = {"role", "content", "tool_calls", "tool_call_id", "name", "reasoning_content"}
    cleaned: List[Dict[str, Any]] = []
    for m in messages:
        if not isinstance(m, dict):
            continue
        c = {k: v for k, v in m.items() if k in allowed_keys}
        if "role" not in c:
            continue
        cleaned.append(c)

    sanitized: List[Dict[str, Any]] = []
    i = 0
    n = len(cleaned)

    while i < n:
        msg = cleaned[i]
        role = msg.get("role")

        if role == "assistant":
            tcalls = msg.get("tool_calls")
            if not tcalls:
                content = msg.get("content")
                is_empty = content is None or (isinstance(content, str) and not content.strip()) or content == []
                if is_empty:
                    i += 1
                    continue
                sanitized.append(msg)
                i += 1
            else:
                call_ids = [
                    tc.get("id")
                    for tc in tcalls
                    if isinstance(tc, dict) and tc.get("id")
                ]
                sanitized.append(msg)
                i += 1

                found_tools: Dict[str, Dict[str, Any]] = {}

                # Check contiguous following tool messages
                while i < n and cleaned[i].get("role") == "tool":
                    tid = cleaned[i].get("tool_call_id")
                    if tid in call_ids and tid not in found_tools:
                        found_tools[tid] = cleaned[i]
                    else:
                        log.warning("Dropping orphaned or duplicate tool message (id=%s)", tid)
                    i += 1

                # Search small window ahead in case tool responses were displaced
                remaining_cids = [cid for cid in call_ids if cid not in found_tools]
                for cid in remaining_cids:
                    for j in range(i, min(i + 10, len(cleaned))):
                        if cleaned[j].get("role") == "tool" and cleaned[j].get("tool_call_id") == cid:
                            found_tools[cid] = cleaned.pop(j)
                            n -= 1
                            break

                for cid in call_ids:
                    if cid in found_tools:
                        sanitized.append(found_tools[cid])
                    else:
                        log.warning("Synthesizing missing tool response for call_id=%s", cid)
                        sanitized.append({
                            "role": "tool",
                            "tool_call_id": cid,
                            "content": "[Tool execution cancelled or interrupted]",
                        })

        elif role == "tool":
            log.warning("Dropping orphaned tool message (id=%s) not preceded by assistant tool_calls", msg.get("tool_call_id"))
            i += 1

        else:
            sanitized.append(msg)
            i += 1

    return sanitized


def wants_reasoning_history(provider: str, model: str) -> bool:
    """DeepSeek's thinking models refuse a request with tools whose earlier answers lack their reasoning."""
    kind = str(_saved_connection(provider).get("type") or _provider_key(provider)).lower()
    return kind == "deepseek" and (model or "").rsplit("/", 1)[-1].lower() != "deepseek-chat"


def own_reasoning(message: Dict[str, Any]) -> str:
    """The reasoning stored with an answer that DeepSeek itself gave; another model's is not DeepSeek's to read."""
    source, _, model = str(message.get("model") or "").partition("/")
    if message.get("role") != "assistant" or not model or not wants_reasoning_history(source, model):
        return ""
    return str(message.get("thinking") or "")


def _reasoning_history(messages: List[Dict[str, Any]], needed: bool) -> List[Dict[str, Any]]:
    """Every assistant message with reasoning when the provider needs it, and none otherwise."""
    result = []
    for message in messages:
        message = dict(message)
        reasoning = message.pop("reasoning_content", None)
        if needed and message.get("role") == "assistant":
            # A blank is the least DeepSeek accepts for an answer that came from another model.
            message["reasoning_content"] = reasoning if isinstance(reasoning, str) and reasoning else " "
        result.append(message)
    return result


STREAM_BACKOFF_DELAYS = [5.0, 10.0, 20.0]


async def stream_completion(
    messages: List[Dict[str, Any]],
    tools: Optional[List[Dict[str, Any]]] = None,
    provider_name: Optional[str] = None,
    model: Optional[str] = None,
    reasoning_effort: Optional[str] = None,
    first_token_timeout: Optional[float] = None,
    turn_id: Optional[str] = None,
    retry: bool = True,
    max_tokens: Optional[int] = None,
    least_reasoning: bool = False,
) -> AsyncGenerator[StreamEvent, None]:
    _ensure_litellm_stub()
    from andromity.core.litellm_loader import load_litellm
    litellm = await load_litellm()
    acompletion = litellm.acompletion
    litellm.drop_params = True
    litellm.suppress_debug_info = True
    _record_unprocessable_rejections()
    _read_openrouter_stream_errors()
    has_images = any(
        isinstance(m.get("content"), list) and any(
            isinstance(p, dict) and p.get("type") in ("image_url", "image")
            for p in m.get("content", [])
        )
        for m in (messages or [])
    )

    sanitized_messages = sanitize_messages_for_api(messages)

    if provider_name is None:
        provider_name = config.get("default", "provider", "anthropic")
    if model is None:
        model = config.get("default", "model", "claude-sonnet-4-6")
    from andromity.core.connections import listed_model_id, provider_request
    model = listed_model_id(provider_name, model)
    try:
        resolved = provider_request(provider_name, model)
    except ValueError as e:
        for event in _error_events(e, provider_name, model or "", has_images):
            yield event
        return
    litellm_model = resolved["model"]
    base_url = resolved.get("api_base")
    _num_ctx = 0
    if litellm_model.startswith(("ollama/", "ollama_chat/")):
        from andromity.core.models import get_ollama_num_ctx
        _num_ctx = get_ollama_num_ctx(model, base_url or "http://localhost:11434")
    kwargs = {
        **resolved,
        "messages": _reasoning_history(sanitized_messages, bool(tools) and wants_reasoning_history(provider_name, model)),
        "stream": True,
        "stream_options": {"include_usage": True},
        "max_retries": 0,
    }
    if tools:
        kwargs["tools"] = tools

    # Custom kwargs per provider
    if _num_ctx:
        kwargs.setdefault("options", {})["num_ctx"] = _num_ctx

    if provider_name == "andromity":
        from andromity.core.client_identity import gateway_client_id
        try:
            from andromity import __version__ as _pkg_ver
        except Exception:
            _pkg_ver = "0.2.15"
        andromity_headers = {
            "User-Agent": "Andromity",
            "x-andromity-client-id": gateway_client_id(),
            "x-andromity-version": _pkg_ver,
        }
        if turn_id:
            andromity_headers["x-andromity-turn-id"] = turn_id
        kwargs["extra_headers"] = andromity_headers

    # OpenRouter: send app identity headers so the dashboard shows "Andromity"
    # instead of "litellm". See https://openrouter.ai/docs#provider-routing
    if provider_name == "openrouter":
        client_env = (os.environ.get("ANDROMITY_CLIENT") or "").lower()
        is_vscode = client_env in ("server", "vscode") or bool(os.environ.get("VSCODE_PID"))
        categories = "ide-extension,cli-agent" if is_vscode else "cli-agent,ide-extension"

        kwargs["extra_headers"] = {
            "User-Agent": "Andromity",
            **OPENROUTER_APP_HEADERS,
            "X-OpenRouter-Categories": categories,
        }
        # Enable provider fallbacks so overloaded endpoints do not stall in queue
        kwargs.setdefault("extra_body", {})
        kwargs["extra_body"].setdefault("provider", {})
        kwargs["extra_body"]["provider"]["allow_fallbacks"] = True

    if provider_name == "opencode":
        kwargs["extra_headers"] = {"User-Agent": "Andromity"}

    log.info("stream_completion start: provider=%s model=%s litellm_model=%s",
             provider_name, model, litellm_model)

    from andromity.core.reasoning import (
        apply_reasoning_to_request, discover_model_reasoning_capability,
    )
    capability = await asyncio.to_thread(discover_model_reasoning_capability, provider_name, model)
    if least_reasoning:
        efforts = getattr(capability, "supported_efforts", None) or []
        reasoning_effort = next((e for e in ("off", "none", "minimal", "low") if e in efforts), "auto")
    apply_reasoning_to_request(provider_name, model, reasoning_effort, kwargs, capability)
    if max_tokens:
        kwargs.setdefault("max_tokens", int(max_tokens))
    if provider_name == "anthropic":
        kwargs.setdefault("cache_control_injection_points", [dict(point) for point in ANTHROPIC_CACHE_POINTS])

    # Upstream retry with backoff for stalls, rate limits, and transient drops
    backoff = list(STREAM_BACKOFF_DELAYS) if retry else []
    total_attempts = len(backoff) + 1

    reasoning_window = None
    if first_token_timeout is None:
        if provider_name == "ollama" or _is_local_base_url(base_url):
            first_token_timeout = LOCAL_FIRST_TOKEN_TIMEOUT
        else:
            reasoning_window = _hidden_reasoning_window(provider_name, kwargs, capability)
            first_token_timeout = max(FIRST_TOKEN_TIMEOUT, reasoning_window or 0.0)
            if reasoning_window:
                log.info("stream_completion: reasoning is not streamed; allowing %.0fs of silence", first_token_timeout)

    for attempt in range(total_attempts):
        has_emitted_content = False
        open_tools: dict[int, str] = {}
        usage = None
        in_thinking = False
        response_stream = None

        try:
            # 1. Start acompletion stream
            try:
                rejections: List[BaseException] = []
                token = _rejections.set(rejections)
                try:
                    response_stream = await acompletion(**kwargs)
                finally:
                    _rejections.reset(token)
                if response_stream is None:
                    raise _rejection_error(rejections)
                if not hasattr(response_stream, "__aiter__"):
                    response_stream = None
                    raise ProviderRejectedError("The provider returned no response stream.", None)
            except Exception as e:
                msg = str(e).lower()[:_MESSAGE_LIMIT]
                status = _http_status(_exception_chain(e))
                text_counts = status is None or status < 500
                is_daily_quota = text_counts and (
                    "daily_limit_reached" in msg
                    or "quota_exceeded" in msg
                    or "free trial requests" in msg
                    or "daily limit" in msg
                    or "upgrade_url" in msg
                    or "sign in with github" in msg
                )
                is_auth_error = (
                    isinstance(e, (litellm.AuthenticationError, litellm.PermissionDeniedError))
                    or (status is None and (has_status_code(msg, "401") or has_status_code(msg, "403")))
                    or text_counts and any(k in msg for k in (
                        "missing credentials", "please pass an `api_key`", "please pass an api_key",
                        "invalid api key", "invalid_api_key", "unauthorized", "forbidden",
                        "no api key", "missing api key", "missing gemini api key"
                    ))
                )
                is_bad_request = (
                    isinstance(e, (litellm.BadRequestError, litellm.NotFoundError, litellm.ContextWindowExceededError, litellm.UnsupportedParamsError))
                    or _is_final_client_error(status)
                    or text_counts and any(k in msg for k in (
                        "context_length_exceeded", "maximum context length", "model not found", "does not exist"
                    ))
                )

                gateway_refused = provider_name == GATEWAY_PROVIDER and gateway_error(e, "quota_exceeded") is not None
                if (is_daily_quota or is_auth_error or is_bad_request or gateway_refused
                        or isinstance(e, ProviderRejectedError)
                        or gateway_model_unavailable(e, provider_name) or gateway_wait_is_long(e, provider_name)
                        or (_is_network_failure(_exception_chain(e)) and _is_local_base_url(base_url))):
                    log.info("Non-retryable provider error: %s (HTTP %s).", type(e).__name__, getattr(e, "status_code", "unknown"))
                    for event in _error_events(e, provider_name, model, has_images, secrets=(resolved.get("api_key"),)):
                        yield event
                    return

                stalled_while_reasoning = isinstance(e, ProviderStalledError) and reasoning_window is not None
                if attempt < len(backoff) and not stalled_while_reasoning:
                    hinted = _retry_hint(msg, _response_headers(_exception_chain(e)))
                    wait_s = min(max(hinted, 1.0), 30.0) if hinted is not None else backoff[attempt]
                    log.warning(
                        "Upstream call error (%s). Retrying in %.1fs (attempt %d/%d)...",
                        type(e).__name__, wait_s, attempt + 1, total_attempts
                    )
                    await asyncio.sleep(wait_s)
                    continue
                else:
                    log.error("Provider call failed after %d attempts: %s (HTTP %s).", attempt + 1, type(e).__name__, getattr(e, "status_code", "unknown"))
                    for event in _error_events(e, provider_name, model, has_images, secrets=(resolved.get("api_key"),),
                                               reasoning_hidden=stalled_while_reasoning):
                        yield event
                    return

            # 2. Watchdog: guard against upstream queue stall
            idle_window = (first_token_timeout,) if reasoning_window else ()
            response_stream = _first_token_guard(response_stream, first_token_timeout, *idle_window)

            # 3. Stream chunks
            async for chunk in response_stream:
                if not chunk.choices:
                    if hasattr(chunk, "usage") and chunk.usage:
                        from andromity.core.usage import normalize_usage
                        usage = normalize_usage(chunk.usage)
                    continue

                delta = chunk.choices[0].delta

                if getattr(delta, "tool_calls", None):
                    has_emitted_content = True
                    for tool_call in delta.tool_calls:
                        idx = getattr(tool_call, "index", 0) or 0
                        if tool_call.id:
                            if idx in open_tools:
                                yield ToolCallEnd(tool_id=open_tools[idx])
                            open_tools[idx] = tool_call.id
                            yield ToolCallStart(tool_name=tool_call.function.name, tool_id=tool_call.id)
                        if tool_call.function and getattr(tool_call.function, "arguments", None):
                            current_id = open_tools.get(idx)
                            if current_id:
                                yield ToolCallDelta(tool_id=current_id, args_json_chunk=tool_call.function.arguments)
                elif any(getattr(delta, attr, None) for attr in ["content", "thinking", "reasoning_content", "reasoning", "thought"]):
                    for attr in ["thinking", "reasoning_content", "reasoning", "thought"]:
                        val = getattr(delta, attr, None)
                        if val:
                            has_emitted_content = True
                            yield ThinkingDelta(text=val)
                            break

                    if getattr(delta, "content", None) and not open_tools:
                        text = delta.content
                        has_emitted_content = True
                        while text:
                            if "<think>" in text:
                                in_thinking = True
                                text = text.split("<think>", 1)[1]
                                continue
                            if "</think>" in text:
                                in_thinking = False
                                parts = text.split("</think>", 1)
                                if parts[0]:
                                    yield ThinkingDelta(text=parts[0])
                                text = parts[1] if len(parts) > 1 else ""
                                continue
                            if in_thinking:
                                yield ThinkingDelta(text=text)
                            else:
                                yield TextDelta(text=text)
                            break

                finish_reason = chunk.choices[0].finish_reason
                if finish_reason:
                    for tid in list(open_tools.values()):
                        yield ToolCallEnd(tool_id=tid)
                    open_tools.clear()

                if hasattr(chunk, "usage") and chunk.usage:
                    from andromity.core.usage import normalize_usage
                    usage = normalize_usage(chunk.usage)

            # Successful stream completion!
            yield Done(usage=usage)
            return

        except GeneratorExit:
            if response_stream is not None:
                await response_stream.aclose()
            raise
        except asyncio.CancelledError:
            log.info("stream_completion cancelled by user — closing provider stream")
            if response_stream is not None:
                await response_stream.aclose()
            for tid in list(open_tools.values()):
                try:
                    yield ToolCallEnd(tool_id=tid)
                except Exception:
                    pass
            raise
        except (ProviderStalledError, litellm.RateLimitError, Exception) as e:
            if response_stream is not None:
                await response_stream.aclose()

            msg = str(e).lower()[:_MESSAGE_LIMIT]
            status = _http_status(_exception_chain(e))
            is_non_retryable = (
                isinstance(e, (
                    litellm.AuthenticationError,
                    litellm.PermissionDeniedError,
                    litellm.BadRequestError,
                    litellm.NotFoundError,
                    litellm.ContextWindowExceededError,
                    litellm.UnsupportedParamsError,
                ))
                or _is_final_client_error(status)
                or (status is None and (has_status_code(msg, "401") or has_status_code(msg, "403")))
                or ((status is None or status < 500) and any(k in msg for k in (
                    "missing credentials", "please pass an `api_key`", "please pass an api_key",
                    "invalid api key", "invalid_api_key", "unauthorized", "forbidden",
                    "no api key", "missing api key",
                    "daily_limit_reached", "quota_exceeded", "free trial requests", "daily limit",
                    "context_length_exceeded", "maximum context length", "model not found"
                )))
                or (provider_name == GATEWAY_PROVIDER and gateway_error(e, "quota_exceeded") is not None)
            )

            stalled_while_reasoning = isinstance(e, ProviderStalledError) and reasoning_window is not None
            # If stalled or failed BEFORE emitting any tokens, retry with backoff ONLY for transient errors
            if (not has_emitted_content and not is_non_retryable and not stalled_while_reasoning
                    and attempt < len(backoff)):
                wait_s = backoff[attempt]
                log.warning(
                    "Upstream stalled or failed before emitting tokens (%s). Retrying in %.0fs (attempt %d/%d)...",
                    type(e).__name__, wait_s, attempt + 1, total_attempts
                )
                await asyncio.sleep(wait_s)
                continue

            log.error("Provider stream error: %s (HTTP %s).", type(e).__name__, getattr(e, "status_code", "unknown"))
            for event in _error_events(e, provider_name, model, has_images, usage, secrets=(resolved.get("api_key"),),
                                       reasoning_hidden=stalled_while_reasoning, streaming=True,
                                       answered=has_emitted_content):
                yield event
            return


def _is_final_client_error(status: Optional[int]) -> bool:
    """A 4xx other than 408 and 429 gets the same answer when the request is sent again."""
    return status is not None and 400 <= status <= 499 and status not in (408, 429)


def _error_events(e: Exception, provider_name: str, model: str, has_images: bool,
                  usage: Optional[Dict[str, Any]] = None, secrets: Iterable[Optional[str]] = (),
                  reasoning_hidden: bool = False, streaming: bool = False, answered: bool = False) -> List[StreamEvent]:
    """The card for a failed call and the Done event that ends the turn with its error type."""
    info = classify_error_info(e, provider=provider_name, model=model, has_images=has_images,
                               streaming=streaming, answered=answered)
    if isinstance(e, ProviderStalledError):
        text = _format_stall_text(provider_display_name(provider_name), model, e.timeout, reasoning_hidden)
    else:
        text = format_error_for_client(info)
    message = None if _no_reply(e) else _error_message(e, streaming, secrets)
    return [TextDelta(text=text), Done(usage=usage, outcome="error", error_type=info["type"], error_detail=info["detail"],
                                       error_message=message, error_status=_http_status(_exception_chain(e)),
                                       error_action=_clean_action(info.get("action")) or None)]


def _error_message(e: Exception, streaming: bool, secrets: Iterable[Optional[str]]) -> str:
    """The provider's words for a failure, never a client library's own error about reading them."""
    chain = _exception_chain(e)
    if streaming and _http_status(chain) is None and not _chain_body(chain) and any(isinstance(exc, ValueError) for exc in chain):
        return _UNREADABLE_REPLY
    return _without_client_notes(short_error_detail(e, secrets=secrets))


def _no_reply(e: BaseException) -> bool:
    """The request failed in transport, so there are no provider words to show."""
    chain = _exception_chain(e)
    if isinstance(e, ProviderStalledError):
        return True
    if _http_status(chain) is not None:
        return False
    return _is_network_failure(chain) or any(type(exc).__name__ in _TRANSPORT_TIMEOUTS for exc in chain)


def extract_clean_error_message(err_or_text: Any) -> str:
    """Extract a user-friendly error message from raw LiteLLM/provider exception strings.
    Strips raw python exception prefixes, extracts JSON error messages, and removes internal IDs."""
    import json
    import re

    raw = _bounded(str(err_or_text) if err_or_text is not None else "")
    raw = _ORIGINAL_EXCEPTION.split(raw, 1)[0] or raw
    if not raw:
        return ""
    if re.search(r"<(?:!doctype\s+html|html\b|head\b|body\b)", raw, re.IGNORECASE):
        return "The endpoint returned a web page instead of an API response. Check the provider base URL."

    # 1. Look for embedded JSON error payload (e.g. {"error": {"message": "..."}}), from the first "{"
    # to the last "}". Index slicing keeps this linear on long messages with unbalanced braces.
    json_start, json_end = raw.find("{"), raw.rfind("}")
    if 0 <= json_start < json_end:
        try:
            data = json.loads(raw[json_start:json_end + 1])
            if isinstance(data, dict):
                err_val = data.get("error")
                if isinstance(err_val, dict) and err_val.get("message"):
                    return str(err_val["message"]).strip()
                elif isinstance(err_val, str) and err_val.strip():
                    return err_val.strip()
                elif data.get("message") and isinstance(data["message"], str):
                    return data["message"].strip()
                elif data.get("detail") and isinstance(data["detail"], str):
                    return data["detail"].strip()
                elif _validation_text(data.get("detail")):
                    return _validation_text(data.get("detail"))
        except RecursionError:
            field = _MESSAGE_FIELD.search(raw, json_start)
            if field:
                try:
                    return str(json.loads(f'"{field.group(1)}"')).strip()
                except ValueError:
                    pass
        except Exception:
            pass

    # 2. Strip leading LiteLLM / Provider exception boilerplate
    cleaned = _strip_exception_prefixes(raw)

    # 3. Strip trailing raw JSON or user_id dumps
    json_start, json_end = cleaned.find("{"), cleaned.rfind("}")
    if 0 <= json_start < json_end:
        cleaned = (cleaned[:json_start] + cleaned[json_end + 1:]).strip()
    cleaned = re.sub(r'["\']user_id["\']\s*:\s*["\'][^"\']+["\']', '', cleaned, flags=re.IGNORECASE).strip()

    # 4. Strip leftover punctuation
    cleaned = cleaned.lstrip('- :').strip()

    lines = [line.strip() for line in cleaned.splitlines() if line.strip()]
    if lines:
        return lines[0]
    return _strip_exception_prefixes(raw) or raw.strip()


def _bounded(text: str) -> str:
    """At most _MESSAGE_LIMIT characters, without a word the cut would split."""
    if len(text) <= _MESSAGE_LIMIT:
        return text
    head = text[:_MESSAGE_LIMIT]
    if not text[_MESSAGE_LIMIT].isspace():
        words = head.rsplit(maxsplit=1)
        head = words[0] if len(words) > 1 else ""
    return head


def _said(body: Dict[str, Any]) -> str:
    """What an error body says: its message or detail, or the field errors of a validation reply."""
    for value in (body.get("message"), body.get("detail")):
        if isinstance(value, dict):
            value = value.get("message") or value.get("detail")
        if isinstance(value, str) and value.strip():
            return value
        fields = _validation_text(value)
        if fields:
            return fields
    return ""


def _validation_text(detail: Any) -> str:
    """The field errors of a validation reply, without the input values it may echo back."""
    if not isinstance(detail, list):
        return ""
    parts = []
    for item in detail[:3]:
        if not isinstance(item, dict) or not isinstance(item.get("msg"), str):
            continue
        loc = item.get("loc") if isinstance(item.get("loc"), list) else []
        field = ".".join(str(part) for part in loc if part != "body")
        parts.append(f"{field}: {item['msg']}" if field else item["msg"])
    return "; ".join(parts)


_CREDENTIAL_TEXT = re.compile(
    r"\bbearer\s+\S+"
    r"|\b(?:api[_-]?key|access[_-]?token|key|token|secret|password)=[^\s&\"',;]+"
    r"|\b(?:sk|pk|rk|gsk|xai|nvapi)[-_][A-Za-z0-9_\-]{8,}"
    r"|\bAIza[0-9A-Za-z_\-]{20,}"
    r"|\beyJ[A-Za-z0-9_\-]{10,}(?:\.[A-Za-z0-9_\-]+){1,2}"
    r"|\b(?=[A-Za-z_]*\d)[A-Za-z0-9_]{24,}\b"
    r"|(?<!\*)\*{3,}[A-Za-z0-9]{2,8}",
    re.IGNORECASE,
)
# No square brackets: the terminal app reads them as markup.
REDACTED = "•••"


def redact_credentials(text: str, secrets: Iterable[Optional[str]] = ()) -> str:
    """Remove the given secrets, any token that starts like one of them, and credential-like tokens."""
    text = text or ""
    for secret in secrets:
        if not isinstance(secret, str) or len(secret) < 6 or secret in _PLACEHOLDER_KEYS:
            continue
        if len(secret) >= 8:
            text = re.sub(re.escape(secret[:8]) + r"\S*", REDACTED, text)
        else:
            text = text.replace(secret, REDACTED)
    return _CREDENTIAL_TEXT.sub(REDACTED, text)


def short_error_detail(e: BaseException, limit: int = 160, secrets: Iterable[Optional[str]] = ()) -> str:
    """One line of the provider's own error text, without markup or credentials. Redacts before it truncates."""
    source = _said(_chain_body(_exception_chain(e))) or e
    text = redact_credentials(" ".join(extract_clean_error_message(source).split()), secrets)
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def http_status(e: BaseException) -> Optional[int]:
    """The HTTP status a provider answered with, when the error carries one."""
    status = getattr(e, "status_code", None)
    return status if isinstance(status, int) and not isinstance(status, bool) and 100 <= status <= 599 else None


GATEWAY_PROVIDER = "andromity"
ERROR_SOURCES = ("gateway", "provider", "local", "network")
ERROR_KINDS = ("4xx", "429", "5xx", "timeout", "conn", "other")

# Cards whose explanation is complete without the underlying error text. Only the gateway's typed
# errors produce them, and the gateway writes its messages for users.
QUIET_ERROR_TYPES = {
    "quota_exceeded", "service_busy", "service_unavailable", "model_unavailable",
    "sign_in_invalid", "gateway_auth_error", "access_denied",
}

_LOCAL_PROVIDERS = frozenset({"ollama", "lmstudio", "llamacpp"})
_PROVIDER_NAMES = {"lmstudio": "LM Studio", "llamacpp": "llama.cpp", "opencode": "OpenCode", "vllm": "vLLM"}
_IDENTIFIER = re.compile(r"[a-z0-9_]{1,64}")
_HTML_PAGE = re.compile(r"<(?:!doctype\s+html|html\b|head\b|body\b)", re.IGNORECASE)
_EXCEPTION_PREFIX = re.compile(r"^(?:litellm\.)?\w*(?:Error|Exception)\s*[-:]\s*|^Message:\s*", re.IGNORECASE)
_ORIGINAL_EXCEPTION = re.compile(r"(?<!\s)\s+Original exception:", re.IGNORECASE)
_MESSAGE_FIELD = re.compile(r'"message"\s*:\s*"((?:[^"\\]|\\.){1,2000})"')
_SSL_CONTEXT_NOTE = re.compile(r" ?ssl:(?:<[^>]{0,200}>|\S{1,200})")
_DETAIL_LIMIT = 400
_MESSAGE_LIMIT = 20000
_PLACEHOLDER_KEYS = frozenset({"anonymous_trial", "not-required"})

_TIMEOUT_ERRORS = frozenset({
    "Timeout", "APITimeoutError", "ReadTimeout", "WriteTimeout", "PoolTimeout", "TimeoutException",
    "TimeoutError", "SocketTimeoutError", "ServerTimeoutError", "ProviderStalledError",
})
# LiteLLM's own Timeout also wraps a provider's error event that merely says "timed out".
_TRANSPORT_TIMEOUTS = _TIMEOUT_ERRORS - {"Timeout", "ProviderStalledError"}
_HTTPX_NETWORK_ERRORS = frozenset({
    "ConnectError", "ConnectTimeout", "ReadError", "WriteError", "CloseError", "RemoteProtocolError",
    "NetworkError", "ProxyError", "UnsupportedProtocol",
})
_AIOHTTP_NETWORK_ERRORS = frozenset({
    "ServerDisconnectedError", "ClientOSError", "ClientConnectionResetError", "ClientProxyConnectionError",
    "ClientSSLError",
})

_NETWORK_PHRASES = (
    "connection error", "connection refused", "connection reset", "connection aborted", "failed to connect",
    "cannot connect to host", "could not connect", "unable to connect", "actively refused",
    "refused the network connection", "name or service not known", "nodename nor servname",
    "getaddrinfo failed", "name resolution", "network is unreachable", "no route to host", "broken pipe",
    "remote end closed connection", "server disconnected", "certificate verify failed", "ssl handshake",
)
_AUTH_PHRASES = (
    "unauthorized", "invalid api key", "invalid_api_key", "incorrect api key", "api key not valid",
    "api_key_invalid", "invalid x-api-key", "authentication error", "authenticationerror",
    "permission denied", "permissiondenied", "forbidden",
)
_MISSING_KEY_PHRASES = (
    "missing credentials", "please pass an `api_key`", "please pass an api_key", "no api key", "missing api key",
    "missing gemini api key",
)
_CREDIT_PHRASES = (
    "insufficient_quota", "insufficient quota", "insufficient credit", "insufficient balance",
    "insufficient funds", "requires more credits", "credit balance is too low", "out of credits",
    "payment required",
)
_RATE_PHRASES = (
    "rate limit", "ratelimit", "rate_limit", "too many requests", "resource_exhausted",
    "resource has been exhausted", "quota", "throttl", "daily limit", "daily_limit",
)
_DAILY_PHRASES = ("per day", "per-day", "perday", "daily", "(rpd)", "(tpd)")
_CONTEXT_PHRASES = (
    "context length", "maximum context", "token limit", "context_length_exceeded", "prompt is too long",
    "context window", "contextwindowexceeded",
)
_NOT_FOUND_PHRASES = ("notfound", "not found", "no endpoints found", "model_not_found", "does not exist")
_OUTAGE_PHRASES = (
    "service unavailable", "serviceunavailable", "service_unavailable", "bad gateway", "badgateway",
    "gateway timeout", "overloaded", "upstream error", "internal server error", "temporarily unavailable",
)
_OUTAGE_TYPES = frozenset({"overloaded_error", "server_error", "api_error", "service_unavailable"})
_RATE_CODES = frozenset({
    "rate_limit", "rate_limit_error", "rate_limit_exceeded", "resource_exhausted", "quota_exceeded",
    "too_many_requests", "daily_limit_reached",
})
_CREDIT_CODES = frozenset({"insufficient_quota", "insufficient_credits", "insufficient_balance", "payment_required"})
_DATA_POLICY_PHRASES = ("data policy", "guardrail restrictions")
_NO_TOOLS = re.compile(
    r"\bsupport tool use\b|\b(?:does not|doesn't|do not|don't) support (?:tools?\b(?! choice)|function[ -]?call)"
    r"|\b(?:tools are|tool use is|tool calling is|function calling is) not (?:supported|enabled)\b|enable-auto-tool-choice"
)
_RETIRED_PHRASES = (
    "not a valid model", "model not exist", "model_not_exist", "unknown model", "decommissioned",
    "model is no longer", "model has been deprecated", "model was deprecated",
)
_REGION_PHRASES = (
    "user location is not supported", "your location is not supported", "region, or territory not supported", "unsupported_country_region_territory",
    "not available in your region", "not available in your country", "not available in your location",
)
_DOWN_PHRASES = ("degraded function",)
_UNREADABLE_REPLY = "The provider's reply ended with an incomplete or unreadable event."
_MARKUP = re.compile(
    r"</?(?:!doctype|html|head|body|title|meta|link|style|script|div|span|p|br|hr|h[1-6]|center|pre|code|a|b|i|img|table|tr|td|ul|ol|li)"
    r"(?:\s[^<>]{0,500})?/?>", re.IGNORECASE)
_CLIENT_ADVICE = re.compile(r"Handle with `litellm\.\w{1,60}`\.?")
_NAMED_STATUSES = (
    (400, ("context_length_exceeded", "invalid_request", "invalid_request_error", "invalid_prompt")),
    (401, ("invalid_api_key", "authentication_error", "unauthorized")),
    (403, ("permission_error", "permission_denied", "forbidden")),
    (404, ("model_not_found", "not_found_error")),
)
_STALL_PHRASES = ("stalled", "watchdog", "first token", "timed out")
_SIGN_IN_PHRASES = ("sign in", "sign-in", "signin", "log in", "login", "authentication token", "expired")
_GATEWAY_CONTEXT_CODES = ("prompt_too_large", "payload_too_large", "context_length_exceeded")

_SVG = (
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" '
    'stroke-linecap="round" stroke-linejoin="round" style="margin-right:5px;vertical-align:-1px;">{}</svg>'
)
_ICON_RETRY = _SVG.format('<path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.19"/>')
_ICONS = {
    "retry-turn": _ICON_RETRY,
    "retry-without-image": _ICON_RETRY,
    "switch-model-flyout": _SVG.format('<path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/>'),
    "trigger-compact": _SVG.format(
        '<polyline points="4 14 10 14 10 20"></polyline><polyline points="20 10 14 10 14 4"></polyline>'
        '<line x1="14" y1="10" x2="21" y2="3"></line><line x1="3" y1="21" x2="10" y2="14"></line>'),
    "new-session": _SVG.format(
        '<line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line>'),
    "open-settings": _SVG.format(
        '<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 '
        '2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 '
        '19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 '
        '0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06'
        '.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 '
        '0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 '
        '0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>'),
    "open-account-login": _SVG.format(
        '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle>'),
    "use-without-sign-in": _SVG.format(
        '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline>'
        '<line x1="21" y1="12" x2="9" y2="12"></line>'),
}

_RETRY = ("retry-turn", "Retry Turn", "Retry this turn")
_SWITCH = ("switch-model-flyout", "Switch Model", "Choose another model")
_OWN_KEY = ("open-settings", "Use Your Own Key", "Use your own API key")
_NEW_SESSION = ("new-session", "New Session", "Start a new session")
_CHECK_KEY = ("open-settings", "Check API Key", "Open API keys in Settings")
_SIGN_IN = ("open-account-login", "Sign In", "Sign in with AgenticMarket")
_TUI_RETRY = "Type /retry to re-send this turn"
_TUI_SWITCH = "Press Ctrl+L to switch model"
_TUI_OWN_KEY = "Press Ctrl+E and add your own API key to skip shared limits"


def _actions_html(*buttons: Tuple[str, str, str]) -> str:
    """Card buttons as (data-action, label, tooltip); the first one is the primary button."""
    import html
    return "".join(
        f'<button class="{"btn-error-retry" if index == 0 else "btn-error-secondary"}" data-action="{action}" '
        f'title="{html.escape(tooltip)}">{_ICONS[action]}{html.escape(label)}</button>'
        for index, (action, label, tooltip) in enumerate(buttons)
    )


def _sentence(text: str) -> str:
    return text[:1].upper() + text[1:]


def _short_quote(text: str, limit: int = 180) -> str:
    """A provider's words, short enough for a card and without the final full stop."""
    text = " ".join(text.split())
    return (text[:limit - 3] + "..." if len(text) > limit else text).rstrip(". ")


def _provider_key(provider: str) -> str:
    return re.sub(r"[\s._-]+", "", (provider or "").strip().lower())


def _saved_connection(provider: str) -> Dict[str, Any]:
    try:
        saved = config.get_provider_config(provider)
    except Exception:
        return {}
    return saved if isinstance(saved, dict) else {}


def provider_display_name(provider: str) -> str:
    """How cards name a provider: the connection's own name, the preset's label, or its ID in title case."""
    provider = (provider or "").strip()
    if not provider:
        return "the provider"
    if provider.lower() == GATEWAY_PROVIDER:
        return "Andromity Cloud"
    label = str(_saved_connection(provider).get("display_name") or "").strip()
    if not label or label.lower() == provider.lower():
        from andromity.core.connections import PRESETS
        preset = PRESETS.get(provider.lower())
        label = preset[0] if preset else _PROVIDER_NAMES.get(_provider_key(provider), "")
    label = re.sub(r"\s*\([^)]*\)\s*$", "", label).strip()
    if not label:
        label = " ".join(part[:1].upper() + part[1:] for part in re.split(r"[\s_-]+", provider) if part)
    return label[:48]


def _is_local_provider(provider: str) -> bool:
    if _provider_key(provider) in _LOCAL_PROVIDERS:
        return True
    return _is_local_base_url(str(_saved_connection(provider).get("base_url") or ""))


def _server_address(provider: str) -> str:
    base_url = str(_saved_connection(provider).get("base_url") or "")
    if not base_url and _provider_key(provider) == "ollama":
        base_url = "http://localhost:11434"
    try:
        parts = urlsplit(base_url)
        host, port = parts.hostname, parts.port
    except ValueError:
        return ""
    if not host:
        return ""
    host = f"[{host}]" if ":" in host else host
    return f"{host}:{port}" if port else host


def _exception_chain(e: BaseException, limit: int = 8) -> List[BaseException]:
    """The error and the errors it was raised from, outermost first."""
    chain: List[BaseException] = []
    current: Optional[BaseException] = e
    while current is not None and len(chain) < limit and not any(current is seen for seen in chain):
        chain.append(current)
        current = current.__cause__ or current.__context__
    return chain


def _as_status(value: Any) -> Optional[int]:
    if isinstance(value, str) and value.strip().isdigit():
        value = int(value.strip())
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if 100 <= value <= 599 else None


def _without_client_notes(text: str) -> str:
    """The provider's words without the metadata, user id and advice LiteLLM adds behind them."""
    at = text.rfind(", Metadata:")
    return _CLIENT_ADVICE.sub("", text[:at] if at > 0 and "User ID:" in text[at:] else text).strip()


def _http_status(chain: List[BaseException]) -> Optional[int]:
    """The status of the provider's reply, or None when no reply arrived.

    LiteLLM reports connection failures and its own internal errors as 500, and client read timeouts
    as 408, so those two count only when the reply itself is in the chain.
    """
    for exc in chain:
        bases = {cls.__name__ for cls in type(exc).__mro__}
        from_litellm = (type(exc).__module__ or "").startswith("litellm")
        if "HTTPStatusError" in bases or ("APIStatusError" in bases and not from_litellm):
            status = _as_status(getattr(exc, "status_code", None)) or _as_status(
                getattr(getattr(exc, "response", None), "status_code", None))
            if status:
                return status
    status = _as_status(getattr(chain[0], "status_code", None))
    if status in (408, 500) and (type(chain[0]).__module__ or "").startswith("litellm"):
        return None
    return status


def _response_headers(chain: List[BaseException]) -> Dict[str, str]:
    for exc in chain:
        for raw in (getattr(exc, "litellm_response_headers", None),
                    getattr(getattr(exc, "response", None), "headers", None)):
            try:
                headers = {str(k).lower(): str(v) for k, v in dict(raw or {}).items()}
            except (TypeError, ValueError):
                continue
            if headers:
                return headers
    return {}


def _json_error_in_text(text: str) -> Dict[str, Any]:
    """The first JSON error object written into an error message, or an empty dict."""
    decoder = json.JSONDecoder()
    text = text[:20000]
    start = text.find("{")
    for _attempt in range(16):
        if start == -1:
            break
        try:
            data, _end = decoder.raw_decode(text, start)
        except (ValueError, RecursionError):
            data = None
        if isinstance(data, dict):
            error = data.get("error")
            if isinstance(error, dict):
                return error
            if isinstance(error, str) and error.strip():
                return {**{key: value for key, value in data.items() if key != "error"}, "message": error.strip()}
            if any(key in data for key in ("message", "type", "code", "detail")):
                return data
        start = text.find("{", start + 1)
    return {}


def _reply_body(chain: List[BaseException]) -> Dict[str, Any]:
    """The JSON object a provider replied with, for a client library that kept only the text of its `error`."""
    for exc in chain:
        try:
            data = json.loads(getattr(exc, "response").text[:_MESSAGE_LIMIT])
        except Exception:
            continue
        if isinstance(data, dict):
            return data
    return {}


def _chain_body(chain: List[BaseException]) -> Dict[str, Any]:
    """The parsed error body an HTTP client kept on the exception, which LiteLLM's message leaves out."""
    for exc in chain:
        body = getattr(exc, "body", None)
        inner = body.get("error") if isinstance(body, dict) else body
        if isinstance(inner, dict):
            return inner
        if isinstance(inner, str) and inner.strip() and not _HTML_PAGE.search(inner):
            return {**(body if isinstance(body, dict) else _reply_body(chain)), "message": inner.strip()}
        if isinstance(body, dict) and body:
            return body
    return {}


def _error_facts(e: BaseException) -> Dict[str, Any]:
    chain = _exception_chain(e)
    text = (str(e) or type(e).__name__)[:_MESSAGE_LIMIT]
    text_body = _json_error_in_text(text)
    return {
        "chain": chain,
        "text": text,
        "text_body": text_body,
        "body": text_body or _chain_body(chain),
        "headers": _response_headers(chain),
        "status": _http_status(chain),
    }


def _is_network_failure(chain: List[BaseException]) -> bool:
    """The request never got a reply: refused, reset, DNS, TLS or a dropped connection."""
    for exc in chain:
        if isinstance(exc, (ConnectionError, socket.gaierror, ssl.SSLError)):
            return True
        if isinstance(exc, OSError) and exc.errno in (errno.ENETUNREACH, errno.EHOSTUNREACH):
            return True
        name = type(exc).__name__
        module = type(exc).__module__ or ""
        if module.startswith(("httpx", "httpcore")) and name in _HTTPX_NETWORK_ERRORS:
            return True
        if module.startswith("aiohttp") and (name.startswith("ClientConnector") or name in _AIOHTTP_NETWORK_ERRORS):
            return True
        if module.startswith("openai") and name == "APIConnectionError":
            return True
    return False


def _identifier(value: Any) -> Optional[str]:
    text = value.strip().lower() if isinstance(value, str) else ""
    return text if _IDENTIFIER.fullmatch(text) else None


def _gateway_details(e: BaseException, facts: Dict[str, Any]) -> Dict[str, Any]:
    """What the gateway said about a failed request.

    The type and action come only from the gateway's own typed headers. Its message can carry a provider's words,
    and a stream can carry a provider's error event, so neither may choose the card or its action.
    """
    headers, body = facts["headers"], facts["body"]
    message = body.get("message") if isinstance(body.get("message"), str) else ""
    retry_after = None
    header_wait = headers.get("retry-after", "").strip()
    body_wait = body.get("retry_after")
    if header_wait.isdigit():
        retry_after = int(header_wait)
    elif isinstance(body_wait, (int, float)) and not isinstance(body_wait, bool) and math.isfinite(body_wait) and body_wait > 0:
        retry_after = int(min(body_wait, 86400))
    return {
        "type": _identifier(headers.get("x-andromity-error-type")),
        "code": _identifier(body.get("code")),
        "action": _identifier(headers.get("x-andromity-error-action")),
        "retry_after": retry_after,
        "message": message.strip() or extract_clean_error_message(e),
    }


def gateway_error(e: Exception, *types: str) -> Optional[Dict[str, Any]]:
    """The structured error the Andromity gateway sent, when its type is one of `types`.

    LiteLLM keeps only the message text and the response headers of a failed call. The type and action come from
    the gateway's typed headers; the wait from its headers, then its JSON body.
    """
    facts = _error_facts(e)
    details = _gateway_details(e, facts)
    if details["type"] not in types:
        return None
    error: Dict[str, Any] = {"type": details["type"], "message": details["message"]}
    if details["action"]:
        error["action"] = details["action"]
    if details["retry_after"] is not None:
        error["retry_after"] = details["retry_after"]
    return error


def _clean_action(value: Any) -> str:
    """A gateway action id reduced to lowercase letters and underscores, at most 40 characters."""
    return re.sub(r"[^a-z_]", "", value if isinstance(value, str) else "")[:40]


def gateway_model_unavailable(e: Exception, provider: str = GATEWAY_PROVIDER) -> Optional[Dict[str, Any]]:
    return gateway_error(e, "model_unavailable") if provider == GATEWAY_PROVIDER else None


def gateway_capacity_error(e: Exception, provider: str = "") -> Optional[Dict[str, Any]]:
    """Shared capacity is exhausted or unavailable. The gateway writes these messages for users."""
    if provider != GATEWAY_PROVIDER:
        return None
    error = gateway_error(e, "service_busy", "service_unavailable")
    if error is None or not isinstance(error.get("message"), str) or not error["message"].strip():
        return None
    return error


def gateway_wait_is_long(e: Exception, provider: str = GATEWAY_PROVIDER) -> bool:
    """Retrying in a few seconds cannot help when the gateway says capacity returns much later."""
    error = gateway_error(e, "service_busy") if provider == GATEWAY_PROVIDER else None
    if not error:
        return False
    wait = error.get("retry_after")
    return error.get("action") == "switch_model" or (isinstance(wait, (int, float)) and wait > 20)


def _timer_badge_html(text: str) -> str:
    import html
    return (
        '<div class="error-card-timer" style="display:inline-flex;align-items:center;gap:6px;font-size:11px;font-family:var(--font-mono,monospace);color:#10b981;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.22);padding:3px 9px;border-radius:4px;margin-top:8px;">'
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>'
        f'{html.escape(text)}'
        '</div>'
    )


def has_status_code(text: str, code: str) -> bool:
    """An HTTP status as a standalone number; request IDs and timestamps often contain "404" or "500"."""
    return re.search(rf"(?<![\w.-]){re.escape(code)}(?![\w-])", (text or "")[:_MESSAGE_LIMIT]) is not None


def redact_error_text(text: str, provider: str = "") -> str:
    """Error text with known key shapes, sign-in tokens and the connection's own key removed."""
    from andromity.telemetry import redact_secrets
    text = redact_secrets((text or "")[:_MESSAGE_LIMIT], REDACTED)
    try:
        key = config.get_api_key(provider) if provider and provider != GATEWAY_PROVIDER else None
    except Exception:
        key = None
    if isinstance(key, str) and len(key.strip()) >= 12 and key not in _PLACEHOLDER_KEYS:
        key = key.strip()
        text = text.replace(key, REDACTED)
        text = re.sub(re.escape(key[:10]) + r"[^\s\"'<>]*", REDACTED, text)
    return text


def _strip_exception_prefixes(text: str) -> str:
    text = (text or "").strip()
    for _attempt in range(8):
        stripped = _EXCEPTION_PREFIX.sub("", text, count=1).strip()
        if stripped == text:
            break
        text = stripped
    return text


def _retry_hint(text: str, headers: Dict[str, str]) -> Optional[float]:
    """The wait a reply asks for, from its Retry-After header in seconds or a "retry in Ns" phrase."""
    header_wait = headers.get("retry-after", "").strip()
    if re.fullmatch(r"\d{1,9}(?:\.\d{1,6})?", header_wait):
        return float(header_wait)
    match = re.search(r"(?:retry|try again) in (\d{1,9}(?:\.\d{1,6})?)\s*s\b", text, re.IGNORECASE)
    return float(match.group(1)) if match else None


def _retry_seconds(text: str, headers: Dict[str, str]) -> Optional[float]:
    seconds = _retry_hint(text, headers)
    return seconds if seconds and 0 < seconds <= 86400 else None


def _wait_phrase(seconds: float) -> str:
    if seconds < 120:
        return f"~{int(seconds)}s"
    if seconds < 7200:
        return f"~{round(seconds / 60)} min"
    return f"~{round(seconds / 3600)} h"


def _error_kind(status: Optional[int], network: bool, timed_out: bool) -> str:
    if network:
        return "conn"
    if timed_out:
        return "timeout"
    if status == 429:
        return "429"
    if status and 400 <= status <= 499:
        return "4xx"
    if status and 500 <= status <= 599:
        return "5xx"
    return "other"


def _upstream_message(body: Dict[str, Any]) -> str:
    """What the model's host said, which OpenRouter puts under metadata.raw next to "Provider returned error".

    Only a recognised error message or plain words count; markup, and JSON that may echo the request, do not.
    """
    metadata = body.get("metadata")
    raw = metadata.get("raw") if isinstance(metadata, dict) else None
    if isinstance(raw, str):
        inner = _json_error_in_text(raw)
        said = _said(inner) if inner else "" if raw.lstrip()[:1] in ("{", "[") else raw
    elif isinstance(raw, dict):
        error = raw.get("error")
        said = error if isinstance(error, str) else _said(error if isinstance(error, dict) else raw)
    else:
        return ""
    said = _bounded(said)
    return "" if _MARKUP.search(said) else redact_credentials(" ".join(said.split()))


def _no_saved_key(provider: str, status: Optional[int]) -> bool:
    """Whether a refusal comes from having no key. A custom endpoint may need none, so there only a 401 says so."""
    from andromity.core.connections import KEYLESS_PRESETS, PRESETS
    if status not in (401, 403) or not provider or provider in KEYLESS_PRESETS or _is_local_provider(provider):
        return False
    if status == 403 and provider not in PRESETS:
        return False
    try:
        return not config.get_api_key(provider)
    except Exception:
        return False


def classify_error_info(
    e: Exception,
    provider: str = "",
    model: str = "",
    has_images: bool = False,
    streaming: bool = False,
    answered: bool = False,
) -> dict:
    """Choose the card for a failed model call.

    For the built-in gateway the card follows the gateway's typed error, and only gateway cards talk
    about its limits and sign-in. Any other provider gets a card that names it, says in plain words
    what went wrong and shows the provider's own message, with secrets removed, as the details.

    `streaming` means the provider had accepted the request; `answered`, that part of the answer had arrived.
    """
    import html
    from datetime import datetime, timezone, timedelta
    from andromity.core.network_policy import AirgapBlockedError, AirgapFeatureOff

    facts = _error_facts(e)
    chain = facts["chain"]
    body = facts["body"]
    msg = facts["text"]
    low = msg.lower()
    status = facts["status"]
    names = {type(exc).__name__ for exc in chain}
    err_cls = type(e).__name__
    clean_msg = extract_clean_error_message(e)
    is_html = bool(_HTML_PAGE.search(msg))
    provider_id = (provider or "").strip().lower()
    gateway = provider_id == GATEWAY_PROVIDER
    local = not gateway and _is_local_provider(provider_id)
    name = provider_display_name(provider_id)
    name_html = html.escape(name)
    disp_model = model or "the selected model"

    def has_code(*codes: str) -> bool:
        return any(has_status_code(msg, code) for code in codes)

    def mentions(phrases: Tuple[str, ...]) -> bool:
        return any(phrase in low for phrase in phrases)

    body_message = body.get("message") if isinstance(body.get("message"), str) else ""
    if not body_message and isinstance(body.get("detail"), str):
        body_message = body["detail"]
    host_message = "" if gateway else _upstream_message(body)
    # The provider's own sentence, without fields that can echo the request.
    reason = (f"{body_message}\n{host_message}".strip().lower() or low).replace("`", "")
    refused = status is None or status in (400, 403, 404, 405, 409, 410, 422, 451)

    def refuses_for(phrases: Tuple[str, ...]) -> bool:
        return refused and not gateway and any(phrase in reason for phrase in phrases)

    is_vision = status not in (401, 402, 429) and (
        has_images
        or any(k in low for k in ("image", "vision", "multimodal", "modality", "does not support image"))
    ) and (any(k in low for k in ("image", "vision", "multimodal", "modality", "support", "payload")) or has_code("400"))

    network = _is_network_failure(chain) or (status is None and mentions(_NETWORK_PHRASES))
    server_error = status is not None and status >= 500
    timed_out = not network and not server_error and (
        status == 408 or bool(names & _TIMEOUT_ERRORS) or mentions(_STALL_PHRASES))
    no_status = status is None
    client_error = status is not None and 400 <= status <= 499
    body_codes = (_identifier(body.get("type")), _identifier(body.get("code")))
    is_data_policy = refuses_for(_DATA_POLICY_PHRASES)
    is_no_tools = refused and not gateway and _NO_TOOLS.search(reason) is not None
    is_region = refuses_for(_REGION_PHRASES)
    is_not_found = not server_error and (
        status in (404, 410) or "NotFoundError" in names or mentions(_NOT_FOUND_PHRASES)
        or refuses_for(_RETIRED_PHRASES)
        or (no_status and has_code("404") and ("model" in low or "endpoint" in low))
    )
    is_auth = status in (401, 403) or (no_status and (
        bool(names & {"AuthenticationError", "PermissionDeniedError"}) or has_code("401", "403")
        or mentions(_AUTH_PHRASES) or mentions(_MISSING_KEY_PHRASES)
    )) or (status == 400 and (mentions(_AUTH_PHRASES) or mentions(_MISSING_KEY_PHRASES)))
    is_credits = not gateway and (
        status == 402 or bool(set(body_codes) & _CREDIT_CODES)
        or ((no_status or client_error) and mentions(_CREDIT_PHRASES))
    )
    is_rate = status == 429 or bool(set(body_codes) & _RATE_CODES) or (no_status and (
        "RateLimitError" in names or has_code("429") or mentions(_RATE_PHRASES)))
    is_context = not server_error and (
        mentions(_CONTEXT_PHRASES) or "ContextWindowExceededError" in names or "context_length_exceeded" in body_codes)
    is_outage = (status is not None and 500 <= status <= 504) or ((status is None or server_error) and (
        _identifier(body.get("type")) in _OUTAGE_TYPES
        or bool(names & {"ServiceUnavailableError", "BadGatewayError"}) or mentions(_OUTAGE_PHRASES))) or refuses_for(_DOWN_PHRASES)

    detail_text = host_message or body_message.strip() or _strip_exception_prefixes(clean_msg)
    detail_text = _without_client_notes(detail_text).strip()
    if streaming and no_status and not body and any(isinstance(exc, ValueError) for exc in chain):
        detail_text = _UNREADABLE_REPLY
    if not detail_text:
        detail_text = msg.strip().splitlines()[0] if msg.strip() else err_cls
    detail_text = _SSL_CONTEXT_NOTE.sub("", re.sub(r"\bof \d+ (?:requests|turns)\b", "", detail_text[:4000]))
    detail_text = redact_error_text(detail_text, provider_id).strip()

    timer_text = ""
    timer_html = ""
    action: Optional[str] = None
    gateway_card: Optional[str] = None
    g_type: Optional[str] = None
    g_message = ""
    g_wait: Optional[int] = None
    is_airgap = any(isinstance(exc, (AirgapFeatureOff, AirgapBlockedError)) for exc in chain) or (
        no_status and not body and "air-gap mode" in low)

    if gateway and not is_airgap:
        details = _gateway_details(e, facts)
        g_type, g_code = details["type"], details["code"]
        g_message, g_wait, action = details["message"], details["retry_after"], details["action"]
        if g_type in ("model_unavailable", "service_busy", "quota_exceeded", "access_denied"):
            gateway_card = g_type
        elif g_type == "service_unavailable":
            gateway_card = "trouble"
        elif g_type == "authentication_error":
            gateway_card = "gateway_auth" if g_code == "invalid_key" else "sign_in"
        elif g_type is not None:
            is_auth = is_outage = False
            is_rate = g_type in _RATE_CODES
            if g_type == "invalid_request_error" and g_code in _GATEWAY_CONTEXT_CODES:
                is_context = True
        elif streaming and no_status:
            # Words inside a stream can be a provider's, so they decide nothing.
            is_auth = is_rate = is_context = is_not_found = is_outage = is_vision = False
            network = _is_network_failure(chain)
            timed_out = not network and bool(names & (_TRANSPORT_TIMEOUTS | {"ProviderStalledError"}))
        elif not network:
            if server_error:
                gateway_card = "trouble"
            elif is_auth:
                if mentions(_SIGN_IN_PHRASES):
                    gateway_card = "sign_in"
                elif status == 403 and "blocked" in low:
                    gateway_card = "access_denied"
                else:
                    gateway_card = "gateway_auth"
            elif is_outage:
                gateway_card = "trouble"
    typed_message = g_message.strip() if g_type and not is_html else ""

    if is_airgap:
        err_type = "airgap"
        badge = "AIR-GAP MODE"
        title = "Blocked by Air-gap Mode"
        desc_text = clean_msg if "air-gap mode" in clean_msg.lower() else msg
        desc_html = html.escape(desc_text)
        actions_html = (
            f'<button class="btn-error-retry" data-action="open-model-hub" title="Pick a model that runs on this machine">'
            f'{_ICONS["open-settings"]}Choose a local model</button>'
        )
        actions_tui = ["Press Ctrl+L and choose a local model, such as one served by Ollama"]
    elif gateway_card == "model_unavailable":
        needs_sign_in = action == "sign_in"
        err_type = "model_unavailable"
        badge = "SIGN IN REQUIRED" if needs_sign_in else "MODEL UNAVAILABLE"
        title = "Sign in to use this model" if needs_sign_in else "Model Not Available"
        desc_text = typed_message or "This model isn't available right now. Switch to another model."
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(*((_SIGN_IN, _SWITCH) if needs_sign_in else (_SWITCH,)))
        actions_tui = (
            ["Sign in with AgenticMarket from the Andromity VS Code extension"] if needs_sign_in else []
        ) + [_TUI_SWITCH]
    elif gateway_card in ("service_busy", "trouble"):
        busy = gateway_card == "service_busy"
        err_type = "service_busy" if busy else "service_unavailable"
        badge = "HIGH DEMAND" if busy else "UNAVAILABLE"
        title = "Andromity is busy right now" if busy else "Andromity Cloud is having trouble right now"
        desc_text = typed_message or "Try again in a moment."
        if isinstance(g_wait, int) and 0 < g_wait <= 86400:
            if g_wait <= 90:
                timer_text = "Expected back in about a minute"
            else:
                back_at = datetime.now().astimezone() + timedelta(seconds=float(g_wait))
                timer_text = f"Expected back around {back_at.strftime('%H:%M')} your time"
            timer_html = _timer_badge_html(timer_text)
        desc_html = f"<div>{html.escape(desc_text)}</div>{timer_html}"
        retry_first = action == "retry" if busy else action != "switch_model"
        actions_html = _actions_html(*((_RETRY, _SWITCH) if retry_first else (_SWITCH, _RETRY)), _OWN_KEY)
        actions_tui = (
            ["Wait a minute and type /retry", _TUI_SWITCH] if retry_first
            else [_TUI_SWITCH, "Wait and type /retry later"]
        ) + [_TUI_OWN_KEY]
    elif gateway_card == "quota_exceeded":
        now = datetime.now(timezone.utc)
        tomorrow = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
        secs = int((tomorrow - now).total_seconds())
        h = max(0, secs // 3600)
        m = max(0, (secs % 3600) // 60)
        timer_text = f"Quota resets in {h}h {m}m (00:00 UTC)"
        timer_html = _timer_badge_html(timer_text)
        err_type = "quota_exceeded"
        badge = "QUOTA LIMIT"
        title = "Daily Limit Reached"
        is_authed = bool(config.get_api_key("andromity") or config.get("default", "user_email", "") or config.get("user", "token", ""))
        if is_authed:
            desc_text = (
                "You have used today's Andromity Cloud requests. "
                "Add your own API key in Settings to keep going, or try again after the reset."
            )
            actions_html = _actions_html(
                ("open-settings", "Open Settings", "Add your own API key"),
                ("switch-model-flyout", "Switch Model", "Switch to an alternate model"),
            )
            actions_tui = [
                "Press Ctrl+E to open Settings and add your own API key",
                _TUI_SWITCH,
            ]
        else:
            desc_text = (
                "You have used today's free Andromity Cloud requests. "
                "Sign in with your AgenticMarket account, or add your own API key in Settings."
            )
            actions_html = _actions_html(
                _SIGN_IN,
                ("open-settings", "Open Settings", "Add your own API key"),
                ("switch-model-flyout", "Switch Model", "Switch to an alternate model"),
            )
            actions_tui = [
                "Sign in with AgenticMarket from the Andromity VS Code extension",
                "Press Ctrl+E to open Settings and add your own API key",
            ]
        desc_html = f"<div>{desc_text}</div>{timer_html}"
    elif gateway_card == "sign_in":
        err_type = "sign_in_invalid"
        badge = "SIGN IN REQUIRED"
        title = "Your Andromity sign-in isn't valid anymore"
        desc_text = "Sign in again, or keep using Andromity without signing in."
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(
            ("open-account-login", "Sign in again", "Sign in with AgenticMarket again"),
            ("use-without-sign-in", "Use without signing in", "Sign out and retry this turn without an account"),
        )
        actions_tui = [
            "Sign in again from the Andromity VS Code extension",
            "Or sign out there to keep using Andromity without an account, then type /retry",
        ]
    elif gateway_card == "gateway_auth":
        err_type = "gateway_auth_error"
        badge = "UNAVAILABLE"
        title = "Andromity Cloud couldn't verify this request"
        desc_text = "This is a problem on Andromity's side, not with your account or API key. Try again later."
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_RETRY, _OWN_KEY)
        actions_tui = ["Try again later with /retry", _TUI_OWN_KEY]
    elif gateway_card == "access_denied":
        err_type = "access_denied"
        badge = "ACCESS DENIED"
        title = "Andromity Cloud blocked this request"
        desc_text = typed_message or "Requests from this network are blocked. Use your own API key or a local model instead."
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_OWN_KEY, _SWITCH)
        actions_tui = ["Press Ctrl+E and add your own API key", "Press Ctrl+L to choose a local model"]
    elif is_html and is_not_found:
        err_type = "endpoint_not_found"
        badge = "INVALID ENDPOINT"
        title = "API Endpoint Not Found"
        desc_text = "The provider returned an HTML 404 page. Check the base URL in Settings; OpenAI-compatible connections use the API root (for example, https://your-provider/v1), without /chat/completions."
        desc_html = html.escape(desc_text)
        actions_html = (
            f'<button class="btn-error-retry" data-action="open-settings" title="Correct the provider base URL">'
            f'{_ICONS["open-settings"]}Open Settings</button>'
        )
        actions_tui = ["Open Settings and correct the provider base URL"]
    elif is_data_policy:
        err_type = "data_policy"
        badge = "PRIVACY SETTINGS"
        title = f"Your {name} privacy settings exclude this model"
        where = " at openrouter.ai/settings/privacy" if provider_id == "openrouter" else ""
        desc_text = _sentence(
            f"{name} has no host for {disp_model} that fits your account's data policy. "
            f"Change the policy{where}, or pick another model."
        )
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_SWITCH, _RETRY)
        actions_tui = [_TUI_SWITCH, f"Change your data policy{where}, then type /retry"]
    elif is_no_tools:
        err_type = "tools_unsupported"
        badge = "NO TOOL SUPPORT"
        title = "This model can't use tools"
        desc_text = (
            f"Andromity needs tools to read files, edit and run commands, and {disp_model} can't use them at {name}. "
            "Pick another model."
        )
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_SWITCH)
        actions_tui = [_TUI_SWITCH]
    elif is_region:
        err_type = "region_unsupported"
        badge = "REGION"
        title = f"{_sentence(name)} doesn't serve your region"
        desc_text = _sentence(
            f"{name} says it doesn't offer {disp_model} where you are. Pick a model from another provider."
        )
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_SWITCH)
        actions_tui = [_TUI_SWITCH]
    elif is_vision:
        err_type = "vision_unsupported"
        badge = "IMAGE NOT SUPPORTED"
        title = "Model Does Not Support Images"
        desc_text = (
            f"The model '{disp_model}' does not support image inputs. "
            "Switch to a vision-capable model (e.g. Claude 3.7 Sonnet, GPT-4o, Gemini 2.0 Flash) or retry with text only."
        )
        desc_html = (
            f"The model <strong>{html.escape(disp_model)}</strong> does not support image inputs. "
            "Switch to a vision-capable model (e.g. Claude 3.7 Sonnet, GPT-4o, Gemini 2.0 Flash) or retry with text only."
        )
        actions_html = (
            f'<button class="btn-error-retry" data-action="retry-without-image" title="Retry prompt with image removed">'
            f'{_ICON_RETRY}Retry without Image</button>'
            f'<button class="btn-error-secondary" data-action="switch-model-flyout" title="Choose a vision-capable model">'
            f'{_ICONS["switch-model-flyout"]}Switch Model</button>'
        )
        actions_tui = [
            "Retry prompt without image attachments",
            "Press Ctrl+L or type /model to switch to a vision model (e.g. Claude 3.7 Sonnet, GPT-4o)",
        ]
    elif network and local and not answered:
        err_type = "ollama_offline"
        badge = "OFFLINE"
        address = _server_address(provider_id)
        where = f" at {address}" if address else ""
        if _provider_key(provider_id) == "ollama":
            title = "Local Ollama Not Running"
            desc_text = f"Could not connect to local Ollama{where}. Make sure the Ollama service is running ('ollama serve')."
            desc_html = (
                f"Could not connect to local Ollama{html.escape(where)}. "
                "Make sure the Ollama service is running (<code>ollama serve</code>)."
            )
            actions_tui = ["Run 'ollama serve' in a terminal, then type /retry", _TUI_SWITCH]
        else:
            title = f"{name} isn't running"
            desc_text = f"Could not connect to {name}{where}. Start the local model server, then retry."
            desc_html = f"Could not connect to <strong>{name_html}</strong>{html.escape(where)}. Start the local model server, then retry."
            actions_tui = [f"Start {name}, then type /retry", _TUI_SWITCH]
        actions_html = _actions_html(_RETRY, _SWITCH)
    elif network and local:
        err_type = "stream_interrupted"
        badge = "CUT OFF"
        title = f"{_sentence(name)} stopped in the middle of its answer"
        desc_text = f"The connection to {name} ended early. Check that it is still running and has enough memory, then retry."
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_RETRY, _SWITCH)
        actions_tui = [_TUI_RETRY, _TUI_SWITCH]
    elif network:
        err_type = "network_error"
        badge = "CONNECTION"
        title = f"Couldn't reach {name}"
        checks = "your internet connection, VPN or proxy"
        if not gateway and _saved_connection(provider_id).get("base_url"):
            checks += ", and the connection's base URL in Settings"
        if answered:
            title = f"Lost the connection to {name}"
            desc_text = f"The connection to {name} dropped in the middle of the answer. Check {checks}, then retry."
            desc_html = html.escape(desc_text)
        else:
            desc_text = f"Couldn't connect to {name}. Check {checks}, then retry."
            desc_html = f"Couldn't connect to <strong>{name_html}</strong>. Check {html.escape(checks)}, then retry."
        actions_html = _actions_html(_RETRY, _SWITCH)
        actions_tui = ["Check your connection, then type /retry", _TUI_SWITCH]
    elif is_auth:
        err_type = "auth_error"
        badge = "AUTHENTICATION"
        if mentions(_MISSING_KEY_PHRASES) or _no_saved_key(provider_id, status):
            title = f"No API key for {name}"
            desc_text = f"Add your API key for {name} under API keys in Settings."
        elif status == 403 or "PermissionDeniedError" in names:
            title = f"Request refused by {name}"
            desc_text = _sentence(
                f"{name} refused this request. Your key may not have access to {disp_model}. "
                "Check the key under API keys in Settings, or pick another model."
            )
        else:
            title = f"API key rejected by {name}"
            desc_text = _sentence(
                f"{name} didn't accept your API key. Check it under API keys in Settings; "
                "it may be mistyped, revoked or expired."
            )
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_CHECK_KEY, _SWITCH)
        actions_tui = [f"Press Ctrl+E and check your API key for {name} under API keys", _TUI_SWITCH]
    elif is_credits:
        err_type = "insufficient_credits"
        badge = "CREDITS"
        title = f"Out of credits at {name}"
        desc_text = _sentence(
            f"{name} says your account doesn't have enough credits for this request. "
            "Add credits there, or pick another model."
        )
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_SWITCH, _RETRY)
        actions_tui = [_TUI_SWITCH, f"Add credits at {name}, then type /retry"]
    elif is_rate:
        err_type = "rate_limit"
        badge = "RATE LIMIT"
        wait = g_wait or _retry_seconds(msg, facts["headers"])
        retry_hint = f" (wait {_wait_phrase(wait)})" if wait else ""
        if not gateway and mentions(_DAILY_PHRASES):
            title = f"Daily limit reached at {name}"
            desc_text = _sentence(
                f"{name} won't take more requests from your key until its daily limit resets{retry_hint}. "
                "Wait for the reset, add credits or upgrade your plan there, or pick another model."
            )
            actions_html = _actions_html(_SWITCH, _RETRY)
            actions_tui = [_TUI_SWITCH, "Type /retry once the limit resets"]
        else:
            title = f"Rate limit at {name}"
            desc_text = _sentence(
                f"{name} is limiting requests right now{retry_hint}. Wait a moment and retry, or pick another model."
            )
            actions_html = _actions_html(_RETRY, _SWITCH)
            actions_tui = ["Wait a moment and type /retry", _TUI_SWITCH]
        desc_html = html.escape(desc_text)
    elif is_context:
        err_type = "context_exceeded"
        badge = "CONTEXT LIMIT"
        title = "Context Window Limit Reached"
        desc_text = (
            f"This conversation has reached the context limit for '{disp_model}'. "
            "Compact the conversation to preserve key details, or start a fresh session."
        )
        desc_html = (
            f"This conversation has reached the context limit for <strong>{html.escape(disp_model)}</strong>. "
            "Compact the conversation to preserve key details, or start a fresh session."
        )
        actions_html = _actions_html(
            ("trigger-compact", "Compact Context", "Compact previous context"),
            _NEW_SESSION,
        )
        actions_tui = [
            "Type /compact to summarize context",
            "Press Ctrl+N to start a fresh session",
        ]
    elif is_not_found:
        err_type = "model_not_found"
        badge = "NOT FOUND"
        title = "Model Not Available" if gateway else f"Model not found at {name}"
        model_label = f"'{model}'" if model else "this model"
        if local:
            desc_text = f"{name} doesn't have {model_label}. Download or load it there, or pick another model."
        elif gateway:
            desc_text = f"{name} doesn't offer {model_label}. Pick another model."
        else:
            desc_text = _sentence(f"{name} doesn't offer {model_label}, or your key can't use it. Pick another model.")
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_SWITCH, _RETRY)
        actions_tui = [_TUI_SWITCH, _TUI_RETRY]
    elif timed_out:
        err_type = "timeout"
        badge = "TIMED OUT"
        title = f"Timed out waiting for {name}"
        desc_text = _sentence(
            f"{name} sent no response for {disp_model} in time. It may be overloaded. Retry, or pick another model."
        )
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_RETRY, _SWITCH)
        actions_tui = [_TUI_RETRY, "Press Ctrl+L to switch to another model"]
    elif is_outage:
        err_type = "provider_unavailable"
        badge = "SERVICE DISRUPTED"
        title = f"Service disruption at {name}"
        code = f" (HTTP {status})" if server_error else ""
        desc_text = _sentence(
            f"{name} had a problem on its side{code}. This usually clears up quickly. "
            "Retry in a moment, or pick another model."
        )
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_RETRY, _SWITCH)
        actions_tui = [_TUI_RETRY, "Press Ctrl+L to switch to another provider or model"]
    elif client_error:
        err_type = "request_rejected"
        badge = "REJECTED"
        title = f"{_sentence(name)} rejected this request"
        said = _short_quote(detail_text or err_cls)
        desc_text = (
            f"{_sentence(name)}: {said}. The same request will most likely be rejected again. "
            "Pick another model, or start a new session if this one keeps failing."
        )
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_SWITCH, _NEW_SESSION, _RETRY)
        actions_tui = [_TUI_SWITCH, "Press Ctrl+N to start a fresh session", _TUI_RETRY]
    elif streaming and no_status:
        err_type = "stream_interrupted"
        badge = "CUT OFF"
        title = "The answer was cut off" if answered else f"{_sentence(name)} stopped before answering"
        desc_text = (
            f"{_sentence(name)} stopped in the middle of its answer. " if answered
            else f"{_sentence(name)} accepted the request, then ended it without an answer. "
        ) + "This is usually temporary. Retry, or pick another model."
        desc_html = html.escape(desc_text)
        actions_html = _actions_html(_RETRY, _SWITCH)
        actions_tui = [_TUI_RETRY, _TUI_SWITCH]
    else:
        err_type = "generic"
        badge = "ERROR"
        title = "Turn Interrupted"
        user_err_msg = _short_quote(detail_text or err_cls)
        desc_text = f"{_sentence(name)}: {user_err_msg}. Retry to re-send this turn."
        desc_html = (
            f"<strong>{html.escape(_sentence(name))}</strong>: {html.escape(user_err_msg)}. "
            "Click Retry to re-send this turn."
        )
        actions_html = _actions_html(_RETRY, _SWITCH)
        actions_tui = [_TUI_SWITCH]

    if is_html:
        raw_preview = "HTML response received instead of an API response."
    else:
        raw_preview = detail_text[:_DETAIL_LIMIT] + ("..." if len(detail_text) > _DETAIL_LIMIT else "")

    if network:
        source = "local" if local else "network"
    else:
        source = "gateway" if gateway else "local" if local else "provider"
    kind = _error_kind(status, network, timed_out)

    return {
        "type": err_type,
        "badge": badge,
        "title": title,
        "desc_text": redact_error_text(desc_text, provider_id),
        "desc_html": redact_error_text(desc_html, provider_id),
        "timer_text": timer_text,
        "timer_html": timer_html,
        "actions_html": actions_html,
        "actions_tui": actions_tui,
        "raw_preview": raw_preview,
        "err_cls": err_cls,
        "action": action or "",
        "source": source,
        "kind": kind,
        "detail": f"{source}_{kind}",
    }


def format_error_html(info: dict) -> str:
    """Format classified error as an interactive HTML card for webviews (e.g. VS Code extension)."""
    import html
    icon_alert = '<span class="error-header-icon"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg></span>'

    details_block = ""
    if info["type"] not in QUIET_ERROR_TYPES and info.get("raw_preview"):
        raw_esc = html.escape(info["raw_preview"])
        details_block = (
            f'  <details class="error-details">\n'
            f'    <summary>Technical Details ({info["err_cls"]})</summary>\n'
            f'    <pre class="error-code"><code>{raw_esc}</code></pre>\n'
            f'  </details>\n'
        )

    action = _clean_action(info.get("action"))
    action_attr = f' data-error-action="{action}"' if action else ""
    return (
        f'\n<div class="andromity-error-card" data-error-type="{info["type"]}"{action_attr} data-retryable="true">\n'
        f'  <div class="error-card-header">\n'
        f'    <div class="error-header-left">\n'
        f'      {icon_alert}\n'
        f'      <span class="error-badge">{html.escape(info["badge"], quote=False)}</span>\n'
        f'      <span class="error-title">{html.escape(info["title"], quote=False)}</span>\n'
        f'    </div>\n'
        f'  </div>\n'
        f'  <div class="error-card-body">{info["desc_html"]}</div>\n'
        f'{details_block}'
        f'  <div class="error-card-actions">\n'
        f'    {info["actions_html"]}\n'
        f'  </div>\n'
        f'</div>\n'
    )


def format_error_terminal(info: dict) -> str:
    """Format classified error as clean, beautiful Markdown blockquotes for terminal TUI and CLI.

    Zero HTML tags, zero raw <button> or <svg> elements.
    """
    badge = info["badge"]
    title = info["title"]
    desc = info["desc_text"]
    timer = info.get("timer_text", "")
    actions = info.get("actions_tui", [])
    raw_preview = info.get("raw_preview", "")
    err_cls = info.get("err_cls", "")
    err_type = info.get("type", "")

    lines = [
        f"> **[{badge}] {title}**",
        ">",
        f"> {desc}",
    ]
    if timer:
        lines.extend([
            ">",
            f"> ⏱ **{timer}**",
        ])
    if actions:
        lines.extend([
            ">",
            "> **Actions:**",
        ])
        for act in actions:
            lines.append(f"> • {act}")

    if err_type not in QUIET_ERROR_TYPES and raw_preview:
        clean_prev = raw_preview.replace("\n", " ")[:200]
        lines.extend([
            ">",
            f"> *Details ({err_cls}): {clean_prev}*",
        ])

    return "\n" + "\n".join(lines) + "\n"


def classify_and_format_error(
    e: Exception,
    provider: str = "",
    model: str = "",
    has_images: bool = False,
    output_format: str = "auto",
) -> str:
    """Classify an LLM/gateway error and format it for the appropriate frontend.

    - Under VS Code server (ANDROMITY_CLIENT="server") or pytest: outputs HTML card.
    - Under TUI or CLI: outputs clean, tag-free terminal Markdown.
    """
    info = classify_error_info(e, provider=provider, model=model, has_images=has_images)
    return format_error_for_client(info, output_format)


def format_error_for_client(info: dict, output_format: str = "auto") -> str:
    if output_format == "html":
        return format_error_html(info)
    if output_format in ("terminal", "text", "markdown", "cli"):
        return format_error_terminal(info)

    # Auto-detection:
    # VS Code daemon (ANDROMITY_CLIENT in "server", "vscode") or pytest expects HTML cards
    client_env = (os.environ.get("ANDROMITY_CLIENT") or "").lower()
    if client_env in ("server", "vscode") or os.environ.get("PYTEST_CURRENT_TEST"):
        return format_error_html(info)

    # TUI, CLI, and standalone callers receive terminal markdown
    return format_error_terminal(info)


def _format_error_text(e: Exception) -> str:
    return classify_and_format_error(e)


def _handle_rate_limit(e: Exception) -> TextDelta:
    return TextDelta(text=classify_and_format_error(e))


