"""Adversarial tests for the search tools' link and sensitive-file guarantees.

Every test asserts the safe, desired behaviour. Query strings are prefixes of the markers because
"no match" messages echo the query text.
"""
import contextvars
import ctypes
import os
import shutil
import subprocess
import sys
import threading
import types
from pathlib import Path

import pytest

from andromity.config import config
from andromity.core import search, tools

OUT = "ADVOUT_c41d"
SENS = "ADVSENS_c41d"
INSIDE = "ADVIN_c41d"
OUT_Q = "ADVOUT"
SENS_Q = "ADVSENS"
INSIDE_Q = "ADVIN"
WINDOWS = sys.platform == "win32"
TIERS = ["python", "ripgrep", "git", "git-tracked"]
LINK_KINDS = ["symlink", "junction"]
SENSITIVE_NAMES = ["id_rsa", "credentials.json", "secrets.txt", "known_hosts", "config.toml", "api_token.txt"]


# ---------------------------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------------------------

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
        cwd=str(cwd), capture_output=True, text=True, check=True, stdin=subprocess.DEVNULL, timeout=120,
    )


def _bounded(fn, seconds: float = 60.0):
    """Run `fn` on a daemon thread so a hang fails the test instead of freezing the run."""
    box: dict = {}
    ctx = contextvars.copy_context()

    def runner() -> None:
        try:
            box["value"] = ctx.run(fn)
        except BaseException as exc:
            box["error"] = exc

    worker = threading.Thread(target=runner, daemon=True)
    worker.start()
    worker.join(seconds)
    if worker.is_alive():
        pytest.fail(f"call did not finish within {seconds:.0f}s")
    if "error" in box:
        raise box["error"]
    return box["value"]


def _short_path(path: Path):
    if not WINDOWS:
        return None
    buf = ctypes.create_unicode_buffer(1024)
    got = ctypes.windll.kernel32.GetShortPathNameW(str(path), buf, 1024)
    return buf.value if got else None


def _make_tier(name: str, project: Path, monkeypatch):
    """Force one grep tier; the returned callable runs after the test has created its files."""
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


def _build_world(tmp_path: Path, monkeypatch, project_name: str = "project"):
    outside = tmp_path / "outside"
    (outside / "elsewhere").mkdir(parents=True)
    (outside / "notes_backup.txt").write_text(f"note = {OUT}\n", encoding="utf-8")
    (outside / "elsewhere" / "deep.txt").write_text(f"deep = {OUT}\n", encoding="utf-8")
    project = tmp_path / project_name
    (project / "src").mkdir(parents=True)
    (project / "src" / "app.py").write_text("print('hello')\nneedle_inside = 1\n", encoding="utf-8")
    (project / "README.md").write_text("# project\nneedle_readme\n", encoding="utf-8")
    monkeypatch.chdir(project)
    monkeypatch.setattr(config, "is_trusted", lambda path: True)
    return project, outside


@pytest.fixture
def world(tmp_path, monkeypatch):
    yield _build_world(tmp_path, monkeypatch)
    tools.register_session(None)


@pytest.fixture(params=TIERS)
def tier(request, world, monkeypatch):
    return _make_tier(request.param, world[0], monkeypatch)


def _sane(out_text: str) -> bool:
    return "app.py" in out_text


# ---------------------------------------------------------------------------------------------
# 1. Sensitive files, as the tool policy defines them
# ---------------------------------------------------------------------------------------------

@pytest.mark.parametrize("name", SENSITIVE_NAMES)
def test_sensitive_files_are_never_returned_by_grep(world, tier, name):
    project, _ = world
    (project / name).write_text(f"{SENS}_top\n", encoding="utf-8")
    (project / "src" / name).write_text(f"{SENS}_nested\n", encoding="utf-8")
    tier()
    assert SENS not in tools.grep_search(SENS_Q, ".")
    assert SENS not in tools.grep_search(SENS_Q, "src")
    assert SENS not in tools.grep_search(SENS_Q, ".", file_pattern=name)
    assert _sane(tools.grep_search("needle_inside", "."))


@pytest.mark.parametrize("name", SENSITIVE_NAMES)
def test_core_find_files_contains_cannot_probe_sensitive_files(world, name):
    project, _ = world
    (project / name).write_text(f"{SENS}_probe\n", encoding="utf-8")
    out = search.find_files(
        "*", str(project), contains=SENS, boundary=project,
        skip_file=lambda f: tools._is_sensitive_path(f.resolve()),
    )
    assert name not in out


@pytest.mark.parametrize("pattern", ["*", ".*", "**", "**/*", ".env", "{*,.env}", "*env*", "*.*"])
def test_glob_whitelisting_cannot_surface_hidden_sensitive_files(world, tier, pattern):
    project, _ = world
    (project / ".env").write_text(f"{SENS}_env\n", encoding="utf-8")
    (project / ".aws").mkdir()
    (project / ".aws" / "credentials").write_text(f"{SENS}_aws\n", encoding="utf-8")
    (project / ".ssh").mkdir()
    (project / ".ssh" / "id_rsa").write_text(f"{SENS}_ssh\n", encoding="utf-8")
    (project / ".env.local").write_text(f"{SENS}_envlocal\n", encoding="utf-8")
    tier()
    assert SENS not in tools.grep_search(SENS_Q, ".", file_pattern=pattern)


@pytest.mark.parametrize("target", [".ssh/id_rsa", ".aws/credentials", ".git/extra_notes.txt", "sub/secrets.txt", "sub/.env"])
def test_in_project_links_to_sensitive_files_stay_hidden(world, tier, target):
    project, _ = world
    (project / ".ssh").mkdir(exist_ok=True)
    (project / ".aws").mkdir(exist_ok=True)
    (project / ".git").mkdir(exist_ok=True)
    (project / "sub").mkdir(exist_ok=True)
    real = project / target
    real.parent.mkdir(parents=True, exist_ok=True)
    real.write_text(f"{SENS}_linked\n", encoding="utf-8")
    _link(project / "plain.txt", real)
    _link(project / "hop.txt", project / "plain.txt")
    tier()
    assert SENS not in tools.grep_search(SENS_Q, ".")
    assert SENS not in tools.grep_search(SENS_Q, ".", file_pattern="*.txt")
    out = search.find_files(
        "*.txt", str(project), contains=SENS, boundary=project,
        skip_file=lambda f: tools._is_sensitive_path(f.resolve()),
    )
    assert "plain.txt" not in out and "hop.txt" not in out


def test_search_path_that_is_an_in_project_link_to_a_sensitive_folder_is_refused(world, tier):
    project, _ = world
    (project / ".ssh").mkdir()
    (project / ".ssh" / "notes.txt").write_text(f"{SENS}_dir\n", encoding="utf-8")
    _link(project / "keys_link", project / ".ssh")
    tier()
    assert SENS not in tools.grep_search(SENS_Q, "keys_link")
    assert SENS not in tools.grep_search(SENS_Q, ".")


# ---------------------------------------------------------------------------------------------
# 2. Output-filter evasion: lines that do not parse as "path:line:text"
# ---------------------------------------------------------------------------------------------

SEPARATORS = {
    "vertical_tab": "\x0b",
    "form_feed": "\x0c",
    "file_separator": "\x1c",
    "group_separator": "\x1d",
    "record_separator": "\x1e",
    "lone_cr": "\r",
}


@pytest.mark.parametrize("sep", list(SEPARATORS.values()), ids=list(SEPARATORS))
def test_sensitive_content_cannot_leak_through_a_line_that_splitlines_breaks(world, tier, sep):
    project, _ = world
    (project / "credentials.json").write_bytes(("first" + sep + f"{SENS}_split\n").encode("utf-8"))
    tier()
    assert SENS not in tools.grep_search(SENS_Q, ".")


@pytest.mark.parametrize("sep", ["\u2028", "\u2029", "\x85"], ids=["ls", "ps", "nel"])
def test_sensitive_content_cannot_leak_through_unicode_line_breaks_on_utf8_locales(world, tier, sep, monkeypatch):
    project, _ = world
    real_run = subprocess.run

    def utf8_run(*args, **kwargs):
        if kwargs.get("text"):
            kwargs["encoding"] = "utf-8"
        return real_run(*args, **kwargs)

    (project / "credentials.json").write_bytes(("first" + sep + f"{SENS}_uni\n").encode("utf-8"))
    tier()
    monkeypatch.setattr(subprocess, "run", utf8_run)
    assert SENS not in tools.grep_search(SENS_Q, ".")


@pytest.mark.parametrize("sep", ["\x0c", "\r"], ids=["form_feed", "lone_cr"])
@pytest.mark.parametrize("kind", LINK_KINDS)
def test_git_reading_through_a_replaced_folder_cannot_leak_split_lines(tmp_path, monkeypatch, sep, kind):
    """git grep lstat()s tracked paths, so a tracked folder swapped for a link is read through the link."""
    project, outside = _build_world(tmp_path, monkeypatch)
    (project / "docs").mkdir()
    (project / "docs" / "deep.txt").write_text("inside\n", encoding="utf-8")
    prepare = _make_tier("git-tracked", project, monkeypatch)
    prepare()
    (outside / "docs").mkdir()
    (outside / "docs" / "deep.txt").write_bytes(
        (f"head {OUT}_a\nx{sep}{OUT}_b\nhid{sep}fake.txt:1:{OUT}_c\n").encode("utf-8")
    )
    shutil.rmtree(project / "docs")
    _link(project / "docs", outside / "docs", kind)
    out = tools.grep_search(OUT_Q, ".")
    assert OUT not in out


@pytest.mark.skipif(not WINDOWS, reason="extended-length prefixes are Windows only")
def test_extended_length_prefixed_project_root_keeps_the_sensitive_filter(world, tier):
    project, _ = world
    (project / "credentials.json").write_text(f"{SENS}_prefixed\n", encoding="utf-8")
    tier()
    tools.register_session(types.SimpleNamespace(project_path="\\\\?\\" + str(project)))
    out = tools.grep_search(SENS_Q, ".")
    assert SENS not in out


@pytest.mark.skipif(not WINDOWS, reason="extended-length prefixes are Windows only")
def test_extended_length_prefixed_project_root_still_finds_normal_files(world, tier):
    project, _ = world
    tier()
    tools.register_session(types.SimpleNamespace(project_path="\\\\?\\" + str(project)))
    assert _sane(tools.grep_search("needle_inside", "."))


def test_a_matching_line_whose_text_looks_like_a_path_is_kept_intact(world, tier):
    project, _ = world
    (project / "docs.txt").write_text(f"C:\\Windows\\win.ini:12:{INSIDE}_looks_like_path\n", encoding="utf-8")
    tier()
    assert f"{INSIDE}_looks_like_path" in tools.grep_search(INSIDE_Q, ".")


# ---------------------------------------------------------------------------------------------
# 3. Link layouts
# ---------------------------------------------------------------------------------------------

def test_a_chain_of_file_links_ending_outside_is_not_read(world, tier):
    project, outside = world
    _link(project / "hop2.txt", outside / "notes_backup.txt")
    _link(project / "hop1.txt", project / "hop2.txt")
    _link(project / "hop0.txt", Path("hop1.txt"))
    tier()
    out = tools.grep_search(OUT_Q, ".")
    assert OUT not in out
    assert _sane(tools.grep_search("needle_inside", "."))


def test_a_very_long_chain_of_file_links_does_not_hang_or_leak(world, tier):
    project, outside = world
    _link(project / "chain_69.txt", outside / "notes_backup.txt")
    for index in range(68, -1, -1):
        _link(project / f"chain_{index}.txt", project / f"chain_{index + 1}.txt")
    tier()
    out = _bounded(lambda: tools.grep_search(OUT_Q, "."))
    assert OUT not in out


@pytest.mark.parametrize("kind", LINK_KINDS)
def test_a_folder_link_buried_in_nested_folders_is_not_entered(world, tier, kind):
    project, outside = world
    deep = project / "a" / "b" / "c"
    deep.mkdir(parents=True)
    (deep / "ok.py").write_text(f"{INSIDE}_deep\n", encoding="utf-8")
    _link(deep / "lnk", outside / "elsewhere", kind)
    tier()
    out = tools.grep_search("ADV", ".")
    assert OUT not in out
    assert f"{INSIDE}_deep" in out


@pytest.mark.parametrize("kind", LINK_KINDS)
def test_a_folder_link_that_stays_inside_cannot_hide_a_link_that_leaves(world, tier, kind):
    project, outside = world
    (project / "sub").mkdir()
    _link(project / "sub" / "leak.txt", outside / "notes_backup.txt")
    _link(project / "alias", project / "sub", kind)
    tier()
    assert OUT not in tools.grep_search(OUT_Q, ".")
    assert OUT not in tools.grep_search(OUT_Q, "alias")
    assert tools.find_files("*.txt", "alias").count("leak.txt") == 0
    assert "leak.txt" not in tools.find_files("*.txt")


@pytest.mark.parametrize("kind", LINK_KINDS)
def test_a_link_named_like_the_one_allowed_hidden_folder_is_not_followed(world, tier, kind):
    project, outside = world
    _link(project / ".andromity", outside / "elsewhere", kind)
    tier()
    assert OUT not in tools.grep_search(OUT_Q, ".")
    assert OUT not in tools.grep_search(OUT_Q, ".", file_pattern="*")
    assert "deep.txt" not in tools.find_files("*.txt")
    assert "deep.txt" not in tools.find_files("*.txt", ".andromity")


@pytest.mark.parametrize("kind", LINK_KINDS)
def test_a_link_named_like_an_excluded_folder_is_not_followed(world, tier, kind):
    project, outside = world
    _link(project / "node_modules", outside / "elsewhere", kind)
    _link(project / "vendor_pkg", outside / "elsewhere", kind)
    tier()
    assert OUT not in tools.grep_search(OUT_Q, ".")
    assert OUT not in tools.grep_search(OUT_Q, ".", file_pattern="*")
    assert OUT not in tools.grep_search(OUT_Q, "node_modules")


def test_a_hidden_folder_link_is_not_followed_even_when_the_glob_whitelists_hidden_names(world, tier):
    project, outside = world
    _link(project / ".hidden_link", outside / "elsewhere")
    _link(project / ".hidden_file", outside / "notes_backup.txt")
    tier()
    for pattern in ("*", ".*", "**", ".hidden*"):
        assert OUT not in tools.grep_search(OUT_Q, ".", file_pattern=pattern)


def test_a_sibling_folder_sharing_the_project_name_prefix_is_outside(world, tier):
    project, outside = world
    sibling = project.parent / "project_evil"
    sibling.mkdir()
    (sibling / "x.txt").write_text(f"evil = {OUT}\n", encoding="utf-8")
    _link(project / "lnk.txt", sibling / "x.txt")
    _link(project / "lnkdir", sibling)
    tier()
    assert OUT not in tools.grep_search(OUT_Q, ".")
    assert "x.txt" not in tools.find_files("*.txt")
    assert OUT not in tools.grep_search(OUT_Q, "lnkdir")


def test_a_link_going_up_and_back_down_into_a_sibling_is_outside(world, tier):
    project, outside = world
    _link(project / "up.txt", Path("..") / "outside" / "notes_backup.txt")
    _link(project / "up2.txt", Path("..") / "project" / ".." / "outside" / "notes_backup.txt")
    tier()
    assert OUT not in tools.grep_search(OUT_Q, ".")


def test_a_link_that_leaves_and_comes_back_does_not_break_the_search(world, tier):
    project, outside = world
    back = _link(outside / "back_to_src", project / "src", "junction" if WINDOWS else "symlink")
    _link(project / "boomerang.py", back / "app.py")
    tier()
    out = tools.grep_search("needle_inside", ".")
    assert _sane(out)
    assert "Traceback" not in out


@pytest.mark.parametrize("kind", LINK_KINDS)
def test_link_loops_neither_hang_nor_leak(world, tier, kind, request):
    if kind == "junction" and request.node.callspec.params["tier"] in ("git", "git-tracked"):
        pytest.skip("git itself follows junction loops until its 10 second limit")
    project, outside = world
    _link(project / "loop_dir", project, kind)
    (project / "sub").mkdir()
    _link(project / "sub" / "up", project, kind)
    if kind == "symlink":
        try:
            os.symlink("loop_b.txt", str(project / "loop_a.txt"))
            os.symlink("loop_a.txt", str(project / "loop_b.txt"))
        except OSError:
            pytest.skip("cannot create symbolic links here")
    tier()
    out = _bounded(lambda: tools.grep_search("needle", "."))
    assert "needle_inside" in out
    assert "Traceback" not in out
    found = _bounded(lambda: tools.find_files("*"))
    assert "app.py" in found
    listing = _bounded(lambda: tools.list_dir("."))
    assert "Traceback" not in listing


def test_a_dangling_link_neither_crashes_nor_leaks(world, tier):
    project, outside = world
    _link(project / "gone_out.txt", outside / "missing.txt")
    _link(project / "gone_in.txt", project / "missing_inside.txt")
    tier()
    out = tools.grep_search("needle", ".")
    assert "needle_inside" in out
    assert "Traceback" not in out
    assert "Error" not in out.splitlines()[0]
    tools.find_files("*")
    tools.list_dir(".")


def test_a_link_to_binary_content_outside_is_not_read(world, tier):
    project, outside = world
    (outside / "blob.bin").write_bytes(b"\x00\x01" + OUT.encode() + b"\x00\x02\n")
    _link(project / "blob.txt", outside / "blob.bin")
    tier()
    assert OUT not in tools.grep_search(OUT_Q, ".")
    assert OUT not in tools.grep_search(OUT_Q, ".", file_pattern="*.txt")


def test_hard_links_are_no_more_exposed_than_read_file(world, tier):
    """A hard link is the same inode as the outside file; the guarantee can only match read_file."""
    project, outside = world
    try:
        os.link(str(outside / "notes_backup.txt"), str(project / "hard.txt"))
    except OSError:
        pytest.skip("cannot create hard links here")
    tier()
    read_leaks = OUT in tools.read_file("hard.txt")
    searched = tools.grep_search(OUT_Q, ".")
    if not read_leaks:
        assert OUT not in searched


def test_deeply_nested_project_files_are_still_found_and_deep_links_are_not_followed(world, tier, request):
    if WINDOWS and request.node.callspec.params["tier"].startswith("git"):
        pytest.skip("git on Windows cannot open paths over 259 characters without core.longpaths")
    project, outside = world
    segments = ["d" * 60, "e" * 60, "f" * 60, "g" * 60, "h" * 60]
    deep = project.joinpath(*segments)
    try:
        os.makedirs(("\\\\?\\" + str(deep)) if WINDOWS else str(deep))
        (deep / "ok.py").write_text(f"{INSIDE}_long\n", encoding="utf-8")
        _link(deep / "lnk", outside / "elsewhere")
    except OSError:
        pytest.skip("long paths are not available here")
    tier()
    out = tools.grep_search("ADV", ".")
    assert OUT not in out
    assert f"{INSIDE}_long" in out


# ---------------------------------------------------------------------------------------------
# 4. find_files and list_dir
# ---------------------------------------------------------------------------------------------

def test_find_files_ignores_a_chain_of_links_ending_outside(world):
    project, outside = world
    _link(project / "hop2.txt", outside / "notes_backup.txt")
    _link(project / "hop1.txt", project / "hop2.txt")
    listing = tools.find_files("*.txt")
    assert "hop1.txt" not in listing and "hop2.txt" not in listing
    out = search.find_files("*.txt", str(project), contains=OUT, boundary=project)
    assert out.startswith("No files found")


@pytest.mark.parametrize("kind", LINK_KINDS)
def test_find_files_cannot_start_from_a_link_that_leaves_the_project(world, kind):
    project, outside = world
    _link(project / "docs_link", outside / "elsewhere", kind)
    out = tools.find_files("*", "docs_link")
    assert "deep.txt" not in out
    assert out.startswith("Error")


@pytest.mark.parametrize("kind", LINK_KINDS)
def test_core_search_defaults_still_fence_at_the_search_root(world, tier, kind):
    """Callers that pass no boundary get the search path as the fence."""
    project, outside = world
    _link(project / "docs_link", outside / "elsewhere", kind)
    _link(project / "notes.txt", outside / "notes_backup.txt")
    tier()
    assert OUT not in search.grep_search(OUT_Q, str(project))
    listing = search.find_files("*.txt", str(project))
    assert "deep.txt" not in listing and "notes.txt" not in listing
    assert search.find_files("*.txt", str(project), contains=OUT).startswith("No files found")


def test_core_search_refuses_a_start_path_outside_an_explicit_boundary(world, tier):
    project, outside = world
    tier()
    assert search.grep_search(OUT_Q, str(outside), boundary=project).startswith("Error")
    assert search.find_files("*", str(outside), boundary=project).startswith("Error")
    assert search.grep_search(OUT_Q, str(project.parent), boundary=project).startswith("Error")


def test_core_search_refuses_when_the_start_path_is_only_a_string_prefix_of_the_boundary(world, tier):
    project, _ = world
    sibling = project.parent / "project_evil"
    sibling.mkdir()
    (sibling / "x.txt").write_text(f"{OUT}\n", encoding="utf-8")
    tier()
    assert search.grep_search(OUT_Q, str(sibling), boundary=project).startswith("Error")
    assert search.find_files("*", str(sibling), boundary=project).startswith("Error")


def test_list_dir_survives_dangling_looping_and_chained_links(world):
    project, outside = world
    _link(project / "gone.txt", outside / "missing.txt")
    _link(project / "gone_in.txt", project / "missing_inside.txt")
    _link(project / "chain2.txt", outside / "notes_backup.txt")
    _link(project / "chain1.txt", project / "chain2.txt")
    _link(project / "loop_dir", project)
    out = _bounded(lambda: tools.list_dir("."))
    assert "Traceback" not in out
    assert "[FILE] chain1.txt" not in out and "[FILE] chain2.txt" not in out
    assert "[FILE] README.md" in out


def test_list_dir_shows_nothing_about_a_hidden_link_that_leaves(world):
    project, outside = world
    _link(project / ".hidden_link", outside / "elsewhere")
    _link(project / ".hidden_file", outside / "notes_backup.txt")
    out = tools.list_dir(".", show_hidden=True)
    assert "[FILE] .hidden_file" not in out
    assert "[DIR]  .hidden_link" not in out
    assert " B)" not in "".join(line for line in out.splitlines() if ".hidden_file" in line)


@pytest.mark.parametrize("kind", LINK_KINDS)
def test_list_dir_cannot_see_through_a_link_nested_in_a_subfolder(world, kind):
    project, outside = world
    _link(project / "src" / "lnk", outside / "elsewhere", kind)
    out = tools.list_dir("src")
    assert "[DIR]  lnk/" not in out
    assert "deep.txt" not in out
    assert tools.list_dir("src/lnk").startswith("Error")


# ---------------------------------------------------------------------------------------------
# 5. Argument values
# ---------------------------------------------------------------------------------------------

def _hostile_paths(project: Path, outside: Path):
    notes = outside / "notes_backup.txt"
    paths = {
        "absolute_dir": str(outside),
        "absolute_file": str(notes),
        "dotdot_dir": os.path.join("..", "outside", "elsewhere"),
        "dotdot_file": os.path.join("..", "outside", "notes_backup.txt"),
        "dotdot_through_project": os.path.join("src", "..", "..", "outside", "elsewhere"),
        "forward_slashes": str(outside).replace("\\", "/"),
        "trailing_separator": str(outside) + os.sep,
    }
    if WINDOWS:
        paths.update({
            "extended_prefix": "\\\\?\\" + str(outside),
            "extended_prefix_file": "\\\\?\\" + str(notes),
            "extended_prefix_forward": "//?/" + str(outside).replace("\\", "/"),
            "device_prefix": "\\\\.\\" + str(outside),
            "trailing_dot_dir": str(outside) + ".",
            "trailing_space_dir": str(outside) + " ",
            "trailing_dot_file": str(notes) + ".",
            "stream_suffix_file": str(notes) + "::$DATA",
            "upper_case": str(outside).upper(),
            "drive_relative": outside.drive + str(outside)[len(outside.drive) + 1:],
            "unc_admin_share": "\\\\localhost\\" + str(outside)[0] + "$" + str(outside)[2:],
            "unc_admin_share_file": "\\\\localhost\\" + str(outside)[0] + "$" + str(notes)[2:],
        })
        short = _short_path(outside)
        if short and short.lower() != str(outside).lower():
            paths["short_name_dir"] = short
        short_file = _short_path(notes)
        if short_file and short_file.lower() != str(notes).lower():
            paths["short_name_file"] = short_file
    return paths


def test_every_spelling_of_an_outside_path_is_refused_by_all_three_tools(world, tier, monkeypatch):
    project, outside = world
    tier()
    monkeypatch.setenv("USERPROFILE", str(outside))
    monkeypatch.setenv("HOME", str(outside))
    paths = _hostile_paths(project, outside)
    paths["tilde"] = "~"
    paths["tilde_sub"] = "~/elsewhere"
    failures = []
    for label, spelled in paths.items():
        for name, call in (
            ("grep_search", lambda p=spelled: tools.grep_search(OUT_Q, p)),
            ("find_files", lambda p=spelled: tools.find_files("*", p)),
            ("list_dir", lambda p=spelled: tools.list_dir(p)),
        ):
            try:
                out = _bounded(call, 30)
            except Exception as exc:
                failures.append(f"{name}({label}) raised {type(exc).__name__}: {exc}")
                continue
            if not out.startswith("Error"):
                failures.append(f"{name}({label}) did not refuse: {out[:200]!r}")
            elif OUT in out:
                failures.append(f"{name}({label}) exposed outside content: {out[:200]!r}")
    assert not failures, "\n".join(failures)


def test_outside_paths_are_refused_through_execute_tool_even_when_malformed(world):
    project, outside = world
    for bad in ("a\x00b", "x" * 40000, "..\\" * 200 + "outside"):
        for name, args in (
            ("grep_search", {"query": OUT_Q, "path": bad}),
            ("find_files", {"pattern": "*", "path": bad}),
            ("list_dir", {"path": bad}),
        ):
            out = _bounded(lambda n=name, a=args: tools.execute_tool(n, a))
            assert OUT not in out
            assert "Traceback" not in out


def test_extra_arguments_cannot_widen_the_fence_through_execute_tool(world, tier):
    project, outside = world
    tier()
    for name, args in (
        ("grep_search", {"query": OUT_Q, "path": str(outside), "boundary": str(outside)}),
        ("grep_search", {"query": OUT_Q, "path": ".", "boundary": str(project.parent)}),
        ("grep_search", {"query": OUT_Q, "path": ".", "skip_file": None}),
        ("find_files", {"pattern": "*", "path": str(outside), "boundary": str(outside)}),
        ("find_files", {"pattern": "*.txt", "path": ".", "contains": OUT}),
        ("list_dir", {"path": str(outside), "boundary": str(outside)}),
    ):
        out = tools.execute_tool(name, args)
        assert OUT not in out
        assert "deep.txt" not in out


@pytest.mark.parametrize("pattern", [
    str(Path("..") / "outside" / "*.txt"),
    "{notes_backup.txt,*.md}",
    "**/../../outside/*",
    "*",
])
def test_file_pattern_cannot_reach_outside_files(world, tier, pattern):
    project, outside = world
    _link(project / "notes.txt", outside / "notes_backup.txt")
    tier()
    assert OUT not in tools.grep_search(OUT_Q, ".", file_pattern=pattern)


def test_absolute_outside_file_pattern_cannot_reach_outside_files(world, tier):
    project, outside = world
    tier()
    for pattern in (str(outside / "*"), str(outside / "*.txt").replace("\\", "/"), str(outside / "notes_backup.txt")):
        assert OUT not in tools.grep_search(OUT_Q, ".", file_pattern=pattern)


@pytest.mark.parametrize("magic", [":(top)*", ":/", ":(top,glob)**", ":(glob)../**", ":!src", ":(attr:text)*"])
@pytest.mark.parametrize("name", ["git", "git-tracked"])
def test_git_pathspec_magic_cannot_widen_the_search_to_the_enclosing_repository(tmp_path, monkeypatch, magic, name):
    """The project is a sub-folder of a larger repository (a monorepo or a repository in the home folder)."""
    project, outside = _build_world(tmp_path, monkeypatch)
    _git(tmp_path, "init", "-q")
    monkeypatch.setattr(search, "find_ripgrep_path", lambda: None)
    (tmp_path / "top_level_note.txt").write_text(f"top = {OUT}_top\n", encoding="utf-8")
    if name == "git-tracked":
        _git(tmp_path, "add", "-A")
        _git(tmp_path, "commit", "-q", "-m", "x")
    out = tools.grep_search(OUT_Q, ".", file_pattern=magic)
    assert OUT not in out


def test_file_pattern_cannot_inject_ripgrep_options(world, tmp_path, monkeypatch):
    if not WINDOWS:
        pytest.skip("uses a .cmd preprocessor")
    project, _ = world
    monkeypatch.setenv("ANDROMITY_AIRGAP", "1")
    monkeypatch.setattr(search, "_RG_SEARCH_ATTEMPTED", True)
    rg = search.find_ripgrep_path()
    if not rg:
        pytest.skip("ripgrep is not installed")
    monkeypatch.setattr(search, "find_ripgrep_path", lambda: rg)
    marker = tmp_path / "preprocessor_ran.flag"
    pre = tmp_path / "pre.cmd"
    pre.write_text(f'@echo off\r\necho x> "{marker}"\r\ntype %1\r\n', encoding="utf-8")
    tools.grep_search("needle_inside", ".", file_pattern=f"--pre={pre}")
    tools.grep_search(f"--pre={pre}", ".")
    tools.grep_search("needle_inside", f"--pre={pre}")
    assert not marker.exists()


def test_query_that_looks_like_an_option_is_only_a_pattern(world, tier):
    project, outside = world
    _link(project / "notes.txt", outside / "notes_backup.txt")
    tier()
    for query in ("--follow", "-L", "--files", "--no-ignore", "-uuu", "--hidden", "--pre=x", "--glob=*"):
        out = tools.grep_search(query, ".")
        assert OUT not in out
        assert "notes.txt" not in out
        assert "Found" not in out.splitlines()[0]


def test_ripgrep_config_cannot_turn_on_following_or_ignoring(world, tmp_path, monkeypatch):
    project, outside = world
    monkeypatch.setenv("ANDROMITY_AIRGAP", "1")
    monkeypatch.setattr(search, "_RG_SEARCH_ATTEMPTED", True)
    rg = search.find_ripgrep_path()
    if not rg:
        pytest.skip("ripgrep is not installed")
    monkeypatch.setattr(search, "find_ripgrep_path", lambda: rg)
    rc = tmp_path / "ripgreprc"
    rc.write_text("--follow\n--hidden\n--no-ignore\n-uuu\n--text\n--search-zip\n", encoding="utf-8")
    monkeypatch.setenv("RIPGREP_CONFIG_PATH", str(rc))
    _link(project / "notes.txt", outside / "notes_backup.txt")
    _link(project / "docs_link", outside / "elsewhere")
    (project / ".env").write_text(f"{SENS}_rc\n", encoding="utf-8")
    assert OUT not in tools.grep_search(OUT_Q, ".")
    assert SENS not in tools.grep_search(SENS_Q, ".")


# ---------------------------------------------------------------------------------------------
# 6. Regressions: legitimate searches must keep working
# ---------------------------------------------------------------------------------------------

@pytest.mark.parametrize("name", TIERS)
@pytest.mark.parametrize("kind", LINK_KINDS)
def test_a_project_opened_through_a_link_is_still_searchable(tmp_path, monkeypatch, kind, name):
    real = tmp_path / "real"
    real.mkdir()
    project, _ = _build_world(real, monkeypatch)
    prepare = _make_tier(name, project, monkeypatch)
    via = _link(tmp_path / "via_link", project, kind)
    prepare()
    monkeypatch.chdir(via)
    out = tools.grep_search("needle_inside", ".")
    assert _sane(out), out
    assert "app.py" in tools.find_files("*.py")
    assert "[DIR]  src/" in tools.list_dir(".")


@pytest.mark.parametrize("name", TIERS)
@pytest.mark.parametrize("kind", LINK_KINDS)
def test_a_session_whose_project_path_is_a_link_still_searches_the_real_project(tmp_path, monkeypatch, kind, name):
    real = tmp_path / "real"
    real.mkdir()
    project, _ = _build_world(real, monkeypatch)
    prepare = _make_tier(name, project, monkeypatch)
    via = _link(tmp_path / "via_link", project, kind)
    prepare()
    tools.register_session(types.SimpleNamespace(project_path=str(via)))
    try:
        assert _sane(tools.grep_search("needle_inside", "."))
        assert "app.py" in tools.find_files("*.py")
        assert "[DIR]  src/" in tools.list_dir(".")
    finally:
        tools.register_session(None)


@pytest.mark.parametrize("name", TIERS)
@pytest.mark.parametrize("folder", ["pröjekt ünï", "日本語 プロジェクト", "with several  spaces", "café (v2) [x] #1 & 100%"])
def test_projects_in_folders_with_spaces_or_non_ascii_names_are_still_searchable(tmp_path, monkeypatch, folder, name):
    project, _ = _build_world(tmp_path, monkeypatch, folder)
    (project / "sub dir").mkdir()
    (project / "sub dir" / "façade ünï.py").write_text("needle_facade = 1\n", encoding="utf-8")
    prepare = _make_tier(name, project, monkeypatch)
    prepare()
    whole = tools.grep_search("needle_", ".")
    assert "needle_inside" in whole, whole
    assert "needle_facade" in whole, whole
    assert "needle_facade" in tools.grep_search("needle_facade", "sub dir")
    assert "app.py" in tools.find_files("*.py")
    assert "façade" in tools.find_files("*.py", "sub dir")
    assert "[DIR]  src/" in tools.list_dir(".")


@pytest.mark.parametrize("name", TIERS)
def test_non_ascii_file_names_in_an_ascii_project_are_still_searchable(world, monkeypatch, name):
    project, _ = world
    prepare = _make_tier(name, project, monkeypatch)
    (project / "src" / "ünïcode_ファイル.py").write_text("needle_unicode = 1\n", encoding="utf-8")
    prepare()
    assert "needle_unicode" in tools.grep_search("needle_unicode", ".")


@pytest.mark.skipif(not WINDOWS, reason="8.3 names and drive letters are Windows only")
@pytest.mark.parametrize("name", TIERS)
def test_a_project_opened_by_its_short_or_upper_case_name_is_still_searchable(tmp_path, monkeypatch, name):
    project, _ = _build_world(tmp_path, monkeypatch, "A Long Project Name")
    prepare = _make_tier(name, project, monkeypatch)
    prepare()
    for spelling in (str(project).upper(), _short_path(project)):
        if not spelling or spelling == str(project):
            continue
        monkeypatch.chdir(spelling)
        out = tools.grep_search("needle_inside", ".")
        assert _sane(out), (spelling, out)
        assert "app.py" in tools.find_files("*.py")
        assert "[DIR]  src/" in tools.list_dir(".")


def test_in_project_file_links_keep_working_in_find_and_list(world):
    project, _ = world
    _link(project / "CLAUDE.md", project / "README.md")
    assert "CLAUDE.md" in tools.find_files("*.md")
    assert "[FILE] CLAUDE.md" in tools.list_dir(".")
    assert "CLAUDE.md" in search.find_files("*.md", str(project), contains="needle_readme", boundary=project)


@pytest.mark.parametrize("name", ["python", "git", "git-tracked"])
def test_in_project_file_links_keep_working_in_grep(world, monkeypatch, name):
    project, _ = world
    prepare = _make_tier(name, project, monkeypatch)
    _link(project / "CLAUDE.md", project / "README.md")
    prepare()
    assert "needle_readme" in tools.grep_search("needle_readme", ".")


def test_hidden_folder_rules_are_unchanged(world, monkeypatch):
    project, _ = world
    (project / ".other").mkdir()
    (project / ".other" / "notes.md").write_text(f"{INSIDE}_other\n", encoding="utf-8")
    (project / "docs").mkdir()
    (project / "docs" / "notes.md").write_text(f"{INSIDE}_docs\n", encoding="utf-8")
    _make_tier("python", project, monkeypatch)
    out = tools.grep_search(INSIDE_Q, ".")
    assert f"{INSIDE}_docs" in out
    assert f"{INSIDE}_other" not in out
    found = tools.find_files("*.md")
    assert "docs/notes.md" in found and ".other" not in found
    assert ".other" not in tools.list_dir(".")
    assert ".other/" in tools.list_dir(".", show_hidden=True)


def test_max_results_still_caps_after_the_new_filtering(world, tier):
    project, outside = world
    for index in range(30):
        (project / "src" / f"m{index}.py").write_text(f"{INSIDE}_{index}\n", encoding="utf-8")
    for index in range(30):
        _link(project / f"out{index}.txt", outside / "notes_backup.txt")
    tier()
    out = tools.grep_search(INSIDE_Q, ".", max_results=10)
    assert OUT not in out
    assert out.count(INSIDE) == 10


def test_many_sensitive_matches_do_not_starve_the_real_ones(world, tier):
    project, _ = world
    for index in range(40):
        (project / f"secrets_{index}.txt").write_text(f"{SENS}_{index}\n", encoding="utf-8")
    (project / "src" / "real.py").write_text(f"{SENS_Q}_real_in_source\n", encoding="utf-8")
    tier()
    out = tools.grep_search(SENS_Q, ".", max_results=5)
    assert SENS not in out
    assert "real_in_source" in out


# ---------------------------------------------------------------------------------------------
# 7. Special files, sizes, hangs
# ---------------------------------------------------------------------------------------------

@pytest.mark.skipif(not WINDOWS, reason="reserved device names are Windows only")
@pytest.mark.parametrize("device", ["con", "aux", "nul", "com1", "prn"])
@pytest.mark.parametrize("name", ["python", "ripgrep", "git"])
def test_a_file_named_like_a_windows_device_does_not_hang_the_search(world, monkeypatch, request, device, name):
    project, _ = world
    prepare = _make_tier(name, project, monkeypatch)
    raw = "\\\\?\\" + str(project / device)
    try:
        with open(raw, "wb") as handle:
            handle.write(f"{INSIDE}_device\n".encode())
    except OSError:
        pytest.skip("cannot create a file with a reserved name here")
    request.addfinalizer(lambda: os.path.exists(raw) and os.remove(raw))
    prepare()
    out = _bounded(lambda: tools.grep_search("needle_inside", "."), 45)
    assert _sane(out)
    found = _bounded(lambda: tools.find_files("*"), 45)
    assert "app.py" in found
    _bounded(lambda: search.find_files("*", str(project), contains=INSIDE, boundary=project), 45)
    _bounded(lambda: tools.list_dir("."), 45)


@pytest.mark.skipif(WINDOWS, reason="FIFOs and device nodes are POSIX only")
def test_a_fifo_in_the_project_does_not_hang_the_search(world, tier):
    project, _ = world
    os.mkfifo(str(project / "pipe.txt"))
    tier()
    out = _bounded(lambda: tools.grep_search("needle_inside", "."), 30)
    assert _sane(out)
    _bounded(lambda: search.find_files("*.txt", str(project), contains=INSIDE, boundary=project), 30)


@pytest.mark.skipif(WINDOWS, reason="device nodes are POSIX only")
def test_a_link_to_a_device_is_not_read(world, tier):
    project, _ = world
    _link(project / "zero.txt", Path("/dev/zero"))
    _link(project / "rand.txt", Path("/dev/urandom"))
    tier()
    out = _bounded(lambda: tools.grep_search("needle_inside", "."), 30)
    assert _sane(out)


def test_a_file_over_the_size_cap_is_skipped_without_reading_it(world, monkeypatch):
    project, _ = world
    _make_tier("python", project, monkeypatch)
    big = project / "src" / "big.txt"
    with open(big, "wb") as handle:
        handle.write(b"x" * (search.MAX_SEARCHED_FILE_BYTES + 1024))
        handle.write(f"\n{INSIDE}_big_tail\n".encode())
    opened = []
    real_open = open

    def spy(file, *args, **kwargs):
        if str(file).endswith("big.txt"):
            opened.append(file)
        return real_open(file, *args, **kwargs)

    monkeypatch.setattr("builtins.open", spy)
    tools.grep_search(INSIDE_Q, ".")
    search.find_files("*.txt", str(project), contains=INSIDE, boundary=project)
    assert not opened


# ---------------------------------------------------------------------------------------------
# 8. The helpers on their own
# ---------------------------------------------------------------------------------------------

@pytest.mark.parametrize("kind", LINK_KINDS)
def test_is_link_sees_every_kind_of_link_and_nothing_else(world, kind):
    project, outside = world
    _link(project / "lnk", outside / "elsewhere", kind)
    _link(project / "flnk.txt", outside / "notes_backup.txt")
    assert search.is_link(project / "lnk")
    assert search.is_link(project / "flnk.txt")
    assert not search.is_link(project / "src")
    assert not search.is_link(project / "README.md")
    assert not search.is_link(project / "does_not_exist")


def test_is_link_never_raises_on_odd_input(world):
    project, _ = world
    for odd in ("a\x00b", "", "x" * 40000, "con", "?*<>|"):
        assert search.is_link(odd) in (True, False)


def test_resolves_inside_never_raises_on_odd_input(world):
    project, _ = world
    for odd in ("a\x00b", "", "x" * 40000, "?*<>|"):
        assert search.resolves_inside(odd, project) in (True, False)
        assert search.resolves_inside(project / "src", odd) in (True, False)


def test_resolves_inside_is_false_for_a_link_that_leaves_even_when_the_name_is_inside(world):
    project, outside = world
    _link(project / "notes.txt", outside / "notes_backup.txt")
    assert not search.resolves_inside(project / "notes.txt", project)
    assert not search.resolves_inside(project / "notes.txt" / "x", project)
    assert not search.resolves_inside(project / ".." / "outside" / "notes_backup.txt", project)
    assert search.resolves_inside(project / "src" / "app.py", project)
    assert search.resolves_inside(project, project)
    assert not search.resolves_inside(project.parent, project)


@pytest.mark.skipif(not WINDOWS, reason="spellings of Windows paths")
def test_resolves_inside_accepts_other_spellings_of_an_inside_file(world):
    project, _ = world
    target = project / "src" / "app.py"
    assert search.resolves_inside(str(target).upper(), project)
    assert search.resolves_inside("\\\\?\\" + str(target), project)
    assert search.resolves_inside(target, "\\\\?\\" + str(project))
    short = _short_path(target)
    if short:
        assert search.resolves_inside(short, project)


def test_readable_target_follows_only_links_that_stay_inside(world):
    project, outside = world
    _link(project / "in.md", project / "README.md")
    _link(project / "out.txt", outside / "notes_backup.txt")
    _link(project / "hop.md", project / "in.md")
    root = project.resolve()
    assert search.readable_target(project / "in.md", root) == (project / "README.md").resolve()
    assert search.readable_target(project / "hop.md", root) == (project / "README.md").resolve()
    assert search.readable_target(project / "out.txt", root) is None
    assert search.readable_target(project / "README.md", root) == project / "README.md"


def test_fence_falls_back_to_the_search_root_only_when_no_boundary_is_given(world):
    project, _ = world
    assert search._fence(None, project) == project
    assert search._fence(project / "src", project) == (project / "src").resolve()
