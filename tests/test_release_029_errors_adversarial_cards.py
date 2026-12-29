"""Attempts to break the cards for failed model calls.

A local server answers the real LiteLLM client. Each saved connection looks remote to the product, and only the
request itself is pointed at the local server.
"""
import http.server
import json
import os
import socket
import threading

os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")

import litellm
import pytest

import andromity.core.provider as provider
import andromity.core.reasoning as reasoning
from andromity.config import config
from andromity.core.connections import test_connection as run_key_test
from andromity.core.cron import classify_exception
from andromity.core.effort import get_model_reasoning_capability
from andromity.core.events import Done, TextDelta
from andromity.core.provider import stream_completion

KEY = "Zx9Kq2Lm8Np4Rt6Vw1Yb3Cd5Fg7Hj0As"
REMOTE = "https://llm.acme.example/v1"
HOSTILE_MODEL = '<img src=x onerror="alert(1)">'
IMAGE_TURN = [{"role": "user", "content": [
    {"type": "text", "text": "what is this"},
    {"type": "image_url", "image_url": {"url": "data:image/png;base64,iVBORw0KGgo="}},
]}]


class _Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        pass


class _Endpoint:
    def __init__(self):
        self.reply = None
        self.requests = []
        endpoint = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_POST(self):
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                endpoint.requests.append(json.loads(body or b"{}"))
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


def _http(status, body, headers=None):
    payload = json.dumps(body).encode()

    def reply(handler):
        handler.send_response(status)
        handler.send_header("Content-Type", "application/json")
        handler.send_header("Content-Length", str(len(payload)))
        handler.send_header("Connection", "close")
        handler.send_header("x-should-retry", "false")
        for name, value in (headers or {}).items():
            handler.send_header(name, value)
        handler.end_headers()
        handler.wfile.write(payload)
    return reply


def _error(status, message, **fields):
    return _http(status, {"error": {"message": message, "code": status, **fields}})


def _text(text):
    return {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "m",
            "choices": [{"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": None}]}


def _failed(code, message):
    """A mid-stream error event the way OpenRouter sends it."""
    return {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "m",
            "choices": [{"index": 0, "delta": {}, "finish_reason": "error"}],
            "error": {"code": code, "message": message}}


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
    monkeypatch.setattr(provider, "STREAM_BACKOFF_DELAYS", [0.0, 0.0, 0.0])
    for name in list(os.environ):
        if name.endswith("_API_KEY") or name.endswith("_ADMIN_KEY"):
            monkeypatch.delenv(name, raising=False)
    config._config_cache["providers"] = [
        {"name": name, "api_key": KEY} for name in ("openrouter", "openai", "deepseek", "nvidia")
    ]
    yield server
    server.close()


async def _turn(name, model="some/model", messages=None, retry=False):
    events = [event async for event in stream_completion(
        messages or [{"role": "user", "content": "hi"}], provider_name=name, model=model,
        retry=retry, first_token_timeout=5,
    )]
    done = [event for event in events if isinstance(event, Done)]
    assert len(done) == 1, events
    return "".join(e.text for e in events if isinstance(e, TextDelta)), done[0]


# ── A card must not be chosen by words that only pass by ──────────────────────────────────────────


@pytest.mark.parametrize("status,message,expected", [
    (429, "Rate limit exceeded: free-models-per-min. See our data policy for the limits.", "rate_limit"),
    (402, "Insufficient credits. Your account's guardrail restrictions still apply.", "insufficient_credits"),
], ids=["429", "402"])
async def test_a_limit_or_credit_reply_that_mentions_policy_words_keeps_its_cause(endpoint, status, message, expected):
    endpoint.reply = _error(status, message)
    _, done = await _turn("openrouter")
    assert done.error_type == expected


async def test_a_moderation_refusal_that_echoes_the_users_prompt_is_not_a_privacy_setting(endpoint):
    endpoint.reply = _error(403, "This model requires moderation. Your input was flagged.", metadata={
        "reasons": ["violence"], "flagged_input": "Summarise our data policy for the team", "provider_name": "X"})
    _, done = await _turn("openrouter")
    assert done.error_type != "data_policy"


async def test_a_refused_tool_choice_is_not_reported_as_a_model_without_tools(endpoint):
    endpoint.reply = _error(400, "This model does not support tool_choice='required'. Use 'auto'.")
    _, done = await _turn("openai")
    assert done.error_type != "tools_unsupported"


async def test_a_refused_file_location_is_not_a_region_block(endpoint):
    endpoint.reply = _error(400, "Invalid 'file_url': that location is not supported. Use an https URL.")
    _, done = await _turn("openai")
    assert done.error_type != "region_unsupported"


@pytest.mark.parametrize("status,message,expected", [
    (429, "Rate limit reached. Contact support to raise it.", "rate_limit"),
    (402, "Insufficient credits. Contact support.", "insufficient_credits"),
], ids=["429", "402"])
async def test_a_chat_with_an_image_does_not_turn_limits_into_an_image_problem(endpoint, status, message, expected):
    endpoint.reply = _error(status, message)
    _, done = await _turn("openrouter", messages=IMAGE_TURN)
    assert done.error_type == expected


async def test_a_reply_that_quotes_air_gap_mode_is_not_andromitys_air_gap_block(endpoint):
    endpoint.reply = _error(400, "Unknown setting: air-gap mode is not a parameter of this model.")
    _, done = await _turn("openrouter")
    assert done.error_type != "airgap"


async def test_a_providers_words_never_offer_to_sign_the_gateway_user_out(endpoint):
    endpoint.reply = _stream(_text("Hel"), {"error": {"message": "Unauthorized: upstream token expired"}})
    text, done = await _turn("andromity")
    assert done.error_type != "sign_in_invalid"
    assert "use-without-sign-in" not in text


@pytest.mark.parametrize("message", [
    "No endpoints match your data policy",
    "the model does not support tools",
    "User location is not supported for the API use",
])
async def test_gateway_provider_words_never_choose_the_new_cards(endpoint, message):
    endpoint.reply = _http(400, {"error": {"message": message, "type": "invalid_request_error"}},
                           {"x-andromity-error-type": "invalid_request_error"})
    _, done = await _turn("andromity")
    assert done.error_type == "request_rejected"


# ── What the host said, and what may not travel with it ───────────────────────────────────────────


def _host_said(raw):
    return _error(400, "Provider returned error", metadata={"raw": raw, "provider_name": "X"})


async def test_the_hosts_own_reason_is_read_from_metadata_raw(endpoint):
    endpoint.reply = _host_said(json.dumps({"error": {"message": "This model's maximum context length is 8192."}}))
    _, done = await _turn("openrouter")
    assert done.error_type == "context_exceeded"


async def test_tokens_in_metadata_raw_never_reach_the_card(endpoint):
    pair = "token=9f8e7d6c5b4a3928170695e4d3c2b1a0"
    github = "ghp_16C7e42F292c6912E7710c838347Ae178B4a"
    endpoint.reply = _host_said(f"upstream sign in failed with {pair} and {github}")
    text, _ = await _turn("openrouter")
    assert pair not in text
    assert github not in text


async def test_html_in_metadata_raw_never_reaches_the_terminal_card(endpoint, monkeypatch):
    monkeypatch.setattr(provider, "format_error_for_client", provider.format_error_terminal)
    endpoint.reply = _host_said("<h1>502 Bad Gateway</h1><hr><center>nginx</center>")
    text, _ = await _turn("openrouter")
    assert "<h1>" not in text and "<center>" not in text


async def test_an_unfamiliar_json_reply_in_metadata_raw_is_not_dumped_with_the_echoed_input(endpoint):
    endpoint.reply = _host_said(json.dumps({"errors": [{"input": "zebracanary private prompt", "why": "bad"}]}))
    text, _ = await _turn("openrouter")
    assert "zebracanary" not in text


# ── Errors that arrive inside an accepted stream ──────────────────────────────────────────────────


@pytest.mark.parametrize("event", [
    {"error": {"message": "zebracanary upstream fell over"}},
    {"error": {"type": "overloaded_error", "message": "zebracanary overloaded"}},
], ids=["message-only", "typed"])
async def test_an_openrouter_error_event_without_a_code_is_not_a_rejected_request(endpoint, event):
    endpoint.reply = _stream(_text("Hel"), event)
    text, done = await _turn("openrouter")
    assert done.error_type != "request_rejected", text
    assert "Got unexpected response" not in text
    assert "zebracanary" in (done.error_message or "")


async def test_a_text_error_code_in_a_stream_puts_no_python_error_in_the_message(endpoint):
    endpoint.reply = _stream(_text("Hel"), _failed("server_error", "Provider disconnected"))
    _, done = await _turn("openrouter")
    assert "invalid literal" not in (done.error_message or "")


async def test_a_numeric_error_code_in_a_stream_puts_no_client_notes_in_the_message(endpoint):
    endpoint.reply = _stream(_failed(402, "Insufficient credits"))
    _, done = await _turn("openrouter")
    assert done.error_type == "insufficient_credits"
    assert "Metadata:" not in done.error_message and "User ID:" not in done.error_message


@pytest.mark.parametrize("events,title,requests", [
    ((_text("Hel"),), "The answer was cut off", 1),
    ((), "stopped before answering", 4),
], ids=["after-text", "before-text"])
async def test_an_error_event_is_retried_only_before_any_text(endpoint, events, title, requests):
    endpoint.reply = _stream(*events, {"error": {"message": "boom"}})
    text, done = await _turn("openai", retry=True)
    assert done.error_type == "stream_interrupted"
    assert title in text
    assert len(endpoint.requests) == requests


async def test_a_local_server_that_drops_mid_answer_is_not_reported_as_not_running(endpoint):
    config._config_cache["providers"] = [{"name": "mybox", "type": "openai", "model": "m", "base_url": endpoint.url}]
    endpoint.reply = _stream(_text("Hel"), drop=True)
    text, done = await _turn("mybox", model="m")
    assert text.startswith("Hel") and done.outcome == "error"
    assert "isn't running" not in text and "Start the local model server" not in text


# ── Keys: wrong, or none at all ───────────────────────────────────────────────────────────────────


async def test_a_refused_saved_key_and_a_missing_key_read_differently(endpoint):
    endpoint.reply = _error(401, "Authentication Fails")
    text, _ = await _turn("deepseek", model="deepseek-reasoner")
    assert "API key rejected by DeepSeek" in text
    config._config_cache["providers"] = []
    text, _ = await _turn("deepseek", model="deepseek-reasoner")
    assert "No API key for DeepSeek" in text


async def test_google_without_a_saved_key_says_there_is_no_key(endpoint):
    endpoint.reply = _error(403, "Method doesn't allow unregistered callers.")
    text, done = await _turn("google", model="gemini-2.0-flash")
    assert done.error_type == "auth_error", text
    assert "No API key for Google Gemini" in text


async def test_a_custom_connection_without_a_key_is_not_told_its_key_is_wrong(endpoint):
    config._config_cache["providers"] = [{"name": "mine", "type": "openai", "model": "m", "base_url": REMOTE}]
    endpoint.reply = _error(401, "Missing authentication header")
    text, _ = await _turn("mine", model="m")
    assert "No API key for Mine" in text, text


async def test_opencode_without_a_key_still_ends_with_a_card(endpoint):
    endpoint.reply = _error(401, "no key")
    text, done = await _turn("opencode", model="some-model")
    assert done.outcome == "error"
    assert "andromity-error-card" in text


# ── The connection test uses the same causes ──────────────────────────────────────────────────────


@pytest.mark.parametrize("name,status,message,expected", [
    ("openrouter", 404, "No endpoints available matching your guardrail restrictions and data policy.", "data_policy"),
    ("openrouter", 404, "No endpoints found that support tool use.", "tools_unsupported"),
    ("openai", 403, "Country, region, or territory not supported", "region_unsupported"),
    ("openai", 400, "Invalid request: max_tokens is too large", "generic"),
], ids=["data-policy", "no-tools", "region", "rejected"])
async def test_the_connection_test_names_the_same_cause_as_the_chat(endpoint, name, status, message, expected):
    endpoint.reply = _error(status, message)
    result = await run_key_test(name, "some/model")
    assert result["success"] is False
    assert result["error_type"] == expected, result["message"]


# ── Guards that hold ──────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("name,status,message,expected", [
    ("openrouter", 404, "No endpoints found that match your data policy.", "data_policy"),
    ("openrouter", 404, "No endpoints found that support tool use.", "tools_unsupported"),
    ("openai", 403, "Country, region, or territory not supported", "region_unsupported"),
    ("openrouter", 400, "vendor/gone is not a valid model ID", "model_not_found"),
    ("nvidia", 400, "Function id 'x': DEGRADED function cannot be invoked", "provider_unavailable"),
    ("openai", 400, "This model's maximum context length is 8192 tokens.", "context_exceeded"),
    ("openai", 400, "Invalid value for 'temperature'.", "request_rejected"),
    ("openai", 503, "Overloaded. Our data policy is unchanged.", "provider_unavailable"),
])
async def test_each_cause_gets_its_card(endpoint, name, status, message, expected):
    endpoint.reply = _error(status, message)
    text, done = await _turn(name)
    assert done.error_type == expected, text
    assert len(endpoint.requests) == 1


@pytest.mark.parametrize("status,requests", [(429, 4), (503, 4), (400, 1), (401, 1), (402, 1), (404, 1)])
async def test_only_transient_failures_are_retried(endpoint, status, requests):
    endpoint.reply = _error(status, "no")
    await _turn("openrouter", retry=True)
    assert len(endpoint.requests) == requests


@pytest.mark.parametrize("status,message", [
    (404, "No endpoints found that match your data policy."),
    (404, "No endpoints found that support tool use."),
    (403, "Country, region, or territory not supported"),
    (404, "No endpoints found."),
    (400, "<img src=x onerror=alert(2)> [bad](javascript:alert(3))"),
])
async def test_the_model_id_and_provider_words_are_escaped_on_the_html_card(endpoint, status, message):
    endpoint.reply = _error(status, message)
    text, _ = await _turn("openrouter", model=HOSTILE_MODEL)
    assert "andromity-error-card" in text
    assert "<img" not in text


async def test_a_scheduled_runs_message_for_a_rejected_request_has_no_key(endpoint):
    endpoint.reply = _error(400, f"Bad request for key {KEY}")
    with pytest.raises(Exception) as raised:
        await litellm.acompletion(model="openai/m", api_key=KEY, max_retries=0,
                                  messages=[{"role": "user", "content": "hi"}])
    kind, message = classify_exception(raised.value, "openai", "m")
    assert kind == "request_rejected"
    assert KEY not in message and KEY[:10] not in message
