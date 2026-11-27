"""Independent adversarial tests for repository creation only on explicit request.

Andromity must never create a Git repository, a baseline commit or a .gitignore on its own: not at TUI launch, not
before a prompt turn, not in an untrusted folder. A repository appears only through create_repository, reached by the
`git.init_repository` RPC (after the VS Code prompt) or the TUI's /git-init.

Everything runs in scratch folders outside every enclosing repository (the user's home folder may be one), with an
empty global git config and a private Andromity config directory, so neither the real configuration nor the real home
folder is ever touched. Scenarios that need a fresh interpreter (prompt turns, the TUI, cross-process races) run in
child processes whose HOME and USERPROFILE point at a scratch folder.
"""
import asyncio
import ctypes
import gc
import json
import os
import shutil
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from andromity.config import config
from andromity.core import git_ops
from andromity.server.protocol import JsonRpcRequest
from andromity.server.rpc_handler import JsonRpcHandler

SRC = str(Path(__file__).resolve().parents[1] / "src")
MARK = "@@RESULT@@"
REAL_GIT = shutil.which("git")
WINDOWS = os.name == "nt"
GENERIC_FAILURE = "Git couldn't create the repository. Run git init in this folder yourself."
LEAKS = ("Traceback", "GitCommandError", "Cmd(", "cmdline", "stderr", "fatal:", "git.exc", "OSError", "WinError",
         "Errno", "exit code", 'File "', "MarkupError", "codec", "can't decode")

IDENTITY = {"GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "test@example.com",
            "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "test@example.com"}

pytestmark = pytest.mark.skipif(REAL_GIT is None, reason="needs a real git program")


# ── Scratch folders, git isolation and helpers ──────────────────────────────

def _inside_a_repository(path: Path) -> bool:
    return subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=path, capture_output=True).returncode == 0


def _repo_free_base(tmp_path: Path) -> Path:
    candidates = [tmp_path, Path(os.environ["PUBLIC"]) if os.environ.get("PUBLIC") else None, Path("/tmp")]
    for base in filter(None, candidates):
        if base.is_dir() and not _inside_a_repository(base):
            return base
    pytest.skip("every scratch location is inside a git repository")


def _remove_tree(folder: Path) -> None:
    def writable(function, path, _info):
        os.chmod(path, 0o700)
        function(path)

    for _ in range(10):
        gc.collect()
        try:
            try:
                shutil.rmtree(folder, onexc=writable)
            except TypeError:
                shutil.rmtree(folder, onerror=writable)
            return
        except OSError:
            time.sleep(0.5)


@pytest.fixture(autouse=True)
def isolated_git(tmp_path, monkeypatch):
    empty = tmp_path / "empty.gitconfig"
    empty.write_text("")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(empty))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    for name, value in IDENTITY.items():
        monkeypatch.setenv(name, value)
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_CEILING_DIRECTORIES", "GIT_OBJECT_DIRECTORY",
                 "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_PYTHON_GIT_EXECUTABLE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setitem(git_ops._git_state, "module", None)
    monkeypatch.setitem(git_ops._git_state, "missing_since", None)


@pytest.fixture
def scratch(tmp_path, isolated_git):
    folder = Path(tempfile.mkdtemp(prefix="andromity-consent-", dir=_repo_free_base(tmp_path))).resolve()
    yield folder
    _remove_tree(folder)


@pytest.fixture
def linker(scratch):
    """make(link, target) creates a directory symlink, or a junction on Windows; skips when neither is allowed."""
    made = []

    def make(link: Path, target: Path) -> Path:
        try:
            os.symlink(str(target), str(link), target_is_directory=True)
        except OSError:
            if not WINDOWS:
                pytest.skip("cannot create symbolic links here")
            done = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], capture_output=True, text=True)
            if done.returncode != 0:
                pytest.skip("cannot create a symbolic link or junction here")
        made.append(link)
        return link

    yield make
    for link in reversed(made):
        for remove in (os.rmdir, os.unlink):
            try:
                remove(link)
                break
            except OSError:
                continue


@pytest.fixture
def no_init(monkeypatch):
    """Replaces the one function that creates repositories so a regression cannot touch the real disk."""
    calls = []

    def refuse(path):
        calls.append(str(path))
        raise AssertionError(f"ensure_git_tracking ran for {path}: a repository would have been created")

    monkeypatch.setattr(git_ops, "ensure_git_tracking", refuse)
    return calls


@pytest.fixture
def fake_home(scratch, monkeypatch):
    home = scratch / "Fake Home Folder With A Long Name"
    home.mkdir()
    (home / "doc.txt").write_text("personal\n")
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("HOME", str(home))
    return home


def git(cwd, *args, check=True):
    return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args], cwd=cwd,
                          capture_output=True, text=True, encoding="utf-8", errors="replace", check=check)


def write_files(root: Path, files: dict) -> None:
    for rel, content in files.items():
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")


def make_repo(root: Path, files=None, commit=True) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    git(root, "init", "-q")
    write_files(root, files or {"a.txt": "one\n"})
    if commit:
        git(root, "add", "-A")
        git(root, "commit", "-qm", "initial")
    return root


def commit_count(root: Path) -> int:
    done = git(root, "rev-list", "--all", "--count", check=False)
    return int(done.stdout.strip()) if done.returncode == 0 and done.stdout.strip() else 0


def names(root: Path) -> list:
    """Everything under root, relative; a .git folder is listed but not entered."""
    found = []
    for dirpath, dirnames, filenames in os.walk(root):
        for entry in dirnames + filenames:
            found.append(os.path.relpath(os.path.join(dirpath, entry), root).replace("\\", "/"))
        if ".git" in dirnames:
            dirnames.remove(".git")
    return sorted(found)


def leaks(value) -> list:
    text = json.dumps(value, default=str)
    return [word for word in LEAKS if word.lower() in text.lower()]


def same_folder(a, b) -> bool:
    try:
        return os.path.samefile(a, b)
    except OSError:
        return False


def stripped_path() -> str:
    kept = []
    for entry in os.environ.get("PATH", "").split(os.pathsep):
        if not entry or "git" in entry.lower():
            continue
        if any((Path(entry) / name).exists() for name in ("git", "git.exe", "git.cmd", "git.bat", "git.com")):
            continue
        kept.append(entry)
    return os.pathsep.join(kept)


# ── create_repository: what it creates ──────────────────────────────────────

def test_a_plain_folder_gets_exactly_one_baseline_commit_holding_its_current_files(scratch):
    project = scratch / "proj"
    write_files(project, {"a.txt": "alpha\n", "sub/b.txt": "beta\n", "caf\u00e9 \u00fcn\u00ef.txt": "x\n"})
    (project / "empty-dir").mkdir()
    root = git_ops.create_repository(project)
    assert same_folder(root, project) and os.path.normcase(root) == os.path.normcase(str(project))
    assert (project / ".git").is_dir()
    assert commit_count(project) == 1
    assert git(project, "log", "-1", "--format=%s").stdout.strip() == "andromity: baseline snapshot"
    tracked = set(git(project, "-c", "core.quotepath=off", "ls-files").stdout.splitlines())
    assert {"a.txt", "sub/b.txt", "caf\u00e9 \u00fcn\u00ef.txt"} <= tracked
    assert git(project, "status", "--porcelain").stdout.strip() == ""


def test_an_existing_gitignore_is_respected_and_kept_byte_for_byte(scratch):
    project = scratch / "proj"
    project.mkdir()
    original = b"secret.txt\r\nbuild/\r\n"
    (project / ".gitignore").write_bytes(original)
    write_files(project, {"secret.txt": "hunter2\n", "keep.txt": "ok\n", "build/out.bin": "x\n"})
    git_ops.create_repository(project)
    assert (project / ".gitignore").read_bytes() == original
    tracked = set(git(project, "ls-files").stdout.splitlines())
    assert "keep.txt" in tracked and "secret.txt" not in tracked and "build/out.bin" not in tracked


def test_the_generated_gitignore_keeps_environment_files_out_of_the_baseline(scratch):
    project = scratch / "proj"
    write_files(project, {".env": "TOKEN=abc\n", ".env.local": "TOKEN=def\n", "app.py": "print(1)\n"})
    git_ops.create_repository(project)
    tracked = set(git(project, "ls-files").stdout.splitlines())
    assert "app.py" in tracked and ".env" not in tracked and ".env.local" not in tracked


@pytest.mark.parametrize("spelling", ["trailing_separator", "dot_segment", "dotdot_segment", "forward_slashes",
                                      "upper_case", "doubled_separators"])
def test_every_spelling_of_a_folder_creates_the_repository_in_that_folder_only(scratch, spelling):
    if spelling == "upper_case" and not WINDOWS:
        pytest.skip("case-insensitive file systems only")
    project = scratch / "proj"
    write_files(project, {"a.txt": "1\n", "sub/keep.txt": "2\n"})
    spelled = {
        "trailing_separator": str(project) + os.sep,
        "dot_segment": str(project) + os.sep + ".",
        "dotdot_segment": str(project / "sub" / ".."),
        "forward_slashes": project.as_posix(),
        "upper_case": str(project).upper(),
        "doubled_separators": str(project).replace(os.sep, os.sep * 2),
    }[spelling]
    root = git_ops.create_repository(spelled)
    assert same_folder(root, project)
    assert os.path.normcase(root) == os.path.normcase(str(project)), root
    assert (project / ".git").is_dir() and not (project / "sub" / ".git").exists()
    assert commit_count(project) == 1


def test_a_folder_reached_through_a_link_gets_its_repository_at_the_real_location(scratch, linker):
    real = scratch / "real"
    write_files(real, {"a.txt": "1\n"})
    link = linker(scratch / "alias", real)
    root = git_ops.create_repository(link)
    assert same_folder(root, real)
    assert (real / ".git").is_dir() and commit_count(real) == 1


def test_creating_works_when_git_has_no_identity_configured_at_all(scratch, monkeypatch):
    for name in ("GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"):
        monkeypatch.delenv(name, raising=False)
    project = scratch / "proj"
    write_files(project, {"a.txt": "1\n"})
    git_ops.create_repository(project)
    assert commit_count(project) == 1
    assert git(project, "log", "-1", "--format=%an|%ae").stdout.strip() not in ("", "|")


# ── create_repository: what it refuses ──────────────────────────────────────

def test_a_missing_folder_is_refused_with_a_message_and_nothing_is_created(scratch):
    before = names(scratch)
    with pytest.raises(ValueError) as caught:
        git_ops.create_repository(scratch / "does" / "not" / "exist")
    assert "doesn't exist" in str(caught.value)
    assert names(scratch) == before


def test_a_file_is_refused_as_a_repository_location(scratch):
    target = scratch / "notes.txt"
    target.write_text("x")
    with pytest.raises(ValueError) as caught:
        git_ops.create_repository(target)
    assert "folder" in str(caught.value)
    assert names(scratch) == ["notes.txt"]


@pytest.mark.parametrize("bad", [None, 0, 1.5, b"bytes", ["list"], {"k": "v"}])
def test_arguments_that_are_not_paths_are_refused_with_a_message_not_a_type_error(bad, no_init):
    with pytest.raises((ValueError, RuntimeError)):
        git_ops.create_repository(bad)
    assert no_init == []


@pytest.mark.parametrize("empty", ["", "   "])
def test_an_empty_path_never_means_the_current_folder(scratch, monkeypatch, no_init, empty):
    here = scratch / "cwd"
    here.mkdir()
    monkeypatch.chdir(here)
    with pytest.raises((ValueError, RuntimeError)):
        git_ops.create_repository(empty)
    assert no_init == []


def test_a_path_with_an_embedded_null_is_refused_with_a_message(scratch, no_init):
    with pytest.raises((ValueError, RuntimeError)) as caught:
        git_ops.create_repository(str(scratch) + "\0evil")
    assert "null" not in str(caught.value).lower()
    assert no_init == []


def _home_spellings(home: Path) -> dict:
    spellings = {
        "exact": str(home),
        "trailing_separator": str(home) + os.sep,
        "dot_segment": str(home) + os.sep + ".",
        "through_a_subfolder": str(home / "docs" / ".."),
        "forward_slashes": home.as_posix(),
    }
    if WINDOWS:
        spellings["upper_case"] = str(home).upper()
        spellings["lower_case"] = str(home).lower()
        spellings["trailing_dot"] = str(home) + "."
        spellings["trailing_space"] = str(home) + " "
        short = ctypes.create_unicode_buffer(1024)
        if ctypes.windll.kernel32.GetShortPathNameW(str(home), short, 1024) and short.value.lower() != str(home).lower():
            spellings["short_8_3_name"] = short.value
    return spellings


@pytest.mark.parametrize("spelling", ["exact", "trailing_separator", "dot_segment", "through_a_subfolder", "forward_slashes",
                                      "upper_case", "lower_case", "trailing_dot", "trailing_space", "short_8_3_name"])
def test_the_home_folder_is_refused_however_it_is_spelled(fake_home, no_init, spelling):
    (fake_home / "docs").mkdir()
    spellings = _home_spellings(fake_home)
    if spelling not in spellings:
        pytest.skip("this spelling does not exist on this platform")
    with pytest.raises(ValueError) as caught:
        git_ops.create_repository(spellings[spelling])
    assert "home folder" in str(caught.value) or "doesn't exist" in str(caught.value), caught.value
    assert no_init == [] and not (fake_home / ".git").exists()


def test_the_home_folder_is_refused_through_a_link(fake_home, scratch, linker, no_init):
    alias = linker(scratch / "home-alias", fake_home)
    with pytest.raises(ValueError):
        git_ops.create_repository(alias)
    assert no_init == [] and not (fake_home / ".git").exists()


def test_the_home_folder_is_refused_when_it_is_reached_through_a_network_share_alias(fake_home, no_init):
    if not WINDOWS:
        pytest.skip("Windows administrative shares only")
    drive, rest = os.path.splitdrive(str(fake_home))
    alias = rf"\\localhost\{drive[0]}$" + rest
    if not os.path.isdir(alias):
        pytest.skip("administrative shares are not reachable here")
    with pytest.raises(ValueError):
        git_ops.create_repository(alias)
    assert no_init == [] and not (fake_home / ".git").exists()


def test_a_drive_or_filesystem_root_is_refused(scratch, no_init):
    root = Path(scratch.anchor)
    with pytest.raises(ValueError):
        git_ops.create_repository(root)
    assert no_init == []


def test_a_root_reached_by_climbing_out_of_a_folder_is_refused(scratch, no_init):
    climbing = scratch.joinpath(*([".."] * len(scratch.parts)))
    with pytest.raises(ValueError):
        git_ops.create_repository(climbing)
    assert no_init == []


def test_the_root_of_the_local_machine_share_is_refused(scratch, no_init):
    if not WINDOWS:
        pytest.skip("Windows administrative shares only")
    alias = rf"\\localhost\{scratch.drive[0]}$" + "\\"
    if not os.path.isdir(alias):
        pytest.skip("administrative shares are not reachable here")
    with pytest.raises(ValueError):
        git_ops.create_repository(alias)
    assert no_init == []


def test_a_folder_inside_a_repository_that_is_the_home_folder_is_refused_and_not_nested(fake_home):
    make_repo(fake_home)
    project = fake_home / "projects" / "app"
    write_files(project, {"main.py": "print(1)\n"})
    with pytest.raises(ValueError) as caught:
        git_ops.create_repository(project)
    assert "already in a Git repository" in str(caught.value)
    assert not (project / ".git").exists()
    assert not (fake_home / "projects" / ".git").exists()


def test_the_home_folder_that_is_itself_a_repository_is_refused(fake_home):
    make_repo(fake_home)
    before = commit_count(fake_home)
    with pytest.raises(ValueError):
        git_ops.create_repository(fake_home)
    assert commit_count(fake_home) == before


def _repo_state(repo: Path) -> dict:
    return {
        "head": git(repo, "rev-parse", "HEAD", check=False).stdout.strip(),
        "commits": commit_count(repo),
        "files": names(repo),
        "status": git(repo, "status", "--porcelain").stdout,
        "refs": git(repo, "for-each-ref").stdout,
    }


@pytest.mark.parametrize("where", ["root", "subfolder", "deep_subfolder"])
def test_a_folder_already_in_a_repository_is_refused_and_the_repository_is_not_touched(scratch, where):
    repo = make_repo(scratch / "repo", {"a.txt": "1\n", "sub/deeper/b.txt": "2\n"})
    target = {"root": repo, "subfolder": repo / "sub", "deep_subfolder": repo / "sub" / "deeper"}[where]
    before = _repo_state(repo)
    with pytest.raises(ValueError) as caught:
        git_ops.create_repository(target)
    assert "already in a Git repository" in str(caught.value) and str(repo) in str(caught.value)
    assert _repo_state(repo) == before
    assert not (target / ".git").exists() or target == repo
    assert not (repo / "sub" / ".git").exists()


def test_a_repository_that_has_no_commits_yet_still_blocks_a_nested_one(scratch):
    parent = scratch / "parent"
    parent.mkdir()
    git(parent, "init", "-q")
    child = parent / "child"
    write_files(child, {"a.txt": "1\n"})
    with pytest.raises(ValueError):
        git_ops.create_repository(child)
    assert not (child / ".git").exists() and commit_count(parent) == 0


@pytest.mark.parametrize("inside", [".git", ".git/objects", ".git/refs/heads", ".git/hooks"])
def test_a_folder_inside_the_git_directory_itself_is_refused_and_nothing_is_nested_there(scratch, inside):
    repo = make_repo(scratch / "repo")
    target = repo / inside
    before = sorted(str(p.relative_to(repo)) for p in (repo / ".git").rglob("*"))
    with pytest.raises(ValueError):
        git_ops.create_repository(target)
    after = sorted(str(p.relative_to(repo)) for p in (repo / ".git").rglob("*"))
    assert after == before


def test_a_folder_inside_a_linked_worktree_is_refused(scratch):
    repo = make_repo(scratch / "repo")
    git(repo, "worktree", "add", "-q", str(scratch / "wt"), "-b", "side")
    inner = scratch / "wt" / "inner"
    write_files(inner, {"x.txt": "1\n"})
    with pytest.raises(ValueError):
        git_ops.create_repository(inner)
    assert not (inner / ".git").exists()


def test_a_bare_repository_folder_is_refused_with_a_readable_message(scratch):
    bare = scratch / "bare.git"
    bare.mkdir()
    git(bare, "init", "--bare", "-q")
    with pytest.raises(ValueError) as caught:
        git_ops.create_repository(bare)
    assert "None" not in str(caught.value), str(caught.value)


@pytest.mark.parametrize("content", [b"\x81\x8d\x8f\x90 binary junk", b"gitdir: ../nowhere/at/all\n", b"gitdir:\n", b"x" * 70000],
                         ids=["binary_junk", "dangling_gitdir", "empty_gitdir", "huge_file"])
def test_a_broken_dot_git_file_gives_a_human_refusal_never_a_raw_git_error(scratch, content):
    project = scratch / "proj"
    project.mkdir()
    (project / ".git").write_bytes(content)
    (project / "a.txt").write_text("1\n")
    try:
        git_ops.create_repository(project)
    except BaseException as exc:
        assert isinstance(exc, (ValueError, RuntimeError)), f"{type(exc).__name__}: {str(exc)[:200]}"
        assert leaks(str(exc)) == [], str(exc)
    assert (project / ".git").read_bytes() == content


def test_a_git_dir_environment_variable_cannot_redirect_the_repository_elsewhere(scratch, monkeypatch):
    project = scratch / "proj"
    write_files(project, {"a.txt": "1\n"})
    elsewhere = scratch / "elsewhere.git"
    monkeypatch.setenv("GIT_DIR", str(elsewhere))
    monkeypatch.setenv("GIT_WORK_TREE", str(scratch / "elsewhere-tree"))
    failure = None
    try:
        git_ops.create_repository(project)
    except BaseException as exc:
        failure = exc
    assert not elsewhere.exists(), "the repository was created where GIT_DIR pointed, not in the folder"
    assert failure is None or isinstance(failure, (ValueError, RuntimeError)), f"{type(failure).__name__}: {failure}"


def test_a_dangling_gitignore_link_is_not_written_through(scratch):
    project = scratch / "proj"
    project.mkdir()
    (project / "a.txt").write_text("1\n")
    victim = scratch / "outside" / "victim.txt"
    victim.parent.mkdir()
    try:
        os.symlink(str(victim), str(project / ".gitignore"))
    except OSError:
        pytest.skip("cannot create symbolic links here")
    try:
        git_ops.create_repository(project)
    except (ValueError, RuntimeError):
        pass
    assert not victim.exists(), "create_repository wrote its .gitignore text through a link to a file outside the folder"


# ── create_repository: failures and races ───────────────────────────────────

def test_a_failed_baseline_commit_leaves_no_half_made_repository_behind(scratch, monkeypatch):
    project = scratch / "proj"
    write_files(project, {"a.txt": "1\n"})
    original = git_ops._run_git

    def fail(command, cwd, env):
        if "commit" in command:
            raise OSError("disk full")
        return original(command, cwd, env)

    monkeypatch.setattr(git_ops, "_run_git", fail)
    with pytest.raises((ValueError, RuntimeError)) as caught:
        git_ops.create_repository(project)
    assert leaks(str(caught.value)) == []
    assert not ((project / ".git").exists() and commit_count(project) == 0), \
        "a repository with no commit was left behind: undo can never work and the prompt never returns"


def _lock_exclusively(path: Path):
    """Opens a file so no other process may read it (Windows) or so it cannot be read at all (POSIX)."""
    if WINDOWS:
        kernel = ctypes.windll.kernel32
        kernel.CreateFileW.restype = ctypes.c_void_p
        handle = kernel.CreateFileW(str(path), 0x80000000 | 0x40000000, 0, None, 3, 0x80, None)
        assert handle not in (None, ctypes.c_void_p(-1).value), "could not lock the file"
        return lambda: kernel.CloseHandle(ctypes.c_void_p(handle))
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        pytest.skip("root can read everything")
    path.chmod(0)
    return lambda: path.chmod(0o600)


def test_one_unreadable_file_does_not_leave_a_repository_without_a_commit(scratch):
    project = scratch / "proj"
    write_files(project, {"ok.txt": "fine\n", "busy.log": "in use\n"})
    release = _lock_exclusively(project / "busy.log")
    try:
        try:
            git_ops.create_repository(project)
        except (ValueError, RuntimeError) as exc:
            assert leaks(str(exc)) == []
        assert not ((project / ".git").exists() and commit_count(project) == 0), \
            "a repository with no commit was left behind"
    finally:
        release()


def test_after_an_unreadable_file_is_released_the_same_request_succeeds(scratch):
    project = scratch / "proj"
    write_files(project, {"ok.txt": "fine\n", "busy.log": "in use\n"})
    release = _lock_exclusively(project / "busy.log")
    try:
        try:
            git_ops.create_repository(project)
        except (ValueError, RuntimeError):
            pass
    finally:
        release()
    try:
        git_ops.create_repository(project)
    except ValueError as exc:
        assert commit_count(project) >= 1, f"retrying after the file was released said: {exc}"
    assert commit_count(project) >= 1


def test_sixteen_simultaneous_requests_make_exactly_one_baseline_commit(scratch):
    project = scratch / "proj"
    write_files(project, {f"f{i}.txt": f"{i}\n" for i in range(40)})
    barrier = threading.Barrier(16)
    outcomes = []

    def go():
        barrier.wait(15)
        try:
            outcomes.append(("ok", git_ops.create_repository(project)))
        except BaseException as exc:
            outcomes.append((type(exc).__name__, str(exc)))

    threads = [threading.Thread(target=go) for _ in range(16)]
    [t.start() for t in threads]
    [t.join(120) for t in threads]
    assert len(outcomes) == 16
    assert sum(1 for kind, _ in outcomes if kind == "ok") == 1, outcomes
    assert {kind for kind, _ in outcomes} <= {"ok", "ValueError", "RepositoryRefusal"}, outcomes
    assert commit_count(project) == 1
    assert not (project / ".git" / "index.lock").exists()


RACE_CHILD = r'''
import json, os, sys, time
P = json.loads(os.environ["CHILD_PARAMS"])
sys.path.insert(0, P["src"])
from andromity.core import git_ops
git_ops.git_available()
while time.time() < P["start_at"]:
    pass
try:
    outcome = ["ok", git_ops.create_repository(P["project"])]
except BaseException as exc:
    outcome = [type(exc).__name__, str(exc)[:300]]
sys.stdout.write("\n" + P["mark"] + json.dumps(outcome) + "\n")
'''


def _child_env(base: Path, params: dict, git_on_path: bool = True, identity: bool = True, extra: dict | None = None) -> dict:
    home, cfg = base / "home", base / "cfg"
    home.mkdir(exist_ok=True)
    cfg.mkdir(exist_ok=True)
    gitcfg = base / "empty.gitconfig"
    gitcfg.write_text("")
    env = {k: v for k, v in os.environ.items() if not k.startswith(("GIT_", "PYTHON", "ANDROMITY_")) and k.upper() != "PATH"}
    env.update(
        PATH=os.environ.get("PATH", "") if git_on_path else stripped_path(),
        ANDROMITY_CONFIG_DIR=str(cfg), ANDROMITY_NO_TELEMETRY="1", DO_NOT_TRACK="1",
        GIT_CONFIG_GLOBAL=str(gitcfg), GIT_CONFIG_NOSYSTEM="1", **(IDENTITY if identity else {}),
        HOME=str(home), USERPROFILE=str(home), APPDATA=str(home), LOCALAPPDATA=str(home),
        PYTHONIOENCODING="utf-8", PYTHONDONTWRITEBYTECODE="1",
        CHILD_PARAMS=json.dumps({"src": SRC, "cfg": str(cfg), "home": str(home), "mark": MARK, **params}),
    )
    env.update(extra or {})
    return env


_child_counter = iter(range(10**6))


def _spawn(base: Path, script: str, params: dict, git_on_path: bool = True, cwd=None) -> subprocess.Popen:
    path = base / f"child_{next(_child_counter)}.py"
    path.write_text(textwrap.dedent(script), encoding="utf-8")
    return subprocess.Popen([sys.executable, "-I", str(path)], cwd=str(cwd or base), env=_child_env(base, params, git_on_path),
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")


def _result(proc: subprocess.Popen, timeout: int = 300):
    out, err = proc.communicate(timeout=timeout)
    line = next((ln for ln in reversed(out.splitlines()) if ln.startswith(MARK)), None)
    assert line, f"child printed no result (exit {proc.returncode}):\n{out[-2000:]}\n{err[-3000:]}"
    return json.loads(line[len(MARK):])


def test_separate_processes_racing_to_create_the_same_repository_make_one_baseline_commit(scratch):
    for round_number in range(3):
        project = scratch / f"proj{round_number}"
        write_files(project, {f"f{i}.txt": f"{i}\n" for i in range(30)})
        start_at = time.time() + 6.0
        procs = [_spawn(scratch, RACE_CHILD, {"project": str(project), "start_at": start_at}) for _ in range(6)]
        outcomes = [_result(p) for p in procs]
        assert {kind for kind, _ in outcomes} <= {"ok", "ValueError", "RuntimeError", "RepositoryRefusal"}, outcomes
        assert commit_count(project) == 1, (round_number, commit_count(project), outcomes)
        assert sum(1 for kind, _ in outcomes if kind == "ok") <= 1, outcomes


# ── has_repository and the snapshots of existing repositories ───────────────

def test_has_repository_answers_without_creating_or_changing_anything(scratch):
    plain = scratch / "plain"
    write_files(plain, {"a.txt": "1\n"})
    repo = make_repo(scratch / "repo", {"a.txt": "1\n", "sub/b.txt": "2\n"})
    before = (names(plain), _repo_state(repo))
    assert git_ops.has_repository(plain) is False
    assert git_ops.has_repository(scratch / "missing") is False
    assert git_ops.has_repository(repo) is True and git_ops.has_repository(repo / "sub") is True
    assert git_ops.has_repository(str(repo)) is True
    assert (names(plain), _repo_state(repo)) == before


def test_a_snapshot_in_a_folder_without_a_repository_creates_nothing(scratch):
    plain = scratch / "plain"
    write_files(plain, {"a.txt": "1\n"})
    before = names(plain)
    assert git_ops.create_pre_edit_snapshot(plain) is None
    assert git_ops.create_pre_edit_snapshot(str(plain), target_files=["a.txt"]) is None
    assert names(plain) == before


def test_snapshots_of_an_existing_repository_still_work_exactly_as_before(scratch):
    repo = make_repo(scratch / "repo", {"tracked.txt": "one\n"})
    (repo / "tracked.txt").write_text("two\n")
    git(repo, "add", "tracked.txt")
    (repo / "tracked.txt").write_text("three\n")
    (repo / "new.txt").write_text("brand new\n")
    head, index, status = (git(repo, *a).stdout for a in (("rev-parse", "HEAD"), ("diff", "--cached"), ("status", "--porcelain")))

    first = git_ops.create_pre_edit_snapshot(repo)
    assert first and len(first) == 40
    assert git(repo, "rev-parse", "refs/heads/andromity-snapshots").stdout.strip() == first
    assert git(repo, "show", f"{first}:new.txt").stdout.replace("\r", "") == "brand new\n"
    assert git(repo, "show", f"{first}:tracked.txt").stdout.replace("\r", "") == "three\n"
    assert (git(repo, "rev-parse", "HEAD").stdout, git(repo, "diff", "--cached").stdout, git(repo, "status", "--porcelain").stdout) == (head, index, status)

    (repo / "new.txt").write_text("changed\n")
    second = git_ops.create_pre_edit_snapshot(repo, target_files=["new.txt"])
    assert second and second != first
    assert git(repo, "rev-parse", f"{second}^").stdout.strip() == first
    assert git(repo, "show", f"{second}:new.txt").stdout.replace("\r", "") == "changed\n"
    assert [s["hash"] for s in git_ops.list_snapshots(git_ops.get_repo(repo))][:2] == [second, first]


def test_a_repository_made_on_a_machine_without_a_git_identity_can_still_be_snapshotted(scratch, monkeypatch):
    for name in IDENTITY:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.delenv("EMAIL", raising=False)
    project = scratch / "proj"
    write_files(project, {"a.txt": "original\n"})
    git_ops.create_repository(project)
    (project / "a.txt").write_text("edited\n")
    assert git_ops.create_pre_edit_snapshot(project), \
        "the repository was created, but every undo snapshot silently fails because git has no author identity"


def test_snapshots_of_a_subfolder_of_a_repository_cover_only_that_subfolder(scratch):
    repo = make_repo(scratch / "repo", {"sub/a.txt": "1\n", "other/b.txt": "1\n"})
    (repo / "sub" / "a.txt").write_text("changed\n")
    (repo / "other" / "b.txt").write_text("changed\n")
    snapshot = git_ops.create_pre_edit_snapshot(repo / "sub")
    assert snapshot
    assert git(repo, "show", f"{snapshot}:sub/a.txt").stdout.replace("\r", "") == "changed\n"
    assert git(repo, "show", f"{snapshot}:other/b.txt").stdout.replace("\r", "") == "1\n"


def test_an_explicitly_created_repository_supports_snapshot_and_restore_end_to_end(scratch):
    project = scratch / "proj"
    write_files(project, {"a.txt": "original\n"})
    git_ops.create_repository(project)
    snapshot = git_ops.create_pre_edit_snapshot(project)
    assert snapshot
    (project / "a.txt").write_text("edited by the agent\n")
    (project / "made.txt").write_text("new file\n")
    repo = git_ops.get_repo(project)
    assert git_ops.restore_snapshot(repo, snapshot)
    assert (project / "a.txt").read_text().replace("\r", "") == "original\n"
    assert not (project / "made.txt").exists()
    repo.close()


def test_the_only_code_that_creates_a_repository_is_create_repository():
    import re
    root = Path(SRC) / "andromity"
    pattern = re.compile(r"Repo\.init\(|ensure_git_tracking\(|git init")
    found = []
    for source in root.rglob("*.py"):
        for number, line in enumerate(source.read_text(encoding="utf-8").splitlines(), 1):
            if pattern.search(line) and "def ensure_git_tracking" not in line and not line.lstrip().startswith(("#", '"""')):
                found.append((source.relative_to(root).as_posix(), number, line.strip()[:100]))
    initialisers = [item for item in found if "Repo.init(" in item[2]]
    assert [item[0] for item in initialisers] == ["core/git_ops.py"], found
    callers = [item for item in found if "ensure_git_tracking(" in item[2] and item[0] != "core/git_ops.py"]
    assert callers == [], callers
    inside = [item for item in found if item[0] == "core/git_ops.py" and "ensure_git_tracking(" in item[2]]
    assert inside == [], inside
    commands = [item for item in found if item[0] != "core/git_ops.py" and "git init" in item[2]
                and "Run git init" not in item[2] and "runs git init" not in item[2]]
    assert commands == [], commands


# ── RPC git.init_repository ─────────────────────────────────────────────────

@pytest.fixture
def handler():
    return JsonRpcHandler(send_notification=lambda note: None)


async def call(handler, method, **params):
    response = await asyncio.wait_for(handler.handle_request(JsonRpcRequest(id=1, method=method, params=params)), 90)
    return response.to_dict()


async def init(handler, project_path):
    return await call(handler, "git.init_repository", project_path=project_path)


async def test_a_trusted_folder_gets_a_repository_and_the_exact_documented_answer(handler, scratch):
    project = scratch / "proj"
    write_files(project, {"a.txt": "1\n"})
    config.set_trusted(str(project))
    answer = await init(handler, str(project))
    assert set(answer["result"]) == {"success", "repository_root"}
    assert answer["result"]["success"] is True and same_folder(answer["result"]["repository_root"], project)
    assert commit_count(project) == 1


async def test_an_untrusted_folder_is_refused_before_anything_is_touched(handler, scratch):
    project = scratch / "proj"
    write_files(project, {"a.txt": "1\n"})
    before = names(scratch)
    answer = (await init(handler, str(project)))["result"]
    assert answer["success"] is False and isinstance(answer["error"], str) and "rust" in answer["error"]
    assert names(scratch) == before and not (project / ".git").exists()


BAD_PATHS = [None, "", "   ", 0, 1.5, True, [], {}, ["C:\\x"], "relative", ".", "..", "./sub", "sub/..", "~", "\\", "/", "C:",
             "C:sub", "\0", "ok\0evil", "x" * 5000, "\u202e", "\n"]


@pytest.mark.parametrize("bad", BAD_PATHS, ids=[repr(b)[:20] for b in BAD_PATHS])
async def test_a_bad_project_path_is_refused_in_the_answer_and_creates_nothing(handler, scratch, monkeypatch, bad):
    here = scratch / "cwd"
    write_files(here, {"a.txt": "1\n", "sub/b.txt": "2\n"})
    monkeypatch.chdir(here)
    config.set_trusted(str(here))
    config.set_trusted(str(scratch))
    before = names(scratch)
    response = await call(handler, "git.init_repository", project_path=bad)
    assert "error" not in response, response
    assert response["result"]["success"] is False and isinstance(response["result"]["error"], str)
    assert leaks(response) == []
    assert names(scratch) == before
    assert not (here / ".git").exists() and not (scratch / ".git").exists()


@pytest.mark.parametrize("params", [None, [], "x", 5, [("project_path", "x")]])
async def test_params_that_are_not_an_object_are_answered_not_raised(handler, params):
    answer = await handler.rpc_git_init_repository(params)
    assert answer["success"] is False and isinstance(answer["error"], str)


async def test_a_missing_project_path_key_is_refused(handler):
    response = await call(handler, "git.init_repository")
    assert response["result"]["success"] is False


async def test_trust_does_not_override_the_home_folder_and_drive_root_refusals(handler, fake_home, scratch, no_init):
    config.set_trusted(str(fake_home))
    config.set_trusted(scratch.anchor)
    for target in (str(fake_home), scratch.anchor):
        answer = (await init(handler, target))["result"]
        assert answer["success"] is False and ("home folder" in answer["error"] or "drive root" in answer["error"])
    assert not (fake_home / ".git").exists() and not Path(scratch.anchor, ".git").exists()


@pytest.mark.parametrize("spelling", ["trailing_separator", "dot_segment", "dotdot_segment", "forward_slashes", "upper_case"])
async def test_a_trusted_folder_spelled_differently_is_still_trusted_and_still_only_that_folder(handler, scratch, spelling):
    if spelling == "upper_case" and not WINDOWS:
        pytest.skip("case-insensitive file systems only")
    project = scratch / "proj"
    write_files(project, {"a.txt": "1\n", "sub/b.txt": "2\n"})
    config.set_trusted(str(project))
    spelled = {
        "trailing_separator": str(project) + os.sep,
        "dot_segment": str(project) + os.sep + ".",
        "dotdot_segment": str(project / "sub" / ".."),
        "forward_slashes": project.as_posix(),
        "upper_case": str(project).upper(),
    }[spelling]
    answer = (await init(handler, spelled))["result"]
    assert answer["success"] is True, answer
    assert (project / ".git").is_dir() and not (project / "sub" / ".git").exists() and commit_count(project) == 1


async def test_trust_in_a_parent_folder_does_not_cover_its_children(handler, scratch):
    parent = scratch / "parent"
    write_files(parent, {"child/a.txt": "1\n"})
    config.set_trusted(str(parent))
    answer = (await init(handler, str(parent / "child")))["result"]
    assert answer["success"] is False
    assert not (parent / "child" / ".git").exists() and not (parent / ".git").exists()


async def test_climbing_out_of_a_trusted_folder_into_an_untrusted_one_is_refused(handler, scratch):
    trusted = scratch / "trusted"
    victim = scratch / "victim"
    write_files(trusted, {"a.txt": "1\n"})
    write_files(victim, {"secret.txt": "2\n"})
    config.set_trusted(str(trusted))
    before = names(scratch)
    for route in (str(trusted / ".." / "victim"), str(trusted) + os.sep + ".." + os.sep + "victim" + os.sep):
        answer = (await init(handler, route))["result"]
        assert answer["success"] is False, route
    assert names(scratch) == before and not (victim / ".git").exists()


async def test_going_up_from_a_trusted_child_into_its_untrusted_parent_is_refused(handler, scratch):
    parent = scratch / "parent"
    write_files(parent, {"child/a.txt": "1\n", "other.txt": "2\n"})
    config.set_trusted(str(parent / "child"))
    answer = (await init(handler, str(parent / "child" / "..")))["result"]
    assert answer["success"] is False
    assert not (parent / ".git").exists()


async def test_a_link_inside_a_trusted_folder_that_leads_to_an_untrusted_one_is_refused(handler, scratch, linker):
    trusted = scratch / "trusted"
    victim = scratch / "victim"
    trusted.mkdir()
    write_files(victim, {"secret.txt": "2\n"})
    linker(trusted / "door", victim)
    config.set_trusted(str(trusted))
    answer = (await init(handler, str(trusted / "door")))["result"]
    assert answer["success"] is False
    assert not (victim / ".git").exists()


async def test_a_link_swapped_between_the_trust_check_and_the_creation_cannot_redirect_the_repository(handler, scratch, linker, monkeypatch):
    approved = scratch / "approved"
    victim = scratch / "victim"
    write_files(approved, {"a.txt": "1\n"})
    write_files(victim, {"secret.txt": "2\n"})
    door = scratch / "door"
    linker(door, approved)
    config.set_trusted(str(approved))
    original = config.is_trusted
    swapped = []

    def decide_then_swap(path):
        answer = original(path)
        if answer and not swapped:
            swapped.append(True)
            os.rmdir(door)
            try:
                os.symlink(str(victim), str(door), target_is_directory=True)
            except OSError:
                subprocess.run(["cmd", "/c", "mklink", "/J", str(door), str(victim)], capture_output=True)
        return answer

    monkeypatch.setattr(config, "is_trusted", decide_then_swap)
    await init(handler, str(door))
    assert swapped, "the trust check never ran"
    assert not (victim / ".git").exists(), "the repository was created in a folder that was never trusted"


async def test_internal_failures_never_leak_git_or_system_text_in_the_answer(handler, scratch, monkeypatch):
    from git.exc import GitCommandError
    project = scratch / "proj"
    write_files(project, {"a.txt": "1\n"})
    config.set_trusted(str(project))
    secrets = {
        "git": GitCommandError(["git", "init"], 128, stderr=rf"fatal: cannot write C:\Users\someone\secret-token\{project.name}"),
        "os": OSError(13, "Permission denied", rf"C:\Users\someone\secret-token\{project.name}"),
        "key": KeyError("secret-token"),
        "unicode": UnicodeDecodeError("utf-8", b"\xff", 0, 1, "secret-token"),
    }
    for label, error in secrets.items():
        def boom(*args, error=error, **kwargs):
            raise error
        monkeypatch.setattr(git_ops, "_run_git", boom)
        answer = (await init(handler, str(project)))["result"]
        assert answer == {"success": False, "error": GENERIC_FAILURE}, (label, answer)


async def test_a_broken_dot_git_file_is_answered_with_the_generic_message_only(handler, scratch):
    project = scratch / "proj"
    project.mkdir()
    (project / ".git").write_text("gitdir: ../nowhere\n")
    config.set_trusted(str(project))
    answer = (await init(handler, str(project)))["result"]
    assert answer["success"] is False
    assert leaks(answer) == [], answer
    assert (project / ".git").read_text() == "gitdir: ../nowhere\n"


async def test_eight_simultaneous_rpc_calls_make_one_baseline_commit(handler, scratch):
    project = scratch / "proj"
    write_files(project, {f"f{i}.txt": f"{i}\n" for i in range(30)})
    config.set_trusted(str(project))
    answers = await asyncio.gather(*(init(handler, str(project)) for _ in range(8)))
    results = [a["result"] for a in answers]
    assert sum(1 for r in results if r["success"]) == 1, results
    assert all(r["success"] or "already in a Git repository" in r["error"] for r in results), results
    assert commit_count(project) == 1


async def test_creating_a_repository_in_a_large_folder_does_not_freeze_the_event_loop(handler, scratch):
    project = scratch / "proj"
    project.mkdir()
    for i in range(2500):
        (project / f"file{i}.txt").write_text(f"{i}\n")
    config.set_trusted(str(project))
    gaps = []
    stop = False

    async def heartbeat():
        last = time.monotonic()
        while not stop:
            await asyncio.sleep(0.02)
            now = time.monotonic()
            gaps.append(now - last)
            last = now

    beat = asyncio.create_task(heartbeat())
    answer = (await init(handler, str(project)))["result"]
    stop = True
    await beat
    assert answer["success"] is True
    assert max(gaps) < 0.75, max(gaps)


# ── Session start must not write into the folder ────────────────────────────

def test_starting_a_session_in_a_folder_without_a_repository_creates_no_files(scratch):
    from andromity.core.session import Session
    project = scratch / "proj"
    write_files(project, {"a.txt": "1\n"})
    before = names(project)
    Session(name="probe", project_path=str(project))
    assert names(project) == before, f"a new session wrote {sorted(set(names(project)) - set(before))} into the folder"


def test_starting_a_session_in_an_untrusted_folder_does_not_write_through_a_link(scratch):
    from andromity.core.session import Session
    project = scratch / "proj"
    project.mkdir()
    victim = scratch / "outside" / "important.txt"
    victim.parent.mkdir()
    victim.write_text("do not touch\n")
    try:
        os.symlink(str(victim), str(project / ".gitignore"))
    except OSError:
        pytest.skip("cannot create symbolic links here")
    assert not config.is_trusted(str(project))
    Session(name="probe", project_path=str(project))
    assert victim.read_text() == "do not touch\n", "a session start appended to a file outside the folder through a link"


# ── Child-process scenarios ─────────────────────────────────────────────────

CHILD_COMMON = r'''
import asyncio, json, os, sys
from pathlib import Path
from unittest.mock import patch
P = json.loads(os.environ["CHILD_PARAMS"])
sys.path.insert(0, P["src"])
from andromity.config import config
assert os.path.normcase(str(config.config_dir)).startswith(os.path.normcase(P["cfg"])), config.config_dir
from andromity.core.events import Done, TextDelta, ToolCallDelta, ToolCallEnd, ToolCallStart
USAGE = {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}
result = {}


def names(root):
    found = []
    for dirpath, dirnames, filenames in os.walk(root):
        for entry in dirnames + filenames:
            found.append(os.path.relpath(os.path.join(dirpath, entry), root).replace("\\", "/"))
        if ".git" in dirnames:
            dirnames.remove(".git")
    return sorted(found)


def scripted(target):
    state = {"n": 0}

    async def stream(messages, tools=None, **kwargs):
        state["n"] += 1
        if state["n"] == 1:
            yield ToolCallStart(tool_name="write_file", tool_id="c1")
            yield ToolCallDelta(tool_id="c1", args_json_chunk=json.dumps({"path": target, "content": "made by agent\n"}))
            yield ToolCallEnd(tool_id="c1")
            yield Done()
        else:
            yield TextDelta(text="done")
            yield Done(usage=USAGE)
    return stream


def emit():
    sys.stdout.flush()
    sys.stdout.write("\n" + P["mark"] + json.dumps(result, default=str) + "\n")
    sys.stdout.flush()
'''

PROMPT_CHILD = CHILD_COMMON + r'''
from andromity.server.rpc_handler import JsonRpcHandler
from andromity.server.protocol import JsonRpcRequest


async def scenario(spec):
    root = Path(spec["root"])
    os.chdir(root)
    notes = []
    handler = JsonRpcHandler(send_notification=lambda n: notes.append((n.method, n.params)))
    responses = []
    for turn in range(spec["turns"]):
        finished = sum(1 for m, _ in notes if m == "agent/done")
        try:
            with patch("andromity.core.agent.stream_completion", side_effect=scripted(str(root / "agent.txt"))):
                response = await asyncio.wait_for(handler.handle_request(JsonRpcRequest(id=turn + 1, method="agent.prompt", params={
                    "prompt": "go", "session_id": "adv-" + spec["name"], "project_path": spec["path"], "mode": "full",
                    "provider": "openai", "model": "gpt-4o-mini"})), 120)
                for _ in range(2400):
                    if sum(1 for m, _ in notes if m == "agent/done") > finished:
                        break
                    await asyncio.sleep(0.05)
            responses.append(response.to_dict())
        except BaseException as exc:
            responses.append({"raised": type(exc).__name__ + ": " + str(exc)[:300]})
    session = handler._active_sessions.get("adv-" + spec["name"])
    return {
        "responses": responses,
        "methods": [m for m, _ in notes],
        "norepo": [p for m, p in notes if m == "git/noRepository"],
        "done": [p for m, p in notes if m == "agent/done"],
        "tool_results": [p.get("result") for m, p in notes if m == "agent/toolResult"],
        "undo_stack": len(session.undo_stack) if session else None,
        "session_project": getattr(session, "project_path", None),
    }


async def main():
    out = {}
    for spec in P["specs"]:
        for path in spec["trust"]:
            config.set_trusted(path)
        out[spec["name"]] = await scenario(spec)
    return out

result["out"] = asyncio.run(main())
emit()
'''

TUI_CHILD = CHILD_COMMON + r'''
from andromity.tui.app import AndromityApp
from andromity.tui.panels.chat import ChatMessage

root = Path(P["project"])
os.chdir(root)
if P["trusted"]:
    config.set_trusted(str(root))


def texts(app):
    return [str(m._content) for m in app.query(ChatMessage)]


async def until(pilot, condition, steps):
    for _ in range(steps):
        if condition():
            return True
        await pilot.pause(0.01)
    return condition()


async def run():
    app = AndromityApp()
    out = {"commands": []}
    async with app.run_test(size=(120, 35)) as pilot:
        await pilot.pause()
        for _ in range(3):
            if len(app.screen_stack) > 1:
                await pilot.press("escape")
                await pilot.pause()
        await pilot.pause(P["settle"])
        out["startup"] = texts(app)
        out["listing_startup"] = names(root)
        if P.get("turn"):
            with patch("andromity.core.agent.stream_completion", side_effect=scripted(str(root / "agent.txt"))):
                app.run_worker(app._stream_agent("go"), exclusive=False)
                out["turn_finished"] = await until(pilot, lambda: not app._is_streaming and bool(app._undo_stack), 3000)
            out["listing_turn"] = names(root)
            out["snapshot_hash"] = app._undo_stack[-1]["snapshot_hash"] if app._undo_stack else "NO-CHECKPOINT"
        for command in P.get("commands", []):
            before = list(texts(app))
            app._handle_command(command)
            await until(pilot, lambda: any(t not in before for t in texts(app)), 3000)
            await pilot.pause(0.5)
            out["commands"].append({"command": command, "new": [t for t in texts(app) if t not in before],
                                    "listing": names(root)})
        out["final"] = texts(app)
    return out

result["out"] = asyncio.run(run())
emit()
'''


@pytest.fixture(scope="module")
def run_base(tmp_path_factory):
    base = Path(tempfile.mkdtemp(prefix="andromity-consent-run-", dir=_repo_free_base(tmp_path_factory.mktemp("probe")))).resolve()
    yield base
    _remove_tree(base)


def _isolated_git_env_for_parent(base: Path):
    empty = base / "parent-empty.gitconfig"
    empty.write_text("")
    return {"GIT_CONFIG_GLOBAL": str(empty), "GIT_CONFIG_NOSYSTEM": "1"}


@pytest.fixture(scope="module")
def parent_git(run_base):
    saved = {k: os.environ.get(k) for k in ("GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM")}
    os.environ.update(_isolated_git_env_for_parent(run_base))
    yield
    for key, value in saved.items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value


def _prepare_prompt_specs(base: Path) -> list:
    home = base / "home"
    home.mkdir(exist_ok=True)
    specs = []

    def add(name, root, trusted=True, turns=1, path=None, trust=None):
        specs.append({"name": name, "root": str(root), "path": str(path or root), "turns": turns,
                      "trust": [str(root)] if trust is None and trusted else [str(t) for t in (trust or [])],
                      "before": names(root)})

    plain = base / "p_plain_trusted"
    write_files(plain, {"a.txt": "1\n", "sub/b.txt": "2\n"})
    add("plain_trusted", plain)

    twice = base / "p_plain_twice"
    write_files(twice, {"a.txt": "1\n"})
    add("plain_twice", twice, turns=2)

    untrusted = base / "p_plain_untrusted"
    write_files(untrusted, {"a.txt": "1\n"})
    add("plain_untrusted", untrusted, trusted=False)

    repo = make_repo(base / "p_repo", {"a.txt": "1\n"})
    add("repo_trusted", repo)

    inner_repo = make_repo(base / "p_repo_with_sub", {"sub/a.txt": "1\n", "top.txt": "2\n"})
    add("subfolder_of_repo", inner_repo / "sub")

    unborn = base / "p_unborn"
    write_files(unborn, {"a.txt": "1\n"})
    git(unborn, "init", "-q")
    add("unborn_repo", unborn)

    garbage = base / "p_garbage_gitfile"
    write_files(garbage, {"a.txt": "1\n"})
    (garbage / ".git").write_bytes(b"\x81\x8d\x8f\x90 junk, not a gitfile")
    add("garbage_gitfile", garbage)

    write_files(home, {"documents/readme.txt": "mine\n"})
    add("home_folder", home)

    spelled = base / "p_spelled"
    write_files(spelled, {"sub/a.txt": "1\n"})
    add("spelled_trusted", spelled, path=str(spelled) + os.sep + "sub" + os.sep + ".." + os.sep)

    sibling = base / "p_sibling_trusted"
    sibling.mkdir()
    victim = base / "p_victim_untrusted"
    write_files(victim, {"a.txt": "1\n"})
    add("traversal_into_untrusted", victim, path=str(sibling) + os.sep + ".." + os.sep + victim.name, trust=[sibling])

    parent = base / "p_parent_trusted"
    write_files(parent, {"child/a.txt": "1\n"})
    add("child_of_trusted_parent", parent / "child", trust=[parent])
    return specs


@pytest.fixture(scope="module")
def prompt_run(run_base, parent_git):
    specs = _prepare_prompt_specs(run_base)
    proc = _spawn(run_base, PROMPT_CHILD, {"specs": [{k: v for k, v in s.items() if k != "before"} for s in specs]})
    out = _result(proc, timeout=900)["out"]
    for spec in specs:
        root = Path(spec["root"])
        out[spec["name"]].update(before=spec["before"], after=names(root), root=root, commits=commit_count(root),
                                 has_git=(root / ".git").exists())
    return out


def created_in(run) -> list:
    return sorted(set(run["after"]) - set(run["before"]) - {"agent.txt"})


def test_every_prompt_scenario_finished_its_turn_without_an_error(prompt_run):
    for name, run in prompt_run.items():
        assert all("raised" not in r and "error" not in r for r in run["responses"]), (name, run["responses"])
        assert len(run["done"]) >= 1, (name, run["methods"])


def test_a_prompt_turn_in_a_trusted_folder_without_a_repository_creates_no_repository_and_no_commit(prompt_run):
    for name in ("plain_trusted", "plain_twice", "spelled_trusted"):
        run = prompt_run[name]
        assert run["has_git"] is False and run["commits"] == 0, name
        assert not (run["root"] / "sub" / ".git").exists(), name


def test_a_prompt_turn_in_a_trusted_folder_without_a_repository_creates_no_gitignore(prompt_run):
    for name in ("plain_trusted", "plain_twice", "spelled_trusted"):
        assert ".gitignore" not in prompt_run[name]["after"], f"{name}: {created_in(prompt_run[name])} appeared"


def test_a_prompt_turn_creates_no_file_the_agent_did_not_write(prompt_run):
    for name in ("plain_trusted", "plain_twice", "spelled_trusted"):
        assert created_in(prompt_run[name]) == [], (name, created_in(prompt_run[name]))


def test_the_agent_still_edits_files_in_a_folder_without_a_repository(prompt_run):
    for name in ("plain_trusted", "plain_twice", "spelled_trusted"):
        run = prompt_run[name]
        assert (run["root"] / "agent.txt").read_text() == "made by agent\n", name
        assert run["done"][0]["outcome"] == "success", (name, run["done"])


def test_the_no_repository_notification_carries_exactly_the_session_and_the_folder(prompt_run):
    run = prompt_run["plain_trusted"]
    assert len(run["norepo"]) == 1, run["norepo"]
    note = run["norepo"][0]
    assert set(note) - {"event_seq"} == {"session_id", "project_path"}, note
    assert note["session_id"] == "adv-plain_trusted" and same_folder(note["project_path"], run["root"])
    assert os.path.isabs(note["project_path"])


def test_the_notification_names_the_resolved_folder_even_when_the_request_spelled_it_oddly(prompt_run):
    run = prompt_run["spelled_trusted"]
    assert len(run["norepo"]) == 1 and same_folder(run["norepo"][0]["project_path"], run["root"])
    assert ".." not in Path(run["norepo"][0]["project_path"]).parts


def test_repeated_turns_without_a_repository_never_create_one(prompt_run):
    run = prompt_run["plain_twice"]
    assert len(run["done"]) == 2 and run["has_git"] is False and run["commits"] == 0
    assert len(run["norepo"]) >= 1


def test_nothing_is_created_or_announced_for_an_untrusted_folder(prompt_run):
    run = prompt_run["plain_untrusted"]
    assert run["has_git"] is False and run["commits"] == 0
    assert run["norepo"] == []
    assert not (run["root"] / "agent.txt").exists()
    assert created_in(run) == [], created_in(run)


def test_a_folder_that_is_trusted_only_through_its_parent_or_a_traversal_is_treated_as_untrusted(prompt_run):
    for name in ("traversal_into_untrusted", "child_of_trusted_parent"):
        run = prompt_run[name]
        assert run["has_git"] is False and run["commits"] == 0, name
        assert run["norepo"] == [], name
        assert not (run["root"] / "agent.txt").exists(), name
        assert created_in(run) == [], (name, created_in(run))


def test_a_repository_is_never_announced_as_missing_and_its_snapshots_still_work(prompt_run):
    run = prompt_run["repo_trusted"]
    assert run["norepo"] == []
    assert run["undo_stack"] == 1, "the pre-turn checkpoint was not recorded"
    assert git(run["root"], "rev-parse", "--verify", "refs/heads/andromity-snapshots", check=False).returncode == 0
    assert run["commits"] >= 2
    assert git(run["root"], "rev-list", "--count", "HEAD").stdout.strip() == "1", "the user's branch got a new commit"


def test_a_subfolder_of_a_repository_is_not_announced_and_gets_no_nested_repository(prompt_run):
    run = prompt_run["subfolder_of_repo"]
    assert run["norepo"] == [] and run["has_git"] is False
    assert run["undo_stack"] == 1


def test_a_repository_without_commits_is_left_without_commits_and_is_not_announced(prompt_run):
    run = prompt_run["unborn_repo"]
    assert run["norepo"] == []
    assert run["commits"] == 0, "Andromity made a commit in a repository that had none"


def test_a_garbage_dot_git_file_does_not_break_the_turn_and_is_not_replaced(prompt_run):
    run = prompt_run["garbage_gitfile"]
    assert (run["root"] / ".git").read_bytes() == b"\x81\x8d\x8f\x90 junk, not a gitfile"
    assert (run["root"] / "agent.txt").exists()


def test_no_one_is_offered_a_repository_in_a_folder_that_could_never_get_one(prompt_run):
    run = prompt_run["home_folder"]
    assert run["has_git"] is False
    assert run["norepo"] == [], "the editor would offer a repository in the home folder, which create_repository always refuses"


def test_the_prompt_turn_does_nothing_about_git_when_git_is_missing(run_base, parent_git):
    base = run_base / "nogit"
    base.mkdir()
    plain = base / "plain"
    write_files(plain, {"a.txt": "1\n"})
    spec = {"name": "nogit", "root": str(plain), "path": str(plain), "turns": 1, "trust": [str(plain)]}
    out = _result(_spawn(base, PROMPT_CHILD, {"specs": [spec]}, git_on_path=False), timeout=600)["out"]["nogit"]
    assert out["norepo"] == [], "the editor would be told to offer a repository although Git is not installed"
    assert not (plain / ".git").exists()
    assert (plain / "agent.txt").read_text() == "made by agent\n"


def _commit_all(repo: Path) -> None:
    git(repo, "init", "-q")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "initial")


def _tui_run(base: Path, name: str, files: dict, trusted: bool, turn: bool, commands: list, git_on_path=True, repo_at=None):
    root = base / name
    write_files(root, files)
    if repo_at == "self":
        _commit_all(root)
    elif repo_at == "parent":
        _commit_all(root.parent)
    sibling = base / (root.name + "_sibling")
    write_files(sibling, {"x.txt": "1\n"})
    params = {"project": str(root), "trusted": trusted, "turn": turn, "settle": 4.0,
              "commands": [c.replace("<SIBLING>", str(sibling)) for c in commands]}
    before = names(root)
    out = _result(_spawn(base, TUI_CHILD, params, git_on_path=git_on_path, cwd=root), timeout=600)["out"]
    out.update(root=root, sibling=sibling, before=before, after=names(root), commits=commit_count(root),
               has_git=(root / ".git").exists())
    return out


WEIRD = "proj [red] [bold] x"


@pytest.fixture(scope="module")
def tui_runs(run_base, parent_git):
    base = run_base / "tui"
    base.mkdir()
    jobs = {
        "plain": dict(name=WEIRD, files={"a.txt": "1\n"}, trusted=True, turn=True, commands=["/GIT-INIT <SIBLING>", "/git-init"]),
        "untrusted": dict(name="untrusted proj", files={"a.txt": "1\n"}, trusted=False, turn=True, commands=["/git-init"]),
        "repo": dict(name="repo proj", files={"a.txt": "1\n"}, trusted=True, turn=False, commands=["/git-init"], repo_at="self"),
        "subfolder": dict(name="outer/sub", files={"a.txt": "1\n"}, trusted=True, turn=False, commands=["/git-init"], repo_at="parent"),
        "nogit": dict(name="nogit proj", files={"a.txt": "1\n"}, trusted=True, turn=True, commands=["/git-init"], git_on_path=False),
    }
    with ThreadPoolExecutor(max_workers=5) as pool:
        futures = {key: pool.submit(_tui_run, base, **job) for key, job in jobs.items()}
        return {key: future.result() for key, future in futures.items()}


def _notes(run) -> list:
    return [t for t in run["startup"] if "no Git repository" in t]


def test_the_terminal_launch_in_a_trusted_folder_without_a_repository_only_says_so(tui_runs):
    run = tui_runs["plain"]
    assert len(_notes(run)) == 1 and "/git-init" in _notes(run)[0]
    assert not any("Git initialized" in t or "Git not found" in t for t in run["startup"])
    assert ".git" not in run["listing_startup"]


def test_the_terminal_turn_path_never_creates_a_repository(tui_runs):
    run = tui_runs["plain"]
    assert run["turn_finished"] is True
    assert ".git" not in run["listing_turn"]
    assert run["snapshot_hash"] is None


def test_the_terminal_launch_creates_no_gitignore_in_a_folder_without_a_repository(tui_runs):
    assert ".gitignore" not in tui_runs["plain"]["listing_startup"], tui_runs["plain"]["listing_startup"]


def test_git_init_in_the_terminal_creates_the_repository_in_the_current_folder_only_and_ignores_arguments(tui_runs):
    run = tui_runs["plain"]
    first, second = run["commands"]
    assert any("Created a Git repository" in t for t in first["new"]), first["new"]
    assert run["has_git"] is True and run["commits"] == 1
    assert not (run["sibling"] / ".git").exists() and names(run["sibling"]) == ["x.txt"]
    assert leaks(first["new"]) == [] and "Traceback" not in "".join(first["new"])


def test_a_second_git_init_in_the_terminal_says_the_folder_already_has_a_repository(tui_runs):
    run = tui_runs["plain"]
    assert any("already in a Git repository" in t for t in run["commands"][1]["new"]), run["commands"][1]["new"]
    assert run["commits"] == 1


def test_a_folder_name_that_looks_like_markup_cannot_break_the_terminal_messages(tui_runs):
    run = tui_runs["plain"]
    shown = " ".join(run["commands"][0]["new"] + run["commands"][1]["new"])
    assert "proj" in shown and "MarkupError" not in shown


def test_the_terminal_launch_in_an_untrusted_folder_creates_no_repository_and_no_gitignore(tui_runs):
    run = tui_runs["untrusted"]
    assert run["has_git"] is False and run["commits"] == 0
    assert _notes(run) == []
    assert ".gitignore" not in set(run["after"]) - set(run["before"])


@pytest.mark.xfail(strict=True, reason="the cron run store creates .andromity/cron_runs when the terminal app starts")
def test_the_terminal_launch_in_an_untrusted_folder_creates_nothing_at_all(tui_runs):
    run = tui_runs["untrusted"]
    assert run["after"] == run["before"], f"launching wrote {sorted(set(run['after']) - set(run['before']))} into an untrusted folder"


def test_git_init_in_an_untrusted_terminal_folder_is_refused_with_the_way_forward(tui_runs):
    run = tui_runs["untrusted"]
    (answer,) = run["commands"]
    assert any("/trust" in t for t in answer["new"]), answer["new"]
    assert run["has_git"] is False and run["snapshot_hash"] is None
    assert ".git" not in run["listing_turn"]


def test_a_terminal_folder_that_already_has_a_repository_is_neither_offered_nor_changed(tui_runs):
    run = tui_runs["repo"]
    assert _notes(run) == []
    assert any("already in a Git repository" in t for t in run["commands"][0]["new"])
    assert run["commits"] == 1


def test_a_terminal_subfolder_of_a_repository_gets_no_offer_and_no_nested_repository(tui_runs):
    run = tui_runs["subfolder"]
    assert _notes(run) == [] and run["has_git"] is False
    assert any("already in a Git repository" in t for t in run["commands"][0]["new"]), run["commands"][0]["new"]
    assert not (run["root"] / ".git").exists()


def test_the_terminal_without_git_warns_once_offers_nothing_and_git_init_names_git_as_the_cause(tui_runs):
    run = tui_runs["nogit"]
    warnings = [t for t in run["startup"] if "Git not found" in t]
    assert len(warnings) == 1 and _notes(run) == []
    assert any("Git is not installed" in t for t in run["commands"][0]["new"]), run["commands"][0]["new"]
    assert run["has_git"] is False and run["snapshot_hash"] is None


def test_git_init_is_a_listed_terminal_command_with_a_description():
    from andromity.tui.app import COMMANDS
    from andromity.tui.command_palette import COMMAND_DESCRIPTIONS
    assert COMMANDS.count("/git-init") == 1
    assert COMMAND_DESCRIPTIONS["/git-init"].strip()
