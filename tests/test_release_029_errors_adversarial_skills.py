"""Attempts to break the rule that a quoted line never attaches a skill, and that every other mention does."""
from types import SimpleNamespace

import pytest

from andromity.core.skills import attach_skill_mentions


class _Skills:
    def __init__(self, root):
        self.root = root

    def installed(self):
        return [SimpleNamespace(name="docx", path=str(self.root / "docx"))]


@pytest.mark.parametrize("prompt", [
    "> @docx",
    ">@docx",
    "   > please use @docx",
    ">> @docx",
    "> - @docx",
    "Fix this.\n\n> reviewer wrote:\n> use @docx here\n\nThanks",
    "> first\r\n> @docx\r\nThanks",
], ids=["quote", "no-space", "indented", "nested", "list-in-quote", "between-text", "crlf"])
def test_a_mention_inside_a_quoted_line_attaches_nothing(tmp_path, prompt):
    assert attach_skill_mentions(prompt, _Skills(tmp_path)) == prompt


@pytest.mark.parametrize("prompt", [
    "@docx write it",
    "> a quoted line\n@docx write it",
    "> a quoted line\r\n@docx write it",
    "if a > b then @docx",
    "    > @docx is inside an indented code block",
    "-> @docx",
    "> @docx\nand again @docx",
], ids=["plain", "after-quote", "after-crlf-quote", "greater-than", "indented-code", "arrow", "quoted-and-plain"])
def test_a_mention_anywhere_else_still_attaches_the_skill(tmp_path, prompt):
    result = attach_skill_mentions(prompt, _Skills(tmp_path))
    assert result.startswith(prompt)
    assert "[Attached skills: docx]" in result
