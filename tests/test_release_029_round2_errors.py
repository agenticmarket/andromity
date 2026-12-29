"""Second round of attempts to break the cards for failed model calls.

A local server answers the real LiteLLM client. Each saved connection looks remote to the product, and only the
request itself is pointed at the local server.
"""
import http.server
import json
import os
import socket
import threading
import time

os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")

import httpx
import litellm
import pytest

import andromity.core.provider as provider
import andromity.core.reasoning as reasoning
from andromity.config import config
from andromity.core.airgap_guard import AirgapBlockedError
from andromity.core.effort import get_model_reasoning_capability
from andromity.core.events import Done, TextDelta
from andromity.core.provider import classify_error_info, stream_completion

KEY = "Zx9Kq2Lm8Np4Rt6Vw1Yb3Cd5Fg7Hj0As"
REMOTE = "https://llm.acme.example/v1"


class _Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        pass


class _Endpoint:
    def __init__(self):
        self.reply = None
        endpoint = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_POST(self):
                self.rfile.read(int(self.headers.get("Content-Length", 0)))
                try:
                    endpoint.reply(self)
                except OSError:
                    pass
                self.close_connection = True

            def log_message(self, *args):
                pass

        self.server = _Server(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/v1"

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def _http(status, body):
    payload = json.dumps(body).encode()

    def reply(handler):
        handler.send_response(status)
        handler.send_header("Content-Type", "application/json")
        handler.send_header("Content-Length", str(len(payload)))
        handler.send_header("Connection", "close")
        handler.send_header("x-should-retry", "false")
        handler.end_headers()
        handler.wfile.write(payload)
    return reply


def _error(status, message):
    return _http(status, {"error": {"message": message, "code": status}})


def _response(status):
    return httpx.Response(status, request=httpx.Request("POST", REMOTE))


def _chunk(**extra):
    return {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "m",
            "choices": [{"index": 0, "delta": {}, "finish_reason": None}], **extra}


def _text(text):
    return _chunk(choices=[{"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": None}])


def _stream(*events, drop=False):
    def reply(handler):
        def send(data):
            handler.wfile.write(b"%x\r\n" % len(data) + data + b"\r\n")
            handler.wfile.flush()

        handler.send_response(200)
        handler.send_header("Content-Type", "text/event-stream")
        handler.send_header("Transfer-Encoding", "chunked")
        handler.end_headers()
        for event in events:
            send(b"data: " + json.dumps(event).encode() + b"\n\n")
        if drop:
            handler.connection.shutdown(socket.SHUT_RDWR)
            return
        send(b"data: [DONE]\n\n")
        handler.wfile.write(b"0\r\n\r\n")
    return reply


@pytest.fixture
def endpoint(monkeypatch):
    server = _Endpoint()
    real = litellm.acompletion

    async def routed(**kwargs):
        return await real(**{**kwargs, "api_base": server.url})

    monkeypatch.setattr(litellm, "acompletion", routed)
    monkeypatch.setattr(reasoning, "discover_model_reasoning_capability",
                        lambda p, m: get_model_reasoning_capability(p, m))
    for name in list(os.environ):
        if name.endswith("_API_KEY") or name.endswith("_ADMIN_KEY"):
            monkeypatch.delenv(name, raising=False)
    config._config_cache["providers"] = [{"name": name, "api_key": KEY} for name in ("openrouter", "openai")]
    yield server
    server.close()


async def _turn(name, model="some/model"):
    events = [event async for event in stream_completion(
        [{"role": "user", "content": "hi"}], provider_name=name, model=model, retry=False, first_token_timeout=5,
    )]
    done = [event for event in events if isinstance(event, Done)]
    assert len(done) == 1, events
    return "".join(e.text for e in events if isinstance(e, TextDelta)), done[0]


# ── Provider text that breaks the reader ──────────────────────────────────────────────────────────


@pytest.mark.parametrize("literal", ["{[]: 1}", "{{}: 1}"], ids=["list-key", "dict-key"])
async def test_a_hostile_error_sentence_ends_with_a_card_not_a_crash(endpoint, literal):
    endpoint.reply = _error(400, "Got unexpected response from OpenRouter: " + literal)
    _, done = await _turn("openai")
    assert done.outcome == "error"


async def test_a_hostile_stream_event_ends_with_a_card_not_a_crash(endpoint):
    endpoint.reply = _stream({"error": {"message": "Got unexpected response from OpenRouter: {[]: 1}"}})
    _, done = await _turn("openai")
    assert done.outcome == "error"


# ── Words that choose the gateway's card ──────────────────────────────────────────────────────────


async def test_a_gateway_500_that_quotes_an_openrouter_event_keeps_its_status_and_card(endpoint):
    endpoint.reply = _error(500, "Got unexpected response from OpenRouter: "
                                 "{'error': {'message': 'Unauthorized, please sign in again'}}")
    text, done = await _turn("andromity")
    assert (done.error_type, done.error_status) == ("service_unavailable", 500), text


@pytest.mark.parametrize("words", ["upstream connect error: connection reset by peer", "connection refused"])
async def test_a_gateway_stream_error_is_not_blamed_on_the_users_network(endpoint, words):
    endpoint.reply = _stream(_text("Hel"), {"error": {"message": words, "code": 502}})
    text, done = await _turn("andromity")
    assert done.error_type != "network_error", text


async def test_a_gateway_stream_error_after_text_does_not_say_nothing_was_sent(endpoint):
    endpoint.reply = _stream(_text("Hel"), {"error": {"message": "Request timed out", "type": "server_error"}})
    text, _ = await _turn("andromity")
    assert "sent no response" not in text


# ── The provider's own words get lost ─────────────────────────────────────────────────────────────


async def test_an_openrouter_stream_error_with_a_text_code_keeps_its_words(endpoint):
    endpoint.reply = _stream(_text("Hel"), _chunk(
        choices=[{"index": 0, "delta": {"content": ""}, "finish_reason": "error"}],
        error={"code": "server_error", "message": "zebracanary provider disconnected"}))
    text, done = await _turn("openrouter")
    assert "zebracanary" in (done.error_message or ""), done.error_message
    assert "zebracanary" in text


@pytest.mark.parametrize("status", [400, 500])
async def test_an_lm_studio_error_given_as_a_plain_string_keeps_its_words(endpoint, status):
    config._config_cache["providers"] = [
        {"name": "lmstudio", "type": "openai", "model": "m", "base_url": "http://localhost:1234/v1"}]
    endpoint.reply = _http(status, {"error": "zebracanary: error rendering prompt with jinja template"})
    text, done = await _turn("lmstudio", "m")
    assert "zebracanary" in (done.error_message or ""), done.error_message
    assert "zebracanary" in text


# ── Wrong advice ──────────────────────────────────────────────────────────────────────────────────


async def test_a_local_server_that_drops_mid_answer_does_not_send_the_user_to_their_vpn(endpoint):
    config._config_cache["providers"] = [{"name": "mybox", "type": "openai", "model": "m", "base_url": endpoint.url}]
    endpoint.reply = _stream(_text("Hel"), drop=True)
    text, done = await _turn("mybox", "m")
    assert done.outcome == "error"
    assert "VPN" not in text, text


async def test_a_403_from_a_server_that_needs_no_saved_key_is_not_a_missing_key(endpoint):
    config._config_cache["providers"] = [{"name": "corp", "type": "openai", "model": "m", "base_url": REMOTE}]
    endpoint.reply = _error(403, "Your team is not allowed to use model m.")
    text, _ = await _turn("corp", "m")
    assert "No API key" not in text, text


@pytest.mark.parametrize("kind", ["bedrock", "vertex_ai"])
def test_a_cloud_permission_refusal_is_not_a_missing_key(kind):
    config._config_cache["providers"] = [{"name": "cloud", "type": kind, "model": "m"}]
    refusal = litellm.PermissionDeniedError(
        "You don't have access to the model with the specified model ID.", llm_provider=kind, model="m",
        response=_response(403))
    info = classify_error_info(refusal, provider="cloud", model="m")
    assert not info["title"].startswith("No API key"), info["title"]


# ── What must not be shown ────────────────────────────────────────────────────────────────────────


async def test_the_error_message_removes_a_token_before_it_shortens_the_text(endpoint):
    token = "q7" * 15
    endpoint.reply = _stream(_text("Hel"), {"error": {"message": "x" * 137 + " " + token}})
    _, done = await _turn("openrouter")
    assert token[:16] not in done.error_message, done.error_message


async def test_a_large_echoed_request_in_openrouter_stream_metadata_is_not_shown(endpoint):
    echo = json.dumps({"errors": [{"input": "zebracanary " * 2000}]})
    endpoint.reply = _stream({"error": {
        "code": 400, "message": "Provider returned error", "metadata": {"raw": echo, "provider_name": "X"}}})
    text, done = await _turn("openrouter")
    assert "zebracanary" not in text and "zebracanary" not in done.error_message


# ── Guards that hold ──────────────────────────────────────────────────────────────────────────────


async def test_a_gateway_stream_error_that_quotes_air_gap_mode_is_not_the_air_gap_card(endpoint):
    endpoint.reply = _stream({"error": {"message": "air-gap mode", "code": 502}})
    text, done = await _turn("andromity")
    assert done.error_type != "airgap", text


@pytest.mark.parametrize("name", ["openai", "andromity"])
def test_a_block_wrapped_by_the_client_library_is_still_the_air_gap_card(name):
    try:
        try:
            raise AirgapBlockedError("api.acme.example", "connect")
        except AirgapBlockedError as blocked:
            raise litellm.APIConnectionError("Connection error.", llm_provider="openai", model="m") from blocked
    except litellm.APIConnectionError as wrapped:
        info = classify_error_info(wrapped, provider=name, model="m")
    assert info["type"] == "airgap"


@pytest.mark.parametrize("status,body,expected", [
    (400, {"error": "Trying to keep the first 4106 tokens when context the overflows. The context length is 4096."},
     "context_exceeded"),
    (400, {"error": "registry.ollama.ai/library/gemma3:latest does not support tools"}, "tools_unsupported"),
], ids=["context", "tools"])
async def test_a_cause_given_as_a_plain_string_still_gets_its_card(endpoint, status, body, expected):
    config._config_cache["providers"] = [
        {"name": "lmstudio", "type": "openai", "model": "m", "base_url": "http://localhost:1234/v1"}]
    endpoint.reply = _http(status, body)
    _, done = await _turn("lmstudio", "m")
    assert done.error_type == expected


@pytest.mark.parametrize("text", [
    "Got unexpected response from OpenRouter: " + "[" * 200_000,
    "<a " * 66_000,
    "eyJ-" * 50_000,
], ids=["deep-literal", "open-tags", "token-starts"])
def test_huge_hostile_text_is_classified_quickly(text):
    error = litellm.BadRequestError(text, llm_provider="openai", model="m", body={
        "message": "Provider returned error", "metadata": {"raw": text}})
    started = time.monotonic()
    classify_error_info(error, provider="openrouter", model="m")
    provider._error_message(error, True, (KEY,))
    assert time.monotonic() - started < 5
