"""Stream errors with named codes, error bodies given as plain text, and links to files a search must skip."""
import os

import pytest

from andromity.config import config
from andromity.core import search
from tests.test_release_029_round2_errors import _http, _stream, _text, _turn, endpoint  # noqa: F401

SAID = "zebra refused"


async def _stream_cards(endpoint, cases):
    got = {}
    for name, error in cases.items():
        endpoint.reply = _stream(_text("Hel"), {"error": {"message": SAID, **error}})
        _, done = await _turn("openrouter")
        assert done.error_message == SAID, (name, done.error_message)
        got[name] = done.error_type
    return got


async def test_stream_codes_choose_the_card_for_their_cause(endpoint):
    expected = {
        "insufficient_quota": "insufficient_credits", "rate_limit_exceeded": "rate_limit",
        "invalid_request_error": "request_rejected", "authentication_error": "auth_error",
        "permission_error": "auth_error", "server_error": "provider_unavailable",
        "something_unknown": "provider_unavailable", None: "provider_unavailable", "429": "rate_limit",
    }
    assert await _stream_cards(endpoint, {code: {"code": code} for code in expected}) == expected


async def test_a_context_length_code_is_the_context_card_even_when_the_words_do_not_say_so(endpoint):
    got = await _stream_cards(endpoint, {"context": {"code": "context_length_exceeded"}})
    assert got == {"context": "context_exceeded"}


async def test_stream_codes_known_from_http_errors_are_not_called_a_provider_outage(endpoint):
    expected = {"insufficient_balance": "insufficient_credits", "too_many_requests": "rate_limit",
                "resource_exhausted": "rate_limit"}
    assert await _stream_cards(endpoint, {code: {"code": code} for code in expected}) == expected


async def test_a_specific_stream_code_wins_over_a_general_type(endpoint):
    got = await _stream_cards(endpoint, {"quota": {"code": "insufficient_quota", "type": "invalid_request_error"}})
    assert got == {"quota": "insufficient_credits"}


def _connection(name):
    if name == "lmstudio":
        config._config_cache["providers"] = [
            {"name": "lmstudio", "type": "openai", "model": "m", "base_url": "http://localhost:1234/v1"}]


@pytest.mark.parametrize("name", ["openrouter", "openai", "lmstudio"])
async def test_a_plain_text_error_keeps_the_code_beside_it(endpoint, name):
    _connection(name)
    expected = {"insufficient_quota": "insufficient_credits", "insufficient_credits": "insufficient_credits",
                "rate_limit_exceeded": "rate_limit"}
    got = {}
    for code in expected:
        endpoint.reply = _http(400, {"error": SAID, "code": code})
        _, done = await _turn(name, "m")
        assert done.error_message == SAID, (code, done.error_message)
        got[code] = done.error_type
    assert got == expected


def _link(link, target):
    try:
        os.symlink(str(target), str(link))
    except OSError:
        pytest.skip("cannot create symbolic links here")


def _only_by_name(path):
    return path.name == "private.txt"


@pytest.fixture
def linked(tmp_path):
    (tmp_path / "private.txt").write_text("value = HIDDEN_VALUE_41\n", encoding="utf-8")
    (tmp_path / "plain.txt").write_text("value = OPEN_VALUE_41\n", encoding="utf-8")
    _link(tmp_path / "notes.txt", tmp_path / "private.txt")
    _link(tmp_path / "middle.txt", tmp_path / "notes.txt")
    _link(tmp_path / "alias.txt", tmp_path / "plain.txt")
    return tmp_path


def test_python_grep_asks_skip_file_about_where_a_link_leads(linked):
    hidden = search._python_grep("HIDDEN_VALUE", linked, False, skip_file=_only_by_name)
    assert hidden.startswith("No matches"), hidden
    shown = search._python_grep("OPEN_VALUE", linked, False, skip_file=_only_by_name)
    assert "alias.txt:1" in shown and "plain.txt:1" in shown, shown


def test_find_files_contains_asks_skip_file_about_where_a_link_leads(linked):
    hidden = search.find_files("*.txt", str(linked), contains="HIDDEN_VALUE", skip_file=_only_by_name)
    assert hidden.startswith("No files found"), hidden
    shown = search.find_files("*.txt", str(linked), contains="OPEN_VALUE", skip_file=_only_by_name)
    assert "alias.txt" in shown and "plain.txt" in shown, shown
