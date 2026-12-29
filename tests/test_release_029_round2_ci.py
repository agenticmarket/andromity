"""The CI reviewer sends OpenRouter the id it lists. A local server answers the real LiteLLM client."""
import http.server
import json
import os
import threading

os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")

import litellm
import pytest

from andromity.ci.pr_reviewer import generate_pr_review


@pytest.fixture
def sent(monkeypatch):
    models = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            models.append(json.loads(self.rfile.read(int(self.headers["Content-Length"])))["model"])
            data = json.dumps({"id": "c", "object": "chat.completion", "created": 0, "model": "m", "choices": [
                {"index": 0, "message": {"role": "assistant", "content": "Looks fine."}, "finish_reason": "stop"}]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
    real = litellm.completion
    url = f"http://127.0.0.1:{server.server_address[1]}/v1"
    monkeypatch.setattr(litellm, "completion", lambda **kwargs: real(**{**kwargs, "api_base": url}))
    for name in ("OPENROUTER_API_KEY", "GEMINI_API_KEY"):
        monkeypatch.setenv(name, "sk-or-test")
    yield models
    server.shutdown()
    server.server_close()


@pytest.mark.parametrize("model,listed", [
    ("openrouter/vendor/model", "vendor/model"),
    ("openrouter/free", "openrouter/free"),
    ("openrouter/openrouter/free", "openrouter/free"),
    ("openrouter/vendor/model:free", "vendor/model:free"),
    ("openrouter/~anthropic/claude-opus-latest", "~anthropic/claude-opus-latest"),
])
def test_the_ci_reviewer_sends_the_listed_openrouter_id(sent, model, listed):
    review = generate_pr_review("diff --git a/x b/x\n+1", "title", "body", model=model, api_key="sk-or-test")
    assert sent == [listed], review
