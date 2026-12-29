import asyncio
import json
import logging
import os
import queue
import re
import socket
import sys
import threading
import time
import traceback
from contextlib import contextmanager
from typing import Any, Awaitable, Callable, Dict, Iterator, Optional, TextIO

from andromity.server.protocol import (
    PARSE_ERROR,
    JsonRpcNotification,
    JsonRpcRequest,
    JsonRpcResponse,
)
from andromity.server.rpc_handler import JsonRpcHandler

try:
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(line_buffering=True, write_through=True)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True, write_through=True)
except Exception:
    pass

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    stream=sys.stderr,  # IMPORTANT: log to stderr so stdout remains pure JSON-RPC
)
log = logging.getLogger("andromity.server")

# LiteLLM attaches its own colored handler to its "LiteLLM" logger AND that
# logger propagates to the root handler above — every litellm record was
# written twice to the daemon log. Keep litellm's own handler only and raise
# its level so per-request INFO spam stops.
_LITELLM_LOGGER = logging.getLogger("LiteLLM")
_LITELLM_LOGGER.propagate = False
_LITELLM_LOGGER.setLevel(logging.WARNING)


def _ensure_litellm_stub():
    try:
        candidates = []
        if getattr(sys, "frozen", False):
            mei = getattr(sys, "_MEIPASS", None)
            if mei:
                candidates.append(os.path.join(mei, "litellm"))
        from andromity.core.session import get_config_dir
        cache_dir = get_config_dir() / "cache" / "litellm"
        candidates.append(str(cache_dir))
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

def _prewarm_dependencies():
    """Background pre-warm for heavy AI packages so the first turn starts with 0ms import delay."""
    try:
        _ensure_litellm_stub()
        from andromity.core.litellm_loader import import_litellm
        import_litellm()
    except Exception:
        pass

# Importing litellm takes seconds of CPU and holds the GIL, so start it only
# after the client's first burst of startup requests has been answered.
PREWARM_DELAY_S = 1.0


def _start_prewarm() -> None:
    threading.Thread(target=_prewarm_dependencies, daemon=True).start()


import secrets
from pathlib import Path
from andromity.config import get_config_dir

MAX_LINE_LENGTH = 64 * 1024 * 1024  # 64MB max line size (supports massive 1M+ token context & rich sessions)

# A TCP client has this long, and this much for one line, to send the daemon token.
SIGN_IN_TIMEOUT_S = 30.0
SIGN_IN_LINE_LIMIT = 1024 * 1024
MAX_PENDING_SIGN_INS = 32
REFUSAL_LINGER_S = 1.0
CLOSE_TIMEOUT_S = 5.0
TCP_READ_CHUNK = 64 * 1024
TCP_BACKLOG = 100
ACCEPT_RETRY_S = 1.0
ERROR_NETNAME_DELETED = 64

# Quick calls the user waits on directly; slow requests holding every dispatch slot must not queue them.
UNQUEUED_METHODS = frozenset({
    "session.create", "session.get", "session.list", "config.status", "trust.status", "trust.set",
    "agent.prompt", "agent.cancel", "agent.approve_tool", "agent.reject_tool", "agent.answer_question",
})


SLOW_REQUEST_LOG_S = 5.0
SHUTDOWN_REPLY_WAIT_S = 2.0
LOOP_STALL_LOG_S = 2.0
LOOP_HEARTBEAT_S = 0.25


async def _dispatch_limited(semaphore: asyncio.Semaphore, msg_data: dict,
                            run: Callable[[dict], Awaitable[None]]) -> None:
    method = msg_data.get("method")
    name = re.sub(r"[\x00-\x1f\x7f]", "?", method[:80]) if isinstance(method, str) else "?"
    received = time.monotonic()
    waited = 0.0
    if isinstance(method, str) and method in UNQUEUED_METHODS:
        await run(msg_data)
    else:
        async with semaphore:
            waited = time.monotonic() - received
            await run(msg_data)
    took = time.monotonic() - received
    if took >= SLOW_REQUEST_LOG_S:
        log.info("RPC %s took %.1fs (%.1fs of it waiting for a free slot).", name, took, waited)


class _LineWriter:
    """Writes reply lines from its own thread, so a client that reads slowly never stalls the event loop."""

    def __init__(self, stream: TextIO):
        self._stream = stream
        self._lines: "queue.Queue[Optional[str]]" = queue.Queue()
        self._thread = threading.Thread(target=self._run, daemon=True, name="andromity-stdout")
        self._thread.start()

    def write(self, line: str) -> None:
        self._lines.put(line)

    def _run(self) -> None:
        while True:
            line = self._lines.get()
            if line is None:
                return
            try:
                self._stream.write(line)
                self._stream.flush()
            except Exception as e:
                log.debug("Could not write a reply to the client: %s", e)

    def close(self, timeout: float = 2.0) -> None:
        self._lines.put(None)
        self._thread.join(timeout)


class _LineReader:
    """Splits a TCP stream into lines, with a length limit the caller picks for each line."""

    def __init__(self, stream: asyncio.StreamReader):
        self._stream = stream
        self._buffer = bytearray()

    async def readline(self, limit: int) -> bytes:
        """The next line, or what is left when the client stops sending, or b"" when nothing is left."""
        searched = 0
        while True:
            newline = self._buffer.find(b"\n", searched)
            length = newline + 1 if newline >= 0 else len(self._buffer)
            if length > limit:
                raise ValueError(f"line exceeds {limit} bytes")
            if newline >= 0:
                break
            searched = length
            chunk = await self._stream.read(TCP_READ_CHUNK)
            if not chunk:
                break
            self._buffer += chunk
        line = bytes(self._buffer[:length])
        del self._buffer[:length]
        return line


class _LoopWatchdog:
    """Logs what the event loop is running when it stops turning, so a frozen daemon explains itself in the log."""

    def __init__(self) -> None:
        self._beat = time.monotonic()
        self._loop_thread = threading.get_ident()
        self._stop = threading.Event()
        self._task: Optional[asyncio.Task] = None
        self._thread = threading.Thread(target=self._watch, daemon=True, name="andromity-loop-watchdog")

    def start(self) -> None:
        self._task = asyncio.get_running_loop().create_task(self._heartbeat())
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._task is not None:
            self._task.cancel()

    async def _heartbeat(self) -> None:
        while True:
            self._beat = time.monotonic()
            await asyncio.sleep(LOOP_HEARTBEAT_S)

    def _watch(self) -> None:
        stalled_since: Optional[float] = None
        while not self._stop.wait(LOOP_HEARTBEAT_S * 2):
            last = self._beat
            silent = time.monotonic() - last
            if silent >= LOOP_STALL_LOG_S and stalled_since != last:
                stalled_since = last
                frame: Any = sys._current_frames().get(self._loop_thread)
                where = "".join(traceback.format_stack(frame)[-12:]) if frame is not None else "(no stack)\n"
                log.warning("The event loop has been blocked for %.1fs. It is running:\n%s", silent, where.rstrip())
            elif stalled_since is not None and last != stalled_since:
                log.warning("The event loop is running again after %.1fs.", last - stalled_since)
                stalled_since = None


def _get_or_create_daemon_token() -> str:
    """Retrieve or generate the daemon authentication token."""
    config_dir = get_config_dir()
    config_dir.mkdir(parents=True, exist_ok=True)
    token_file = config_dir / "daemon.token"
    if token_file.exists():
        try:
            tok = token_file.read_text(encoding="utf-8").strip()
            if tok:
                return tok
        except Exception:
            pass
    token = secrets.token_urlsafe(32)
    try:
        token_file.write_text(token, encoding="utf-8")
        if os.name != "nt":
            try:
                os.chmod(str(token_file), 0o600)
            except Exception:
                pass
    except Exception as e:
        log.warning("Failed to save daemon token: %s", e)
    return token


async def start_stdio_server():
    """Run JSON-RPC server communicating over standard input/output with thread-safe queue."""
    log.info("Starting Andromity JSON-RPC stdio server...")

    loop = asyncio.get_running_loop()
    input_queue = asyncio.Queue()

    def _stdin_reader_thread():
        try:
            while True:
                line = sys.stdin.readline(MAX_LINE_LENGTH + 1)
                if not line:
                    break
                if len(line) > MAX_LINE_LENGTH:
                    log.warning("Line exceeded max length limit (%d bytes), dropping", MAX_LINE_LENGTH)
                    # Drain the remainder of this oversized line to avoid corrupting subsequent frames
                    while not line.endswith("\n"):
                        chunk = sys.stdin.readline(MAX_LINE_LENGTH + 1)
                        if not chunk or chunk.endswith("\n"):
                            break
                    continue
                loop.call_soon_threadsafe(input_queue.put_nowait, line)
        except Exception as e:
            log.warning("stdin reader thread error: %s", e)
        finally:
            loop.call_soon_threadsafe(input_queue.put_nowait, None)

    reader_thread = threading.Thread(target=_stdin_reader_thread, daemon=True)
    reader_thread.start()

    writer = _LineWriter(sys.stdout)
    watchdog = _LoopWatchdog()
    semaphore = asyncio.Semaphore(16)

    async def _send_dict(data: dict):
        writer.write(json.dumps(data) + "\n")

    async def _send_notification(notif: JsonRpcNotification):
        await _send_dict(notif.to_dict())

    from andromity.core.db import init_schema
    try:
        init_schema()
    except Exception as e:
        log.warning("Database schema initialization failed: %s", e)

    handler = JsonRpcHandler(send_notification=_send_notification)
    handler.start_mcp_soon()

    async def _run_request(msg_data: dict):
        try:
            req = JsonRpcRequest.from_dict(msg_data)
            resp = await handler.handle_request(req)
            if resp is not None:
                await _send_dict(resp.to_dict())
        except Exception as e:
            log.exception("Error processing RPC request: %s", e)

    async def _dispatch_request(msg_data: dict):
        await _dispatch_limited(semaphore, msg_data, _run_request)

    in_flight: set = set()

    log.info("Andromity JSON-RPC stdio server ready and listening.")
    loop.call_later(PREWARM_DELAY_S, _start_prewarm)
    watchdog.start()
    from andromity.telemetry import send_feature_used
    send_feature_used("app_started")

    try:
        while True:
            try:
                line = await input_queue.get()
                if line is None:
                    log.info("EOF received on stdin, shutting down stdio server.")
                    break

                line_str = line.strip()
                if not line_str:
                    continue

                try:
                    msg = json.loads(line_str)
                except json.JSONDecodeError as e:
                    err_resp = JsonRpcResponse.err(None, PARSE_ERROR, f"Invalid JSON: {e}")
                    await _send_dict(err_resp.to_dict())
                    continue

                if isinstance(msg, dict):
                    task = asyncio.create_task(_dispatch_request(msg))
                    in_flight.add(task)
                    task.add_done_callback(in_flight.discard)

            except asyncio.CancelledError:
                log.info("Server task cancelled.")
                break
            except Exception as e:
                log.exception("Unexpected error in stdio server loop: %s", e)
        if in_flight:
            await asyncio.wait(set(in_flight), timeout=SHUTDOWN_REPLY_WAIT_S)
    finally:
        watchdog.stop()
        writer.close()


def _carries_token(msg: Dict[str, Any], daemon_token: str) -> bool:
    params = msg.get("params")
    token = msg.get("auth") or (params.get("token") if isinstance(params, dict) else None)
    return bool(token) and secrets.compare_digest(
        str(token).encode("utf-8", "surrogatepass"), daemon_token.encode("utf-8", "surrogatepass"))


async def _sign_in(lines: _LineReader, send: Callable[[dict], Awaitable[None]],
                   daemon_token: str) -> Optional[Dict[str, Any]]:
    """The message that carried the daemon token, or None when the client left or sent a wrong one."""
    while line := await lines.readline(SIGN_IN_LINE_LIMIT):
        text = line.decode("utf-8").strip()
        if not text:
            continue
        try:
            msg = json.loads(text)
        except json.JSONDecodeError as e:
            await send(JsonRpcResponse.err(None, PARSE_ERROR, f"Invalid JSON: {e}").to_dict())
            continue
        if not isinstance(msg, dict):
            continue
        if _carries_token(msg, daemon_token):
            return msg
        await send(JsonRpcResponse.err(
            msg.get("id"), -32001, "Unauthorized: Invalid or missing daemon token").to_dict())
        return None
    return None


async def _serve_signed_in(lines: _LineReader, send: Callable[[dict], Awaitable[None]],
                           first: Dict[str, Any]) -> None:
    """Answer one signed-in client until it leaves. Only this function gives a TCP client a handler."""
    semaphore = asyncio.Semaphore(8)
    in_flight: set = set()

    async def _send_notification(notif: JsonRpcNotification):
        await send(notif.to_dict())

    handler = JsonRpcHandler(send_notification=_send_notification)

    async def _run_request(msg_data: dict):
        try:
            req = JsonRpcRequest.from_dict(msg_data)
            resp = await handler.handle_request(req)
            if resp is not None:
                await send(resp.to_dict())
        except Exception as e:
            log.exception("Error processing TCP RPC request: %s", e)

    def _dispatch(msg_data: dict) -> None:
        task = asyncio.create_task(_dispatch_limited(semaphore, msg_data, _run_request))
        in_flight.add(task)
        task.add_done_callback(in_flight.discard)

    try:
        handler.start_mcp_soon()
        if "auth" in first and "method" not in first:
            await send({"jsonrpc": "2.0", "id": first.get("id"), "result": {"authenticated": True}})
        else:
            _dispatch(first)

        while line := await lines.readline(MAX_LINE_LENGTH):
            text = line.decode("utf-8").strip()
            if not text:
                continue
            try:
                msg = json.loads(text)
            except json.JSONDecodeError as e:
                await send(JsonRpcResponse.err(None, PARSE_ERROR, f"Invalid JSON: {e}").to_dict())
                continue
            if isinstance(msg, dict):
                _dispatch(msg)
    finally:
        try:
            # Requests that arrived just before the client left still take effect.
            await asyncio.sleep(0)
        finally:
            handler.close()


async def _let_refusal_arrive(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    """Read what the client still sends: closing with unread data resets the connection and can lose the answer."""
    writer.write_eof()
    try:
        async with asyncio.timeout(REFUSAL_LINGER_S):
            while await reader.read(TCP_READ_CHUNK):
                pass
    except TimeoutError:
        pass


async def _close_connection(writer: asyncio.StreamWriter) -> None:
    writer.close()
    try:
        async with asyncio.timeout(CLOSE_TIMEOUT_S):
            await writer.wait_closed()
    except Exception:
        writer.transport.abort()


@contextmanager
def _without_lost_accept_reports() -> Iterator[None]:
    """On Windows asyncio also reports every connection that was reset before it was accepted as an unhandled error."""
    loop = asyncio.get_running_loop()
    previous = loop.get_exception_handler()

    def handle(running: asyncio.AbstractEventLoop, context: Dict[str, Any]) -> None:
        if getattr(context.get("exception"), "winerror", None) == ERROR_NETNAME_DELETED:
            return
        if previous is not None:
            previous(running, context)
        else:
            running.default_exception_handler(context)

    loop.set_exception_handler(handle)
    try:
        yield
    finally:
        loop.set_exception_handler(previous)


async def _accept_clients(listener: socket.socket, serve: Callable[[socket.socket], None]) -> None:
    """Accept clients until cancelled. asyncio's own server closes the listening socket for good on Windows
    when a client resets its connection before it is accepted."""
    loop = asyncio.get_running_loop()
    while True:
        try:
            conn, _ = await loop.sock_accept(listener)
        except OSError as e:
            if not isinstance(e, ConnectionError) and getattr(e, "winerror", None) != ERROR_NETNAME_DELETED:
                log.warning("Could not accept a TCP client: %s", e)
                await asyncio.sleep(ACCEPT_RETRY_S)
        else:
            serve(conn)
        await asyncio.sleep(0)


async def start_tcp_server(host: str = "127.0.0.1", port: int = 8765, allow_remote: bool = False):
    """Run JSON-RPC server listening on a TCP socket with token auth and connection limits."""
    # Enforce loopback check unless explicitly allowed
    if host not in ("127.0.0.1", "::1", "localhost") and not allow_remote:
        raise ValueError(
            f"Refusing to bind TCP server to non-loopback host {host!r} without --allow-remote flag"
        )

    daemon_token = _get_or_create_daemon_token()
    asyncio.get_running_loop().call_later(PREWARM_DELAY_S, _start_prewarm)
    log.info("Starting Andromity JSON-RPC TCP server on %s:%d (auth enabled)...", host, port)
    not_signed_in: Dict[asyncio.StreamWriter, None] = {}

    async def handle_client(conn: socket.socket):
        try:
            reader, writer = await asyncio.open_connection(sock=conn, limit=TCP_READ_CHUNK)
        except OSError as e:
            log.debug("Client left before it was served: %s", e)
            conn.close()
            return
        peer = writer.get_extra_info("peername")
        write_lock = asyncio.Lock()
        lines = _LineReader(reader)

        async def _send_dict(data: dict):
            line = json.dumps(data) + "\n"
            async with write_lock:
                if writer.is_closing():
                    return
                try:
                    writer.write(line.encode("utf-8"))
                    await writer.drain()
                except ConnectionError as e:
                    log.debug("Could not write to %s: %s", peer, e)

        log.info("Client connected: %s", peer)
        # The client that has waited longest makes room, so idle connections can't lock a real client out.
        if len(not_signed_in) >= MAX_PENDING_SIGN_INS:
            oldest = next(iter(not_signed_in))
            del not_signed_in[oldest]
            oldest.transport.abort()
        not_signed_in[writer] = None
        try:
            try:
                async with asyncio.timeout(SIGN_IN_TIMEOUT_S):
                    first = await _sign_in(lines, _send_dict, daemon_token)
            except TimeoutError:
                log.info("Client %s did not sign in within %.0fs.", peer, SIGN_IN_TIMEOUT_S)
                return
            if first is None:
                await _let_refusal_arrive(reader, writer)
                return
            if writer.is_closing():
                return
            not_signed_in.pop(writer, None)
            await _serve_signed_in(lines, _send_dict, first)
        except Exception as e:
            log.warning("Connection error with %s: %s", peer, e)
        finally:
            log.info("Client disconnected: %s", peer)
            try:
                await _close_connection(writer)
            finally:
                not_signed_in.pop(writer, None)

    clients: set = set()

    def _serve(conn: socket.socket) -> None:
        task = asyncio.create_task(handle_client(conn))
        clients.add(task)
        task.add_done_callback(clients.discard)

    bound = await asyncio.start_server(lambda *_: None, host, port, start_serving=False)
    listeners = [sock.dup() for sock in bound.sockets]
    bound.close()
    try:
        for listener in listeners:
            listener.listen(TCP_BACKLOG)
            listener.setblocking(False)
        with _without_lost_accept_reports():
            await asyncio.gather(*(_accept_clients(listener, _serve) for listener in listeners))
    finally:
        for listener in listeners:
            listener.close()
        for task in list(clients):
            task.cancel()
        await asyncio.gather(*clients, return_exceptions=True)


def main():
    import argparse
    parser = argparse.ArgumentParser(description="Andromity JSON-RPC Daemon Server")
    parser.add_argument("--stdio", action="store_true", default=True, help="Run over stdio (default)")
    parser.add_argument("--port", type=int, default=None, help="Run TCP server on specified port")
    parser.add_argument("--host", type=str, default="127.0.0.1", help="TCP host to bind (default 127.0.0.1)")
    parser.add_argument("--allow-remote", action="store_true", default=False, help="Allow non-loopback TCP host binding")
    args = parser.parse_args()

    if args.port is not None:
        asyncio.run(start_tcp_server(host=args.host, port=args.port, allow_remote=args.allow_remote))
    else:
        asyncio.run(start_stdio_server())


if __name__ == "__main__":
    main()
