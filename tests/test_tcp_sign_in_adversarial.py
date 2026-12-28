"""Tries to break sign-in and connection cleanup in network mode. Loopback sockets only; all data is invented."""

import asyncio
import errno
import functools
import gc
import hashlib
import json
import os
import queue
import random
import re
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time
import weakref
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

import andromity
from andromity.config import config, get_config_dir
from andromity.core import airgap_guard, tools
from andromity.core.events import (
    Done,
    HandoffWritten,
    SessionAnswerReceived,
    SessionMessageReceived,
    SessionQuestionReceived,
    SharedStateChanged,
    TextDelta,
    ToolCallDelta,
    ToolCallEnd,
    ToolCallStart,
)
from andromity.core.cron import CronRunStore, CronScheduler, CronStore
from andromity.core.mcp import MCPClientManager
from andromity.core.session import Session
from andromity.core.session_bus import SessionBus
from andromity.server import main as server_main
from andromity.server import rpc_handler as rpc_module
from andromity.server.rpc_handler import JsonRpcHandler

SENDER, RECEIVER = "aaaaaaaa", "bbbbbbbb"
NOTHING = {"bus": 0, "process_started": 0, "process_exited": 0, "airgap": 0}
ONE_CLIENT = {"bus": 1, "process_started": 1, "process_exited": 1, "airgap": 1}
EVENT_METHODS = {
    "session/messageReceived", "session/questionReceived", "session/answerReceived",
    "session/sharedStateChanged", "session/handoffWritten", "process/started", "process/exited", "airgap/blocked",
}


def bounded(seconds: float = 20.0):
    def deco(fn):
        @functools.wraps(fn)
        async def wrapper(*args, **kwargs):
            return await asyncio.wait_for(fn(*args, **kwargs), seconds)
        return wrapper
    return deco


@pytest.fixture(scope="module", autouse=True)
def quicker_collections():
    """Full collections catch abandoned tasks. Leaving out what existed before these tests keeps them fast."""
    gc.collect()
    gc.freeze()
    yield
    gc.unfreeze()


@pytest.fixture(scope="module")
def empty_repository(tmp_path_factory):
    path = tmp_path_factory.mktemp("template")
    subprocess.run(["git", "init", "-q", "--template=", str(path)], check=True, timeout=30)
    return path / ".git"


@pytest.fixture(autouse=True)
def process_state(monkeypatch, tmp_path, empty_repository):
    """Give every test its own listener registries, bus, MCP manager and project folder."""
    project = tmp_path / "project"
    shutil.copytree(empty_repository, project / ".git")
    monkeypatch.chdir(project)
    monkeypatch.setenv("LITELLM_LOCAL_MODEL_COST_MAP", "True")
    monkeypatch.setattr(tools, "_PROCESS_STARTED_CALLBACKS", [])
    monkeypatch.setattr(tools, "_PROCESS_EXITED_CALLBACKS", [])
    monkeypatch.setattr(tools, "_mcp_manager", None)
    monkeypatch.setattr(airgap_guard, "_listeners", [])
    monkeypatch.setattr(server_main, "_start_prewarm", lambda: None)
    monkeypatch.setattr(SessionBus, "_instance", None)
    SessionBus.reset_instance()


class Watch:
    """Records what the server starts for its clients."""

    def __init__(self, monkeypatch):
        self.handlers = []
        self.mcp = []
        self.wakes = []
        watch = self
        original_init = JsonRpcHandler.__init__

        def init(handler, *args, **kwargs):
            original_init(handler, *args, **kwargs)
            watch.handlers.append(weakref.ref(handler))

        async def start_all(manager):
            watch.mcp.append("start")
            manager.server_status["demo"] = {"status": "connected", "tools": 1}

        async def stop_all(manager):
            watch.mcp.append("stop")

        async def wake(handler, *args, **kwargs):
            watch.wakes.append(kwargs.get("trigger_type"))

        async def echo(handler, params):
            return {"text": params.get("text", "")}

        async def digest(handler, params):
            text = params.get("text", "")
            return {"length": len(text), "sha": hashlib.sha256(text.encode("utf-8")).hexdigest()}

        monkeypatch.setattr(JsonRpcHandler, "__init__", init)
        monkeypatch.setattr(MCPClientManager, "start_all", start_all)
        monkeypatch.setattr(MCPClientManager, "stop_all", stop_all)
        monkeypatch.setattr(JsonRpcHandler, "_handle_auto_awake", wake)
        monkeypatch.setattr(JsonRpcHandler, "rpc_test_echo", echo, raising=False)
        monkeypatch.setattr(JsonRpcHandler, "rpc_test_digest", digest, raising=False)


@pytest.fixture
def watch(monkeypatch):
    return Watch(monkeypatch)


def subscriptions():
    return {
        "bus": len(SessionBus.get_instance()._event_subscribers),
        "process_started": len(tools._PROCESS_STARTED_CALLBACKS),
        "process_exited": len(tools._PROCESS_EXITED_CALLBACKS),
        "airgap": len(airgap_guard._listeners),
    }


def fire_events(tag: str = "one", project: str = ""):
    """Raise every kind of event a connected client would be told about."""
    project = project or os.getcwd()
    bus = SessionBus.get_instance()
    bus.register(SENDER, "sender", project)
    bus.register(RECEIVER, "receiver", project)
    bus._emit_event(SessionMessageReceived(from_session="sender", to_session="receiver",
                                           content=f"invented message {tag}", to_session_id=RECEIVER))
    bus._emit_event(SessionQuestionReceived(question_id=f"q-{tag}", from_session="sender", to_session="receiver",
                                            question="invented question", to_session_id=RECEIVER))
    bus._emit_event(SessionAnswerReceived(question_id=f"q-{tag}", from_session="receiver", to_session="sender",
                                          answer="invented answer"))
    bus._emit_event(SharedStateChanged(key="k", old_value=None, new_value=f"invented value {tag}",
                                       author_session="sender"))
    bus._emit_event(HandoffWritten(phase="p", from_session="sender", status="done", summary="invented summary",
                                   to_session="receiver", to_session_id=RECEIVER))
    info = {"process_id": f"demo-{tag}", "command": "invented command", "session_id": RECEIVER,
            "exit_code": 0, "reported_to_agent": True}
    tools._notify_process_started(info)
    tools._notify_process_exited(info)
    airgap_guard._record(f"invented-{tag}.example:443", "connection")


class Client:
    def __init__(self, reader, writer):
        self.reader, self.writer = reader, writer
        self.port = writer.get_extra_info("sockname")[1]

    def write(self, data):
        if isinstance(data, dict):
            data = (json.dumps(data) + "\n").encode("utf-8")
        self.writer.write(data)

    async def recv(self, timeout: float = 5.0):
        line = await asyncio.wait_for(self.reader.readline(), timeout)
        return json.loads(line) if line else None

    async def recv_until(self, wanted, timeout: float = 5.0):
        seen = []
        deadline = time.monotonic() + timeout
        while True:
            msg = await self.recv(max(0.05, deadline - time.monotonic()))
            assert msg is not None, f"connection closed; received {seen}"
            seen.append(msg)
            if wanted(msg):
                return seen

    async def quiet(self, seconds: float = 0.3):
        """Everything that arrives until nothing has arrived for `seconds`."""
        seen = []
        while True:
            try:
                msg = await self.recv(seconds)
            except (TimeoutError, asyncio.TimeoutError, ConnectionError):
                return seen
            if msg is None:
                return seen
            seen.append(msg)

    async def until_closed(self, timeout: float = 5.0):
        """Everything received before the server closes the connection; fails if it stays open."""
        seen = []
        deadline = time.monotonic() + timeout
        while True:
            try:
                line = await asyncio.wait_for(self.reader.readline(), max(0.05, deadline - time.monotonic()))
            except ConnectionError:
                return seen
            except (TimeoutError, asyncio.TimeoutError):
                raise AssertionError(f"the server kept the connection open; received {seen}") from None
            if not line:
                return seen
            seen.append(json.loads(line))

    def reset(self):
        sock = self.writer.get_extra_info("socket")
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER,
                        struct.pack("HH" if os.name == "nt" else "ii", 1, 0))
        self.writer.transport.abort()


class Connection:
    """The server's end of one client: the task serving it and every write made after it began closing."""

    def __init__(self, task, writer):
        self.task, self.writer = task, writer
        peer = writer.get_extra_info("peername")
        self.port = peer[1] if peer else None
        self.late_writes = []
        write = writer.write

        def recording_write(data):
            if writer.is_closing():
                self.late_writes.append(bytes(data))
            write(data)

        writer.write = recording_write


def watch_server(monkeypatch, connections):
    """Note each connection the server makes, and return a future for the port it bound."""
    real_start, real_open = asyncio.start_server, asyncio.open_connection
    bound = asyncio.get_running_loop().create_future()

    async def start_server(callback, host, port, **kwargs):
        async def tracked(reader, writer):
            connections.append(Connection(asyncio.current_task(), writer))
            await callback(reader, writer)

        server = await real_start(tracked, host, port, **kwargs)
        if not bound.done():
            bound.set_result(server.sockets[0].getsockname()[1])
        return server

    async def open_connection(*args, **kwargs):
        reader, writer = await real_open(*args, **kwargs)
        if kwargs.get("sock") is not None:
            connections.append(Connection(asyncio.current_task(), writer))
        return reader, writer

    monkeypatch.setattr(asyncio, "start_server", start_server)
    monkeypatch.setattr(asyncio, "open_connection", open_connection)
    return bound


class Server:
    def __init__(self, port, task, connections, reports):
        self.port, self.task = port, task
        self.connections, self.reports = connections, reports
        self.clients = []
        self.token = (get_config_dir() / "daemon.token").read_text(encoding="utf-8").strip()

    async def connect(self, limit: int = 256 * 1024 * 1024) -> Client:
        client = Client(*await asyncio.open_connection("127.0.0.1", self.port, limit=limit))
        self.clients.append(client)
        await self.side(client)
        return client

    async def side(self, client) -> Connection:
        for _ in range(500):
            for connection in self.connections:
                if connection.port == client.port:
                    return connection
            await asyncio.sleep(0.01)
        raise AssertionError("the server never accepted the connection")

    async def sign_in(self) -> Client:
        """A signed-in client. Which line arrives first is checked by its own tests, not here."""
        client = await self.connect()
        client.write({"auth": self.token, "id": "sign-in"})
        reply = (await client.recv_until(lambda m: m.get("id") == "sign-in"))[-1]
        assert reply == {"jsonrpc": "2.0", "id": "sign-in", "result": {"authenticated": True}}, reply
        return client

    async def finished(self, client, timeout: float = 5.0) -> Connection:
        connection = await self.side(client)
        done, _ = await asyncio.wait([connection.task], timeout=timeout)
        assert done, "the server side of the connection is still running"
        return connection

    async def still_serves(self):
        client = await self.sign_in()
        client.write({"jsonrpc": "2.0", "id": "alive", "method": "test.echo", "params": {"text": "alive"}})
        seen = await client.recv_until(lambda m: m.get("id") == "alive")
        assert seen[-1]["result"] == {"text": "alive"}
        client.writer.close()
        await self.finished(client)


@asynccontextmanager
async def serving(monkeypatch, host: str = "127.0.0.1", port: int = 0):
    """A real network-mode server on a loopback port, with every error report collected."""
    loop = asyncio.get_running_loop()
    reports = []
    previous = loop.get_exception_handler()
    loop.set_exception_handler(lambda _loop, context: reports.append(context))
    connections = []
    real_start, real_open = asyncio.start_server, asyncio.open_connection
    bound = watch_server(monkeypatch, connections)
    task = asyncio.create_task(server_main.start_tcp_server(host, port))
    done, _ = await asyncio.wait([bound, task], timeout=5, return_when=asyncio.FIRST_COMPLETED)
    if task in done:
        task.result()
    listening_port = await asyncio.wait_for(bound, 1)
    monkeypatch.setattr(asyncio, "start_server", real_start)
    server = Server(listening_port, task, connections, reports)
    try:
        yield server
    finally:
        for client in server.clients:
            client.writer.close()
        running = [c.task for c in connections if not c.task.done()]
        if running:
            _, left = await asyncio.wait(running, timeout=2)
            for connection in connections:
                if connection.task in left:
                    connection.writer.transport.abort()
                    connection.task.cancel()
            if left:
                await asyncio.wait(left, timeout=2)
        turns = [t for t in asyncio.all_tasks() if getattr(t.get_coro(), "__name__", "") == "_run_stream"]
        for turn in turns:
            turn.cancel()
        if turns:
            await asyncio.wait(turns, timeout=2)
        task.cancel()
        await asyncio.wait([task], timeout=5)
        monkeypatch.setattr(asyncio, "open_connection", real_open)
        loop.set_exception_handler(previous)


async def collect_reports(server):
    for _ in range(3):
        await asyncio.sleep(0.02)
        gc.collect()
    return [f"{r.get('message')}: {r.get('exception')!r}" for r in server.reports]


def methods(messages):
    return [m.get("method") for m in messages]


# ── A client that has not signed in receives nothing ────────────────────────

@bounded()
async def test_silent_client_receives_nothing_whatever_happens(monkeypatch, watch):
    async with serving(monkeypatch) as server:
        silent = await server.connect()
        await asyncio.sleep(0.2)
        fire_events("loop")
        await asyncio.to_thread(fire_events, "thread")
        await asyncio.sleep(0.2)
        silent.write(b"not json\n")
        first = await silent.recv()
        assert first.get("error", {}).get("code") == -32700, f"received without signing in: {first}"
        assert await silent.quiet() == []


@bounded()
async def test_junk_without_a_token_gets_only_parse_errors(monkeypatch, watch):
    async with serving(monkeypatch) as server:
        client = await server.connect()
        client.write(b"\n\n   \r\n[1,2]\n5\n\"text\"\nnull\ntrue\n\t\n")
        fire_events("during")
        client.write(b"{broken\n" + b"GET / HTTP/1.1\r\n")
        fire_events("after")
        seen = await client.quiet()
        assert [m.get("error", {}).get("code") for m in seen] == [-32700, -32700], seen
        assert all(m.get("id") is None for m in seen)


WRONG_SIGN_INS = [
    lambda t: {"auth": "wrong", "id": 1},
    lambda t: {"auth": "", "id": 2},
    lambda t: {"auth": 0, "id": 3},
    lambda t: {"auth": True, "id": 4},
    lambda t: {"auth": [t], "id": 5},
    lambda t: {"auth": {"token": t}, "id": 6},
    lambda t: {"auth": t + " ", "id": 7},
    lambda t: {"auth": t[:-1], "id": 8},
    lambda t: {"auth": "\ud800", "id": 9},
    lambda t: {"auth": "p\u00e4ssword \u2603", "id": 10},
    lambda t: {"method": "initialize", "id": "eleven"},
    lambda t: {"method": "initialize", "params": {"token": "wrong"}, "id": 0},
    lambda t: {"method": "initialize", "params": [t], "id": 13},
    lambda t: {"method": "initialize", "params": t, "id": 14},
    lambda t: {"auth": "wrong", "params": {"token": t}, "id": 15},
    lambda t: {"token": t, "id": 16},
    lambda t: {"method": "initialize"},
    lambda t: {},
    lambda t: {"auth": "wrong", "id": "x" * 5000},
]


@pytest.mark.parametrize("case", range(len(WRONG_SIGN_INS)))
@bounded()
async def test_wrong_or_missing_token_gets_only_unauthorized_then_close(monkeypatch, watch, case):
    monkeypatch.setattr(server_main, "REFUSAL_LINGER_S", 0.05, raising=False)
    async with serving(monkeypatch) as server:
        client = await server.connect()
        message = WRONG_SIGN_INS[case](server.token)
        client.write(message)
        client.write({"auth": server.token, "id": "too-late"})
        seen = await client.until_closed()
        assert len(seen) == 1, seen
        assert seen[0]["error"]["code"] == -32001 and seen[0]["id"] == message.get("id")
        connection = await server.finished(client)
        assert watch.handlers == [] and subscriptions() == NOTHING
        assert connection.late_writes == [] and await collect_reports(server) == []


NODE_CLIENT = r"""
const net = require("net");
const port = Number(process.argv[process.argv.length - 2]);
let got = "";
const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
  socket.write(JSON.stringify({ auth: "wrong", id: 1 }) + "\n");
  socket.write(JSON.stringify({ id: 2, method: "test.echo", params: { text: "x".repeat(Number(process.argv[process.argv.length - 1])) } }) + "\n");
});
socket.on("data", (data) => { got += data.toString(); });
socket.on("error", () => {});
socket.on("close", () => process.stdout.write(got.includes("-32001") ? "seen" : "lost"));
"""


@pytest.mark.skipif(shutil.which("node") is None, reason="Node is not installed")
@pytest.mark.parametrize("size", [300_000, 3_000_000])
@bounded(30)
async def test_a_node_client_sees_the_refusal_when_more_data_was_sent_behind_it(monkeypatch, watch, size):
    async with serving(monkeypatch) as server:
        outcomes = []
        for _ in range(8):
            proc = await asyncio.create_subprocess_exec(
                shutil.which("node"), "-e", NODE_CLIENT, str(server.port), str(size),
                stdout=asyncio.subprocess.PIPE)
            try:
                out, _ = await asyncio.wait_for(proc.communicate(), 10)
            finally:
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()
            outcomes.append(out.decode())
        assert outcomes.count("seen") == 8, outcomes


@bounded()
async def test_hostile_values_before_sign_in_close_quietly(monkeypatch, watch):
    payloads = [
        b"[" * 200_000 + b"\n",
        b'{"auth":' + b"[" * 50_000 + b"]" * 50_000 + b"}\n",
        b'{"auth":' + b"9" * 6000 + b"}\n",
        b'{"auth":"\xff\xfe"}\n',
        b"\x00\x01\x02\x03\n\x80\n",
    ]
    monkeypatch.setattr(server_main, "REFUSAL_LINGER_S", 0.05, raising=False)
    async with serving(monkeypatch) as server:
        for payload in payloads:
            client = await server.connect()
            client.write(payload)
            seen = await client.until_closed()
            assert all(m.get("error", {}).get("code") in (-32700, -32001) for m in seen), seen
            await server.finished(client)
        assert watch.handlers == [] and subscriptions() == NOTHING
        await server.still_serves()
        assert await collect_reports(server) == []


# ── Nothing is started before the token ─────────────────────────────────────

@bounded()
async def test_nothing_is_started_or_subscribed_before_the_token(monkeypatch, watch):
    async with serving(monkeypatch) as server:
        await server.connect()
        junk = await server.connect()
        junk.write(b"nonsense\n[]\n")
        unfinished = await server.connect()
        unfinished.write(json.dumps({"auth": server.token, "id": "late"}).encode())
        await asyncio.sleep(0.2)
        fire_events("before")
        await asyncio.to_thread(fire_events, "before-thread")
        await asyncio.sleep(0.2)
        assert subscriptions() == NOTHING
        assert watch.handlers == [] and watch.mcp == [] and watch.wakes == []
        unfinished.write(b"\n")
        assert (await unfinished.recv())["result"] == {"authenticated": True}
        assert subscriptions() == ONE_CLIENT and len(watch.handlers) == 1


# ── However a connection ends, nothing of it is left ────────────────────────

ENDINGS = {
    "close": lambda c: c.writer.close(),
    "reset": lambda c: c.reset(),
    "half_close": lambda c: c.writer.write_eof(),
    "too_long_line": lambda c: c.write(b"x" * 5000 + b"\n"),
    "too_long_without_newline": lambda c: c.write(b"x" * 5000),
    "invalid_utf8": lambda c: c.write(b'{"method":"\xff\xfe"}\n'),
    "deeply_nested": lambda c: c.write(b"[" * 200_000 + b"\n"),
    "huge_integer": lambda c: c.write(b'{"id":' + b"9" * 6000 + b"}\n"),
}


@pytest.mark.parametrize("ending", sorted(ENDINGS))
@bounded()
async def test_every_ending_removes_every_subscription(monkeypatch, watch, ending):
    if ending.startswith("too_long"):
        monkeypatch.setattr(server_main, "MAX_LINE_LENGTH", 1000)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        assert subscriptions() == ONE_CLIENT
        ENDINGS[ending](client)
        connection = await server.finished(client)
        assert subscriptions() == NOTHING
        fire_events("gone")
        await asyncio.to_thread(fire_events, "gone-thread")
        await asyncio.sleep(0.1)
        assert connection.late_writes == []
        await server.still_serves()
        assert await collect_reports(server) == []


@pytest.mark.parametrize("ending", ["close", "reset", "half_close"])
@bounded()
async def test_leaving_before_sign_in_leaves_nothing(monkeypatch, watch, ending):
    async with serving(monkeypatch) as server:
        for partial in (b"", b'{"auth":"inv', b"junk\n"):
            client = await server.connect()
            client.write(partial)
            await asyncio.sleep(0.05)
            ENDINGS[ending](client)
            connection = await server.finished(client)
            assert connection.late_writes == []
        assert watch.handlers == [] and subscriptions() == NOTHING
        await server.still_serves()
        assert await collect_reports(server) == []


def test_daemon_shutting_down_with_a_client_connected_leaves_nothing(monkeypatch, watch):
    """Leaving asyncio.run cancels every task, which is what stopping the daemon does."""
    reports, problems = [], []

    async def scenario():
        loop = asyncio.get_running_loop()
        loop.set_exception_handler(lambda _loop, context: reports.append(context))
        bound = watch_server(monkeypatch, [])
        task = asyncio.create_task(server_main.start_tcp_server("127.0.0.1", 0))
        port = await asyncio.wait_for(bound, 5)
        token = (get_config_dir() / "daemon.token").read_text(encoding="utf-8").strip()
        _, waiting = await asyncio.open_connection("127.0.0.1", port)
        reader, writer = await asyncio.open_connection("127.0.0.1", port)
        writer.write((json.dumps({"auth": token, "id": 1}) + "\n").encode())
        await asyncio.wait_for(reader.readline(), 5)
        assert subscriptions() == ONE_CLIENT
        assert not task.done()

    def run():
        try:
            asyncio.run(scenario())
        except BaseException as e:
            problems.append(e)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    thread.join(15)
    assert not thread.is_alive(), "shutdown hung"
    assert problems == []
    assert subscriptions() == NOTHING
    assert [r.get("message") for r in reports] == []


@bounded()
async def test_cancelling_the_server_closes_its_clients_and_finishes(monkeypatch, watch):
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        silent = await server.connect()
        server.task.cancel()
        done, _ = await asyncio.wait([server.task], timeout=3)
        assert done, "the cancelled server is still waiting for its clients"
        assert subscriptions() == NOTHING
        for one in (client, silent):
            await one.until_closed(timeout=2)
        assert [c.task.done() for c in server.connections] == [True, True]
        assert await collect_reports(server) == []


@pytest.mark.parametrize("ending", ["close", "reset"])
@bounded()
async def test_leaving_while_mcp_servers_are_starting(monkeypatch, watch, ending):
    gate = asyncio.Event()

    async def slow_start(manager):
        watch.mcp.append("start")
        await gate.wait()
        manager.server_status["demo"] = {"status": "connected"}

    monkeypatch.setattr(MCPClientManager, "start_all", slow_start)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        for _ in range(200):
            if watch.mcp:
                break
            await asyncio.sleep(0.01)
        assert watch.mcp == ["start"]
        ENDINGS[ending](client)
        connection = await server.finished(client)
        assert subscriptions() == NOTHING
        gate.set()
        await asyncio.sleep(0.1)
        assert connection.late_writes == []
        newcomer = await server.sign_in()
        seen = await newcomer.recv_until(lambda m: m.get("method") == "mcp/statusChanged")
        assert seen[-1]["params"]["name"] == "demo"
        assert await collect_reports(server) == []


@pytest.mark.parametrize("ending", ["close", "reset", "half_close"])
@bounded()
async def test_leaving_while_requests_are_running_and_queued(monkeypatch, watch, ending):
    gate, entered, left = asyncio.Event(), [], []

    async def wait_here(handler, params):
        entered.append(1)
        await gate.wait()
        left.append(1)
        return {"done": True}

    monkeypatch.setattr(JsonRpcHandler, "rpc_test_wait", wait_here, raising=False)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        for i in range(14):
            client.write({"jsonrpc": "2.0", "id": i, "method": "test.wait", "params": {}})
        for _ in range(200):
            if len(entered) == 8:
                break
            await asyncio.sleep(0.01)
        ENDINGS[ending](client)
        connection = await server.finished(client)
        assert subscriptions() == NOTHING
        await server.still_serves()
        gate.set()
        for _ in range(200):
            if len(left) == len(entered) == 14:
                break
            await asyncio.sleep(0.01)
        assert len(left) == 14, f"only {len(left)} of 14 requests finished"
        assert connection.late_writes == [] and await collect_reports(server) == []


def fake_turns(monkeypatch, project, body):
    """Run turns with a scripted agent in place of a model, with no snapshots and no title request."""
    config.set_trusted(project)

    class ScriptedAgent:
        def __init__(self, session, on_tool_approval=None, on_questions=None, **kwargs):
            self.session, self.approve, self.ask, self.input_queue = session, on_tool_approval, on_questions, None

        async def run(self, prompt, **kwargs):
            yield TextDelta(text="before")
            await body(self)
            yield TextDelta(text="after")
            yield Done()

        def kill_subagents(self, reason):
            pass

    async def no_title(handler, *args, **kwargs):
        return None

    monkeypatch.setattr(rpc_module, "Agent", ScriptedAgent)
    monkeypatch.setattr(rpc_module, "create_pre_edit_snapshot", lambda path: None)
    monkeypatch.setattr(rpc_module, "repository_can_be_offered", lambda path: False)
    monkeypatch.setattr(JsonRpcHandler, "_generate_ai_session_name", no_title)


def prompt_request(project, mode="safe"):
    return {"jsonrpc": "2.0", "id": "turn", "method": "agent.prompt",
            "params": {"prompt": "invented task", "project_path": project, "mode": mode}}


@pytest.mark.parametrize("ending", ["close", "reset", "half_close"])
@bounded()
async def test_a_running_turn_finishes_after_its_client_leaves(monkeypatch, watch, ending):
    gate, ended = asyncio.Event(), []

    async def body(agent):
        try:
            await gate.wait()
        finally:
            ended.append(gate.is_set())

    project = os.getcwd()
    fake_turns(monkeypatch, project, body)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        client.write(prompt_request(project))
        await client.recv_until(lambda m: m.get("method") == "agent/textDelta")
        ENDINGS[ending](client)
        connection = await server.finished(client)
        assert subscriptions() == NOTHING
        gc.collect()
        assert ended == [], "the turn was stopped by the disconnect"
        gate.set()
        for _ in range(200):
            if ended:
                break
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.2)
        assert ended == [True]
        assert connection.late_writes == [] and await collect_reports(server) == []


@pytest.mark.parametrize("when", ["asked_before_leaving", "asked_after_leaving"])
@bounded()
async def test_a_turn_that_needs_approval_is_not_left_to_the_garbage_collector(monkeypatch, watch, when):
    """A disconnect may stop such a turn or refuse the tool, but the turn must not simply be destroyed."""
    gate = asyncio.Event()

    async def body(agent):
        if when == "asked_after_leaving":
            await gate.wait()
        await agent.approve("shell_exec", {"command": "invented-command"})

    project = os.getcwd()
    fake_turns(monkeypatch, project, body)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        client.write(prompt_request(project))
        first = "agent/textDelta" if when == "asked_after_leaving" else "agent/toolApprovalRequired"
        await client.recv_until(lambda m: m.get("method") == first)
        client.writer.close()
        connection = await server.finished(client)
        gate.set()
        await asyncio.sleep(0.1)
        reports = await collect_reports(server)
        assert reports == [], reports
        assert connection.late_writes == []


@bounded()
async def test_a_turn_waiting_for_an_answer_is_not_left_to_the_garbage_collector(monkeypatch, watch):
    async def body(agent):
        await agent.ask([{"question": "invented question?"}])

    project = os.getcwd()
    fake_turns(monkeypatch, project, body)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        client.write(prompt_request(project))
        await client.recv_until(lambda m: m.get("method") == "agent/askQuestions")
        client.writer.close()
        connection = await server.finished(client)
        reports = await collect_reports(server)
        assert reports == [], reports
        assert connection.late_writes == []


@bounded()
async def test_closed_connections_are_freed(monkeypatch, watch):
    async with serving(monkeypatch) as server:
        for i in range(30):
            client = await server.sign_in()
            client.write({"jsonrpc": "2.0", "id": i, "method": "config.status"})
            await client.recv_until(lambda m: m.get("id") == i)
            client.writer.close()
            await server.finished(client)
        await asyncio.sleep(0.1)
        gc.collect()
        assert len(watch.handlers) == 30
        assert sum(ref() is not None for ref in watch.handlers) == 0
        assert subscriptions() == NOTHING and await collect_reports(server) == []


@bounded()
async def test_a_client_that_listed_scheduled_tasks_leaves_no_scheduler_running(monkeypatch, watch):
    async with serving(monkeypatch) as server:
        try:
            for i in range(3):
                client = await server.sign_in()
                client.write({"jsonrpc": "2.0", "id": i, "method": "cron.list",
                              "params": {"project_path": os.getcwd()}})
                seen = await client.recv_until(lambda m: m.get("id") == i)
                assert "result" in seen[-1], seen[-1]
                client.writer.close()
                await server.finished(client)
            await asyncio.sleep(0.1)
            gc.collect()
            alive = sum(ref() is not None for ref in watch.handlers)
            left = len(schedulers())
            assert (left, alive) == (0, 0), f"{left} schedulers and {alive} handlers outlive their connections"
        finally:
            for task in schedulers():
                task.cancel()


def test_close_can_be_repeated_and_a_closed_handler_stays_quiet():
    if not hasattr(JsonRpcHandler, "close"):
        pytest.fail("a handler cannot be closed")

    async def scenario():
        sent = []

        async def send(notification):
            sent.append(notification)

        handler = JsonRpcHandler(send_notification=send)
        handler.close()
        handler.close()
        assert subscriptions() == NOTHING
        handler._on_session_bus_event(SharedStateChanged(key="k", old_value=None, new_value=1))
        handler.notify("test/tick", {})
        await handler._handle_auto_awake(RECEIVER, "sender", SENDER, "invented prompt")
        await asyncio.sleep(0.01)
        assert sent == []

    asyncio.run(asyncio.wait_for(scenario(), 10))


@bounded(30)
async def test_events_from_threads_while_clients_come_and_go(monkeypatch, watch):
    stop, errors = threading.Event(), []

    def hammer(name):
        bus = SessionBus.get_instance()
        n = 0
        while not stop.is_set():
            n += 1
            try:
                bus._emit_event(SharedStateChanged(key=name, old_value=None, new_value=n, author_session="sender"))
                tools._notify_process_started({"process_id": name, "session_id": RECEIVER})
                airgap_guard._record(f"{name}-{n}.example:443", "connection")
            except Exception as e:
                errors.append(e)
            time.sleep(0.002)

    async with serving(monkeypatch) as server:
        threads = [threading.Thread(target=hammer, args=(f"t{i}",), daemon=True) for i in range(4)]
        for thread in threads:
            thread.start()
        try:
            for i in range(30):
                client = await server.connect()
                client.write({"auth": server.token, "id": i})
                first = await client.recv()
                assert first["result"] == {"authenticated": True}, f"an event came before the sign-in answer: {first}"
                for _ in range(i % 4):
                    await client.recv()
                (client.reset if i % 2 else client.writer.close)()
                await server.finished(client)
        finally:
            stop.set()
            for thread in threads:
                thread.join(5)
        await asyncio.sleep(0.2)
        assert errors == []
        assert subscriptions() == NOTHING
        assert [c.late_writes for c in server.connections if c.late_writes] == []
        assert await collect_reports(server) == []


# ── What existing clients send keeps working ────────────────────────────────

@pytest.mark.parametrize("request_id", ["absent", None, 0, 1, -5, 2 ** 70, 1.5, "", "abc", "\u2603", [1], {"a": 1}])
@bounded()
async def test_sign_in_answer_shape(monkeypatch, watch, request_id):
    async with serving(monkeypatch) as server:
        client = await server.connect()
        message = {"auth": server.token}
        if request_id != "absent":
            message["id"] = request_id
        client.write(message)
        assert await client.recv() == {
            "jsonrpc": "2.0", "id": message.get("id"), "result": {"authenticated": True}}


@pytest.mark.parametrize("form", ["params", "auth_and_method", "empty_auth_and_params"])
@bounded()
async def test_a_request_can_carry_the_token(monkeypatch, watch, form):
    async with serving(monkeypatch) as server:
        client = await server.connect()
        message = {"jsonrpc": "2.0", "id": 7, "method": "test.echo", "params": {"text": "invented"}}
        if form == "params":
            message["params"]["token"] = server.token
        elif form == "auth_and_method":
            message["auth"] = server.token
        else:
            message["auth"] = ""
            message["params"]["token"] = server.token
        client.write(message)
        seen = await client.recv_until(lambda m: m.get("id") == 7)
        assert seen[-1]["result"] == {"text": "invented"}
        assert all(m.get("method") == "mcp/statusChanged" for m in seen[:-1]), seen
        assert subscriptions() == ONE_CLIENT
        client.write({"jsonrpc": "2.0", "id": 8, "method": "test.echo", "params": {"text": "next"}})
        assert (await client.recv_until(lambda m: m.get("id") == 8))[-1]["result"] == {"text": "next"}


@bounded()
async def test_sign_in_and_requests_in_one_packet(monkeypatch, watch):
    async with serving(monkeypatch) as server:
        client = await server.connect()
        lines = [json.dumps({"auth": server.token})]
        lines += [json.dumps({"jsonrpc": "2.0", "id": i, "method": "test.echo", "params": {"text": str(i)}})
                  for i in range(60)]
        client.write(("\n".join(lines) + "\n").encode())
        first = await client.recv()
        assert first == {"jsonrpc": "2.0", "id": None, "result": {"authenticated": True}}, first
        replies = {}
        while len(replies) < 60:
            msg = await client.recv()
            if "id" in msg:
                replies[msg["id"]] = msg["result"]["text"]
        assert replies == {i: str(i) for i in range(60)}


@bounded(30)
async def test_lines_split_anywhere_arrive_whole(monkeypatch, watch):
    rng = random.Random(7)
    alphabet = ["a", " ", "\\", "\"", "\u00e9", "\u2603", "\U0001F600", "\u4e2d", "\t", "\u2028"]
    texts = {i: "".join(rng.choice(alphabet) for _ in range(rng.randrange(0, 40))) for i in range(40)}
    async with serving(monkeypatch) as server:
        client = await server.connect()
        data = json.dumps({"auth": server.token}, ensure_ascii=False) + "\n"
        data += "".join(json.dumps({"jsonrpc": "2.0", "id": i, "method": "test.echo", "params": {"text": t}},
                                   ensure_ascii=False) + rng.choice(["\n", "\r\n", "\n\n"])
                        for i, t in texts.items())
        data = data.encode("utf-8")
        position = 0
        while position < len(data):
            size = rng.choice([1, 1, 2, 3, 5, 17, 40])
            client.write(data[position:position + size])
            position += size
            await asyncio.sleep(0.001 if rng.random() < 0.15 else 0)
        replies = {}
        while len(replies) < len(texts):
            msg = await client.recv()
            if "id" in msg and msg["id"] is not None:
                replies[msg["id"]] = msg["result"]["text"]
        assert replies == texts


@bounded()
async def test_line_reader_matches_a_plain_split_for_any_chunking():
    if not hasattr(server_main, "_LineReader"):
        pytest.skip("no line reader in this version")
    rng = random.Random(11)

    class Chunks:
        def __init__(self, data):
            self.data = data

        async def read(self, _size):
            size = rng.choice([1, 2, 3, 7, 64])
            chunk, self.data = self.data[:size], self.data[size:]
            return chunk

    for _ in range(300):
        data = bytes(rng.choice(b"ab\n\n\r\xc3\xa9\x00") for _ in range(rng.randrange(0, 80)))
        reader = server_main._LineReader(Chunks(data))
        limit = rng.choice([1, 5, 20, 200])
        expected = data.split(b"\n")
        expected = [part + b"\n" for part in expected[:-1]] + ([expected[-1]] if expected[-1] else [])
        for line in expected:
            if len(line) > limit:
                with pytest.raises(ValueError):
                    await reader.readline(limit)
                break
            assert await reader.readline(limit) == line
        else:
            assert await reader.readline(limit) == b"" and await reader.readline(limit) == b""


@bounded()
async def test_sign_in_on_a_last_line_without_newline(monkeypatch, watch):
    async with serving(monkeypatch) as server:
        client = await server.connect()
        client.write(json.dumps({"auth": server.token, "id": 1}).encode())
        client.writer.write_eof()
        seen = await client.until_closed()
        assert seen and seen[0] == {"jsonrpc": "2.0", "id": 1, "result": {"authenticated": True}}, seen
        await server.finished(client)
        assert subscriptions() == NOTHING


@bounded()
async def test_a_last_request_without_newline_is_still_carried_out(monkeypatch, watch):
    ran = []

    async def record(handler, params):
        ran.append(params["text"])
        return {}

    monkeypatch.setattr(JsonRpcHandler, "rpc_test_record", record, raising=False)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        client.write(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "test.record",
                                 "params": {"text": "last"}}).encode())
        client.writer.write_eof()
        await client.until_closed()
        await server.finished(client)
        await asyncio.sleep(0.05)
        assert ran == ["last"]


@pytest.mark.parametrize("megabytes,same_packet", [(5, False), (5, True), (24, False)])
@bounded(30)
async def test_large_lines_after_sign_in_arrive_whole_and_quickly(monkeypatch, watch, megabytes, same_packet):
    text = ("invented \u00e9 " * 200_000)[:1_000_000] * megabytes
    request = json.dumps({"jsonrpc": "2.0", "id": "big", "method": "test.digest", "params": {"text": text}},
                         ensure_ascii=False) + "\n"
    async with serving(monkeypatch) as server:
        started = time.perf_counter()
        if same_packet:
            client = await server.connect()
            client.write((json.dumps({"auth": server.token}) + "\n" + request).encode("utf-8"))
        else:
            client = await server.sign_in()
            client.write(request.encode("utf-8"))
        reply = (await client.recv_until(lambda m: m.get("id") == "big", timeout=20))[-1]
        took = time.perf_counter() - started
        assert reply["result"] == {"length": len(text), "sha": hashlib.sha256(text.encode("utf-8")).hexdigest()}
        assert took < 10, f"{megabytes} MB took {took:.1f}s"


@pytest.mark.parametrize("extra,fits", [(0, True), (1, False)])
@bounded()
async def test_line_limit_after_sign_in_is_exact(monkeypatch, watch, extra, fits):
    monkeypatch.setattr(server_main, "MAX_LINE_LENGTH", 2000)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        base = json.dumps({"id": 1, "method": "test.echo", "params": {"text": "x"}})
        line = base.encode() + b" " * (2000 - len(base) - 1 + extra) + b"\n"
        client.write(line)
        if fits:
            assert (await client.recv_until(lambda m: m.get("id") == 1))[-1]["result"] == {"text": "x"}
        else:
            await client.until_closed()
            await server.finished(client)
            assert subscriptions() == NOTHING


@bounded()
async def test_a_token_file_with_non_ascii_text_still_works(monkeypatch, watch):
    token = "invented-t\u00f6ken-\u2603"
    (get_config_dir() / "daemon.token").write_text(token + "\n", encoding="utf-8")
    async with serving(monkeypatch) as server:
        assert server.token == token
        wrong = await server.connect()
        wrong.write({"auth": "invented-token", "id": 1})
        assert [m["error"]["code"] for m in await wrong.until_closed()] == [-32001]
        client = await server.sign_in()
        assert subscriptions() == ONE_CLIENT
        client.writer.close()
        assert await collect_reports(server) == []


@pytest.mark.parametrize("content", ["", "  \n", "\n\n"])
@bounded()
async def test_an_empty_token_file_never_accepts_an_empty_token(monkeypatch, watch, content):
    (get_config_dir() / "daemon.token").write_text(content, encoding="utf-8")
    async with serving(monkeypatch) as server:
        assert len(server.token) > 20
        for attempt in ({"auth": "", "id": 1}, {"params": {"token": ""}, "id": 2}, {"auth": content, "id": 3}):
            client = await server.connect()
            client.write(attempt)
            assert [m["error"]["code"] for m in await client.until_closed()] == [-32001]
        await server.sign_in()


# ── The sign-in answer comes first, and nothing needed is missed ────────────

@bounded()
async def test_sign_in_answer_comes_first_when_events_fire_during_sign_in(monkeypatch, watch):
    original_init = JsonRpcHandler.__init__
    original_start = JsonRpcHandler.start_mcp_soon

    def init(handler, *args, **kwargs):
        original_init(handler, *args, **kwargs)
        fire_events("constructing")
        thread = threading.Thread(target=fire_events, args=("constructing-thread",))
        thread.start()
        thread.join(5)

    def start_mcp_soon(handler, *args, **kwargs):
        task = original_start(handler, *args, **kwargs)
        fire_events("starting")
        return task

    monkeypatch.setattr(JsonRpcHandler, "__init__", init)
    monkeypatch.setattr(JsonRpcHandler, "start_mcp_soon", start_mcp_soon)
    async with serving(monkeypatch) as server:
        client = await server.connect()
        client.write({"auth": server.token, "id": "first"})
        first = await client.recv()
        assert first == {"jsonrpc": "2.0", "id": "first", "result": {"authenticated": True}}, first
        later = await client.quiet()
        assert EVENT_METHODS | {"mcp/statusChanged"} <= set(methods(later)), sorted(set(methods(later)))
        assert watch.mcp == ["start"]


@bounded()
async def test_a_question_asked_before_sign_in_is_found_by_request(monkeypatch, watch):
    bus = SessionBus.get_instance()
    bus.register(SENDER, "sender", os.getcwd())
    bus.register(RECEIVER, "receiver", os.getcwd())
    async with serving(monkeypatch) as server:
        client = await server.connect()
        asking = asyncio.create_task(bus.ask_question(SENDER, "receiver", "invented question", timeout=10))
        try:
            await asyncio.sleep(0.05)
            client.write({"auth": server.token, "id": 0})
            assert (await client.recv())["result"] == {"authenticated": True}
            client.write({"jsonrpc": "2.0", "id": 1, "method": "session.getPendingQuestions",
                          "params": {"session_id": RECEIVER}})
            reply = (await client.recv_until(lambda m: m.get("id") == 1))[-1]
            assert [q["question"] for q in reply["result"]["questions"]] == ["invented question"]
        finally:
            asking.cancel()
            await asyncio.gather(asking, return_exceptions=True)


# ── Limits before sign-in ───────────────────────────────────────────────────

async def keep_sending(client, chunk, every, seconds):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline and not client.writer.is_closing():
        client.write(chunk)
        await asyncio.sleep(every)


@pytest.mark.parametrize("chunk", [b"", b"{", b"\n", b"junk\n", b"[]\n" * 2000],
                         ids=["silent", "drip", "blank_lines", "junk_lines", "flood"])
@bounded()
async def test_the_time_to_sign_in_is_a_total(monkeypatch, watch, chunk):
    monkeypatch.setattr(server_main, "SIGN_IN_TIMEOUT_S", 0.6, raising=False)
    async with serving(monkeypatch) as server:
        started = time.monotonic()
        client = await server.connect()
        sender = asyncio.create_task(keep_sending(client, chunk, 0.05 if len(chunk) < 100 else 0.005, 4)
                                     if chunk else asyncio.sleep(0))
        try:
            seen = await client.until_closed(timeout=3)
        finally:
            sender.cancel()
            await asyncio.gather(sender, return_exceptions=True)
        took = time.monotonic() - started
        assert 0.3 < took < 2.5, took
        assert all(m["error"]["code"] == -32700 for m in seen)
        await server.finished(client)
        assert watch.handlers == [] and subscriptions() == NOTHING
        await server.still_serves()
        assert await collect_reports(server) == []


@bounded()
async def test_signing_in_stops_the_clock(monkeypatch, watch):
    monkeypatch.setattr(server_main, "SIGN_IN_TIMEOUT_S", 0.3, raising=False)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        await asyncio.sleep(0.7)
        client.write({"jsonrpc": "2.0", "id": 1, "method": "test.echo", "params": {"text": "late"}})
        assert (await client.recv_until(lambda m: m.get("id") == 1))[-1]["result"] == {"text": "late"}


@pytest.mark.parametrize("extra,fits", [(0, True), (1, False)])
@bounded()
async def test_line_limit_before_sign_in_is_exact(monkeypatch, watch, extra, fits):
    monkeypatch.setattr(server_main, "SIGN_IN_LINE_LIMIT", 300, raising=False)
    async with serving(monkeypatch) as server:
        client = await server.connect()
        base = json.dumps({"auth": server.token, "id": 1})
        client.write(base.encode() + b" " * (300 - len(base) - 1 + extra) + b"\n")
        if fits:
            assert (await client.recv())["result"] == {"authenticated": True}
        else:
            assert await client.until_closed() == []
            await server.finished(client)
            assert watch.handlers == [] and subscriptions() == NOTHING


@bounded()
async def test_an_endless_line_before_sign_in_is_cut_off_without_waiting(monkeypatch, watch):
    monkeypatch.setattr(server_main, "SIGN_IN_LINE_LIMIT", 4096, raising=False)
    async with serving(monkeypatch) as server:
        client = await server.connect()
        client.write(b"x" * 5000)
        assert await client.until_closed(timeout=2) == []
        await server.finished(client)


@bounded()
async def test_the_line_limit_before_sign_in_counts_one_line_not_the_packet(monkeypatch, watch):
    monkeypatch.setattr(server_main, "SIGN_IN_LINE_LIMIT", 300, raising=False)
    async with serving(monkeypatch) as server:
        client = await server.connect()
        big = {"jsonrpc": "2.0", "id": 2, "method": "test.echo", "params": {"text": "y" * 100_000}}
        client.write((json.dumps({"auth": server.token, "id": 1}) + "\n" + json.dumps(big) + "\n").encode())
        assert (await client.recv())["result"] == {"authenticated": True}
        assert len((await client.recv_until(lambda m: m.get("id") == 2))[-1]["result"]["text"]) == 100_000


async def is_open(client):
    try:
        return await asyncio.wait_for(client.reader.read(1), 0.15) != b""
    except (TimeoutError, asyncio.TimeoutError):
        return True
    except ConnectionError:
        return False


@bounded(30)
async def test_a_full_waiting_room_drops_the_longest_waiting_and_never_a_signed_in_client(monkeypatch, watch):
    monkeypatch.setattr(server_main, "MAX_PENDING_SIGN_INS", 3, raising=False)
    async with serving(monkeypatch) as server:
        early = await server.sign_in()
        waiting = [await server.connect() for _ in range(3)]
        newest = await server.connect()
        assert await asyncio.gather(*map(is_open, waiting + [newest])) == [False, True, True, True]
        real = await server.sign_in()
        more = [await server.sign_in() for _ in range(5)]
        flood = [await server.connect() for _ in range(15)]
        assert sum(await asyncio.gather(*map(is_open, flood))) <= 3
        fire_events("full")
        for seen in await asyncio.gather(*(client.quiet() for client in [early, real, *more])):
            assert EVENT_METHODS <= set(methods(seen)), sorted(set(methods(seen)))
        assert await collect_reports(server) == []


@bounded(30)
async def test_dropping_a_client_whose_token_is_in_flight_leaves_nothing(monkeypatch, watch):
    monkeypatch.setattr(server_main, "MAX_PENDING_SIGN_INS", 2, raising=False)
    rng = random.Random(3)
    async with serving(monkeypatch) as server:
        for round_number in range(15):
            first, second = await server.connect(), await server.connect()
            first.write({"auth": server.token, "id": round_number})
            for _ in range(rng.randrange(0, 4)):
                await asyncio.sleep(0)
            third = await server.connect()
            reply = None
            try:
                reply = await first.recv(2)
            except ConnectionError:
                pass
            if reply is not None:
                assert reply["result"] == {"authenticated": True}
            for client in (first, second, third):
                client.writer.close()
                await server.finished(client)
            assert subscriptions() == NOTHING, round_number
        await asyncio.sleep(0.05)
        assert [c.late_writes for c in server.connections if c.late_writes] == []
        assert await collect_reports(server) == []


@pytest.mark.parametrize("loop_type", ["default_loop", "selector_loop"])
def test_real_clients_that_connect_together_all_sign_in(monkeypatch, watch, loop_type):
    """Forty clients connect and send the token before the daemon gets its next turn to run."""
    count, answered = 40, []

    async def scenario():
        loop = asyncio.get_running_loop()
        async with serving(monkeypatch) as server:
            sockets = []
            try:
                for i in range(count):
                    sock = socket.create_connection(("127.0.0.1", server.port), timeout=5)
                    sockets.append(sock)
                    sock.sendall((json.dumps({"auth": server.token, "id": i}) + "\n").encode())
                    sock.setblocking(False)
                for sock in sockets:
                    got = b""
                    try:
                        while b"authenticated" not in got:
                            chunk = await asyncio.wait_for(loop.sock_recv(sock, 4096), 5)
                            if not chunk:
                                break
                            got += chunk
                    except OSError:
                        pass
                    answered.append(b"authenticated" in got)
            finally:
                for sock in sockets:
                    sock.close()

    factory = asyncio.SelectorEventLoop if loop_type == "selector_loop" else None
    with asyncio.Runner(loop_factory=factory) as runner:
        runner.run(asyncio.wait_for(scenario(), 20))
    assert sum(answered) == count, f"only {sum(answered)} of {count} signed in"


@bounded()
async def test_leaving_right_after_sending_the_token_leaves_nothing(monkeypatch, watch):
    rng = random.Random(5)
    async with serving(monkeypatch) as server:
        for i in range(40):
            client = await server.connect()
            client.write({"auth": server.token, "id": i})
            for _ in range(rng.randrange(0, 8)):
                await asyncio.sleep(0)
            client.reset() if i % 2 else client.writer.close()
            await server.finished(client)
            assert subscriptions() == NOTHING, i
        await asyncio.sleep(0.05)
        assert [c.late_writes for c in server.connections if c.late_writes] == []
        assert await collect_reports(server) == []


@bounded(30)
async def test_clients_that_reset_before_they_are_accepted_leave_it_serving_and_quiet(monkeypatch, watch):
    linger = struct.pack("HH" if os.name == "nt" else "ii", 1, 0)
    async with serving(monkeypatch) as server:
        for _ in range(4):
            for _ in range(20):
                sock = socket.socket()
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, linger)
                sock.settimeout(2)
                try:
                    sock.connect(("127.0.0.1", server.port))
                    sock.sendall(b"junk")
                finally:
                    sock.close()
            await asyncio.sleep(0.05)
        await server.still_serves()
        assert subscriptions() == NOTHING and len(watch.handlers) == 1
        assert await collect_reports(server) == []


# ── A signed-in client next to one that is not ───────────────────────────────

@bounded(30)
async def test_a_signed_in_client_gets_everything_and_a_silent_one_nothing(monkeypatch, watch):
    async with serving(monkeypatch) as server:
        silent = await server.connect()
        client = await server.sign_in()
        await client.quiet()
        fire_events("first")
        seen = await client.quiet()
        for method in EVENT_METHODS:
            assert methods(seen).count(method) == 1, (method, methods(seen))
        silent.write(b"?\n")
        assert [m.get("error", {}).get("code") for m in await silent.quiet()] == [-32700]
        silent.writer.close()
        await server.finished(silent)
        for i in range(25):
            passer_by = await server.connect()
            passer_by.writer.close() if i % 2 else passer_by.reset()
            await server.finished(passer_by)
        await asyncio.to_thread(fire_events, "second")
        seen = await client.quiet()
        assert {"session/messageReceived", "process/started", "airgap/blocked"} <= set(methods(seen)), methods(seen)
        assert watch.mcp == ["start"] and len(watch.handlers) == 1
        assert subscriptions() == ONE_CLIENT and await collect_reports(server) == []


# ── A client that never reads ───────────────────────────────────────────────

def deaf_client(port):
    """A blocking socket with a tiny receive buffer that the test never reads from."""
    sock = socket.socket()
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 1024)
    sock.settimeout(10)
    sock.connect(("127.0.0.1", port))
    return sock


def unread_requests(token, count=6, size=1024 * 1024):
    """Sign in and ask for several large replies. One alone would be accepted whole and never back up."""
    lines = [json.dumps({"auth": token})]
    lines += [json.dumps({"jsonrpc": "2.0", "id": i, "method": "test.echo", "params": {"text": "z" * size}})
              for i in range(1, count + 1)]
    return ("\n".join(lines) + "\n").encode()


async def side_of(server, sock):
    port = sock.getsockname()[1]
    for _ in range(500):
        for connection in server.connections:
            if connection.port == port:
                return connection
        await asyncio.sleep(0.01)
    raise AssertionError("the server never accepted the connection")


@pytest.mark.parametrize("signed_in", [False, True])
@bounded(30)
async def test_a_client_that_never_reads_is_let_go(monkeypatch, watch, signed_in):
    monkeypatch.setattr(server_main, "CLOSE_TIMEOUT_S", 0.3, raising=False)
    monkeypatch.setattr(server_main, "SIGN_IN_TIMEOUT_S", 1.0, raising=False)
    async with serving(monkeypatch) as server:
        healthy = await server.sign_in()
        await healthy.quiet()
        sock = deaf_client(server.port)
        try:
            connection = await side_of(server, sock)
            data = unread_requests(server.token) if signed_in else b"junk\n" * 20_000
            await asyncio.wait_for(asyncio.to_thread(sock.sendall, data), 10)
            await until(lambda: connection.writer.transport.get_write_buffer_size() > 0, "the replies to back up")
            fire_events("while-stuck")
            seen = await healthy.quiet()
            assert EVENT_METHODS <= set(methods(seen)), sorted(set(methods(seen)))
            if signed_in:
                sock.shutdown(socket.SHUT_WR)
            done, _ = await asyncio.wait([connection.task], timeout=5)
            assert done, f"still open with {connection.writer.transport.get_write_buffer_size()} bytes unsent"
            healthy.writer.close()
            await server.finished(healthy)
            assert subscriptions() == NOTHING
            assert connection.late_writes == [] and await collect_reports(server) == []
        finally:
            sock.close()


# ── Turns that are waiting when their client leaves (the real agent, a scripted model) ──

def real_turns(monkeypatch, tool="shell_exec", gate=None):
    """One tool call that needs a person, then a short answer. Returns the list of model requests."""
    project = os.getcwd()
    config.set_trusted(project)
    for key, value in (("user.name", "t"), ("user.email", "t@example.com")):
        subprocess.run(["git", "-C", project, "config", key, value], check=True, timeout=30)
    subprocess.run(["git", "-C", project, "commit", "-q", "--allow-empty", "-m", "start"], check=True, timeout=30)
    requests = []

    async def stream(messages, tools=None, **kwargs):
        asked = [i for i, m in enumerate(messages) if m.get("role") == "user" and "task-" in str(m.get("content"))]
        word = re.search(r"task-(\w+)", str(messages[asked[-1]].get("content"))).group(1)
        requests.append(word)
        if gate is not None:
            await gate.wait()
        answered = any(m.get("role") == "tool" for m in messages[asked[-1]:])
        if tool is None or answered or requests.count(word) > 4:
            yield TextDelta(text="done")
            yield Done(usage={"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2})
            return
        args = ({"command": f"echo invented > {word}.txt"} if tool == "shell_exec"
                else {"questions": [{"question": "invented question?", "options": ["a", "b"]}]})
        yield ToolCallStart(tool_name=tool, tool_id=f"call-{word}")
        yield ToolCallDelta(tool_id=f"call-{word}", args_json_chunk=json.dumps(args))
        yield ToolCallEnd(tool_id=f"call-{word}")
        yield Done()

    async def no_title(handler, *args, **kwargs):
        return None

    monkeypatch.setattr("andromity.core.agent.stream_completion", stream)
    monkeypatch.setattr(JsonRpcHandler, "_generate_ai_session_name", no_title)
    monkeypatch.setattr(Session, "update_usage", lambda session, usage, model="": None)
    return requests


def turn_params(word, **extra):
    return {"prompt": f"task-{word}", "session_id": f"turn-{word}", "project_path": os.getcwd(), "mode": "safe",
            **extra}


def call(method, params, request_id=None):
    return {"jsonrpc": "2.0", "id": method if request_id is None else request_id, "method": method, "params": params}


def running_turns():
    return [t for t in asyncio.all_tasks() if not t.done() and getattr(t.get_coro(), "__name__", "") == "_run_stream"]


async def until(condition, what: str, timeout: float = 8.0):
    deadline = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < deadline, f"timed out waiting for {what}"
        await asyncio.sleep(0.02)


async def turns_over():
    await until(lambda: not running_turns(), "the turns to end")
    await asyncio.sleep(0.05)


def end_state(word):
    """The saved status of a chat, and whether its turn record was closed."""
    session = Session.load_by_id(f"turn-{word}")
    entry = session.undo_stack[-1] if session.undo_stack else {}
    return session.status, bool(entry.get("after_hash"))


@bounded()
async def test_leaving_stops_every_turn_that_waits_for_approval(monkeypatch, watch):
    requests = real_turns(monkeypatch)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        client.write(call("agent.prompt", turn_params("alpha"), 1))
        client.write(call("agent.prompt", turn_params("beta"), 2))
        asked = set()

        def both(message):
            if message.get("method") == "agent/toolApprovalRequired":
                asked.add(message["params"]["session_id"])
            return len(asked) == 2

        await client.recv_until(both, timeout=10)
        client.writer.close()
        await server.finished(client)
        await turns_over()
        assert [end_state(w) for w in ("alpha", "beta")] == [("cancelled", True)] * 2
        assert sorted(requests) == ["alpha", "beta"]
        assert not Path("alpha.txt").exists() and not Path("beta.txt").exists()
        assert await collect_reports(server) == []


@bounded()
async def test_an_approval_asked_after_the_client_left_stops_the_turn_at_once(monkeypatch, watch):
    gate = asyncio.Event()
    requests = real_turns(monkeypatch, gate=gate)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        client.write(call("agent.prompt", turn_params("alpha")))
        await until(lambda: requests, "the model request")
        client.writer.close()
        await server.finished(client)
        gate.set()
        await turns_over()
        assert end_state("alpha") == ("cancelled", True)
        assert requests == ["alpha"] and not Path("alpha.txt").exists()
        assert await collect_reports(server) == []


@bounded()
async def test_another_client_waiting_for_approval_is_not_touched(monkeypatch, watch):
    real_turns(monkeypatch)

    def asks(message):
        return message.get("method") == "agent/toolApprovalRequired"

    async with serving(monkeypatch) as server:
        first, second = await server.sign_in(), await server.sign_in()
        first.write(call("agent.prompt", turn_params("alpha")))
        await first.recv_until(asks, timeout=10)
        second.write(call("agent.prompt", turn_params("beta")))
        approval = (await second.recv_until(asks, timeout=10))[-1]["params"]["approval_id"]
        first.writer.close()
        await server.finished(first)
        await until(lambda: len(running_turns()) == 1, "only the first client's turn to stop")
        second.write(call("agent.approve_tool", {"approval_id": approval, "approved": True}))
        await second.recv_until(lambda m: m.get("method") == "agent/done", timeout=10)
        await turns_over()
        assert end_state("alpha") == ("cancelled", True)
        assert end_state("beta") == ("idle", True) and Path("beta.txt").exists()
        assert not Path("alpha.txt").exists()
        assert await collect_reports(server) == []


@pytest.mark.parametrize("when", ["asked_before_leaving", "asked_after_leaving"])
@bounded()
async def test_a_queued_message_behind_a_stopped_turn_does_not_start(monkeypatch, watch, when):
    gate = asyncio.Event()
    requests = real_turns(monkeypatch, gate=gate if when == "asked_after_leaving" else None)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        client.write(call("agent.prompt", turn_params("alpha")))
        if when == "asked_before_leaving":
            await client.recv_until(lambda m: m.get("method") == "agent/toolApprovalRequired", timeout=10)
        else:
            await until(lambda: requests, "the model request")
        client.write(call("agent.submit", {**turn_params("gamma"), "session_id": "turn-alpha", "delivery": "queue"}))
        queued = (await client.recv_until(lambda m: m.get("id") == "agent.submit"))[-1]
        assert queued["result"]["status"] == "pending", queued
        client.writer.close()
        await server.finished(client)
        gate.set()
        await turns_over()
        await asyncio.sleep(0.3)
        assert requests == ["alpha"] and running_turns() == []
        assert "task-gamma" not in json.dumps(Session.load_by_id("turn-alpha").messages)
        assert await collect_reports(server) == []


@bounded()
async def test_stop_followed_at_once_by_leaving_still_finishes_the_cleanup(monkeypatch, watch):
    real_turns(monkeypatch)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        client.write(call("agent.prompt", turn_params("alpha")))
        await client.recv_until(lambda m: m.get("method") == "agent/toolApprovalRequired", timeout=10)
        client.write(call("agent.cancel", {"session_id": "turn-alpha"}))
        client.writer.close()
        await server.finished(client)
        await turns_over()
        assert end_state("alpha") == ("cancelled", True)
        assert await collect_reports(server) == []


@bounded()
async def test_a_waiting_question_keeps_its_turn_when_the_client_leaves(monkeypatch, watch):
    real_turns(monkeypatch, tool="ask_questions")
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        client.write(call("agent.prompt", turn_params("alpha")))
        await client.recv_until(lambda m: m.get("method") == "agent/askQuestions", timeout=10)
        client.writer.close()
        await server.finished(client)
        assert await collect_reports(server) == []
        assert len(running_turns()) == 1
        assert end_state("alpha")[0] == "running"


@pytest.mark.parametrize("approved", [True, False])
@bounded()
async def test_an_answer_already_given_is_not_undone_by_leaving(monkeypatch, watch, approved):
    """Approve or reject, then the client goes before the turn has had its next step: the turn is not waiting."""
    real_turns(monkeypatch)
    sent = []
    handler = JsonRpcHandler(send_notification=sent.append)
    await handler.rpc_agent_prompt(turn_params("alpha"))
    await until(lambda: any(n.method == "agent/toolApprovalRequired" for n in sent), "the approval request")
    approval = next(n for n in sent if n.method == "agent/toolApprovalRequired").params["approval_id"]
    reply = await handler.rpc_agent_approve_tool({"approval_id": approval, "approved": approved})
    assert reply["success"] is True
    getattr(handler, "close", lambda: None)()
    await turns_over()
    assert end_state("alpha") == ("idle", True)
    assert Path("alpha.txt").exists() is approved


@bounded()
async def test_an_approval_sent_just_before_leaving_is_applied(monkeypatch, watch):
    """The approval and the end of the stream reach the server together."""
    real_turns(monkeypatch)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        client.write(call("agent.prompt", turn_params("alpha")))
        seen = await client.recv_until(lambda m: m.get("method") == "agent/toolApprovalRequired", timeout=10)
        client.write(call("agent.approve_tool", {"approval_id": seen[-1]["params"]["approval_id"], "approved": True}))
        client.writer.write_eof()
        await server.finished(client)
        await turns_over()
        assert end_state("alpha") == ("idle", True) and Path("alpha.txt").exists()


# ── Stop behaves as it always has when nobody disconnects (same expectations on older versions) ──

async def stopped_turn(monkeypatch, stop, wait_for_approval=True):
    requests = real_turns(monkeypatch)
    sent = []
    handler = JsonRpcHandler(send_notification=lambda n: sent.append(n.method))
    await handler.rpc_agent_prompt(turn_params("alpha"))
    if wait_for_approval:
        await until(lambda: "agent/toolApprovalRequired" in sent, "the approval request")
    mark = len(sent)
    replies = await stop(handler)
    await turns_over()
    return handler, replies, sent[mark:], requests


STOPPED = {"success": True, "session_id": "turn-alpha", "cancelled": True}


@bounded()
async def test_stop_with_an_approval_pending_is_unchanged(monkeypatch, watch):
    async def stop(handler):
        return [await handler.rpc_agent_cancel({"session_id": "turn-alpha"})]

    handler, replies, after, requests = await stopped_turn(monkeypatch, stop)
    assert replies == [STOPPED] and requests == ["alpha"]
    assert end_state("alpha") == ("cancelled", True)
    assert after.count("agent/cancelled") == 1 and after.count("agent/interactionResolved") == 1, after
    assert "agent/done" not in after and "agent/error" not in after
    assert await handler.rpc_agent_cancel({"session_id": "turn-alpha"}) == {**STOPPED, "cancelled": False}


@bounded()
async def test_stop_before_the_first_step_is_unchanged(monkeypatch, watch):
    async def stop(handler):
        return [await handler.rpc_agent_cancel({"session_id": "turn-alpha"})]

    _, replies, after, requests = await stopped_turn(monkeypatch, stop, wait_for_approval=False)
    assert replies == [STOPPED] and requests == []
    assert after.count("agent/cancelled") == 1, after
    assert Session.load_by_id("turn-alpha").status == "cancelled"


@bounded()
async def test_stop_pressed_twice_is_unchanged(monkeypatch, watch):
    async def stop(handler):
        return list(await asyncio.gather(handler.rpc_agent_cancel({"session_id": "turn-alpha"}),
                                         handler.rpc_agent_cancel({"session_id": "turn-alpha"})))

    _, replies, after, _ = await stopped_turn(monkeypatch, stop)
    assert replies == [STOPPED, STOPPED]
    assert after.count("agent/cancelled") == 1, after
    assert end_state("alpha") == ("cancelled", True)


# ── Scheduled jobs and clients that leave ───────────────────────────────────

def schedulers():
    return [t for t in asyncio.all_tasks()
            if not t.done() and getattr(t.get_coro(), "__qualname__", "") == "CronScheduler._run_loop"]


def job_state(job_id):
    project = str(Path.cwd().resolve())
    runs = [run.status for run in CronRunStore(project).list_runs(job_id)]
    return runs, CronStore(project).get(job_id).running_since


async def create_job(client, **extra):
    params = {"project_path": os.getcwd(), "name": "invented job", "prompt": "task-cron", "schedule": "every 1h",
              **extra}
    client.write(call("cron.create", params))
    reply = (await client.recv_until(lambda m: m.get("id") == "cron.create", timeout=10))[-1]
    return reply["result"]["id"]


@bounded()
async def test_a_job_running_when_its_client_leaves_finishes_and_is_recorded(monkeypatch, watch):
    gate = asyncio.Event()
    requests = real_turns(monkeypatch, tool=None, gate=gate)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        job_id = await create_job(client, run_now=True)
        await until(lambda: requests, "the run to reach the model")
        client.writer.close()
        await server.finished(client)
        assert schedulers() == []
        gc.collect()
        watcher = await server.sign_in()
        watcher.write(call("cron.list", {"project_path": os.getcwd()}))
        await watcher.recv_until(lambda m: m.get("id") == "cron.list")
        assert job_state(job_id)[0] == ["running"]
        gate.set()
        await until(lambda: job_state(job_id) == (["success"], None), f"the record, now {job_state(job_id)}")
        assert await collect_reports(server) == []


@bounded()
async def test_another_clients_scheduler_keeps_picking_up_due_jobs(monkeypatch, watch):
    monkeypatch.setattr(CronScheduler, "CHECK_INTERVAL", 0.05)
    real_turns(monkeypatch, tool=None)
    async with serving(monkeypatch) as server:
        first, second = await server.sign_in(), await server.sign_in()
        for client in (first, second):
            client.write(call("cron.list", {"project_path": os.getcwd()}))
            await client.recv_until(lambda m: m.get("id") == "cron.list")
        job_id = await create_job(second)
        first.writer.close()
        await server.finished(first)
        assert len(schedulers()) == 1
        store = CronStore(str(Path.cwd().resolve()))
        job = store.get(job_id)
        job.next_run_at = (datetime.now(timezone.utc) - timedelta(seconds=2)).isoformat()
        store.upsert(job)
        await second.recv_until(lambda m: m.get("method") == "cron/run_completed", timeout=8)
        await asyncio.sleep(0.2)
        assert job_state(job_id) == (["success"], None)
        assert await collect_reports(server) == []


@bounded()
async def test_leaving_while_the_job_list_is_being_fetched_leaves_no_scheduler(monkeypatch, watch):
    async with serving(monkeypatch) as server:
        for turns in range(10):
            client = await server.sign_in()
            client.write(call("cron.list", {"project_path": os.getcwd()}))
            for _ in range(turns):
                await asyncio.sleep(0)
            client.reset() if turns % 2 else client.writer.close()
            await server.finished(client)
        await asyncio.sleep(0.2)
        gc.collect()
        left = len(schedulers()), sum(ref() is not None for ref in watch.handlers)
        for task in schedulers():
            task.cancel()
        assert left == (0, 0), f"{left[0]} schedulers and {left[1]} handlers left"
        assert await collect_reports(server) == []


@bounded()
async def test_run_now_sent_just_before_leaving_runs_once_and_releases_the_job(monkeypatch, watch):
    real_turns(monkeypatch, tool=None)
    async with serving(monkeypatch) as server:
        client = await server.sign_in()
        job_id = await create_job(client, enabled=False)
        client.write(call("cron.run_now", {"project_path": os.getcwd(), "id": job_id}))
        client.writer.write_eof()
        await server.finished(client)
        await until(lambda: job_state(job_id) == (["success"], None), "the run record")
        assert schedulers() == []
        assert await collect_reports(server) == []


# ── The listening socket ────────────────────────────────────────────────────

def port_is_free(port, host="127.0.0.1"):
    sock = socket.socket(socket.AF_INET6 if ":" in host else socket.AF_INET)
    try:
        if os.name != "nt":
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((host, port))
        return True
    except OSError:
        return False
    finally:
        sock.close()


def raw_client(port, data=b"", host="127.0.0.1"):
    """Connect and send without giving the server a turn to run in between."""
    sock = socket.create_connection((host, port), timeout=5)
    if data:
        sock.sendall(data)
    sock.setblocking(False)
    return sock


async def read_until_closed(sock, timeout: float = 3.0) -> bytes:
    loop, got = asyncio.get_running_loop(), b""
    deadline = time.monotonic() + timeout
    while True:
        try:
            chunk = await asyncio.wait_for(loop.sock_recv(sock, 65536), max(0.05, deadline - time.monotonic()))
        except (TimeoutError, asyncio.TimeoutError):
            raise AssertionError(f"the connection is still open; received {got[:200]}") from None
        except OSError:
            return got
        if not chunk:
            return got
        got += chunk


def auth_line(token, request_id=1):
    return (json.dumps({"auth": token, "id": request_id}) + "\n").encode()


@pytest.mark.parametrize("code", [errno.EMFILE, errno.ENOBUFS, errno.EINVAL, 10057])
@bounded()
async def test_an_accept_error_neither_spins_nor_ends_the_server(monkeypatch, watch, code):
    monkeypatch.setattr(server_main, "ACCEPT_RETRY_S", 0.1, raising=False)
    loop = asyncio.get_running_loop()
    real_accept, failing, failures = loop.sock_accept, [False], []

    async def sock_accept(listener):
        if failing[0]:
            failures.append(1)
            await asyncio.sleep(0)
            raise OSError(code, "invented accept failure")
        return await real_accept(listener)

    monkeypatch.setattr(loop, "sock_accept", sock_accept)
    async with serving(monkeypatch) as server:
        failing[0] = True
        early = await server.sign_in()
        await asyncio.sleep(0.45)
        assert 2 <= len(failures) <= 8, f"{len(failures)} attempts in 0.45s"
        assert not server.task.done() and not port_is_free(server.port)
        early.write(call("test.echo", {"text": "served"}, "e"))
        assert (await early.recv_until(lambda m: m.get("id") == "e"))[-1]["result"] == {"text": "served"}
        failing[0] = False
        await server.still_serves()
        assert await collect_reports(server) == []
        monkeypatch.setattr(server_main, "ACCEPT_RETRY_S", 30.0, raising=False)
        failing[0] = True
        await server.sign_in()
        await asyncio.sleep(0.05)
        server.task.cancel()
        done, _ = await asyncio.wait([server.task], timeout=2)
        assert done, "the server waited out its retry delay before stopping"


@bounded()
async def test_endless_connection_errors_from_accept_do_not_starve_connected_clients(monkeypatch, watch):
    loop = asyncio.get_running_loop()
    real_accept, failing = loop.sock_accept, [False]

    async def sock_accept(listener):
        if failing[0]:
            await asyncio.sleep(0)
            raise ConnectionAbortedError("invented")
        return await real_accept(listener)

    monkeypatch.setattr(loop, "sock_accept", sock_accept)
    async with serving(monkeypatch) as server:
        failing[0] = True
        early = await server.sign_in()
        for i in range(20):
            early.write(call("test.echo", {"text": str(i)}, i))
            await early.recv_until(lambda m: m.get("id") == i, timeout=2)
        failing[0] = False
        await server.still_serves()
        assert not server.task.done()


@bounded()
async def test_a_client_whose_streams_cannot_be_made_is_closed_and_others_are_served(monkeypatch, watch):
    async with serving(monkeypatch) as server:
        watched, failures = asyncio.open_connection, [True]

        async def open_connection(*args, **kwargs):
            if kwargs.get("sock") is not None and failures:
                failures.pop()
                raise OSError("invented")
            return await watched(*args, **kwargs)

        monkeypatch.setattr(asyncio, "open_connection", open_connection)
        sock = raw_client(server.port)
        try:
            assert await read_until_closed(sock) == b""
        finally:
            sock.close()
        await server.still_serves()
        assert await collect_reports(server) == []


@bounded()
async def test_a_real_client_behind_a_pile_of_reset_connections_signs_in(monkeypatch, watch, caplog):
    linger = struct.pack("HH" if os.name == "nt" else "ii", 1, 0)
    async with serving(monkeypatch) as server:
        for attempt in range(6):
            for i in range(15):
                sock = socket.create_connection(("127.0.0.1", server.port), timeout=2)
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, linger)
                if i % 2:
                    sock.sendall(b"junk")
                sock.close()
            real = raw_client(server.port, auth_line(server.token))
            try:
                got = b""
                while b"\n" not in got:
                    got += await asyncio.wait_for(asyncio.get_running_loop().sock_recv(real, 4096), 3)
                assert b"authenticated" in got
            finally:
                real.close()
            assert not port_is_free(server.port)
        assert not server.task.done()
        assert [r.getMessage() for r in caplog.records if "Could not accept" in r.getMessage()] == []


@bounded(30)
async def test_cancelling_while_clients_are_arriving_closes_them_all(monkeypatch, watch):
    served_at_cancel = []
    for turns in range(0, 24, 3):
        async with serving(monkeypatch) as server:
            socks = [raw_client(server.port, auth_line(server.token) if i % 2 else b"") for i in range(6)]
            try:
                for _ in range(turns):
                    await asyncio.sleep(0)
                served_at_cancel.append(len(server.connections))
                server.task.cancel()
                done, _ = await asyncio.wait([server.task], timeout=3)
                assert done, f"the server did not stop (cancelled after {turns} turns)"
                for sock in socks:
                    await read_until_closed(sock)
                assert port_is_free(server.port) and subscriptions() == NOTHING, turns
                assert await collect_reports(server) == [], turns
            finally:
                for sock in socks:
                    sock.close()
    # The sweep means little unless it cancels both before anyone is served and well into serving them.
    assert min(served_at_cancel) == 0 and max(served_at_cancel) >= 3, served_at_cancel


@bounded()
async def test_cancelling_during_sign_in_and_during_a_refusal_does_not_wait(monkeypatch, watch):
    monkeypatch.setattr(server_main, "REFUSAL_LINGER_S", 30.0, raising=False)
    async with serving(monkeypatch) as server:
        silent, partial, refused = await server.connect(), await server.connect(), await server.connect()
        partial.write(b'{"auth":')
        refused.write({"auth": "wrong", "id": 1})
        assert (await refused.recv())["error"]["code"] == -32001
        signed = await server.sign_in()
        started = time.monotonic()
        server.task.cancel()
        done, _ = await asyncio.wait([server.task], timeout=3)
        assert done and time.monotonic() - started < 2
        for client in (silent, partial, refused, signed):
            await client.until_closed(timeout=2)
        assert [c.task.done() for c in server.connections] == [True] * 4
        assert port_is_free(server.port) and subscriptions() == NOTHING
        assert await collect_reports(server) == []


@bounded()
async def test_cancelling_with_a_client_that_never_reads_is_bounded(monkeypatch, watch):
    monkeypatch.setattr(server_main, "CLOSE_TIMEOUT_S", 0.3, raising=False)
    async with serving(monkeypatch) as server:
        sock = deaf_client(server.port)
        try:
            connection = await side_of(server, sock)
            await asyncio.wait_for(asyncio.to_thread(sock.sendall, unread_requests(server.token)), 10)
            await until(lambda: connection.writer.transport.get_write_buffer_size() > 0, "the reply to back up")
            server.task.cancel()
            done, _ = await asyncio.wait([server.task], timeout=3)
            assert done and connection.task.done()
            assert port_is_free(server.port) and subscriptions() == NOTHING
            assert await collect_reports(server) == []
        finally:
            sock.close()


def unused_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@bounded()
async def test_the_port_is_free_the_moment_a_cancelled_server_ends(monkeypatch, watch):
    port = unused_port()
    for _ in range(4):
        async with serving(monkeypatch, port=port) as server:
            await server.sign_in()
            await server.connect()
            assert not port_is_free(port)
            server.task.cancel()
            done, _ = await asyncio.wait([server.task], timeout=3)
            assert done and port_is_free(port)


@bounded()
async def test_a_port_in_use_is_still_an_error_at_start(monkeypatch, watch):
    async with serving(monkeypatch) as server:
        with pytest.raises(OSError):
            await asyncio.wait_for(server_main.start_tcp_server("127.0.0.1", server.port), 3)
        await server.still_serves()
    with socket.socket() as occupant:
        occupant.bind(("127.0.0.1", 0))
        occupant.listen()
        with pytest.raises(OSError):
            await asyncio.wait_for(server_main.start_tcp_server("127.0.0.1", occupant.getsockname()[1]), 3)
    assert subscriptions() == NOTHING


@bounded()
async def test_localhost_listens_on_both_address_families(monkeypatch, watch):
    families = {info[4][0] for info in socket.getaddrinfo("localhost", None, type=socket.SOCK_STREAM)}
    if not {"127.0.0.1", "::1"} <= families:
        pytest.skip("localhost has one address here")
    port = unused_port()
    async with serving(monkeypatch, host="localhost", port=port) as server:
        clients = []
        for host in ("127.0.0.1", "::1"):
            client = Client(*await asyncio.open_connection(host, port))
            server.clients.append(client)
            client.write({"auth": server.token, "id": host})
            await client.recv_until(lambda m: m.get("id") == host)
            clients.append(client)
            assert not port_is_free(port, host)
        fire_events("both")
        for client in clients:
            assert EVENT_METHODS <= set(methods(await client.quiet()))
        server.task.cancel()
        done, _ = await asyncio.wait([server.task], timeout=3)
        assert done
        for client in clients:
            await client.until_closed(timeout=2)
        assert port_is_free(port, "127.0.0.1") and port_is_free(port, "::1")
        assert subscriptions() == NOTHING and await collect_reports(server) == []


# ── The short wait after a refusal ──────────────────────────────────────────

@bounded()
async def test_a_refused_client_that_keeps_sending_is_cut_off_and_delays_nobody(monkeypatch, watch):
    monkeypatch.setattr(server_main, "REFUSAL_LINGER_S", 0.5, raising=False)
    async with serving(monkeypatch) as server:
        noisy = await server.connect()
        noisy.write({"auth": "wrong", "id": 1})
        assert (await noisy.recv())["error"]["code"] == -32001
        started = time.monotonic()
        sender = asyncio.create_task(keep_sending(noisy, b"x" * 65536, 0.001, 3))
        try:
            await server.still_serves()
            served = time.monotonic() - started
            await server.finished(noisy, timeout=3)
            took = time.monotonic() - started
        finally:
            sender.cancel()
            await asyncio.gather(sender, return_exceptions=True)
        assert served < 0.4 and took < 1.5, (served, took)
        assert subscriptions() == NOTHING and await collect_reports(server) == []


@bounded()
async def test_a_refused_client_that_never_reads_or_leaves_is_let_go(monkeypatch, watch):
    monkeypatch.setattr(server_main, "REFUSAL_LINGER_S", 0.3, raising=False)
    async with serving(monkeypatch) as server:
        sock = deaf_client(server.port)
        try:
            connection = await side_of(server, sock)
            sock.sendall((json.dumps({"auth": "wrong", "id": 1}) + "\n").encode())
            done, _ = await asyncio.wait([connection.task], timeout=2)
            assert done
        finally:
            sock.close()


@bounded()
async def test_many_held_refusals_stay_within_the_waiting_room(monkeypatch, watch):
    monkeypatch.setattr(server_main, "REFUSAL_LINGER_S", 20.0, raising=False)
    async with serving(monkeypatch) as server:
        wrong = (json.dumps({"auth": "wrong", "id": 1}) + "\n").encode()
        socks = [raw_client(server.port, wrong) for _ in range(80)]
        try:
            await until(lambda: len(server.connections) == 80, "all of them to be accepted")
            await asyncio.sleep(0.2)
            held = sum(not c.task.done() for c in server.connections)
            assert held <= server_main.MAX_PENDING_SIGN_INS, f"{held} connections held"
            started = time.monotonic()
            await server.still_serves()
            assert time.monotonic() - started < 1
        finally:
            for sock in socks:
                sock.close()
        await until(lambda: all(c.task.done() for c in server.connections), "the held ones to end", timeout=3)
        assert subscriptions() == NOTHING and await collect_reports(server) == []


def refused_with_data_behind(port, size):
    sock = socket.create_connection(("127.0.0.1", port), timeout=10)
    got = b""
    try:
        sock.sendall((json.dumps({"auth": "wrong", "id": 1}) + "\n").encode() + b"y" * size)
        while chunk := sock.recv(65536):
            got += chunk
    except OSError:
        pass
    sock.close()
    return b"-32001" in got


@pytest.mark.parametrize("loop_type", ["default_loop", "selector_loop"])
def test_the_refusal_arrives_with_megabytes_behind_it(monkeypatch, watch, loop_type):
    seen = []

    async def scenario():
        async with serving(monkeypatch) as server:
            for _ in range(4):
                seen.append(await asyncio.to_thread(refused_with_data_behind, server.port, 5 * 1024 * 1024))

    factory = asyncio.SelectorEventLoop if loop_type == "selector_loop" else None
    with asyncio.Runner(loop_factory=factory) as runner:
        runner.run(asyncio.wait_for(scenario(), 20))
    assert seen == [True] * 4


@pytest.mark.parametrize("loop_type", ["default_loop", "selector_loop"])
def test_dropping_a_waiting_client_is_not_reported_as_an_error(monkeypatch, watch, caplog, loop_type):
    """Silent and refused clients pushed out by newer ones are routine, not a connection error."""
    monkeypatch.setattr(server_main, "MAX_PENDING_SIGN_INS", 2, raising=False)
    monkeypatch.setattr(server_main, "REFUSAL_LINGER_S", 20.0, raising=False)

    async def scenario():
        async with serving(monkeypatch) as server:
            silent = await server.connect()
            refused = await server.connect()
            refused.write({"auth": "wrong", "id": 1})
            await refused.recv()
            newer = [await server.connect(), await server.connect()]
            await server.finished(silent, timeout=2)
            await server.finished(refused, timeout=2)
            assert len(newer) == 2

    factory = asyncio.SelectorEventLoop if loop_type == "selector_loop" else None
    with asyncio.Runner(loop_factory=factory) as runner:
        runner.run(asyncio.wait_for(scenario(), 15))
    noise = [r.getMessage() for r in caplog.records
             if r.name == "andromity.server" and r.levelno >= 30]
    assert noise == []


@pytest.mark.parametrize("name,args", [
    ("test_an_accept_error_neither_spins_nor_ends_the_server", (errno.EMFILE,)),
    ("test_cancelling_while_clients_are_arriving_closes_them_all", ()),
    ("test_cancelling_during_sign_in_and_during_a_refusal_does_not_wait", ()),
    ("test_cancelling_with_a_client_that_never_reads_is_bounded", ()),
    ("test_the_port_is_free_the_moment_a_cancelled_server_ends", ()),
    ("test_a_port_in_use_is_still_an_error_at_start", ()),
    ("test_a_refused_client_that_keeps_sending_is_cut_off_and_delays_nobody", ()),
    ("test_many_held_refusals_stay_within_the_waiting_room", ()),
])
def test_the_same_on_the_selector_loop(monkeypatch, watch, name, args):
    """The selector loop is the default on Linux and macOS."""
    scenario = globals()[name].__wrapped__
    with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
        runner.run(asyncio.wait_for(scenario(monkeypatch, watch, *args), 20))


# ── stdio mode ──────────────────────────────────────────────────────────────

def test_stdio_mode_starts_mcp_before_any_request_and_needs_no_sign_in(tmp_path):
    project = tmp_path / "stdio-project"
    (project / ".andromity").mkdir(parents=True)
    subprocess.run(["git", "init", "-q", str(project)], check=True, timeout=30)
    (project / ".andromity" / "mcp.json").write_text(
        json.dumps({"mcpServers": {"demo": {"command": "invented-server-not-installed"}}}), encoding="utf-8")
    env = {**os.environ, "PYTHONPATH": str(Path(andromity.__file__).parents[1]), "DO_NOT_TRACK": "1",
           "LITELLM_LOCAL_MODEL_COST_MAP": "True", "PYTHONIOENCODING": "utf-8"}
    proc = subprocess.Popen([sys.executable, "-m", "andromity.server.main", "--stdio"], cwd=project, env=env,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    lines: "queue.Queue[dict]" = queue.Queue()

    def pump():
        for line in proc.stdout:
            lines.put(json.loads(line))

    reader = threading.Thread(target=pump, daemon=True)
    reader.start()
    try:
        status = lines.get(timeout=30)
        assert status["method"] == "mcp/statusChanged" and status["params"]["name"] == "demo", status
        requests = [
            b"not json\n",
            b'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}}\n',
            b'{"jsonrpc":"2.0","id":2,"method":"no.such","params":{"token":"wrong"}}\n',
            b'{"auth":"wrong","id":3}\n',
            b'{"jsonrpc":"2.0","id":4,"method":"config.status"}\n',
        ]
        proc.stdin.write(b"".join(requests))
        proc.stdin.flush()
        replies = {}
        while len(replies) < 5:
            msg = lines.get(timeout=20)
            if "method" not in msg:
                replies[msg["id"]] = msg
        assert replies[None]["error"]["code"] == -32700
        assert replies[1]["result"]["agentInfo"]["name"] == "Andromity"
        assert replies[2]["error"]["code"] == -32601
        assert replies[3]["error"] == {"code": -32601, "message": "Method '' not found"}
        assert replies[4]["result"]["load_error"] is None
        proc.stdin.close()
        assert proc.wait(timeout=20) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=10)
        reader.join(5)
        proc.stdout.close()
        if not proc.stdin.closed:
            proc.stdin.close()
