"""Search on platforms without Windows reparse constants, with one file as its path, and with unusual file names."""
import os
import stat
import subprocess
from pathlib import Path

import pytest

from andromity.config import config
from andromity.core import search, tools


@pytest.fixture
def project(tmp_path, monkeypatch):
    root = tmp_path / "project"
    (root / "src").mkdir(parents=True)
    (root / "src" / "app.py").write_text("x = 0\nneedle_here = 1\n", encoding="utf-8")
    monkeypatch.chdir(root)
    monkeypatch.setattr(config, "is_trusted", lambda path: True)
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    return root


def _use_tier(name: str, root: Path, monkeypatch) -> None:
    if name == "ripgrep":
        monkeypatch.setenv("ANDROMITY_AIRGAP", "1")
        monkeypatch.setattr(search, "_RESOLVED_RG_PATH", None)
        monkeypatch.setattr(search, "_RG_SEARCH_ATTEMPTED", True)
        rg = search.find_ripgrep_path()
        if not rg:
            pytest.skip("ripgrep is not installed")
        monkeypatch.setattr(search, "find_ripgrep_path", lambda: rg)
        return
    monkeypatch.setattr(search, "find_ripgrep_path", lambda: None)
    if name == "git":
        subprocess.run(["git", "init", "-q"], cwd=str(root), check=True, capture_output=True, stdin=subprocess.DEVNULL)
    else:
        monkeypatch.setattr(search, "_is_git_worktree", lambda path: False)
        monkeypatch.setattr(search.shutil, "which", lambda *args, **kwargs: None)


class _NoReparseTag:
    def __init__(self, info):
        self._info = info

    def __getattr__(self, name):
        if name == "st_reparse_tag":
            raise AttributeError(name)
        return getattr(self._info, name)


def _without_windows_stat(monkeypatch) -> None:
    real_lstat = os.lstat
    monkeypatch.delattr(stat, "IO_REPARSE_TAG_SYMLINK", raising=False)
    monkeypatch.delattr(stat, "IO_REPARSE_TAG_MOUNT_POINT", raising=False)
    monkeypatch.setattr(search.os, "lstat", lambda *args, **kwargs: _NoReparseTag(real_lstat(*args, **kwargs)))


def test_grep_walks_folders_and_files_without_windows_stat_constants(project, monkeypatch):
    _use_tier("python", project, monkeypatch)
    _without_windows_stat(monkeypatch)
    assert not search.is_link(project / "src") and not search.is_link(project / "src" / "app.py")
    out = search.grep_search("needle_here", str(project))
    assert "app.py:2:" in out, out


def test_find_files_without_windows_stat_constants(project, monkeypatch):
    _without_windows_stat(monkeypatch)
    out = search.find_files("*.py", str(project), contains="needle_here")
    assert "src/app.py" in out, out


@pytest.mark.parametrize("tier", ["ripgrep", "git", "python"])
def test_grep_of_one_file_finds_the_match_and_names_the_file(project, monkeypatch, tier):
    _use_tier(tier, project, monkeypatch)
    out = tools.grep_search("needle_here", "src/app.py")
    assert "app.py:2:" in out, out


def test_a_ripgrep_line_for_the_searched_file_keeps_its_name(project):
    path = project / "caf\u00e9 notes.py"
    path.write_text("needle\n", encoding="utf-8")
    path = path.resolve()
    out = search._format_grep_output([f"{path}:1:needle"], path, 50, fence=path)
    assert "caf\u00e9 notes.py:1: needle" in out, out


def test_a_ripgrep_line_for_a_name_with_a_colon_is_kept(monkeypatch):
    """Linux and macOS allow the colon. Without a match by the line pattern the result is dropped."""
    monkeypatch.setattr(search, "resolves_inside", lambda path, boundary: True)
    root = Path("/w/project")
    out = search._format_grep_output(["/w/project/my:notes.txt:3:needle"], root, 50, fence=root)
    assert "my:notes.txt:3: needle" in out, out


def test_git_grep_reports_a_non_ascii_name_as_it_is_written(project, monkeypatch):
    (project / "caf\u00e9 menu.py").write_text("needle_menu = 1\n", encoding="utf-8")
    _use_tier("git", project, monkeypatch)
    out = tools.grep_search("needle_menu", ".")
    assert "caf\u00e9 menu.py:1:" in out, ascii(out)


def test_git_grep_hides_a_private_key_in_a_folder_with_a_non_ascii_name(project, monkeypatch):
    for folder in ("keys", "cl\u00e9s"):
        (project / folder).mkdir()
        (project / folder / "id_rsa").write_text(f"PRIVATE_KEY_BODY in_{folder.isascii()}\n", encoding="utf-8")
    _use_tier("git", project, monkeypatch)
    out = tools.grep_search("PRIVATE_KEY_BODY", ".")
    assert "in_True" not in out, ascii(out)
    assert "in_False" not in out, ascii(out)


def test_a_broad_search_checks_each_file_once_and_a_refused_file_stays_refused(project, monkeypatch):
    for name in ("open.txt", "refused.txt"):
        (project / name).write_text("x\n", encoding="utf-8")
    root = project.resolve()
    lines = [f"{root / name}:{n}:hit" for n in range(1, 201) for name in ("open.txt", "refused.txt")]
    asked, resolved = [], []
    real_resolves = search.resolves_inside

    def skip(path: Path) -> bool:
        asked.append(path.name)
        return path.name == "refused.txt"

    def resolves(path, boundary):
        resolved.append(Path(path).name)
        return real_resolves(path, boundary)

    monkeypatch.setattr(search, "resolves_inside", resolves)
    out = search._format_grep_output(lines, root, 500, skip, fence=root)
    assert sorted(asked) == ["open.txt", "refused.txt"]
    assert resolved == ["open.txt"]
    assert out.startswith("Found 200 matches") and "refused.txt" not in out
