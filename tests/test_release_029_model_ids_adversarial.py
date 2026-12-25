"""Model ids on the wire, in the offered list and in telemetry. Requests go to a local stub only."""
import asyncio
import json
import os
import socket
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")

from andromity import telemetry
from andromity.config import config
from andromity.core import effort, models, network_policy, pricing
from andromity.core.connections import provider_request
from andromity.core.events import Done
from andromity.core.provider import stream_completion

LOOPBACK = {"127.0.0.1", "localhost", "::1"}
SONNET = "~anthropic/claude-sonnet-latest"


class Stub(BaseHTTPRequestHandler):
    bodies: list = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        type(self).bodies.append(body)
        if not body.get("stream"):
            answer = json.dumps({"id": "x", "object": "chat.completion", "created": 1, "model": "m", "choices": [
                {"index": 0, "message": {"role": "assistant", "content": "fine"}, "finish_reason": "stop"}]}).encode()
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(answer)))
            self.end_headers()
            self.wfile.write(answer)
            return
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        for delta in ({"choices": [{"index": 0, "delta": {"role": "assistant", "content": "OK"}}]},
                      {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                       "usage": {"prompt_tokens": 3, "completion_tokens": 1, "total_tokens": 4}}):
            chunk = {"id": "x", "object": "chat.completion.chunk", "created": 1, "model": "m", **delta}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


@pytest.fixture(scope="module")
def stub_url():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}/v1"
    server.shutdown()
    server.server_close()


@pytest.fixture(autouse=True)
def outside_lookups(monkeypatch):
    """Every host name that is not this machine is recorded and refused."""
    looked_up: list[str] = []
    real = socket.getaddrinfo

    def guarded(host, *args, **kwargs):
        name = host.decode() if isinstance(host, bytes) else str(host)
        if name not in LOOPBACK:
            looked_up.append(name)
            raise OSError(f"test refuses to reach {name}")
        return real(host, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", guarded)
    for name in ("ANDROMITY_AIRGAP", "ANDROMITY_AIRGAP_ALLOW", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
        monkeypatch.delenv(name, raising=False)
    models._MEM_CATALOG_CACHE, models._MEM_CATALOG_CACHE_MTIME = {}, 0.0
    models._MEM_CONTEXT_CACHE, models._MEM_CONTEXT_CACHE_MTIME = {}, 0.0
    effort._DISCOVERED.clear()
    Stub.bodies.clear()
    yield looked_up


def connect(name, base_url, adapter=None, model=None):
    values = {"id": name, "type": adapter or name, "base_url": base_url, "api_key": "stub-key"}
    if model is not None or name.startswith("my-"):
        values["model"] = model or "placeholder"
    config.save_provider(values)


def entry(model_id, parameters=("tools", "max_tokens"), **extra):
    return {"id": model_id, "name": model_id, "context": "128K", "supported_parameters": list(parameters), **extra}


def write_json(name, data):
    (config.config_dir / name).write_text(json.dumps(data), encoding="utf-8")


def cache_lists(lists):
    """The list file exactly as a version of the app left it on disk."""
    write_json("model_live_catalog_cache.json", lists)


def send(provider, model, **options):
    async def run():
        return [event async for event in stream_completion(
            [{"role": "user", "content": "hi"}], provider_name=provider, model=model, retry=False, **options)]

    before = len(Stub.bodies)
    events = asyncio.run(run())
    done = [e for e in events if isinstance(e, Done)]
    assert done and done[-1].outcome == "success", done[-1].error_message if done else events
    assert len(Stub.bodies) == before + 1
    return Stub.bodies[-1]


# -- what reaches the request body ------------------------------------------------------------------

@pytest.mark.parametrize("given,sent", [
    (SONNET, SONNET),
    ("~moonshotai/kimi-latest:tee", "~moonshotai/kimi-latest:tee"),
    ("~recursive/flint-latest:free", "~recursive/flint-latest:free"),
    ("openrouter/free", "openrouter/free"),
    ("openrouter/auto", "openrouter/auto"),
    ("openrouter/openrouter/free", "openrouter/free"),
    ("openrouter/deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4.1-flash"),
    ("openrouter/" + SONNET, SONNET),
    ("cohere/command-a", "cohere/command-a"),
    ("anthropic/claude-2", "anthropic/claude-2"),
])
def test_openrouter_id_reaches_the_body_with_tools(stub_url, given, sent):
    connect("openrouter", stub_url)
    tools = [{"type": "function", "function": {"name": "read", "parameters": {"type": "object", "properties": {}}}}]
    body = send("openrouter", given, tools=tools)
    assert body["model"] == sent
    assert body["tools"][0]["function"]["name"] == "read"


@pytest.mark.parametrize("given,sent", [
    ("openrouter/free", "openrouter/free"),
    (SONNET, SONNET),
    ("openrouter/deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4.1-flash"),
])
def test_named_openrouter_connection_sends_ids_like_the_built_in_one(stub_url, given, sent):
    connect("my-router", stub_url, "openrouter")
    assert send("my-router", given)["model"] == sent


@pytest.mark.parametrize("provider,adapter,given,sent", [
    ("groq", "groq", "groq/compound", "groq/compound"),
    ("groq", "groq", "groq/compound-mini", "groq/compound-mini"),
    ("groq", "groq", "groq/groq/compound", "groq/compound"),
    ("groq", "groq", "openai/gpt-oss-120b", "openai/gpt-oss-120b"),
    ("groq", "groq", "qwen/qwen3-32b", "qwen/qwen3-32b"),
    ("openai", "openai", "openai/gpt-4o", "gpt-4o"),
    ("deepseek", "deepseek", "deepseek/deepseek-chat", "deepseek-chat"),
    ("nvidia", "nvidia", "openai/gpt-oss-20b", "openai/gpt-oss-20b"),
    ("my-proxy", "openai", "openrouter/free", "openrouter/free"),
    ("my-proxy", "openai", "openai/gpt-4o", "gpt-4o"),
    ("my-proxy", "openai", "groq/compound", "groq/compound"),
    ("andromity", "openai", "auto", "auto"),
])
def test_other_connections_send_their_usual_name(stub_url, provider, adapter, given, sent):
    connect(provider, stub_url, adapter)
    assert send(provider, given)["model"] == sent


def test_commit_message_request_keeps_an_openrouter_owned_id(stub_url):
    from andromity.server.rpc_handler import JsonRpcHandler

    connect("openrouter", stub_url)
    result = asyncio.run(JsonRpcHandler(lambda n: None).rpc_agent_quickPrompt(
        {"prompt": "x", "provider": "openrouter", "model": "openrouter/free", "raw": True}))
    assert result["result"] == "fine"
    assert Stub.bodies[-1]["model"] == "openrouter/free"


# -- an id saved without its "~" --------------------------------------------------------------------

@pytest.mark.parametrize("listed,given,sent", [
    ([SONNET], "anthropic/claude-sonnet-latest", SONNET),
    (["~z-ai/glm-latest:free"], "z-ai/glm-latest:free", "~z-ai/glm-latest:free"),
    ([SONNET, "anthropic/claude-sonnet-latest"], "anthropic/claude-sonnet-latest", "anthropic/claude-sonnet-latest"),
    (["~z-ai/glm-latest"], "z-ai/glm-latest:free", "z-ai/glm-latest:free"),
    ([], "anthropic/claude-sonnet-latest", "anthropic/claude-sonnet-latest"),
    ([SONNET], "Anthropic/Claude-Sonnet-latest", "Anthropic/Claude-Sonnet-latest"),
])
def test_missing_tilde_is_restored_only_from_the_connections_own_list(stub_url, listed, given, sent):
    connect("openrouter", stub_url)
    cache_lists({"openrouter": [entry(m) for m in listed], "my-other": [entry("~" + given)]})
    assert provider_request("openrouter", given)["model"] == "openrouter/" + sent


def test_exactly_listed_model_is_not_swapped_for_its_tilde_namesake(stub_url):
    connect("openrouter", stub_url)
    cache_lists({"openrouter": [entry("vendor/thing-latest", ["max_tokens"]), entry("~vendor/thing-latest")]})
    assert send("openrouter", "vendor/thing-latest")["model"] == "vendor/thing-latest"


def test_missing_tilde_is_restored_for_the_prefixed_spelling_too(stub_url):
    connect("openrouter", stub_url)
    cache_lists({"openrouter": [entry(SONNET)]})
    assert send("openrouter", "openrouter/anthropic/claude-sonnet-latest")["model"] == SONNET


def test_restored_id_keeps_the_chosen_reasoning_effort_and_asks_nobody(stub_url, outside_lookups):
    connect("openrouter", stub_url)
    cache_lists({"openrouter": [entry(SONNET, ["tools", "reasoning"],
                                      reasoning={"supported_efforts": ["low", "medium", "high"]})]})
    with_tilde = send("openrouter", SONNET, reasoning_effort="high")
    assert with_tilde["reasoning"] == {"effort": "high"} and outside_lookups == []
    without = send("openrouter", "anthropic/claude-sonnet-latest", reasoning_effort="high")
    assert without["model"] == SONNET
    assert (without.get("reasoning"), outside_lookups) == ({"effort": "high"}, [])


def test_restored_id_keeps_its_price_and_context_window():
    write_json("model_pricing_cache.json", {"openrouter": {SONNET: {"prompt": 2e-6, "completion": 1e-5, "cached": 0}}})
    write_json("model_context_cache.json", {"openrouter": {SONNET: 1_000_000}})
    cache_lists({"openrouter": [entry(SONNET)]})
    usage = {"prompt_tokens": 100_000, "completion_tokens": 1_000}
    saved_without = "anthropic/claude-sonnet-latest"
    assert provider_request("openrouter", saved_without)["model"] == "openrouter/" + SONNET
    assert pricing.calculate_cost(usage, "openrouter", saved_without).usd == pytest.approx(0.21)
    assert models.get_context_limit_for_model("openrouter", saved_without) == 1_000_000


# -- which models are offered -----------------------------------------------------------------------

RUNNABLE = [
    entry("vendor/plain"),
    entry("vendor/unknown-parameters", []),
    {"id": "vendor/no-parameter-field", "name": "n"},
    {"id": "vendor/null-parameters", "name": "n", "supported_parameters": None},
    entry("vendor/model:free"),
    entry("openrouter/fusion", []),
    entry(SONNET),
]
NOT_RUNNABLE = [entry("vendor/plain:batch"), entry("vendor/text-only", ["max_tokens", "temperature"])]


def offered(provider):
    from andromity.server.rpc_handler import JsonRpcHandler

    rows = asyncio.run(JsonRpcHandler(lambda n: None).rpc_config_list_models(
        {"provider": provider, "discover": False}))
    return [row["id"] for row in rows]


def test_list_cached_by_an_older_version_offers_exactly_the_runnable_models():
    cache_lists({"openrouter": RUNNABLE + NOT_RUNNABLE})
    assert offered("openrouter") == [m["id"] for m in RUNNABLE]


def test_named_openrouter_connection_does_not_offer_cached_unrunnable_models():
    config.save_provider({"id": "my-router", "type": "openrouter", "model": "vendor/plain", "api_key": "stub-key"})
    cache_lists({"my-router": RUNNABLE + NOT_RUNNABLE})
    assert offered("my-router") == [m["id"] for m in RUNNABLE]


def test_fresh_fetch_keeps_every_runnable_model(monkeypatch):
    listed = RUNNABLE + NOT_RUNNABLE + [
        entry("vendor/batch-endpoint", endpoints=["/api/v1/batches"]),
        entry("vendor/all-endpoints", endpoints=["/api/v1/chat/completions", "/api/v1/responses"]),
        entry("vendor/no-endpoints", endpoints=[]),
        entry("vendor/null-endpoints", endpoints=None),
    ]

    class Answer:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def read(self):
            return json.dumps({"data": listed}).encode()

    monkeypatch.setattr(urllib.request, "urlopen", lambda *a, **k: Answer())
    fetched = [m["id"] for m in models.fetch_live_models_sync("openrouter", api_key="stub-key")]
    assert fetched == [m["id"] for m in RUNNABLE] + [
        "vendor/all-endpoints", "vendor/no-endpoints", "vendor/null-endpoints"]


@pytest.mark.parametrize("content", [
    '{"openrouter": null}', '{"openrouter": 5}', '{"openrouter": "text"}', '{"openrouter": {"a": 1}}',
    '{"openrouter": [null, 1, "x", [], {}, {"id": null}, {"id": 5}, {"supported_parameters": "tools"}]}',
    '[]', 'null', '{"openrouter": [', '',
])
def test_damaged_list_file_breaks_neither_listing_nor_routing(content):
    (config.config_dir / "model_live_catalog_cache.json").write_text(content, encoding="utf-8")
    request = provider_request("openrouter", "vendor/thing-latest")
    assert request["model"] == "openrouter/vendor/thing-latest"
    assert all(isinstance(m, str) for m in offered("openrouter"))


def test_routing_stays_repaired_while_another_writer_rewrites_the_list():
    path = config.config_dir / "model_live_catalog_cache.json"
    content = json.dumps({"openrouter": [entry(f"vendor/model-{i}") for i in range(300)] + [entry(SONNET)]})
    path.write_text(content, encoding="utf-8")
    assert provider_request("openrouter", "anthropic/claude-sonnet-latest")["model"] == "openrouter/" + SONNET
    stop, seen, errors = threading.Event(), set(), []

    def write():
        while not stop.is_set():
            path.write_text(content, encoding="utf-8")

    def read():
        try:
            for _ in range(60):
                seen.add(provider_request("openrouter", "anthropic/claude-sonnet-latest")["model"])
        except Exception as exc:
            errors.append(repr(exc))

    writer = threading.Thread(target=write)
    readers = [threading.Thread(target=read) for _ in range(4)]
    writer.start()
    for reader in readers:
        reader.start()
    for reader in readers:
        reader.join(30)
    stop.set()
    writer.join(5)
    assert errors == [] and seen == {"openrouter/" + SONNET}


def test_routing_with_a_large_list_stays_quick():
    cache_lists({"openrouter": [entry(f"vendor/model-{i}") for i in range(5000)] + [entry(SONNET)]})
    provider_request("openrouter", "anthropic/claude-sonnet-latest")
    started = time.perf_counter()
    for _ in range(100):
        provider_request("openrouter", "anthropic/claude-sonnet-latest")
    assert time.perf_counter() - started < 5.0


# -- air-gap ----------------------------------------------------------------------------------------

def test_air_gap_refuses_the_cloud_and_asks_nobody(monkeypatch, outside_lookups):
    monkeypatch.setenv("ANDROMITY_AIRGAP", "1")
    cache_lists({"openrouter": [entry(SONNET)]})
    with pytest.raises(network_policy.AirgapFeatureOff):
        provider_request("openrouter", "anthropic/claude-sonnet-latest")
    assert models.fetch_live_models_sync("openrouter", api_key="stub-key") == []
    assert outside_lookups == []


@pytest.mark.parametrize("model", [SONNET, "anthropic/claude-sonnet-latest", "openrouter/free"])
def test_air_gap_with_a_local_endpoint_reaches_only_this_machine(stub_url, monkeypatch, outside_lookups, model):
    connect("openrouter", stub_url)
    cache_lists({"openrouter": [entry(SONNET)]})
    monkeypatch.setenv("ANDROMITY_AIRGAP", "1")
    send("openrouter", model, reasoning_effort="high")
    assert outside_lookups == []


# -- telemetry --------------------------------------------------------------------------------------

@pytest.fixture
def payloads(monkeypatch):
    sent: list[dict] = []
    monkeypatch.setattr(telemetry, "_enabled", lambda: True)
    monkeypatch.setattr(telemetry, "_post", lambda endpoint, payload: sent.append(payload))
    return sent


def reported(payloads, provider, model):
    """The model name each of the three events carries."""
    before = len(payloads)
    session = f"sess-{before}-{threading.get_ident()}-{time.monotonic_ns()}"
    telemetry.send_session_start(session, provider=provider, model=model)
    telemetry.send_task_event("task_started", session, "0123456789abcdef0123456789abcdef",
                              provider=provider, model=model)
    telemetry.send_session_end(session, provider=provider, model=model)
    names = {p["model"] for p in payloads[before:]}
    assert len(payloads) == before + 3 and len(names) == 1, names
    return names.pop()


@pytest.mark.parametrize("model,name", [
    (SONNET, "anthropic/claude-sonnet-latest"),
    ("~moonshotai/kimi-pro-latest:tee", "moonshotai/kimi-pro-latest:tee"),
    ("~recursive/flint-latest:free", "recursive/flint-latest:free"),
    ("openrouter/free", "openrouter/free"),
])
def test_openrouter_ids_are_reported_as_model_names(payloads, model, name):
    assert reported(payloads, "openrouter", model) == name


def test_prefixed_spelling_of_a_tilde_id_is_reported_as_a_model_name(payloads):
    assert reported(payloads, "openrouter", "openrouter/" + SONNET).endswith("anthropic/claude-sonnet-latest")


def test_named_openrouter_connection_reports_a_tilde_id_as_a_model_name(payloads):
    config.save_provider({"id": "my-router", "type": "openrouter", "model": SONNET, "api_key": "stub-key"})
    assert reported(payloads, "my-router", SONNET) == "anthropic/claude-sonnet-latest"


USER, PROJECT = "bobsecret", "secretproj"
PATHS = [
    f"~{USER}/{PROJECT}/build-latest", f"~{USER}\\{PROJECT}-latest", f"~/{PROJECT}-latest", f"~\\{USER}-latest",
    f"/home/{USER}/{PROJECT}-latest", f"/Users/{USER}/{PROJECT}-latest", f"C:\\Users\\{USER}\\{PROJECT}-latest",
    f"C:/Users/{USER}/{PROJECT}-latest", f"\\\\server\\{USER}\\{PROJECT}-latest", f"file:///home/{USER}/x-latest",
    f"https://{USER}:hunter2@host/{PROJECT}-latest", f"~users/{USER}-latest", f"~home/{USER}-latest",
    f"~{USER}/{PROJECT}-latest/more", f"~{USER}/{PROJECT}_dir-latest", f"~{USER}/{PROJECT.upper()}-latest",
    f"~bøbsecret/{PROJECT}-latest", f"~{USER}/{PROJECT}-latest\n/home/{USER}",
]


@pytest.mark.parametrize("provider", ["openrouter", "anthropic", "my-proxy", None])
def test_paths_and_urls_never_show_a_user_or_folder(payloads, provider):
    leaked = []
    for value in PATHS:
        name = reported(payloads, provider, value).lower()
        folders = "/more" not in value and "\n" not in value and (f"{USER}/" in name or f"{PROJECT}/" in name)
        if USER in name or "hunter2" in name or folders:
            leaked.append((value, name))
    assert leaked == []


def test_home_folder_shorthand_is_not_reported_because_openrouter_is_selected(payloads):
    assert USER not in reported(payloads, "openrouter", f"~{USER}/{PROJECT}-latest")


@pytest.mark.parametrize("value", [
    "~a/" + "b" * 1_000_000 + "-latest",
    "~" + "a" * 1_000_000,
    "~a/" + "-latest" * 200_000,
], ids=["long-name", "no-separator", "repeated-suffix"])
def test_very_long_model_value_is_dropped_quickly(payloads, value):
    started = time.perf_counter()
    name = reported(payloads, "openrouter", value)
    assert time.perf_counter() - started < 3.0
    assert len(name) <= 64 and "bbbbbbbb" not in name


def test_key_shaped_tilde_value_is_scrubbed(payloads):
    key = "~vendor/sk-or-v1-" + "0123456789abcdef" * 2 + "-latest"
    assert "0123456789" not in reported(payloads, "openrouter", key)
