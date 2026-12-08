"""A link inside the project must not let search tools read, list or probe what it points at outside it."""
import os
import subprocess
import sys
from pathlib import Path

import pytest

from andromity.config import config
from andromity.core import search, tools

SECRET = "OUTSIDE_SECRET_7c1e9a"
QUERY = "OUTSIDE_SECRET"
WINDOWS = sys.platform == "win32"


def _link(link: Path, target: Path, kind: str = "symlink") -> Path:
    is_dir = target.is_dir()
    if kind == "junction":
        if not WINDOWS:
            pytest.skip("junctions exist on Windows only")
        done = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], capture_output=True, text=True)
        if done.returncode != 0:
            pytest.skip("cannot create a junction here")
        return link
    try:
        os.symlink(str(target), str(link), target_is_directory=is_dir)
    except OSError:
        pytest.skip("cannot create symbolic links here")
    return link


def _git(cwd: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.symlinks=true", *args],
        cwd=str(cwd), capture_output=True, text=True, check=True, stdin=subprocess.DEVNULL,
    )


@pytest.fixture
def world(tmp_path, monkeypatch):
    outside = tmp_path / "outside"
    (outside / "elsewhere").mkdir(parents=True)
    (outside / "notes_backup.txt").write_text(f"token = {SECRET}\n", encoding="utf-8")
    (outside / "elsewhere" / "deep.txt").write_text(f"deep = {SECRET}\n", encoding="utf-8")
    project = tmp_path / "project"
    (project / "src").mkdir(parents=True)
    (project / "src" / "app.py").write_text("print('hello')\nneedle_inside = 1\n", encoding="utf-8")
    (project / "README.md").write_text("# project\nneedle_readme\n", encoding="utf-8")
    monkeypatch.chdir(project)
    monkeypatch.setattr(config, "is_trusted", lambda path: True)
    return project, outside


@pytest.fixture(params=["python", "ripgrep", "git", "git-tracked"])
def tier(request, world, monkeypatch):
    """Force one grep tier; the returned callable runs after the links exist."""
    project, _ = world
    name = request.param
    if name == "python":
        monkeypatch.setattr(search, "find_ripgrep_path", lambda: None)
        monkeypatch.setattr(search, "_is_git_worktree", lambda p: False)
        monkeypatch.setattr(search.shutil, "which", lambda *a, **k: None)
        return lambda: None
    monkeypatch.setenv("ANDROMITY_AIRGAP", "1")
    monkeypatch.setattr(search, "_RESOLVED_RG_PATH", None)
    monkeypatch.setattr(search, "_RG_SEARCH_ATTEMPTED", True)
    if name == "ripgrep":
        rg = search.find_ripgrep_path()
        if not rg:
            pytest.skip("ripgrep is not installed")
        monkeypatch.setattr(search, "find_ripgrep_path", lambda: rg)
        return lambda: None
    monkeypatch.setattr(search, "find_ripgrep_path", lambda: None)
    _git(project, "init", "-q")

    def prepare() -> None:
        if name == "git-tracked":
            _git(project, "add", "-A")
            _git(project, "commit", "-q", "-m", "x")

    return prepare


def test_grep_does_not_read_a_file_link_that_leaves_the_project(world, tier):
    project, outside = world
    _link(project / "notes.txt", outside / "notes_backup.txt")
    tier()
    out = tools.grep_search(QUERY, ".")
    assert SECRET not in out
    assert "notes.txt" not in out
    assert "app.py" in tools.grep_search("needle_inside", ".")


@pytest.mark.parametrize("kind", ["symlink", "junction"])
def test_grep_does_not_walk_a_folder_link_that_leaves_the_project(world, tier, kind):
    project, outside = world
    _link(project / "docs_link", outside / "elsewhere", kind)
    tier()
    out = tools.grep_search(QUERY, ".")
    assert SECRET not in out
    assert "deep.txt" not in out


def test_grep_does_not_read_through_a_relative_link(world, tier):
    project, outside = world
    (project / "sub").mkdir()
    _link(project / "sub" / "x.txt", Path(os.path.relpath(outside / "notes_backup.txt", project / "sub")))
    tier()
    assert SECRET not in tools.grep_search(QUERY, "sub")


def test_grep_keeps_hiding_a_link_to_a_secret_inside_the_project(world, tier):
    project, _ = world
    (project / ".env").write_text("API_KEY = INSIDE_SECRET_55\n", encoding="utf-8")
    _link(project / "plain.txt", project / ".env")
    tier()
    assert "INSIDE_SECRET_55" not in tools.grep_search("INSIDE_SECRET", ".")


def test_grep_cannot_start_from_a_link_that_leaves_the_project(world, tier):
    project, outside = world
    _link(project / "notes.txt", outside / "notes_backup.txt")
    _link(project / "docs_link", outside / "elsewhere")
    tier()
    for start in ("notes.txt", "docs_link"):
        out = tools.grep_search(QUERY, start)
        assert SECRET not in out
        assert out.startswith("Error")


def test_find_files_does_not_list_a_file_link_that_leaves_the_project(world):
    project, outside = world
    _link(project / "notes.txt", outside / "notes_backup.txt")
    _link(project / "ALIAS.md", project / "README.md")
    out = tools.find_files("*")
    assert "notes.txt" not in out
    assert "ALIAS.md" in out
    assert "README.md" in out


@pytest.mark.parametrize("kind", ["symlink", "junction"])
def test_find_files_does_not_walk_a_folder_link_that_leaves_the_project(world, kind):
    project, outside = world
    _link(project / "docs_link", outside / "elsewhere", kind)
    out = tools.find_files("*.txt")
    assert "deep.txt" not in out


def test_find_files_contains_cannot_probe_a_file_outside_the_project(world):
    project, outside = world
    _link(project / "notes.txt", outside / "notes_backup.txt")
    out = search.find_files("*.txt", str(project), contains=SECRET)
    assert "notes.txt" not in out
    assert out.startswith("No files found")


def test_find_files_keeps_working_for_a_link_that_stays_inside(world):
    project, _ = world
    _link(project / "ALIAS.md", project / "README.md")
    out = search.find_files("*.md", str(project), contains="needle_readme")
    assert "ALIAS.md" in out and "README.md" in out


def test_list_dir_does_not_describe_what_a_link_outside_points_at(world):
    project, outside = world
    _link(project / "notes.txt", outside / "notes_backup.txt")
    _link(project / "docs_link", outside / "elsewhere")
    _link(project / "ALIAS.md", project / "README.md")
    out = tools.list_dir(".")
    assert "[FILE] notes.txt" not in out
    assert "[DIR]  docs_link" not in out
    assert " B)" not in out.split("notes.txt")[1].split("\n")[0]
    assert "notes.txt" in out and "docs_link" in out
    assert "[FILE] ALIAS.md" in out


def test_list_dir_cannot_enter_a_link_that_leaves_the_project(world):
    project, outside = world
    _link(project / "docs_link", outside / "elsewhere")
    out = tools.list_dir("docs_link")
    assert "deep.txt" not in out
    assert out.startswith("Error")


def test_search_tools_still_refuse_an_untrusted_folder(world, monkeypatch):
    monkeypatch.setattr(config, "is_trusted", lambda path: False)
    assert tools.grep_search("needle_inside", ".").startswith("Error")
    assert tools.find_files("*").startswith("Error")
    assert tools.list_dir(".").startswith("Error")


def test_ripgrep_is_told_not_to_follow_links_even_if_the_users_config_asks_it_to(world, monkeypatch, tmp_path):
    project, outside = world
    rg = search.find_ripgrep_path() if os.environ.get("ANDROMITY_AIRGAP") else None
    monkeypatch.setenv("ANDROMITY_AIRGAP", "1")
    monkeypatch.setattr(search, "_RG_SEARCH_ATTEMPTED", True)
    rg = rg or search.find_ripgrep_path()
    if not rg:
        pytest.skip("ripgrep is not installed")
    monkeypatch.setattr(search, "find_ripgrep_path", lambda: rg)
    rc = tmp_path / "ripgreprc"
    rc.write_text("--follow\n", encoding="utf-8")
    monkeypatch.setenv("RIPGREP_CONFIG_PATH", str(rc))
    _link(project / "notes.txt", outside / "notes_backup.txt")
    assert SECRET not in tools.grep_search(QUERY, ".")
