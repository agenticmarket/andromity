"""Model catalog - available models per provider with descriptions."""
import errno
import re
from pathlib import Path
import threading
from typing import Any

_DISK_CACHE_LOCK = threading.Lock()

MODEL_CATALOG = {
    "andromity": {
        "name": "Andromity Cloud Gateway (Managed)",
        "requires_env": None,
        "base_url": "https://gateway.agenticmarket.dev/v1",
        "models": [
            {"id": "auto", "name": "Andromity Auto", "desc": "Autonomous intelligence engine optimized for agentic coding", "context": "256K", "pricing": "Included", "is_free": True, "tags": ["auto", "recommended"]},
        ],
    },
    "anthropic": {
        "name": "Anthropic",
        "requires_env": "ANTHROPIC_API_KEY",
        "models": [
            {"id": "claude-opus-5", "name": "Claude Opus 5", "desc": "Best for complex agentic coding & enterprise work", "context": "1M", "pricing": "$5/$25 per MTok"},
            {"id": "claude-sonnet-5", "name": "Claude Sonnet 5", "desc": "Best balance of speed & intelligence", "context": "1M", "pricing": "$3/$15 per MTok"},
            {"id": "claude-haiku-4-5-20251001", "name": "Claude Haiku 4.5", "desc": "Fastest, near-frontier intelligence", "context": "200K", "pricing": "$0.80/$4 per MTok"},
            {"id": "claude-opus-4-6", "name": "Claude Opus 4.6", "desc": "Previous gen flagship (still excellent)", "context": "1M", "pricing": "$5/$25 per MTok"},
            {"id": "claude-sonnet-4-6", "name": "Claude Sonnet 4.6", "desc": "Previous gen balanced (fast + capable)", "context": "1M", "pricing": "$3/$15 per MTok"},
        ],
    },
    "openai": {
        "name": "OpenAI",
        "requires_env": "OPENAI_API_KEY",
        "models": [
            {"id": "gpt-5.6-sol", "name": "GPT-5.6 Sol", "desc": "Most capable, best for complex tasks", "context": "128K", "pricing": "$10/$30 per MTok"},
            {"id": "gpt-5.6-terra", "name": "GPT-5.6 Terra", "desc": "Balanced performance & cost", "context": "128K", "pricing": "$2.50/$10 per MTok"},
            {"id": "gpt-5.6-luna", "name": "GPT-5.6 Luna", "desc": "Fastest & most affordable", "context": "128K", "pricing": "$0.50/$2 per MTok"},
            {"id": "gpt-5.4", "name": "GPT-5.4", "desc": "Previous gen flagship", "context": "128K", "pricing": "$5/$15 per MTok"},
            {"id": "gpt-5.4-mini", "name": "GPT-5.4 Mini", "desc": "Fast & cost-effective", "context": "128K", "pricing": "$0.40/$1.20 per MTok"},
            {"id": "gpt-4.1", "name": "GPT-4.1", "desc": "Solid general purpose", "context": "1M", "pricing": "$2/$8 per MTok"},
            {"id": "o3", "name": "o3", "desc": "Reasoning model", "context": "200K", "pricing": "$2/$8 per MTok"},
            {"id": "o4-mini", "name": "o4-mini", "desc": "Fast reasoning", "context": "200K", "pricing": "$1.10/$4.40 per MTok"},
        ],
    },
    "google": {
        "name": "Google (Gemini)",
        "requires_env": "GEMINI_API_KEY",
        "models": [
            {"id": "gemini-3.1-pro", "name": "Gemini 3.1 Pro", "desc": "Most intelligent, best for complex tasks", "context": "1M", "pricing": "$1.25/$5 per MTok"},
            {"id": "gemini-3.6-flash", "name": "Gemini 3.6 Flash", "desc": "Frontier perf at fraction of cost", "context": "1M", "pricing": "$0.075/$0.30 per MTok"},
            {"id": "gemini-3.5-flash", "name": "Gemini 3.5 Flash", "desc": "Fast & efficient", "context": "1M", "pricing": "$0.075/$0.30 per MTok"},
            {"id": "gemini-2.5-pro", "name": "Gemini 2.5 Pro", "desc": "Previous gen pro (still strong)", "context": "1M", "pricing": "$1.25/$5 per MTok"},
            {"id": "gemini-2.5-flash", "name": "Gemini 2.5 Flash", "desc": "Previous gen flash (fast & cheap)", "context": "1M", "pricing": "$0.15/$0.60 per MTok"},
        ],
    },
    "ollama": {
        "name": "Ollama (Local)",
        "requires_env": None,
        "base_url": "http://localhost:11434",
        "models": [
            {"id": "llama3.1", "name": "Llama 3.1", "desc": "Best all-round (8B/70B/405B)", "context": "128K", "sizes": ["8b", "70b", "405b"]},
            {"id": "llama3.3", "name": "Llama 3.3", "desc": "Near-frontier 70B", "context": "128K", "sizes": ["70b"]},
            {"id": "qwen2.5", "name": "Qwen 2.5", "desc": "Multilingual, wide size range", "context": "128K", "sizes": ["0.5b", "1.5b", "3b", "7b", "14b", "32b", "72b"]},
            {"id": "qwen2.5-coder", "name": "Qwen 2.5 Coder", "desc": "Best for coding tasks", "context": "128K", "sizes": ["1.5b", "7b", "14b", "32b"]},
            {"id": "gemma3", "name": "Gemma 3", "desc": "Vision + text (Google)", "context": "128K", "sizes": ["1b", "4b", "12b", "27b"]},
            {"id": "mistral", "name": "Mistral", "desc": "Fast & reliable classic", "context": "32K", "sizes": ["7b"]},
            {"id": "phi4", "name": "Phi-4", "desc": "Reasoning in small model (14B)", "context": "16K", "sizes": ["14b"]},
            {"id": "deepseek-r1", "name": "DeepSeek-R1", "desc": "Step-by-step reasoning", "context": "128K", "sizes": ["1.5b", "7b", "8b", "14b", "32b", "70b"]},
            {"id": "codellama", "name": "Code Llama", "desc": "Code generation specialist", "context": "16K", "sizes": ["7b", "13b", "34b", "70b"]},
            {"id": "llava", "name": "LLaVA", "desc": "Vision - image understanding", "context": "4K", "sizes": ["7b", "13b", "34b"]},
        ],
    },
    "deepseek": {
        "name": "DeepSeek",
        "requires_env": "DEEPSEEK_API_KEY",
        "models": [
            {"id": "deepseek-chat", "name": "DeepSeek V3", "desc": "General purpose, excellent value", "context": "128K", "pricing": "$0.27/$1.10 per MTok"},
            {"id": "deepseek-reasoner", "name": "DeepSeek R1", "desc": "Reasoning model", "context": "128K", "pricing": "$0.55/$2.19 per MTok"},
        ],
    },
    "groq": {
        "name": "Groq (Fast Inference)",
        "requires_env": "GROQ_API_KEY",
        "models": [
            {"id": "llama-3.3-70b-versatile", "name": "Llama 3.3 70B", "desc": "Near-frontier, ultra-fast on Groq", "context": "128K", "pricing": "Free tier available"},
            {"id": "llama-3.1-8b-instant", "name": "Llama 3.1 8B", "desc": "Fastest, good for simple tasks", "context": "128K", "pricing": "Free tier available"},
            {"id": "openai/gpt-oss-120b", "name": "GPT-OSS 120B", "desc": "Open-weight reasoning model", "context": "128K", "pricing": "Free tier available"},
        ],
    },
    "openrouter": {
        "name": "OpenRouter (All Models)",
        "requires_env": "OPENROUTER_API_KEY",
        "models": [
            {"id": "deepseek/deepseek-v4.1-flash", "name": "DeepSeek V4.1 Flash", "desc": "Ultra-fast, cost-effective coding & reasoning", "context": "128K", "pricing": "OpenRouter pricing"},
            {"id": "~anthropic/claude-sonnet-latest", "name": "Claude Sonnet (latest)", "desc": "Always the newest Claude Sonnet", "context": "200K", "pricing": "OpenRouter pricing"},
            {"id": "openai/gpt-4o", "name": "GPT-4o", "desc": "Flagship OpenAI model", "context": "128K", "pricing": "OpenRouter pricing"},
            {"id": "~deepseek/deepseek-pro-latest", "name": "DeepSeek Pro (latest)", "desc": "Always the newest DeepSeek Pro", "context": "128K", "pricing": "OpenRouter pricing"},
            {"id": "~google/gemini-flash-latest", "name": "Gemini Flash (latest)", "desc": "Always the newest Gemini Flash", "context": "1M", "pricing": "OpenRouter pricing"},
            {"id": "meta-llama/llama-3.3-70b-instruct", "name": "Llama 3.3 70B", "desc": "Meta open flagship", "context": "128K", "pricing": "OpenRouter pricing"},
        ],
    },
    "nvidia": {
        "name": "NVIDIA NIM (Cloud API)",
        "requires_env": "NVIDIA_API_KEY",
        "base_url": "https://integrate.api.nvidia.com/v1",
        "models": [
            {"id": "nvidia/nemotron-3.5-lightning-30b-a3b", "name": "Nemotron 3.5 Lightning", "desc": "Small, fast NVIDIA reasoning model", "context": "128K", "pricing": "NVIDIA NIM API / Free credits"},
            {"id": "nvidia/nemotron-3-ultra-550b-a55b", "name": "Nemotron 3 Ultra", "desc": "NVIDIA flagship open model", "context": "128K", "pricing": "NVIDIA NIM API"},
            {"id": "mistralai/mistral-large-4-1t-a52b", "name": "Mistral Large 4", "desc": "Mistral flagship model", "context": "128K", "pricing": "NVIDIA NIM API"},
            {"id": "minimaxai/minimax-m3.1-flash", "name": "MiniMax M3.1 Flash", "desc": "Fast MiniMax model", "context": "128K", "pricing": "NVIDIA NIM API"},
        ],
    },
}


def get_provider_list():
    """Get list of available providers."""
    return [
        {"key": k, "name": v["name"], "requires_env": v.get("requires_env")}
        for k, v in provider_catalog().items()
    ]


def provider_catalog() -> dict:
    from andromity.config import config
    result = {key: dict(value) for key, value in MODEL_CATALOG.items()}
    for saved in config.list_providers():
        name = saved.get("name")
        if not name:
            continue
        info = {**result.get(name, {}), "name": saved.get("display_name") or result.get(name, {}).get("name", name)}
        if saved.get("base_url"):
            info["base_url"] = saved["base_url"]
        from andromity.core.effort import configured_reasoning_efforts
        efforts = configured_reasoning_efforts(name, saved)
        models = [dict(m) for m in info.get("models", [])]
        if saved.get("model") and not any(m["id"] == saved["model"] for m in models):
            model_item: dict[str, Any] = {"id": saved["model"], "description": "Configured model"}
            if efforts:
                model_item["reasoning"] = {"supported_efforts": list(efforts)}
            models.insert(0, normalize_endpoint_model(model_item, name))
        elif efforts:
            for m in models:
                m.setdefault("reasoning", {"supported_efforts": list(efforts)})
        info["models"] = models
        result[name] = info
    return result


def get_models_for_provider(provider_key: str):
    """Get available models for a provider."""
    provider = provider_catalog().get(provider_key, {})
    return provider.get("models", [])


def get_provider_display_name(provider_key: str):
    """Get display name for a provider."""
    provider = provider_catalog().get(provider_key, {})
    return provider.get("name", provider_key)


_CTX_SIZE_MAP = {
    "4K": 4_096, "8K": 8_192, "16K": 16_384, "32K": 32_768,
    "64K": 65_536, "128K": 131_072, "200K": 200_000, "256K": 262_144, "1M": 1_048_576, "Local": 0,
}


_MEM_CONTEXT_CACHE: dict = {}
_MEM_CONTEXT_CACHE_MTIME: float = 0.0

def _load_mem_context_cache() -> dict:
    global _MEM_CONTEXT_CACHE, _MEM_CONTEXT_CACHE_MTIME
    cache_path = _get_context_cache_path()
    if not cache_path.exists():
        _MEM_CONTEXT_CACHE = {}
        _MEM_CONTEXT_CACHE_MTIME = 0.0
        return _MEM_CONTEXT_CACHE
    try:
        mtime = cache_path.stat().st_mtime
        if _MEM_CONTEXT_CACHE and mtime <= _MEM_CONTEXT_CACHE_MTIME:
            return _MEM_CONTEXT_CACHE
        import json
        with open(cache_path, "r", encoding="utf-8") as f:
            _MEM_CONTEXT_CACHE = json.load(f)
        _MEM_CONTEXT_CACHE_MTIME = mtime
    except Exception:
        if _MEM_CONTEXT_CACHE is None:
            _MEM_CONTEXT_CACHE = {}
    return _MEM_CONTEXT_CACHE or {}

def _get_context_cache_path() -> Path:
    from andromity.config import get_config_dir
    return get_config_dir() / "model_context_cache.json"

def get_context_limit_for_model(provider_key: str, model_id: str) -> int:
    """Return context window size in tokens for a given provider + model.
    Checks live cache first, then falls back to catalog and Ollama live query.
    Returns 32768 if unknown.
    """
    from andromity.core.connections import listed_model_id
    model_id = listed_model_id(provider_key, model_id)
    # 1. Check live cache from memory (super-fast, avoiding disk I/O in loops)
    cache = _load_mem_context_cache()
    cached_ctx = cache.get(provider_key, {}).get(model_id)
    if cached_ctx:
        return cached_ctx

    # 2. Check hardcoded catalog
    provider = MODEL_CATALOG.get(provider_key, {})
    for m in provider.get("models", []):
        if m["id"] == model_id:
            ctx_str = m.get("context", "")
            # Try direct number string (e.g. "131072")
            try:
                return int(ctx_str)
            except (ValueError, TypeError):
                pass
            # Parse shorthand (e.g. "128K", "1M")
            return _CTX_SIZE_MAP.get(ctx_str.strip(), 32768)
    # Unknown model — try Ollama live query (with strict 300ms timeout)
    if provider_key == "ollama":
        return get_ollama_num_ctx(model_id)
    # Unknown cloud model — assume 128K (safe minimum for modern cloud models)
    return 131072


def _openrouter_can_run_agent(item: dict) -> bool:
    """Whether a listed OpenRouter model answers chat requests that carry tools, as far as its metadata says."""
    endpoints, parameters = item.get("endpoints"), item.get("supported_parameters")
    if (isinstance(endpoints, list) and endpoints and all(isinstance(path, str) for path in endpoints)
            and not any(path.endswith("/chat/completions") for path in endpoints)):
        return False
    if str(item.get("id") or "").endswith(":batch"):
        return False
    return not (isinstance(parameters, list) and parameters and "tools" not in parameters)


_NON_CHAT_NIM_MODELS = ("embed", "rerank", "reward", "safety", "guard", "parse", "retriever")
_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
_LOOPBACK_CLOSED_TTL_S = 5.0
_LOOPBACK_CONNECT_TIMEOUT_S = 0.15
_loopback_closed_until: dict[tuple[str, int], float] = {}
_CONNECT_IN_PROGRESS = {errno.EINPROGRESS, errno.EWOULDBLOCK, errno.EALREADY, 10035}  # 10035: WSAEWOULDBLOCK


def reachable_loopback_url(url: str) -> str | None:
    """Return ``url`` pinned to a loopback address that accepts connections,
    ``None`` if nothing listens there, or ``url`` unchanged for remote hosts.

    Windows retries refused TCP connections for about two seconds per address,
    and "localhost" tries ::1 before 127.0.0.1 (where Ollama listens by
    default), so plain urllib probes stalled model listing for seconds whether
    or not Ollama was running. A local listener accepts in well under a
    millisecond, so a short connect timeout cannot miss a running server.
    Negative results are cached briefly so repeated listings stay instant.
    """
    import socket
    import time
    from urllib.parse import urlsplit, urlunsplit

    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if host not in _LOOPBACK_HOSTS:
        return url
    port = parts.port or (443 if parts.scheme == "https" else 80)
    key = (host, port)
    if _loopback_closed_until.get(key, 0.0) > time.monotonic():
        return None
    candidates = ["127.0.0.1", "::1"] if host == "localhost" else [host]
    accepted = _first_accepting_address(candidates, port, _LOOPBACK_CONNECT_TIMEOUT_S)
    if accepted is None:
        _loopback_closed_until[key] = time.monotonic() + _LOOPBACK_CLOSED_TTL_S
        return None
    _loopback_closed_until.pop(key, None)
    if parts.scheme == "https":
        return url  # Pinning to an IP would fail the certificate's hostname check.
    netloc = f"[{accepted}]:{port}" if ":" in accepted else f"{accepted}:{port}"
    return urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment))


def _first_accepting_address(addresses: list[str], port: int, timeout: float) -> str | None:
    """Connect to all addresses concurrently; return the first that accepts, in list order."""
    import selectors
    import socket
    import time

    pending: dict[socket.socket, str] = {}
    accepted: list[str] = []
    selector = selectors.DefaultSelector()
    try:
        for address in addresses:
            family = socket.AF_INET6 if ":" in address else socket.AF_INET
            try:
                sock = socket.socket(family, socket.SOCK_STREAM)
            except OSError:
                continue
            sock.setblocking(False)
            err = sock.connect_ex((address, port))
            if err == 0:
                accepted.append(address)
                sock.close()
                continue
            if err not in _CONNECT_IN_PROGRESS:
                # Refused synchronously (common on Linux loopback). Waiting on
                # it would report it writable with the error already consumed.
                sock.close()
                continue
            pending[sock] = address
            selector.register(sock, selectors.EVENT_WRITE)
        deadline = time.monotonic() + timeout
        while pending and not accepted:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            for event_key, _ in selector.select(remaining):
                sock = event_key.fileobj
                address = pending.pop(sock)
                selector.unregister(sock)
                if sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR) == 0:
                    accepted.append(address)
                sock.close()
    finally:
        for sock in pending:
            sock.close()
        selector.close()
    if not accepted:
        return None
    return min(accepted, key=addresses.index)


def get_ollama_num_ctx(model: str, base_url: str = "http://localhost:11434") -> int:
    """Query Ollama /api/show to get actual num_ctx for the running model."""
    import urllib.request, json
    base_url = reachable_loopback_url(base_url)
    if base_url is None:
        return 32768
    try:
        data = json.dumps({"name": model}).encode()
        req = urllib.request.Request(
            f"{base_url.rstrip('/')}/api/show",
            data=data, headers={"Content-Type": "application/json"}, method="POST"
        )
        with urllib.request.urlopen(req, timeout=0.3) as resp:
            result = json.loads(resp.read())
        
        ctx = (
            result.get("model_info", {}).get("llama.context_length")
            or result.get("model_info", {}).get("qwen2.context_length")
            or result.get("model_info", {}).get("mistral.context_length")
        )
        if not ctx:
            params = result.get("parameters", "")
            for line in params.split("\n"):
                if "num_ctx" in line:
                    try:
                        ctx = int(line.split()[1])
                        break
                    except (ValueError, IndexError):
                        pass
        return int(ctx) if ctx else 131072  # 128K default if Ollama doesn't report ctx
    except Exception:
        return 32768


def normalize_endpoint_model(item: dict[str, Any], provider_key: str) -> dict[str, Any]:
    """Normalize documented catalog metadata without assuming unknown costs are free."""
    import math

    model_id = item["id"]
    pricing = item.get("pricing")
    rates: dict[str, float] = {}
    if isinstance(pricing, dict):
        try:
            rates = {field: float(pricing[field]) for field in ("prompt", "completion")}
            if not all(math.isfinite(rate) and rate >= 0 for rate in rates.values()):
                rates = {}
        except (KeyError, TypeError, ValueError):
            rates = {}
    is_free = model_id.lower().endswith(":free") or item.get("is_free") is True or (bool(rates) and all(rate == 0 for rate in rates.values()))
    tags = [tag for tag in item.get("tags", []) if isinstance(tag, str) and tag != "free"] if isinstance(item.get("tags"), list) else []
    if is_free:
        tags.append("free")
    context = item.get("context_length") or item.get("context_window") or item.get("max_input_tokens")
    name = item.get("name") or item.get("display_name")
    model = {
        "id": model_id, "name": name if isinstance(name, str) else model_id,
        "desc": str(item.get("description") or "Endpoint model")[:180],
        "provider": provider_key, "context": str(context) if isinstance(context, int) and context > 0 else "Auto",
        "is_free": is_free, "tags": list(dict.fromkeys(tags)),
        "pricing": "Free" if is_free else (f"${rates['prompt'] * 1_000_000:.3f}/${rates['completion'] * 1_000_000:.3f} per MTok" if rates else "Pricing unavailable"),
    }
    if isinstance(context, int) and context > 0:
        model["context_limit"] = context
    if isinstance(item.get("supported_parameters"), list):
        model["supported_parameters"] = item["supported_parameters"]
    if isinstance(item.get("reasoning"), dict):
        model["reasoning"] = item["reasoning"]
    return model


def fetch_failure_reason(exc: BaseException) -> str:
    """Why a model-list request failed, without its body or headers."""
    code = getattr(exc, "code", None)
    if isinstance(code, int):
        if code in (401, 403):
            return "auth_error"
        if code == 429:
            return "rate_limit"
        if code == 404:
            return "not_found"
        return "provider_unavailable" if code >= 500 else "http_error"
    if isinstance(exc, TimeoutError) or isinstance(getattr(exc, "reason", None), TimeoutError):
        return "timeout"
    if isinstance(exc, OSError):
        return "offline"
    if isinstance(exc, ValueError):
        return "bad_response"
    return "error"


def fetch_live_models_sync(provider_key: str, api_key: str = None, base_url: str = None, *,
                           status: dict | None = None) -> list[dict]:
    """Fetch live models from provider API. Returns list of model dicts or empty list on failure.
    Caches the context windows to disk for future use. When ``status`` is given, the first
    failure reason is stored in ``status["error"]``.
    """
    import json
    import urllib.request
    import urllib.error

    def _note(reason: str) -> None:
        if status is not None:
            status.setdefault("error", reason)

    def _get(url: str, headers: dict, timeout: float = 4.0) -> dict | None:
        from andromity.core import network_policy
        if not network_policy.url_allowed(url):
            _note("airgap")
            return None
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Andromity/1.0", **headers})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            _note(fetch_failure_reason(exc))
            from andromity.core.debug_log import get_logger
            get_logger("models").warning("Model discovery failed: provider=%s error=%s HTTP=%s", provider_key, type(exc).__name__, getattr(exc, "code", "unknown"))
            return None

    from andromity.config import config
    saved = config.get_provider_config(provider_key) or {}
    adapter = saved.get("type") or provider_key
    base_url = base_url or saved.get("base_url")
    if api_key is None:
        api_key = config.get_api_key(provider_key)
    if base_url and adapter in ("openai", "anthropic"):
        from andromity.core.connections import normalize_base_url
        root = normalize_base_url(base_url, adapter)
        if adapter == "anthropic" and not root.endswith("/v1"):
            root += "/v1"
        if adapter == "anthropic":
            headers = {"anthropic-version": "2023-06-01"}
            if api_key:
                headers["x-api-key"] = api_key
        else:
            headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        endpoint = root + "/models"
        models = []
        seen = set()
        from urllib.parse import urlencode
        url = endpoint
        for _ in range(20):
            data = _get(url, headers)
            if not isinstance(data, dict) or not isinstance(data.get("data"), list):
                _note("bad_response")
                return []
            page_ids = []
            for item in data["data"]:
                if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"].strip() or item["id"] in seen:
                    continue
                seen.add(item["id"])
                page_ids.append(item["id"])
                models.append(normalize_endpoint_model(item, provider_key))
            if not data.get("has_more"):
                if not models and not data["data"]:
                    invalidate_model_catalog(provider_key)
                return _cache_and_return(provider_key, models)
            # Build cursors against this endpoint, never follow a supplied external URL.
            if not page_ids:
                _note("bad_response")
                return []
            url = endpoint + "?" + urlencode({"after_id" if adapter == "anthropic" else "after": page_ids[-1]})
        _note("bad_response")
        return []
    if provider_key not in MODEL_CATALOG and base_url and adapter not in ("ollama", "ollama_chat"):
        _note("unsupported")
        return []  # Unsupported catalog protocol: preserve manual entry, never send its key elsewhere.
    if provider_key not in MODEL_CATALOG and adapter in MODEL_CATALOG:
        return _cache_and_return(provider_key, fetch_live_models_sync(adapter, api_key, base_url, status=status))

    # ── Ollama (local daemon) ──────────────────────────────────────────────────
    if provider_key == "ollama":
        ollama_root = reachable_loopback_url(base_url or "http://localhost:11434")
        if ollama_root is None:
            _note("offline")
            return []
        url = ollama_root.rstrip("/") + "/api/tags"
        data = _get(url, {}, timeout=1.5)
        if not data:
            return []
        models = []
        for item in data.get("models", []):
            name = item.get("name", "")
            caps = item.get("capabilities") or []
            is_embed = (
                ("embedding" in caps and "completion" not in caps and "chat" not in caps)
                or any(x in name.lower() for x in ("embed", "minilm", "bge-", "e5-", "sentence-transformers"))
            )
            if is_embed:
                continue
            size_bytes = item.get("size", 0)
            size_gb = f"{size_bytes / (1024**3):.1f}GB" if size_bytes else ""
            num_ctx = get_ollama_num_ctx(name, ollama_root)
            cloud = bool(item.get("remote_host") or item.get("remote_model")) or bool(
                re.search(r"(?:^|[:-])cloud$", name, re.IGNORECASE))
            local_desc = f"Locally installed ({size_gb})" if size_gb else "Locally installed"
            models.append({
                "id": name,
                "name": name,
                "desc": "Runs on Ollama's cloud" if cloud else local_desc,
                "context": f"{num_ctx // 1024}K" if num_ctx else "Local",
            })
        return _cache_and_return(provider_key, models)

    # ── Anthropic ──────────────────────────────────────────────────────────────
    elif provider_key == "anthropic" and api_key:
        data = _get(
            "https://api.anthropic.com/v1/models",
            {"x-api-key": api_key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
        )
        if not data:
            return []
        models = []
        for item in sorted(data.get("data", []), key=lambda x: x.get("created_at", ""), reverse=True):
            m_id = item.get("id", "")
            m_name = item.get("display_name", m_id)
            models.append({
                "id": m_id,
                "name": m_name,
                "desc": "Anthropic model",
                "context": "200K+",
                "capabilities": item.get("capabilities"),
                "max_tokens": item.get("max_tokens"),
            })
        return _cache_and_return(provider_key, models)

    # ── OpenAI ────────────────────────────────────────────────────────────────
    elif provider_key == "openai" and api_key:
        data = _get(
            "https://api.openai.com/v1/models",
            {"Authorization": f"Bearer {api_key}"},
        )
        if not data:
            return []
        # Only keep chat-capable models; exclude embedding, tts, whisper, dall-e etc.
        CHAT_PREFIXES = ("gpt-", "o1", "o3", "o4", "chatgpt")
        models = []
        for item in sorted(data.get("data", []), key=lambda x: x.get("created", 0), reverse=True):
            m_id = item.get("id", "")
            if any(m_id.startswith(p) for p in CHAT_PREFIXES):
                models.append({
                    "id": m_id,
                    "name": m_id,
                    "desc": "OpenAI chat model",
                    "context": "Auto",
                    "reasoning": item.get("reasoning"),
                    "capabilities": item.get("capabilities"),
                })
        return _cache_and_return(provider_key, models)

    # ── Google (Gemini) ───────────────────────────────────────────────────────
    elif provider_key == "google" and api_key:
        data = _get(
            f"https://generativelanguage.googleapis.com/v1beta/models?key={api_key}",
            {},
        )
        if not data:
            return []
        models = []
        for item in data.get("models", []):
            methods = item.get("supportedGenerationMethods", [])
            if "generateContent" not in methods:
                continue  # skip embedding-only, TTS, etc.
            name_full = item.get("name", "")  # e.g. "models/gemini-2.5-pro"
            m_id = name_full.replace("models/", "")
            m_name = item.get("displayName", m_id)
            in_tokens = item.get("inputTokenLimit", 0)
            if in_tokens >= 1_000_000:
                ctx = f"{in_tokens // 1_000_000}M"
            elif in_tokens >= 1000:
                ctx = f"{in_tokens // 1000}K"
            else:
                ctx = str(in_tokens)
            models.append({
                "id": m_id,
                "name": m_name,
                "desc": item.get("description", "")[:60] if item.get("description") else "Google Gemini model",
                "context": ctx,
            })
        return _cache_and_return(provider_key, models)

    # ── Groq ──────────────────────────────────────────────────────────────────
    elif provider_key == "groq" and api_key:
        data = _get(
            "https://api.groq.com/openai/v1/models",
            {"Authorization": f"Bearer {api_key}"},
        )
        if not data:
            return []
        models = []
        for item in data.get("data", []):
            if not item.get("active", True):
                continue  # skip decommissioned
            m_id = item.get("id", "")
            ctx = item.get("context_window", 0)
            ctx_str = f"{ctx // 1000}K" if ctx >= 1000 else str(ctx)
            models.append({
                "id": m_id,
                "name": m_id,
                "desc": "Groq ultra-fast inference",
                "context": ctx_str,
            })
        return _cache_and_return(provider_key, models)

    # ── DeepSeek ──────────────────────────────────────────────────────────────
    elif provider_key == "deepseek" and api_key:
        data = _get(
            "https://api.deepseek.com/models",
            {"Authorization": f"Bearer {api_key}"},
        )
        if not data:
            return []
        models = []
        for item in data.get("data", []):
            m_id = item.get("id", "")
            models.append({
                "id": m_id,
                "name": m_id,
                "desc": "DeepSeek model",
                "context": "128K",
            })
        return _cache_and_return(provider_key, models)

    # ── OpenRouter ────────────────────────────────────────────────────────────
    elif provider_key == "openrouter":
        headers = {}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        data = _get("https://openrouter.ai/api/v1/models", headers, timeout=6.0)
        if not data:
            return []
        
        # Cache pricing rates for all returned OpenRouter models
        pricing_cache: dict[str, dict] = {}
        for item in data.get("data", []):
            m_id = item.get("id", "")
            p_data = item.get("pricing", {})
            if m_id and p_data:
                try:
                    p_prompt = float(p_data.get("prompt", 0) or 0)
                    p_comp = float(p_data.get("completion", 0) or 0)
                    p_cache = float(p_data.get("input_cache_read", 0) or 0)
                    pricing_cache[m_id] = {
                        "prompt": p_prompt,
                        "completion": p_comp,
                        "cached": p_cache,
                    }
                except (ValueError, TypeError):
                    pass
        if pricing_cache:
            _save_pricing_cache("openrouter", pricing_cache)

        models = []
        for item in data.get("data", []):
            m_id = item.get("id", "")
            if not m_id or not _openrouter_can_run_agent(item):
                continue
            m_name = item.get("name", m_id)
            ctx = item.get("context_length", 0)
            ctx_str = f"{ctx // 1000}K" if isinstance(ctx, int) and ctx >= 1000 else str(ctx)
            desc = (item.get("description", "")[:90] + "…") if item.get("description") else "OpenRouter model"

            p_info = pricing_cache.get(m_id, {})
            p_prompt = p_info.get("prompt", 0.0)
            p_comp = p_info.get("completion", 0.0)
            is_free = False
            if ":free" in m_id.lower() or (p_prompt == 0 and p_comp == 0 and p_info):
                pricing_str = "Free"
                is_free = True
            elif p_prompt > 0 or p_comp > 0:
                pricing_str = f"${p_prompt * 1_000_000:.3f}/${p_comp * 1_000_000:.3f} per MTok"
            else:
                pricing_str = ""

            tags = []
            if is_free:
                tags.append("free")
            m_id_lower = m_id.lower()
            if any(k in m_id_lower for k in ("code", "coder", "starcoder", "codestral")):
                tags.append("coding")
            if any(k in m_id_lower for k in ("r1", "reason", "o1", "o3", "o4", "thinking", "qwq")):
                tags.append("reasoning")
            if any(k in m_id_lower for k in ("vision", "vl", "4o", "gemini-2", "claude-3", "pixtral")):
                tags.append("vision")
            if any(k in m_id_lower for k in ("claude-3.7", "claude-3-7", "gpt-4o", "gemini-2.0", "deepseek-r1", "llama-3.3-70b")):
                tags.append("flagship")

            m_entry: dict[str, Any] = {
                "id": m_id,
                "name": m_name,
                "desc": desc,
                "context": ctx_str,
                "context_limit": ctx if isinstance(ctx, int) and ctx > 0 else 131072,
                "provider": "openrouter",
                "is_free": is_free,
                "tags": tags,
            }
            m_entry["supported_parameters"] = item.get("supported_parameters")
            if isinstance(item.get("reasoning"), dict):
                m_entry["reasoning"] = item["reasoning"]
            if pricing_str:
                m_entry["pricing"] = pricing_str
            models.append(m_entry)
        return _cache_and_return(provider_key, models)

    # ── NVIDIA NIM ────────────────────────────────────────────────────────────
    elif provider_key == "nvidia" and api_key:
        root = (base_url or "https://integrate.api.nvidia.com/v1").rstrip("/")
        data = _get(root + "/models", {"Authorization": f"Bearer {api_key}"})
        items = data.get("data") if isinstance(data, dict) else None
        if not isinstance(items, list):
            return []
        # NVIDIA's /v1/models endpoint exposes no context window per model.
        models = []
        for item in items:
            m_id = item.get("id") if isinstance(item, dict) else None
            if not isinstance(m_id, str) or not m_id or any(word in m_id.lower() for word in _NON_CHAT_NIM_MODELS):
                continue
            models.append({
                "id": m_id,
                "name": m_id.split("/")[-1] if "/" in m_id else m_id,
                "desc": "NVIDIA NIM accelerated model",
                "context": "128K",
                "context_limit": 131072,
                "provider": "nvidia",
                "tags": ["cloud"],
            })
        return _cache_and_return(provider_key, models)

    # ── Andromity Managed Gateway ─────────────────────────────────────────────
    elif provider_key == "andromity":
        url = (base_url or "https://gateway.agenticmarket.dev/v1").rstrip("/") + "/models"
        data = _get(url, {"User-Agent": "Andromity"}, timeout=3.0)
        models = [
            {
                "id": "auto",
                "name": "Andromity Auto",
                "desc": "Autonomous intelligence engine optimized for agentic coding",
                "context": "256K",
                "pricing": "Included",
                "is_free": True,
                "tags": ["auto", "recommended"],
            }
        ]
        if data and isinstance(data.get("data"), list):
            for item in data.get("data", []):
                if not isinstance(item, dict):
                    continue
                m_id = item.get("id", "")
                if m_id and m_id != "auto":
                    context_window = item.get("context_window")
                    has_window = isinstance(context_window, int) and context_window > 0
                    entry = {
                        "id": m_id,
                        "name": item.get("label") or m_id,
                        "desc": item.get("description") or f"Gateway model ({item.get('owned_by', 'cloud')})",
                        "context": f"{context_window // 1000}K" if has_window else "128K",
                        "pricing": item.get("pricing") or "Included in quota",
                        "is_free": True,
                        "tags": ["cloud"],
                    }
                    if has_window:
                        entry["context_limit"] = context_window
                    models.append(entry)
        return _cache_and_return(provider_key, models)

    needs_key = bool((MODEL_CATALOG.get(provider_key) or {}).get("requires_env"))
    _note("no_key" if needs_key and not api_key else "unsupported")
    return _cache_and_return(provider_key, [])


def _get_pricing_cache_path() -> Path:
    from andromity.config import get_config_dir
    return get_config_dir() / "model_pricing_cache.json"


def _save_pricing_cache(provider_key: str, pricing_dict: dict[str, dict]):
    try:
        import json
        with _DISK_CACHE_LOCK:
            cache_path = _get_pricing_cache_path()
            cache = {}
            if cache_path.exists():
                with open(cache_path, "r", encoding="utf-8") as f:
                    cache = json.load(f)
            if provider_key not in cache:
                cache[provider_key] = {}
            cache[provider_key].update(pricing_dict)
            with open(cache_path, "w", encoding="utf-8") as f:
                json.dump(cache, f, indent=2)
    except Exception:
        pass

def _get_live_catalog_cache_path() -> Path:
    from andromity.config import get_config_dir
    return get_config_dir() / "model_live_catalog_cache.json"


def invalidate_model_catalog(provider_key: str) -> None:
    """An edited connection must not inherit the old endpoint's model list."""
    import json
    global _MEM_CATALOG_CACHE, _MEM_CATALOG_CACHE_MTIME

    with _DISK_CACHE_LOCK:
        _MEM_CATALOG_CACHE.pop(provider_key, None)
        _MEM_CATALOG_CACHE_MTIME = 0.0
        path = _get_live_catalog_cache_path()
        if path.exists():
            try:
                cache = json.loads(path.read_text(encoding="utf-8"))
                cache.pop(provider_key, None)
                path.write_text(json.dumps(cache, indent=2), encoding="utf-8")
                _MEM_CATALOG_CACHE = cache
            except (OSError, ValueError, TypeError):
                pass

_MEM_CATALOG_CACHE: dict = {}
_MEM_CATALOG_CACHE_MTIME: float = 0.0

def _load_mem_catalog_cache() -> dict:
    global _MEM_CATALOG_CACHE, _MEM_CATALOG_CACHE_MTIME
    cache_path = _get_live_catalog_cache_path()
    if not cache_path.exists():
        _MEM_CATALOG_CACHE = {}
        _MEM_CATALOG_CACHE_MTIME = 0.0
        return _MEM_CATALOG_CACHE
    try:
        mtime = cache_path.stat().st_mtime
        if _MEM_CATALOG_CACHE and mtime <= _MEM_CATALOG_CACHE_MTIME:
            return _MEM_CATALOG_CACHE
        import json
        with open(cache_path, "r", encoding="utf-8") as f:
            _MEM_CATALOG_CACHE = json.load(f)
        _MEM_CATALOG_CACHE_MTIME = mtime
    except Exception:
        if _MEM_CATALOG_CACHE is None:
            _MEM_CATALOG_CACHE = {}
    return _MEM_CATALOG_CACHE or {}

def get_cached_live_models(provider_key: str = None) -> list[dict]:
    """Retrieve cached live models from memory cache (synced with disk)."""
    try:
        data = _load_mem_catalog_cache()
        from andromity.config import config
        if provider_key and ((config.get_provider_config(provider_key) or {}).get("type") or provider_key) == "openrouter":
            return [m for m in data.get(provider_key, []) if not isinstance(m, dict) or _openrouter_can_run_agent(m)]
        if provider_key:
            return data.get(provider_key, [])
        all_m = []
        for p, p_models in data.items():
            all_m.extend(p_models)
        return all_m
    except Exception:
        pass
    return []


def cached_model_ids(provider_key: str) -> set[str]:
    """Every id in a connection's fetched list, also of models the agent can't use."""
    rows = _load_mem_catalog_cache()
    rows = rows.get(provider_key) if isinstance(rows, dict) else None
    if not isinstance(rows, list):
        return set()
    return {m["id"] for m in rows if isinstance(m, dict) and isinstance(m.get("id"), str)}


def _cache_and_return(provider_key: str, models: list[dict]) -> list[dict]:
    """Save context limits and full catalog to cache before returning the models."""
    if not models:
        return models
    from andromity.core.effort import invalidate_reasoning_capabilities
    invalidate_reasoning_capabilities(provider_key)
    try:
        import json
        with _DISK_CACHE_LOCK:
            # 1. Save context limit cache
            cache_path = _get_context_cache_path()
            cache = {}
            if cache_path.exists():
                with open(cache_path, "r", encoding="utf-8") as f:
                    cache = json.load(f)
            if provider_key not in cache:
                cache[provider_key] = {}
            for m in models:
                ctx_str = m.get("context", "")
                if not ctx_str or ctx_str in ("Local", "Auto", "Unknown"):
                    continue
                tokens = _parse_ctx_shorthand(ctx_str)
                if tokens:
                    cache[provider_key][m["id"]] = tokens
            with open(cache_path, "w", encoding="utf-8") as f:
                json.dump(cache, f, indent=2)
            global _MEM_CONTEXT_CACHE, _MEM_CONTEXT_CACHE_MTIME
            _MEM_CONTEXT_CACHE = cache
            try:
                _MEM_CONTEXT_CACHE_MTIME = cache_path.stat().st_mtime
            except Exception:
                pass

            # 2. Save full live catalog cache
            cat_path = _get_live_catalog_cache_path()
            cat_cache = {}
            if cat_path.exists():
                with open(cat_path, "r", encoding="utf-8") as f:
                    cat_cache = json.load(f)
            cat_cache[provider_key] = models
            with open(cat_path, "w", encoding="utf-8") as f:
                json.dump(cat_cache, f, indent=2)
    except Exception:
        pass
    return models


def _parse_ctx_shorthand(ctx_str: str) -> int | None:
    """Parse a context-window string into a token count.

    Handles plain numbers ("131072"), known shorthand keys ("128K", "1M"),
    and any numeric shorthand ("262K", "1048K", "1.5M") that is not a key in
    _CTX_SIZE_MAP. Returns None when the string is not parseable.
    """
    import re
    raw = (ctx_str or "").strip()
    if not raw:
        return None
    try:
        return int(raw)
    except (ValueError, TypeError):
        pass
    if raw in _CTX_SIZE_MAP:
        return _CTX_SIZE_MAP[raw] or None  # 0-valued placeholders ("Local") are not real limits
    match = re.match(r"^(\d+(?:\.\d+)?)\s*([KMG]?)$", raw, re.I)
    if not match:
        return None
    num = float(match.group(1))
    suffix = match.group(2).upper()
    mult = {"K": 1_000, "M": 1_000_000, "G": 1_000_000_000}.get(suffix, 1)
    return int(num * mult)
