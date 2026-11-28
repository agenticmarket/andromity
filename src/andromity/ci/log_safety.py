"""Makes third-party text safe to print into the Action log or to post in a comment."""

from __future__ import annotations

import base64
import json
import os
import re
import unicodedata
from functools import lru_cache
from typing import Any, List, Optional, Set, Tuple
from urllib.parse import quote, quote_plus

SECRET_ENV_VARS = (
    "INPUT_API_KEY",
    "INPUT_OPENROUTER_API_KEY",
    "INPUT_GITHUB_TOKEN",
    "GITHUB_TOKEN",
    "GH_TOKEN",
    "HF_TOKEN",
    "OPENROUTER_API_KEY",
    "GEMINI_API_KEY",
)
SECRET_ENV_SUFFIXES = ("_API_KEY", "_TOKEN", "_SECRET", "_SECRET_ACCESS_KEY", "_ACCESS_KEY")
MASK = "***"
MIN_SECRET_LENGTH = 6
MIN_ENCODED_LENGTH = 8
MAX_TRANSFORMED_SECRET = 4096
PREFIX_LENGTH = 8
MAX_LOG_TEXT = 2000
COMMAND_PREFIXES = ("::", "##[")

_ANSI = re.compile(
    r"\x1b\][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)"
    r"|\x1b\[[0-?]*[ -/]*[@-~]"
    r"|\x9b[0-?]*[ -/]*[@-~]"
    r"|\x1b[@-Z\\-_]"
)


def _invisible_characters() -> str:
    codepoints = (*range(0x20000), *range(0xE0000, 0xE0080))
    characters = map(chr, codepoints)
    return "".join(
        char for char in characters if unicodedata.category(char) in ("Cc", "Cf") and not char.isspace()
    )


_INVISIBLE = re.compile("[" + re.escape(_invisible_characters()) + "]")


def _as_text(value: Any) -> str:
    if isinstance(value, str):
        text = value
    else:
        try:
            text = str(value)
        except Exception:
            return ""
    return text.encode("utf-8", "replace").decode("utf-8")


def exception_text(exc: BaseException) -> str:
    """The exception's message, or an empty string when it cannot be rendered."""
    return _as_text(exc)


def _spaced(form: str) -> str:
    return r"\s*".join(re.escape(char) for char in form if not char.isspace())


def _base64_forms(data: bytes) -> Set[str]:
    forms: Set[str] = set()
    for offset in range(3):
        encoded = base64.b64encode(bytes(offset) + data).decode("ascii")
        first = (8 * offset + 5) // 6
        last = (8 * (offset + len(data)) - 6) // 6
        stable = encoded[first : last + 1]
        if len(stable) >= MIN_ENCODED_LENGTH:
            forms.add(stable)
            forms.add(stable.replace("+", "-").replace("/", "_"))
    return forms


def _secret_forms(secret: str) -> Set[str]:
    forms = {secret, quote(secret, safe=""), quote(secret), quote_plus(secret)}
    for encoded in (json.dumps(secret), json.dumps(secret, ensure_ascii=False)):
        escaped = encoded[1:-1]
        forms.update((escaped, escaped.replace("/", "\\/")))
    forms.update(_base64_forms(secret.encode("utf-8")))
    return forms


@lru_cache(maxsize=32)
def _mask_pattern(secrets: Tuple[str, ...]) -> Optional[re.Pattern[str]]:
    exact: List[Tuple[int, str]] = []
    partial: List[str] = []
    for secret in secrets:
        if len(secret) < MIN_SECRET_LENGTH or len(secret) > MAX_TRANSFORMED_SECRET:
            exact.append((len(secret), re.escape(secret)))
            continue
        exact.extend((len(form), _spaced(form)) for form in _secret_forms(secret))
        if len(secret) > PREFIX_LENGTH + 4:
            partial.append(re.escape(secret[:PREFIX_LENGTH]) + r"\S*")
            partial.append(re.escape(secret[-PREFIX_LENGTH:]))
    alternatives = [pattern for _, pattern in sorted(exact, key=lambda item: item[0], reverse=True) if pattern]
    alternatives.extend(partial)
    return re.compile("|".join(alternatives)) if alternatives else None


def _is_secret_name(name: str) -> bool:
    upper = name.upper()
    return upper in SECRET_ENV_VARS or upper.endswith(SECRET_ENV_SUFFIXES)


def _known_secrets(explicit: Tuple[Optional[str], ...]) -> Tuple[str, ...]:
    found: Set[str] = set()
    for value in explicit:
        if isinstance(value, str) and value.strip():
            found.add(_as_text(value.strip()))
    for name, value in os.environ.items():
        if _is_secret_name(name) and len(value.strip()) >= MIN_SECRET_LENGTH:
            found.add(_as_text(value.strip()))
    return tuple(sorted(found))


def redact_secrets(text: str, *secrets: Optional[str]) -> str:
    """Replace known credentials, in raw, wrapped, URL-encoded, JSON-escaped and base64 form, keeping the layout."""
    pattern = _mask_pattern(_known_secrets(secrets))
    return pattern.sub(MASK, text) if pattern else text


def safe_log_text(text: Any, *secrets: Optional[str], limit: int = MAX_LOG_TEXT) -> str:
    """One line of text with credentials and control characters removed, so it cannot forge workflow commands."""
    cleaned = _INVISIBLE.sub("", _ANSI.sub("", _as_text(text)))
    cleaned = " ".join(redact_secrets(cleaned, *secrets).split())
    if cleaned.startswith(COMMAND_PREFIXES):
        cleaned = f"> {cleaned}"
    return cleaned if len(cleaned) <= limit else cleaned[: max(limit - 3, 0)] + "..."
