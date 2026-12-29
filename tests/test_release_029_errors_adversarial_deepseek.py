"""Attempts to break the reasoning that goes back to DeepSeek: who receives it, whose it is, and who counts it.

A local server answers the real LiteLLM client and keeps each request body.
"""
import http.server
import json
import os
import threading

os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")

import litellm
import pytest

import andromity.core.models as models
import andromity.core.provider as provider
import andromity.core.reasoning as reasoning
from andromity.config import config
from andromity.core.agent import Agent
from andromity.core.context_breakdown import context_breakdown
from andromity.core.effort import get_model_reasoning_capability
from andromity.core.events import Done
from andromity.core.provider import stream_completion
from andromity.core.session import Session
from andromity.core.subagent import SubAgent

KEY = "Zx9Kq2Lm8Np4Rt6Vw1Yb3Cd5Fg7Hj0As"
TOOLS = [{"type": "function", "function": {
    "name": "list_dir", "description": "List a folder",
    "parameters": {"type": "object", "properties": {"path": {"type": "string"}}}}}]


def _delta(delta, finish=None):
    return {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "m",
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}


def _answer(text):
    return [_delta({"role": "assistant", "content": text}), _delta({}, "stop")]


def _think_then_call(thought):
    call = {"index": 0, "id": "call_1", "type": "function",
            "function": {"name": "list_dir", "arguments": '{"path": "."}'}}
    return [_delta({"role": "assistant", "reasoning_content": thought}), _delta({"tool_calls": [call]}),
            _delta({}, "tool_calls")]


class _Endpoint:
    def __init__(self):
        self.replies = [_answer("OK")]
        self.requests = []
        endpoint = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                endpoint.requests.append(json.loads(body))
                events = endpoint.replies[min(len(endpoint.requests), len(endpoint.replies)) - 1]
                payload = b"".join(b"data: " + json.dumps(e).encode() + b"\n\n" for e in events)
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                self.wfile.write(payload + b"data: [DONE]\n\n")

            def log_message(self, *args):
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/v1"

    def answered(self, request=-1):
        """The assistant messages of one request body."""
        return [m for m in self.requests[request]["messages"] if m["role"] == "assistant"]

    def close(self):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def endpoint(monkeypatch):
    server = _Endpoint()
    real = litellm.acompletion

    async def routed(**kwargs):
        return await real(**{**kwargs, "api_base": server.url})

    monkeypatch.setattr(litellm, "acompletion", routed)
    monkeypatch.setattr(reasoning, "discover_model_reasoning_capability",
                        lambda p, m: get_model_reasoning_capability(p, m))
    monkeypatch.setattr(models, "get_context_limit_for_model", lambda p, m: 100000)
    config._config_cache["providers"] = [
        {"name": "deepseek", "api_key": KEY},
        {"name": "openai", "api_key": KEY},
        {"name": "openrouter", "api_key": KEY},
        {"name": "myds", "type": "deepseek", "model": "deepseek-reasoner", "api_key": KEY,
         "base_url": "https://ds.acme.example/v1"},
    ]
    yield server
    server.close()


HISTORY = [
    {"role": "user", "content": "one"},
    {"role": "assistant", "content": "First.", "reasoning_content": "PRIVATE-THOUGHT"},
    {"role": "user", "content": "two"},
    {"role": "assistant", "content": "Second."},
    {"role": "user", "content": "three"},
]


async def _send(name, model, tools=TOOLS, effort=None):
    events = [e async for e in stream_completion(HISTORY, tools=tools, provider_name=name, model=model,
                                                 reasoning_effort=effort, retry=False)]
    assert [e.outcome for e in events if isinstance(e, Done)] == ["success"], events


def _session(tmp_path, thinking, model):
    session = Session(name="t", project_path=str(tmp_path))
    session.add_message("user", content="one")
    session.add_message("assistant", content="First.", thinking=thinking, model=model)
    return session


def _agent(session, name="deepseek", model="deepseek-reasoner"):
    return Agent(session, profile="builder", auto_approve=True, ctx_limit=100000, provider=name, model=model)


# ── Who receives reasoning ────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("name,model,effort", [
    ("deepseek", "deepseek-reasoner", None),
    ("deepseek", "deepseek-reasoner", "off"),
    ("myds", "deepseek-reasoner", None),
])
async def test_every_earlier_answer_goes_to_deepseek_with_its_reasoning_or_a_blank(endpoint, name, model, effort):
    await _send(name, model, effort=effort)
    assert [m.get("reasoning_content") for m in endpoint.answered()] == ["PRIVATE-THOUGHT", " "]


@pytest.mark.parametrize("name,model,tools", [
    ("openai", "gpt-4.1", TOOLS),
    ("openrouter", "deepseek/deepseek-r1", TOOLS),
    ("deepseek", "deepseek-chat", TOOLS),
    ("deepseek", "deepseek-reasoner", None),
])
async def test_reasoning_is_left_out_of_every_other_request(endpoint, name, model, tools):
    await _send(name, model, tools=tools)
    assert "PRIVATE-THOUGHT" not in json.dumps(endpoint.requests[-1])
    assert all("reasoning_content" not in m for m in endpoint.requests[-1]["messages"])


def test_building_a_request_leaves_the_stored_messages_alone(tmp_path, endpoint):
    session = _session(tmp_path, "kept thought", "deepseek/deepseek-reasoner")
    agent = _agent(session)
    agent._messages_for_api()
    assert session.messages[-1]["thinking"] == "kept thought"
    assert "reasoning_content" not in session.messages[-1]


async def test_a_tool_round_returns_the_reasoning_deepseek_just_sent(tmp_path, endpoint):
    endpoint.replies = [_think_then_call("I should look at the folder."), _answer("Done.")]
    agent = _agent(Session(name="t", project_path=str(tmp_path)))
    [event async for event in agent.run("list the folder")]
    assert len(endpoint.requests) == 2
    assert endpoint.answered()[-1]["reasoning_content"] == "I should look at the folder."


# ── Whose reasoning it is ─────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("earlier", ["anthropic/claude-sonnet-4-6", "ollama/qwen3"])
async def test_another_models_thinking_is_not_sent_to_deepseek_as_its_own(tmp_path, endpoint, earlier):
    agent = _agent(_session(tmp_path, "THOUGHT-OF-THE-OTHER-MODEL", earlier))
    [event async for event in agent.run("and now?")]
    assert endpoint.answered(0)[0]["reasoning_content"] == " "


async def test_a_sub_agent_returns_its_reasoning_to_deepseek(tmp_path, endpoint):
    endpoint.replies = [_think_then_call("The folder first."), _answer("Summary of the folder.")]
    sub = SubAgent(parent_session_id="parent", role="general", task="look around", project_path=str(tmp_path),
                   provider_override="deepseek", model_override="deepseek-reasoner", tools_override=["list_dir"],
                   permission_mode="safe", timeout=30)
    result = await sub.execute()
    assert result.status == "completed" and len(endpoint.requests) == 2, result.summary
    assert endpoint.answered()[-1]["reasoning_content"] == "The folder first."


# ── Who counts it ─────────────────────────────────────────────────────────────────────────────────


def test_the_context_popover_counts_the_reasoning_that_is_sent_to_deepseek(tmp_path, endpoint):
    session = _session(tmp_path, "x" * 40000, "deepseek/deepseek-reasoner")
    sent = _agent(session)._messages_for_api()
    assert len(sent[-1]["reasoning_content"]) == 40000
    counted = context_breakdown(session, provider="deepseek", model="deepseek-reasoner", tools=[])
    assert counted["estimated_tokens"] >= 10000


def test_the_context_popover_leaves_out_thinking_that_is_not_sent(tmp_path, endpoint):
    session = _session(tmp_path, "x" * 40000, "openai/gpt-4.1")
    counted = context_breakdown(session, provider="openai", model="gpt-4.1", tools=[])
    assert counted["estimated_tokens"] < 5000
