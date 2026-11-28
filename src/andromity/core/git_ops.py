from __future__ import annotations

import logging
import os
import shutil
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional, List, Union, TYPE_CHECKING

if TYPE_CHECKING:
    from git import Repo

log = logging.getLogger("andromity.git_ops")
SNAPSHOT_BRANCH = "andromity-snapshots"
# Where snapshots go while someone has the snapshot branch checked out: moving that branch would commit
# their working files onto the branch they are working on.
CHECKED_OUT_SNAPSHOT_REF = "refs/andromity/snapshots"
GIT_MISSING = ("Git is not installed or not on PATH. Andromity still edits files, but undo snapshots, "
               "Changes Review, receipt diffs and pull requests need Git. Install it from "
               "https://git-scm.com/downloads, then restart Andromity.")
MISSING_GIT_RECHECK_S = 30.0
_git_lock = threading.Lock()
_create_lock = threading.Lock()
_git_state: dict = {"module": None, "missing_since": None}


def _start_gitpython():
    """Andromity's own git calls run "git" from PATH, so Git counts only when that program is there
    and GitPython can start it too."""
    if shutil.which("git") is None:
        return None
    try:
        loaded = sys.modules.get("git")
        if loaded is not None and hasattr(loaded, "refresh"):
            loaded.refresh()
        import git
    except Exception:
        log.warning("GitPython could not start the git program")
        return None
    if not getattr(git, "GIT_OK", True):
        log.warning("GitPython could not start the git program")
        return None
    return git


def _gitpython():
    """The GitPython module, or None when Git is missing or GitPython cannot start it.
    A working Git is remembered; a missing one is checked again after MISSING_GIT_RECHECK_S."""
    module = _git_state["module"]
    if module is not None:
        return module
    with _git_lock:
        if _git_state["module"] is not None:
            return _git_state["module"]
        missing_since = _git_state["missing_since"]
        if missing_since is not None and time.monotonic() - missing_since < MISSING_GIT_RECHECK_S:
            return None
        module = _start_gitpython()
        _git_state["module"] = module
        _git_state["missing_since"] = None if module is not None else time.monotonic()
        return module


def git_available() -> bool:
    """True when a git program is on PATH and GitPython can start it."""
    return _gitpython() is not None


def git_known_missing() -> bool:
    """True when the last check found no usable Git; never starts a new check."""
    return _git_state["module"] is None and _git_state["missing_since"] is not None


def git_went_missing() -> None:
    """Forget a working Git after a git command could not be found."""
    with _git_lock:
        _git_state["module"] = None
        _git_state["missing_since"] = time.monotonic()


def is_git_not_found(error: BaseException) -> bool:
    return type(error).__name__ == "GitCommandNotFound"


def without_repository(reason: str) -> str:
    return reason if git_available() else GIT_MISSING


def snapshot_branch_checked_out(repo: "Repo") -> bool:
    """True when this or any other worktree of the repository has the snapshot branch checked out, under any
    capitalisation (Windows and macOS open the same ref for every case)."""
    wanted = f"refs/heads/{SNAPSHOT_BRANCH}"
    git = safe_git_command(repo)
    try:
        if repo.git.execute([*git, "symbolic-ref", "-q", "HEAD"]).strip().lower() == wanted:
            return True
    except Exception:
        pass
    try:
        listing = repo.git.execute([*git, "worktree", "list", "--porcelain"])
    except Exception:
        return False
    return any(line.strip().lower() == f"branch {wanted}" for line in listing.splitlines())


def snapshot_ref(repo: "Repo") -> str:
    """The ref new snapshots are recorded on: the snapshot branch, unless it is checked out."""
    return CHECKED_OUT_SNAPSHOT_REF if snapshot_branch_checked_out(repo) else f"refs/heads/{SNAPSHOT_BRANCH}"
# An empty core.fsmonitor disables it on every git version; "false" is read as a program name before 2.36.
NO_REPO_PROGRAMS = ("-c", "core.fsmonitor=", "-c", f"core.hooksPath={os.devnull}")
_FILTER_PROGRAMS = ("clean", "smudge", "process")
_STANDARD_LFS = {
    "clean": {"git-lfs clean -- %f"},
    "smudge": {"git-lfs smudge -- %f", "git-lfs smudge --skip -- %f"},
    "process": {"git-lfs filter-process", "git-lfs filter-process --skip"},
}


class UnsafeGitConfig(Exception):
    """Git config defines a filter that cannot be neutralized; refuse rather than run it."""


def disabled_filters(repo: "Repo") -> List[str]:
    """Filter drivers whose programs Andromity's own git calls must not run: every configured driver except an
    untouched standard Git LFS setup. Asks git, so includes, every config scope and old syntaxes are covered."""
    from git.exc import GitCommandError
    try:
        raw = repo.git.execute(["git", "config", "--null", "--get-regexp", r"^filter\."], stdout_as_string=False)
    except GitCommandError as exc:
        if exc.status == 1:
            return []
        raise UnsafeGitConfig("Git configuration could not be read") from exc
    drivers: dict[str, list[tuple[str, str]]] = {}
    for entry in raw.decode("utf-8", errors="surrogateescape").split("\0"):
        key, _, value = entry.partition("\n")
        rest = key[len("filter."):]
        if not key.startswith("filter.") or "." not in rest:
            continue
        name, _, variable = rest.rpartition(".")
        drivers.setdefault(name, [])
        if variable in _FILTER_PROGRAMS:
            drivers[name].append((variable, value))
    disabled = []
    for name, programs in drivers.items():
        if name == "lfs" and all(not value or value in _STANDARD_LFS[variable] for variable, value in programs):
            continue
        try:
            name.encode("utf-8")
        except UnicodeEncodeError as exc:
            raise UnsafeGitConfig("A git filter has a name that cannot be safely disabled") from exc
        if not name or "=" in name:
            raise UnsafeGitConfig("A git filter has a name that cannot be safely disabled")
        disabled.append(name)
    return disabled


def safe_git_command(repo: "Repo") -> List[str]:
    """`git` plus overrides so Andromity's own git calls never run hooks, fsmonitor or filter programs
    configured in the repository or user config. The standard Git LFS filter is left alone.

    Raises UnsafeGitConfig when the config can't be read or a filter name can't be overridden safely."""
    command = ["git", *NO_REPO_PROGRAMS]
    for name in disabled_filters(repo):
        command += ["-c", f"filter.{name}.clean=", "-c", f"filter.{name}.smudge=",
                    "-c", f"filter.{name}.process=", "-c", f"filter.{name}.required=false"]
    return command


def uses_disabled_filter(repo: "Repo", rel: str) -> Optional[str]:
    """Name of the disabled filter driver a repository file is set to use, if any."""
    names = set(disabled_filters(repo))
    if not names:
        return None
    parts = repo.git.execute(["git", *NO_REPO_PROGRAMS, "check-attr", "-z", "filter", "--", rel]).split("\0")
    value = parts[2] if len(parts) > 2 else ""
    return value if value in names else None


async def run_restoration(function: Callable[..., Any], *args: Any) -> Any:
    """Keep restoration ownership until the underlying filesystem worker finishes."""
    import asyncio
    worker = asyncio.create_task(asyncio.to_thread(function, *args))
    try:
        return await asyncio.shield(worker)
    except asyncio.CancelledError:
        while not worker.done():
            try:
                await asyncio.shield(worker)
            except asyncio.CancelledError:
                continue
            except Exception:
                break
        if worker.done() and not worker.cancelled():
            worker.exception()
        raise


def get_repo(path: Optional[Path] = None) -> Optional["Repo"]:
    git = _gitpython()
    if git is None:
        return None
    if path is None:
        path = Path.cwd()
    try:
        return git.Repo(path, search_parent_directories=True)
    except (git.InvalidGitRepositoryError, git.NoSuchPathError):
        return None


def ensure_git_tracking(project_path: Path) -> tuple["Repo", bool]:
    """
    Ensure the project folder has a git repo.
    If none exists, initialise one with a sensible .gitignore and an
    initial 'andromity: baseline' commit so snapshots always work.
    Only call this after the person asked for a repository; see create_repository.

    Returns (repo, was_just_created).
    """
    if _gitpython() is None:
        raise RuntimeError(GIT_MISSING)
    from git import Repo, InvalidGitRepositoryError, NoSuchPathError

    # Already inside a git repo — nothing to do.
    try:
        repo = Repo(project_path, search_parent_directories=True)
        return repo, False
    except (InvalidGitRepositoryError, NoSuchPathError):
        pass

    # Init a new repo and create an initial commit as the baseline.
    repo = Repo.init(project_path)

    # Write a sensible .gitignore so large build/cache dirs aren't tracked.
    gitignore = project_path / ".gitignore"
    if not gitignore.exists():
        gitignore.write_text(
            "# Andromity — auto-generated .gitignore\n"
            "__pycache__/\n*.pyc\n*.pyo\n"
            "venv/\n.venv/\nenv/\n"
            "node_modules/\n.next/\ndist/\nbuild/\n"
            ".env\n.env.*\n"
            "*.db\n*.sqlite\n"
            ".DS_Store\n",
            encoding="utf-8",
            newline="\n",
        )

    # Stage everything and create baseline commit.
    try:
        repo.git.execute([*safe_git_command(repo), "add", "-A"])
        repo.index.commit("andromity: baseline snapshot", skip_hooks=True)
    except Exception:
        pass

    return repo, True


def has_repository(path: Path) -> bool:
    try:
        repo = get_repo(path)
    except Exception:
        return True
    if repo is None:
        return False
    repo.close()
    return True


class RepositoryRefusal(ValueError):
    """Why create_repository declined, worded to show to the person."""


_FALLBACK_IDENTITY = ("-c", "user.name=Andromity", "-c", "user.email=andromity@localhost")
_GIT_LOCATION_VARIABLES = {"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY",
                           "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_NAMESPACE",
                           "GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM", "GIT_CONFIG",
                           "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_TEMPLATE_DIR", "GIT_PREFIX"}
_NEW_REPOSITORY_GITIGNORE = (
    "# Andromity — auto-generated .gitignore\n"
    "__pycache__/\n*.pyc\n*.pyo\n"
    "venv/\n.venv/\nenv/\n"
    "node_modules/\n.next/\ndist/\nbuild/\n"
    ".env\n.env.*\n"
    "*.db\n*.sqlite\n"
    ".DS_Store\n"
    ".andromity/\n"
)


def _same_path(a: Path, b: Path) -> bool:
    try:
        return os.path.samefile(a, b)
    except (OSError, ValueError):
        return os.path.normcase(str(a)) == os.path.normcase(str(b))


def _is_home_or_root(path: Path) -> bool:
    """A drive root, the home folder, or a folder that contains the home folder."""
    if os.path.normcase(str(path)) == os.path.normcase(str(path.parent)):
        return True
    try:
        home = Path.home()
    except (RuntimeError, OSError, KeyError):
        return False
    if _same_path(path, home):
        return True
    try:
        resolved_home = home.resolve()
    except (OSError, RuntimeError):
        resolved_home = home
    return any(_same_path(path, parent) for parent in resolved_home.parents)


def repository_can_be_offered(path: Path) -> bool:
    try:
        return not _is_home_or_root(Path(path).resolve())
    except (OSError, RuntimeError, ValueError):
        return False


def _clean_git_environment() -> dict:
    return {key: value for key, value in os.environ.items()
            if key.upper() not in _GIT_LOCATION_VARIABLES
            and not key.upper().startswith(("GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_"))}


def _run_git(command: List[str], cwd: Path, env: dict, stdin: Optional[str] = None) -> "subprocess.CompletedProcess[str]":
    import subprocess
    return subprocess.run(command, cwd=str(cwd), env=env, capture_output=True, text=True, input=stdin,
                          encoding="utf-8", errors="replace", timeout=600)


def _baseline_files(path: Path, names: List[str]) -> List[str]:
    """The files the first commit may hold: none the tool policy keeps from the model, none of
    Andromity's own folder, and none reached through a link or junction that leaves the folder."""
    from andromity.core.security import is_sensitive_path
    inside: dict = {}

    def stays_inside(folder: str) -> bool:
        if folder not in inside:
            try:
                (path / folder).resolve().relative_to(path)
                inside[folder] = True
            except (OSError, RuntimeError, ValueError):
                inside[folder] = False
        return inside[folder]

    kept = []
    for name in names:
        if not name or name.endswith("/") or name.split("/", 1)[0] == ".andromity":
            continue
        if is_sensitive_path(name, str(path)):
            continue
        folder = name.rsplit("/", 1)[0] if "/" in name else ""
        if folder and not stays_inside(folder):
            continue
        kept.append(name)
    return kept


def _missing_identity(stderr: str) -> bool:
    text = stderr.lower()
    return "identity" in text or "empty ident" in text or "user.email" in text


def _write_new_gitignore(path: Path) -> bool:
    target = path / ".gitignore"
    if os.path.lexists(target):
        return False
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
    try:
        fd = os.open(target, flags, 0o644)
    except FileExistsError:
        return False
    with os.fdopen(fd, "wb") as handle:
        handle.write(_NEW_REPOSITORY_GITIGNORE.encode("utf-8"))
    return True


def _remove_new_git_directory(git_dir: Path) -> None:
    import stat

    def writable_then_retry(function, target, _info):
        try:
            os.chmod(target, stat.S_IWRITE | stat.S_IREAD)
            function(target)
        except OSError:
            pass

    if git_dir.is_symlink():
        return
    if sys.version_info >= (3, 12):
        shutil.rmtree(git_dir, onexc=writable_then_retry)
    else:
        shutil.rmtree(git_dir, onerror=writable_then_retry)


def _refuse_path(project_path: Any) -> Path:
    if not isinstance(project_path, (str, os.PathLike)):
        raise RepositoryRefusal("Open a folder first.")
    raw = os.fspath(project_path)
    if not isinstance(raw, str) or not raw.strip() or "\0" in raw or not os.path.isabs(raw):
        raise RepositoryRefusal("Open a folder first.")
    try:
        path = Path(raw).resolve(strict=True)
    except (OSError, RuntimeError, ValueError):
        raise RepositoryRefusal("This folder doesn't exist.") from None
    if not path.is_dir():
        raise RepositoryRefusal("This path isn't a folder.")
    if _is_home_or_root(path):
        raise RepositoryRefusal("Andromity won't create a repository in your home folder, a folder that holds it, "
                                "or a drive root. Open a project folder instead.")
    return path


def create_repository(project_path: Union[Path, str], allowed: Optional[Callable[[Path], bool]] = None) -> str:
    """Creates a repository in project_path and commits its current files, only when the person asked.
    `allowed` is checked against the resolved folder. Returns the repository root.
    Raises RepositoryRefusal with a message fit to show; nothing is left behind on failure."""
    path = _refuse_path(project_path)
    if not git_available():
        raise RepositoryRefusal(GIT_MISSING)
    if allowed is not None and not allowed(path):
        raise RepositoryRefusal("Trust this folder before creating a repository.")
    broken = RepositoryRefusal("This folder already has a .git entry that Git can't use. Fix or remove it first.")
    with _create_lock:
        try:
            existing = get_repo(path)
        except Exception:
            if os.path.lexists(path / ".git"):
                raise broken from None
            raise RepositoryRefusal("Git couldn't read the repository around this folder.") from None
        if existing is not None:
            where = existing.working_tree_dir or existing.git_dir
            existing.close()
            raise RepositoryRefusal(f"This folder is already in a Git repository at {where}.")
        if os.path.lexists(path / ".git"):
            raise broken
        try:
            os.mkdir(path / ".git")
        except FileExistsError:
            raise RepositoryRefusal("This folder is already in a Git repository.") from None
        except OSError:
            raise RepositoryRefusal("Andromity couldn't write in this folder.") from None
        wrote_gitignore = False
        try:
            env = _clean_git_environment()
            started = _run_git(["git", *NO_REPO_PROGRAMS, "init", "-q", "--template=", str(path)], path, env)
            if started.returncode != 0:
                raise RepositoryRefusal("Git couldn't create the repository. Run git init in this folder yourself.")
            wrote_gitignore = _write_new_gitignore(path)
            from git import Repo
            repo = Repo(str(path))
            try:
                git = safe_git_command(repo)
            finally:
                repo.close()
            unreadable = RepositoryRefusal("Git couldn't read some files in this folder, for example files another "
                                           "program has open. Close them and try again.")
            listed = _run_git([*git, "ls-files", "--others", "--exclude-standard", "-z"], path, env)
            if listed.returncode != 0:
                raise unreadable
            files = _baseline_files(path, listed.stdout.split("\0"))
            if files:
                literal = {key: value for key, value in env.items()
                           if key.upper() not in {"GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS"}}
                literal["GIT_LITERAL_PATHSPECS"] = "1"
                staged = _run_git([*git, "add", "--pathspec-from-file=-", "--pathspec-file-nul"], path, literal,
                                  "\0".join(files))
                if staged.returncode != 0:
                    raise unreadable
            commit = [*git, "commit", "-q", "--no-verify", "--allow-empty", "-m", "andromity: baseline snapshot"]
            made = _run_git(commit, path, env)
            if made.returncode != 0 and _missing_identity(made.stderr):
                made = _run_git([commit[0], *_FALLBACK_IDENTITY, *commit[1:]], path, env)
            if made.returncode != 0:
                raise RepositoryRefusal("Git created the repository but couldn't make the first commit. "
                                        "Commit the files yourself, then undo can restore them.")
            return str(path)
        except BaseException as exc:
            _remove_new_git_directory(path / ".git")
            if wrote_gitignore:
                try:
                    (path / ".gitignore").unlink()
                except OSError:
                    pass
            if isinstance(exc, RepositoryRefusal):
                raise
            if isinstance(exc, Exception):
                log.warning("Creating a repository failed: %s", type(exc).__name__)
                raise RepositoryRefusal("Git couldn't create the repository. Run git init in this folder yourself.") from None
            raise


def create_pre_edit_snapshot(
    repo_or_path: Union["Repo", Path, str],
    target_files: Optional[List[str]] = None,
) -> Optional[str]:
    """
    Snapshot the working tree state before file modifications, using a temporary
    git index so the user's staging area is never touched.

    If target_files is provided, stages only those specific files to avoid
    scanning the entire workspace (reducing write latency and isolating edits and unwanted tracking).

    Returns a commit hash stored on the andromity-snapshots shadow branch,
    or None on failure.
    """
    import os, tempfile
    if _gitpython() is None:
        return None
    from git.exc import GitCommandError
    try:
        if isinstance(repo_or_path, (str, Path)):
            repo = get_repo(Path(repo_or_path))
        else:
            repo = repo_or_path

        if not repo:
            return None

        # Need at least one commit for commit-tree to work.
        try:
            head_commit = repo.head.commit.hexsha
        except (ValueError, AttributeError):
            return None  # brand new empty repo with no commits yet

        work_dir = Path(repo.working_tree_dir)
        scope = Path(repo_or_path).resolve() if isinstance(repo_or_path, (str, Path)) else work_dir.resolve()

        snap_ref = snapshot_ref(repo)
        if snap_ref == CHECKED_OUT_SNAPSHOT_REF:
            log.warning("%s is checked out; keeping this snapshot under %s so the checked-out branch doesn't move",
                        SNAPSHOT_BRANCH, CHECKED_OUT_SNAPSHOT_REF)

        # Base commit: use latest snapshot if present, else HEAD
        try:
            snap_base = repo.git.rev_parse(snap_ref).strip()
        except (GitCommandError, Exception):
            snap_base = head_commit

        # ── Build a tree (targeted or full) ────────────────────────────────
        # We use a temp index file so the user's real staging area is untouched.
        tmp_fd, tmp_index = tempfile.mkstemp(prefix="andromity-idx-")
        try:
            os.close(tmp_fd)
            # Remove the 0-byte file so git initializes a fresh index without 'smaller than expected' error
            try:
                os.unlink(tmp_index)
            except OSError:
                pass
            env = {**os.environ, "GIT_INDEX_FILE": tmp_index}
            git = safe_git_command(repo)
            if target_files:
                repo.git.execute([*git, "read-tree", head_commit], env=env)
                rel_targets = []
                resolved_work = work_dir.resolve()
                for tf in target_files:
                    try:
                        p = Path(tf)
                        if not p.is_absolute():
                            p = (resolved_work / p).resolve()
                        else:
                            p = p.resolve()
                        rel_targets.append(p.relative_to(resolved_work).as_posix())
                    except (ValueError, Exception):
                        continue
                if rel_targets:
                    repo.git.execute([*git, "add", "-A", "--", *(":(literal)" + name for name in rel_targets),
                                      _NOT_ANDROMITY], env=env)
            else:
                # A workspace can be a subfolder of a larger repository.
                if scope != work_dir.resolve():
                    repo.git.execute([*git, "read-tree", head_commit], env=env)
                    repo.git.execute([*git, "add", "-A", "--", ":(literal)" + scope.relative_to(work_dir.resolve()).as_posix(),
                                      _NOT_ANDROMITY], env=env)
                else:
                    repo.git.execute([*git, "add", "-A", "--", ".", _NOT_ANDROMITY], env=env)
            # Write the tree from the temp index.
            tree_hash = repo.git.execute([*git, "write-tree"], env=env).strip()
        finally:
            try:
                os.unlink(tmp_index)
            except OSError:
                pass

        # ── Create a real commit object on the shadow branch ────────────────
        git = safe_git_command(repo)
        commit_tree = ["commit-tree", tree_hash, "-p", snap_base, "-m", "andromity: pre-turn snapshot"]
        try:
            snap_hash = repo.git.execute([*git, *commit_tree]).strip()
        except GitCommandError as exc:
            if not _missing_identity(str(exc.stderr or "")):
                raise
            snap_hash = repo.git.execute([git[0], *_FALLBACK_IDENTITY, *git[1:], *commit_tree]).strip()

        repo.git.execute([*git, "update-ref", snap_ref, snap_hash])
        return snap_hash

    except Exception as e:
        log.warning("Failed to create snapshot: %s", e)
        return None


def repository_path(repo: "Repo", file_path: str) -> tuple[Path, str]:
    """Resolve one repository file, rejecting traversal, metadata and symlink escapes."""
    root = Path(repo.working_tree_dir).resolve()
    candidate = Path(file_path)
    if not file_path or candidate == Path("."):
        raise ValueError("Choose a repository file.")
    if not candidate.is_absolute():
        candidate = root / candidate
    lexical = Path(os.path.abspath(candidate))
    try:
        rel = lexical.relative_to(root)
        lexical.parent.resolve().relative_to(root)
    except ValueError as exc:
        raise ValueError("File must be inside the repository.") from exc
    if not rel.parts or any(part.lower() == ".git" for part in rel.parts):
        raise ValueError("Git metadata cannot be reviewed or reverted.")
    if lexical.is_symlink():
        raise ValueError("Symbolic links cannot be reverted through Changes Review.")
    return lexical, rel.as_posix()


def status_entries(repo: "Repo") -> list[dict]:
    raw = repo.git.execute([*safe_git_command(repo), "status", "--porcelain=v1", "-z", "-uall",
                            "--ignore-submodules=dirty"], stdout_as_string=False)
    parts = raw.decode("utf-8", errors="surrogateescape").split("\0")
    entries = []
    i = 0
    while i < len(parts):
        item = parts[i]
        i += 1
        if len(item) < 4:
            continue
        code, name = item[:2], item[3:]
        entry = {"path": name, "status": "!" if code in ("UU", "AA", "DD", "AU", "UA", "DU", "UD") else "U" if code == "??" else
                 "D" if "D" in code else "R" if "R" in code else
                 "A" if "A" in code else "C" if "C" in code else
                 "M",
                 "index_status": code[0], "worktree_status": code[1]}
        if "R" in code or "C" in code:
            entry["original_path"] = parts[i]
            i += 1
        entries.append(entry)
    return entries


# Andromity's own folder is never part of a snapshot or a restore, whatever the ignore files say.
_NOT_ANDROMITY = ":(exclude,glob)**/.andromity/**"


def _andromity_owned(path: str) -> bool:
    return ".andromity" in path.replace("\\", "/").split("/")[:-1]


def restore_snapshot(repo: "Repo", commit_hash: str, files: Optional[List[str]] = None) -> bool:
    """Restore worktree files only; preserve HEAD and the user's staging area."""
    try:
        commit = repo.commit(commit_hash)
        if files is None:
            # Compatibility for explicit full restores. Session undo passes recorded paths.
            current = [entry["path"] for entry in status_entries(repo) if not _andromity_owned(entry["path"])]
            snapshot = repo.git.ls_tree("-rz", "--name-only", commit.hexsha).split("\0")
            files = list(dict.fromkeys([*current, *(name for name in snapshot if name)]))
        paths = [repository_path(repo, name)[1] for name in files]
        # Validate every path before modifying any file.
        for rel in paths:
            if not restore_file_snapshot(repo, commit.hexsha, rel):
                return False
        return True
    except Exception as exc:
        log.warning("Failed to restore snapshot: %s", exc)
        return False


def restore_file_snapshot(repo: "Repo", commit_hash: str, rel_path: str) -> bool:
    from git.exc import GitCommandError
    try:
        full_path, rel = repository_path(repo, rel_path)
        commit = repo.commit(commit_hash)
        try:
            commit.tree / rel
        except KeyError:
            if full_path.is_dir():
                return False
            full_path.unlink(missing_ok=True)
            parent = full_path.parent
            root = Path(repo.working_tree_dir).resolve()
            while parent != root and parent.is_dir() and not any(parent.iterdir()):
                parent.rmdir()
                parent = parent.parent
        else:
            repo.git.execute([*safe_git_command(repo), "restore", "--source=" + commit.hexsha, "--worktree", "--",
                              ":(literal)" + rel])
        return True
    except (GitCommandError, OSError, ValueError, UnsafeGitConfig) as exc:
        log.warning("Failed to restore file %s: %s", rel_path, exc)
        return False


def rollback_recorded_turns(repo: "Repo", records: list[dict], project_path: Optional[str] = None) -> bool:
    """Restore only recorded turn changes, refusing to overwrite subsequent user edits."""
    if not records or any(not record.get("after_hash") for record in records):
        return False
    expected: dict[str, str] = {}
    for record in records:
        names = repo.git.diff("--name-only", "--no-renames", "-z", record["snapshot_hash"], record["after_hash"]).split("\0")
        for name in filter(None, names):
            if project_path and not (Path(repo.working_tree_dir) / name).resolve().is_relative_to(Path(project_path).resolve()):
                continue
            expected[name] = record["after_hash"]
    for name, after_hash in expected.items():
        full, rel = repository_path(repo, name)
        tree = repo.commit(after_hash).tree
        try:
            blob = tree / rel
        except KeyError:
            if full.exists():
                return False
        else:
            if not full.is_file():
                return False
            if full.read_bytes() != blob.data_stream.read() and repo.git.execute(
                    [*safe_git_command(repo), "hash-object", "--path=" + rel, "--", str(full)]).strip() != blob.hexsha:
                return False
    return restore_snapshot(repo, records[0]["snapshot_hash"], list(expected))


def checkpoint_changed_files(repo: "Repo", record: dict, project_path: str) -> list[str]:
    project = Path(project_path).resolve()
    names = repo.git.diff("--name-only", "--no-renames", "-z", record["snapshot_hash"], record["after_hash"]).split("\0")
    return [(Path(repo.working_tree_dir) / name).resolve().relative_to(project).as_posix()
            for name in names if name and (Path(repo.working_tree_dir) / name).resolve().is_relative_to(project)]


def list_snapshots(repo: Repo, limit: int = 20) -> List[dict]:
    from git.exc import GitCommandError
    ref = snapshot_ref(repo)
    try:
        repo.git.rev_parse(ref)
    except (GitCommandError, Exception):
        return []
    try:
        log_output = repo.git.log(ref, f"-{limit}", "--format=%H|%ai|%s")
        snapshots = []
        for line in log_output.strip().split("\n"):
            if not line.strip():
                continue
            parts = line.split("|", 2)
            if len(parts) == 3:
                snapshots.append({"hash": parts[0], "date": parts[1], "message": parts[2]})
        return snapshots
    except (GitCommandError, Exception):
        return []


def get_git_status(repo: Repo) -> dict:
    try:
        status = {}
        # Single efficient porcelain status call with -unormal (prevents crawling every single file in subdirs)
        output = repo.git.execute([*safe_git_command(repo), "status", "--porcelain", "-unormal",
                                   "--ignore-submodules=dirty"])
        for line in output.splitlines():
            if len(line) < 4:
                continue
            x = line[0]
            y = line[1]
            path = line[3:].strip().replace("\\", "/")
            if " -> " in path:
                path = path.split(" -> ")[-1]
            if x == "?" and y == "?":
                status[path] = "U"
            elif x in ("M", "A", "D", "R", "C") or y in ("M", "A", "D", "R", "C"):
                status[path] = y if y != " " else x
        return status
    except Exception:
        return {}


def get_current_branch(repo: Repo) -> str:
    try:
        return repo.active_branch.name
    except Exception:
        return "HEAD"


def get_file_diff(repo: Repo, rel_path: str) -> str:
    """Get git diff for a specific relative file path vs HEAD or unstaged changes."""
    from git.exc import GitCommandError
    try:
        norm_path = rel_path.replace("\\", "/")
        git = [*safe_git_command(repo), "diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty"]
        # Try diff vs HEAD first
        try:
            diff = repo.git.execute([*git, "HEAD", "--", norm_path])
            if diff:
                return diff
        except (GitCommandError, Exception):
            pass

        # Try unstaged diff
        diff = repo.git.execute([*git, "--", norm_path])
        if diff:
            return diff

        # If untracked, read current content
        try:
            untracked = repo.git.execute(["git", *NO_REPO_PROGRAMS, "ls-files", "--others", "--exclude-standard",
                                          "--", norm_path])
            if untracked.strip():
                full_path = Path(repo.working_tree_dir) / norm_path
                with open(full_path, "r", encoding="utf-8", errors="replace") as f:
                    content = f.read()
                return f"--- /dev/null\n+++ b/{norm_path}\n@@ -0,0 +1,{len(content.splitlines())} @@\n" + "\n".join(f"+{line}" for line in content.splitlines())
        except Exception:
            pass
        return ""
    except Exception:
        return ""


def _exclude_locally(project_path: Path, pattern: str) -> None:
    """Keeps `pattern` out of Git through the repository's own `info/exclude`, which is never
    committed, so the project's `.gitignore` stays the person's. Best effort; never raises."""
    try:
        repo = get_repo(project_path)
    except Exception:
        return
    if repo is None:
        return
    try:
        exclude = Path(repo.common_dir) / "info" / "exclude"
    except Exception:
        return
    finally:
        repo.close()
    try:
        if exclude.is_symlink() or exclude.parent.is_symlink():
            return
        existing = exclude.read_text(encoding="utf-8", errors="replace") if exclude.is_file() else ""
        if any(line.strip().rstrip("/") == pattern.rstrip("/") for line in existing.splitlines()):
            return
        exclude.parent.mkdir(parents=True, exist_ok=True)
        separator = "\n" if existing and not existing.endswith("\n") else ""
        with exclude.open("a", encoding="utf-8", newline="\n") as handle:
            handle.write(f"{separator}{pattern}\n")
    except OSError:
        log.debug("Could not add %s to the repository's info/exclude", pattern)


# Opening a repository with GitPython ends in two full garbage collections on Windows, and every
# Session built for a project lands here, so each project is set up once per process.
_excluded_projects: set = set()


def _has_git_entry(path: Path) -> bool:
    return any(os.path.lexists(folder / ".git") for folder in (path, *path.parents))


def ensure_clean_project_andromity(project_path: str) -> None:
    """Keep .andromity/ out of Git through the repository's info/exclude, and give .andromity
    its own .gitignore so transient logs and cron outputs never reach a commit."""
    try:
        from andromity.config import config
        p = Path(project_path).resolve()
        if not p.is_dir() or not config.is_trusted(str(p)):
            return
        key = os.path.normcase(str(p))
        if key not in _excluded_projects:
            if not _has_git_entry(p) or not has_repository(p):
                return
            _exclude_locally(p, ".andromity/")
            _excluded_projects.add(key)

        # 2. If .andromity exists, ensure internal .gitignore ignores temporary runtime artifacts
        andromity_dir = p / ".andromity"
        if andromity_dir.is_dir() and andromity_dir.resolve() == andromity_dir:
            internal_gi = andromity_dir / ".gitignore"
            if not os.path.lexists(internal_gi):
                internal_gi.write_text(
                    "# Ignore transient session and cron runtime logs\n"
                    "cron_runs/\n"
                    "handoffs/\n"
                    "*.tmp\n"
                    "*.lock\n"
                    "*.log\n"
                    "__pycache__/\n",
                    encoding="utf-8"
                )
    except Exception:
        pass

