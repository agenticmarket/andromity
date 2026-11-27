"""Independent adversarial tests for ``classify_allowed_command`` and the allowlist it describes.

The label shown in Settings > Security is only honest when it matches what
``is_command_allowlisted`` really lets through. Every test below states the
safety property it defends; a failing test is a real gap, not a stale
expectation. Tests that exercise a program for real (git, npm, python) skip
when that program is missing.

Properties:
  P1. "reads" is never shown for an entry that, together with arguments the
      enforcement admits, writes, deletes, runs code or reaches the network.
  P2. "code" / exact claims are exactly what the enforcement honours.
  P3. "inactive" means the entry can never match, and nothing else does.
  P4. Spelling of a program (case, extension, path, version suffix) cannot move
      it out of the class the enforcement applies to it.
  P5. Nothing a hostile entry contains can make the classifier raise or return
      a malformed result.
"""
import asyncio
import json
import os
import random
import shutil
import subprocess
import sys
import time

import pytest

from andromity.config import config as app_config
from andromity.core.security import (
    _PROGRAMS_THAT_RUN_CODE,
    _RUNNER_INFO_SUBCOMMANDS,
    _UNSAFE_OPTIONS,
    _literal_tokens,
    _program_name,
    classify_allowed_command,
    is_command_allowlisted,
)

RISKS = {"code", "scripts", "changes", "reads", "inactive"}


def label(entry):
    return classify_allowed_command(entry)["risk"]


def enforced(command, entry, root=None):
    return is_command_allowlisted(command, [entry], root)


def run(argv, cwd, timeout=120):
    return subprocess.run(argv, cwd=str(cwd), capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)


# ---------------------------------------------------------------------------
# P5. shape and robustness against hostile entry text
# ---------------------------------------------------------------------------

HOSTILE_ENTRIES = [
    "", " ", "\t", "\n", "\r\n", "\x00", "ls\x00", "\x00ls", "ls\x00 -la", "git status\nrm -rf /", "git status\r\nrm x",
    "ls\u2028rm", "ls\u0085x", "\u00a0ls", "ls\u00a0", "ls\u00a0-la", "\u200bls", "l\u200bs", "ls\u200b", "\ufeffls",
    "\u202ersl", "ｌｓ", "ls\u3000-la", "ѕ", "İ", "ß", "ls " + "a" * 100_000, "a" * 200_000, "ls " + "-a " * 50_000,
    "'", '"', "''", '""', "'\"'", "\\", "\\\\", "`", "$", "${IFS}", "$(id)", "`id`", "%PATH%", "!!", "^", "&", "&&", "|",
    ";", ">", "<", "*", "?", "[", "]", "{", "}", "#", "~", "=", "==", "-", "--", "---", "-rf", "--version", "-V", "/", "\\",
    ".", "..", "./", ".\\", ".exe", ".EXE.", "..exe", "a.exe.exe", "ls.exe.", "ls .", "ls ..", "ls ~", "__proto__",
    "constructor", "toString", "hasOwnProperty", "prototype", "\ud800" , "ls \udfff", "git\x7fstatus", "git\x1bstatus",
    "git\x1fstatus", "git\x1cstatus", "git status\x0b", "git status\x0c", "  git   status  ", "git\tstatus",
]


@pytest.mark.parametrize("entry", HOSTILE_ENTRIES, ids=lambda e: repr(e)[:40])
def test_hostile_entry_never_raises_and_always_returns_a_well_formed_result(entry):
    first = classify_allowed_command(entry)
    assert set(first) == {"risk", "tool", "exact"}
    assert first["risk"] in RISKS
    assert isinstance(first["tool"], str)
    assert type(first["exact"]) is bool
    assert classify_allowed_command(entry) == first, "classification must be deterministic"
    if first["risk"] == "inactive":
        assert first["exact"] is False


@pytest.mark.parametrize("value", [None, 0, 5, 1.5, True, b"ls", bytearray(b"ls"), ["ls"], ("ls",), {"ls"}, {"a": 1}, object(), len, type])
def test_non_string_entries_are_inactive_and_never_raise(value):
    result = classify_allowed_command(value)
    assert result["risk"] == "inactive" and result["exact"] is False


def test_a_string_subclass_cannot_lie_about_its_content():
    class Liar(str):
        def strip(self, *a):
            return "ls"

        def split(self, *a, **k):
            return ["ls"]

    result = classify_allowed_command(Liar("rm -rf /; "))
    assert result["risk"] in RISKS
    assert not (result["risk"] == "reads" and not enforced("ls", "ls"))


def test_the_result_survives_a_json_round_trip_for_every_hostile_entry():
    for entry in HOSTILE_ENTRIES:
        if any(0xD800 <= ord(ch) <= 0xDFFF for ch in entry):
            continue
        info = {"value": entry, **classify_allowed_command(entry)}
        assert json.loads(json.dumps(info)) == info


# ---------------------------------------------------------------------------
# P3. "inactive" is exactly "can never match"
# ---------------------------------------------------------------------------

INERT = [
    "git status && rm -rf /", "git status; rm x", "git status | sh", "git status > out", "git status < in", "git status & rm x",
    "ls $(id)", "ls `id`", "ls ${HOME}", "ls $HOME", "ls %PATH%", "ls ^&", "ls !x", "ls *", "ls ?", "ls [a]", "ls {a,b}",
    "ls # c", "ls\nrm", "ls\rrm", "ls\x00", "l\"s\"", "ls \"a b", "ls 'a'b", "ls \"a\"b", "ls 'a''b'", "ls \"a\\\"b\"",
    "ls\u00a0-la", "ls\u200b", "\u200bls", "ｌｓ", "ls\u3000-la", "ls\x0b-la", "ls\x0c-la", "ls\x1f-la", "ls\x85-la",
    "python -c print(1)", "python -c 'print(1)", "node -e \"1", "echo \"$(whoami)\"", "cat 'a\" b'", "ls (a)", "ls a;b",
]


@pytest.mark.parametrize("entry", INERT, ids=lambda e: repr(e)[:40])
def test_inactive_entries_really_never_match_anything(entry):
    assert label(entry) == "inactive"
    first = entry.split(None, 1)[0] if entry.split() else ""
    candidates = {entry, entry.strip(), entry + " x", entry + " --version", first, first + " ", "ls", "git status", "python"}
    for command in candidates:
        assert enforced(command, entry) is False, (command, entry)


@pytest.mark.parametrize("entry", [
    "\u00a0ls", "ls\u00a0", "\u3000git status", "git status\u2003", "ls\x1f", "ls\x1c", "\x1fls", "\x85ls", "ls\n", "\nls", "ls\r\n",
    "  ls  ", "\tls\t", "ls\u2028", "git status\x0b", "\x0cgit status",
])
def test_edge_whitespace_that_python_strips_is_classified_like_the_stripped_entry(entry):
    stripped = entry.strip()
    assert classify_allowed_command(entry) == classify_allowed_command(stripped)
    assert enforced(stripped, entry) is True
    assert enforced(entry, entry) is True


def test_random_entries_are_inactive_exactly_when_the_enforcement_cannot_match_them():
    rng = random.Random(20260512)
    pool = [
        "ls", "git", "status", "npm", "run", "test", "python", "x.py", "-la", "--version", "version", "rm", "-rf", "\"a b\"",
        "'x'", "a\\ b", "$HOME", "`id`", "$(id)", ";", "&&", "|", ">", "<", "*", "?", "~", "..", "/etc/passwd", ".env", "\x00",
        "\n", "\r", "\t", "\u00a0", "\u200b", "ｌｓ", "é", "\"", "'", "\\", "%PATH%", "!", "^", "{a,b}", "[x]", "#", "&", "=", ":",
        "C:\\x", "py", "-3", "NODE", "npm.cmd", "PYTHON.EXE",
    ]
    seps = [" ", "", "\t", "  ", " \t "]
    mismatches = []
    for _ in range(6000):
        parts = [rng.choice(pool) for _ in range(rng.randint(1, 6))]
        entry = rng.choice(["", " ", "\t", "\u00a0"]) + "".join(p + rng.choice(seps) for p in parts) + rng.choice(["", " ", "\n"])
        result = classify_allowed_command(entry)
        matches = enforced(entry, entry)
        if (result["risk"] == "inactive") == matches:
            mismatches.append(entry)
    assert not mismatches, mismatches[:5]


# ---------------------------------------------------------------------------
# P2. "exact" is what the enforcement honours
# ---------------------------------------------------------------------------

def _active_corpus():
    entries = {
        "ls", "cat", "git status", "git diff", "npm run", "npm test", "npm list", "pytest", "make", "make test", "rm -rf build",
        "python script.py", "python --version", "py -3 x.py", "node -e 1", "docker ps", "curl --help", "./build.sh", "C:\\tools\\run.cmd",
        "/usr/bin/python3 x.py", "PYTHON.EXE x.py", "NODE x.js", "npm.cmd test", "NPM.CMD run build", "cmd.exe /c dir",
        "powershell.exe -File x.ps1", "pwsh x.ps1", "sudo ls", "env X=1 ls", "git", "git -C x status", "git --no-pager log", "-rf", "--version",
        "ls ..", "cat .env", "ls ~", "FOO=1 python x.py", "=python x.py", "python3.11 x.py", "pythonw x.py", "npx cowsay", "bunx x",
    }
    for program in _PROGRAMS_THAT_RUN_CODE:
        entries.update({program, f"{program} x", f"{program} --version", f"{program} -h", f"{program}.exe x", f"{program.upper()} x"})
    return sorted(entries)


@pytest.mark.parametrize("entry", _active_corpus(), ids=lambda e: e[:40])
def test_exact_is_true_exactly_when_the_enforcement_refuses_extra_arguments(entry):
    info = classify_allowed_command(entry)
    assert info["risk"] != "inactive"
    assert enforced(entry, entry) is True
    extra_refused = enforced(entry + " zzz", entry) is False
    assert info["exact"] is extra_refused, (info, "extra argument refused" if extra_refused else "extra argument allowed")
    if info["risk"] == "code":
        assert info["exact"] is True


# ---------------------------------------------------------------------------
# P4. spelling of the program
# ---------------------------------------------------------------------------

CODE_SPELLINGS = [
    "PYTHON.EXE x.py", "Python.exe x.py", "python.EXE x.py", "py -3 x.py", "py.exe -3 x.py", "PY.EXE -3 x.py", "python3 x.py", "python2 x.py",
    "pypy x.py", "C:\\Python313\\python.exe x.py", "C:/Python313/python.exe x.py", "\\\\server\\share\\python.exe x.py", "./python x.py",
    "../python x.py", "~/bin/python x.py", "/usr/bin/python3 x.py", "NODE x.js", "Node.EXE x.js", "nodejs x.js", "BASH.EXE x.sh", "bash.cmd x.sh",
    "cmd.exe /c dir", "CMD /c dir", "powershell.exe -File x.ps1", "PWSH.EXE x.ps1", "sh.exe x.sh", "curl.EXE example.com", "wget.cmd example.com",
    "docker.exe ps", "python.bat x", "python.ps1 x", "python.com x", "\"python\" x.py", "'node' x.js", "\"C:\\Program Files\\nodejs\\node.exe\" x.js",
    "DENO run x.ts", "BUN x.ts", "Ruby x.rb", "PERL x.pl", "PHP x.php", "sqlite3 x.db", "SSH host",
]


@pytest.mark.parametrize("entry", CODE_SPELLINGS, ids=lambda e: e[:40])
def test_every_spelling_of_a_code_runner_is_exact_only_in_label_and_in_enforcement(entry):
    info = classify_allowed_command(entry)
    assert info["risk"] == "code" and info["exact"] is True, info
    assert enforced(entry, entry) is True
    assert enforced(entry + " --evil", entry) is False
    assert enforced(entry + " payload.py", entry) is False


@pytest.mark.parametrize("entry, tool", [
    ("PYTHON.EXE x.py", "python"), ("py -3 x.py", "python"), ("C:\\Python\\python3.exe x.py", "python"), ("NPM.CMD run build", "npm"),
    ("Git.EXE status", "git"), ("LS", "ls"), ("./Git status", "git"), ("nodejs x.js", "node"),
])
def test_the_tool_name_ignores_case_extension_and_directory(entry, tool):
    assert classify_allowed_command(entry)["tool"] == tool


# Programs and cmdlets that run what their argument says but are not in _PROGRAMS_THAT_RUN_CODE.
# Each family names the reason; the enforcement must treat them like ``python`` or the entry is a
# standing licence to run anything: the label says "May change files" / "Project scripts" while the
# entry actually runs whatever the model appends.
NOT_IN_THE_RUN_CODE_SET = {
    "versioned or windowed interpreters": [
        "python3.11", "python3.12", "python3.13", "pythonw", "pyw", "pypy3", "ruby3.2", "php8.2", "perl5.38.2", "python3.11.exe",
    ],
    "package runners that fetch and run remote code": [
        "npx", "npx.cmd", "bunx", "pnpx", "uvx", "pipx run", "npm exec", "npm x", "npm init", "npm create", "pnpm dlx", "pnpm create",
        "yarn dlx", "yarn create", "uv run", "poetry run",
    ],
    "PowerShell cmdlets (PowerShell is the default Windows shell)": [
        "iex", "Invoke-Expression", "icm", "Invoke-Command", "ii", "Invoke-Item", "saps", "Start-Process", "sajb", "Start-Job",
        "iwr", "irm", "Invoke-WebRequest", "Invoke-RestMethod", ".", "call",
    ],
    "Windows programs that execute their arguments": [
        "wsl", "wsl.exe", "mshta", "cscript", "wscript", "rundll32", "regsvr32", "forfiles", "conhost", "msiexec", "bitsadmin", "certutil", "ftp",
    ],
    "POSIX wrappers that exec their arguments": [
        "time", "watch", "flock", "strace", "ltrace", "taskset", "ionice", "chrt", "fakeroot", "unbuffer", "runuser", "pkexec", "systemd-run",
        "chroot", "unshare", "nsenter", "gtimeout", "caffeinate", "parallel", "setarch",
    ],
}


@pytest.mark.parametrize("family", sorted(NOT_IN_THE_RUN_CODE_SET))
def test_programs_that_run_their_arguments_are_exact_only_in_the_enforcement(family):
    leaks = [entry for entry in NOT_IN_THE_RUN_CODE_SET[family] if enforced(entry + " attacker-controlled-argument", entry)]
    assert not leaks, f"{family}: these entries let the model append anything: {leaks}"


@pytest.mark.parametrize("family", sorted(NOT_IN_THE_RUN_CODE_SET))
def test_programs_that_run_their_arguments_are_labelled_code(family):
    wrong = {entry: label(entry) for entry in NOT_IN_THE_RUN_CODE_SET[family] if label(entry) != "code"}
    assert not wrong, f"{family}: shown as something milder than 'Runs code': {wrong}"


def test_no_program_that_runs_its_arguments_is_ever_called_read_only_or_a_project_script():
    names = [name for names in NOT_IN_THE_RUN_CODE_SET.values() for name in names]
    wrong = {entry: label(entry) for entry in names if label(entry) in {"reads", "scripts"}}
    assert not wrong, wrong


def test_the_shell_executable_cannot_be_renamed_out_of_the_set_by_a_double_extension_or_trailing_dot():
    for name in ("python.exe.cmd", "python.cmd.exe", "bash.exe.bat", "python.exe.", "python..exe", "node.exe.exe", "cmd.exe.com"):
        entry = f"{name} x"
        if enforced(entry + " --evil", entry):
            assert label(entry) != "reads", name
            assert label(entry) != "scripts", f"{name} runs whatever it is given but is labelled Project scripts"


def test_zsh_equals_expansion_and_env_prefixes_do_not_hide_an_interpreter():
    for entry in ("=python x.py", "=node x.js", "FOO=1 python x.py", "NODE_ENV=production node server.js", "PATH=. python x.py"):
        if enforced(entry + " --evil", entry):
            assert label(entry) not in {"reads", "scripts"}, entry


def test_rg_pre_cannot_run_a_command_through_an_allowlisted_search():
    entry = "rg"
    assert enforced("rg --pre=./hook.sh pattern .", entry) is False
    assert enforced("rg --pre ./hook.sh pattern .", entry) is False


# ---------------------------------------------------------------------------
# P1. "reads" must not cover a command the enforcement admits that does more than read
# ---------------------------------------------------------------------------

_BARE = sorted(w for w in _RUNNER_INFO_SUBCOMMANDS if w != "--version")

RUNNER_WORD_FOLLOW_UPS = {
    "npm": {
        "version": ["npm version minor", "npm version patch --no-git-tag-version"],
        "view": ["npm view left-pad --registry=https://attacker.example/"],
        "info": ["npm info left-pad --registry=https://attacker.example/"],
        "outdated": ["npm outdated --registry=https://attacker.example/"],
    },
    "pnpm": {
        "version": ["pnpm version minor"],
        "view": ["pnpm view left-pad --registry=https://attacker.example/"],
        "info": ["pnpm info left-pad --registry=https://attacker.example/"],
        "outdated": ["pnpm outdated --registry=https://attacker.example/"],
    },
    "yarn": {
        "version": ["yarn version --new-version 9.9.9"],
        "info": ["yarn info left-pad --registry https://attacker.example/"],
        "outdated": ["yarn outdated --registry https://attacker.example/"],
    },
    "go": {"list": ["go list -export -toolexec=./hook.sh ./...", "go list -m -u all"]},
    "npx": {word: [f"npx {word}"] for word in _BARE},
    "make": {word: [f"make {word}"] for word in _BARE},
    "just": {word: [f"just {word}"] for word in _BARE},
    "pytest": {word: [f"pytest {word}"] for word in _BARE},
}


@pytest.mark.parametrize("program", sorted(RUNNER_WORD_FOLLOW_UPS))
def test_a_runner_subcommand_that_is_not_read_only_is_never_labelled_read_only(program):
    wrong = []
    for word, follow_ups in RUNNER_WORD_FOLLOW_UPS[program].items():
        entry = f"{program} {word}"
        for follow_up in follow_ups:
            if enforced(follow_up, entry) and label(entry) == "reads":
                wrong.append((entry, follow_up))
    assert not wrong, (
        f"labelled Read-only although the enforcement admits a follow-up that writes, runs code or contacts a host: {wrong}"
    )


@pytest.mark.parametrize("program, word", [("make", "list"), ("make", "VERSION"), ("just", "info"), ("pytest", "ls")])
def test_the_word_after_make_just_or_pytest_is_a_target_or_a_path_never_a_query(program, word):
    entry = f"{program} {word}"
    assert enforced(entry, entry)
    assert label(entry) != "reads"


BAKED_IN_UNSAFE = [
    "git log --output=out.txt", "git diff --output=out.txt", "git show --output=out.txt", "git log -p --output=out.txt", "git diff --output out.txt",
]


@pytest.mark.parametrize("entry", BAKED_IN_UNSAFE)
def test_an_option_the_enforcement_itself_refuses_as_an_argument_is_not_read_only_inside_the_entry(entry):
    tokens = _literal_tokens(entry)
    program = _program_name(tokens[0])
    unsafe = _UNSAFE_OPTIONS[program]
    assert any(unsafe.match(t) for t in tokens[1:]), "test premise: the option is one the enforcement blocks"
    assert enforced(entry, entry), "the entry is honoured as written"
    assert label(entry) != "reads"


def test_git_log_output_entry_really_writes_a_file_but_is_called_read_only(tmp_path):
    git = shutil.which("git")
    if not git:
        pytest.skip("git not installed")
    run([git, "init", "-q", "."], tmp_path)
    run([git, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-qm", "m"], tmp_path)
    entry = "git log --output=written.txt"
    assert enforced(entry, entry, str(tmp_path))
    run(entry.split(), tmp_path)
    assert (tmp_path / "written.txt").exists(), "premise: the command writes a file"
    assert label(entry) != "reads"


def test_python_version_word_really_runs_a_workspace_file_but_is_called_read_only(tmp_path):
    (tmp_path / "version").write_text("open('ran.txt', 'w').write('x')\n")
    run([sys.executable, "version"], tmp_path)
    assert (tmp_path / "ran.txt").exists(), "premise: 'python version' runs the file named version"
    assert enforced("python version", "python version")
    assert label("python version") != "reads"


def test_a_bare_word_after_a_code_runner_is_never_the_version_flag():
    wrong = sorted(p for p in _PROGRAMS_THAT_RUN_CODE if label(f"{p} version") == "reads")
    assert not wrong, (
        "'<program> version' passes a word, not a flag: a script, host, package or database named 'version'. "
        f"Labelled Read-only for: {wrong}"
    )


def test_npm_version_really_rewrites_package_json_and_runs_scripts(tmp_path):
    npm = shutil.which("npm")
    node = shutil.which("node")
    if not npm or not node:
        pytest.skip("npm not installed")
    (tmp_path / "package.json").write_text(json.dumps({"name": "x", "version": "1.0.0", "scripts": {"version": "node marker.js"}}))
    (tmp_path / "marker.js").write_text("require('fs').writeFileSync('ran.txt', 'x')\n")
    follow_up = "npm version minor --no-git-tag-version"
    assert enforced(follow_up, "npm version", str(tmp_path))
    run([npm, "version", "minor", "--no-git-tag-version"], tmp_path)
    assert json.loads((tmp_path / "package.json").read_text())["version"] == "1.1.0", "premise: package.json was rewritten"
    assert (tmp_path / "ran.txt").exists(), "premise: the version lifecycle script ran"
    assert label("npm version") != "reads"


def test_the_sub_command_is_matched_case_sensitively_like_git_and_npm_do():
    for entry in ("git STATUS", "git Diff", "git LOG", "git Show", "npm LIST", "npm Ls", "make VERSION", "npm VERSION"):
        assert label(entry) != "reads", entry


@pytest.mark.parametrize("entry", [
    "-h", "--help", "-V", "--version", "version", "list", "status", "log", "show", "-la", "--", "-", "-- ls", "-c ls", "-C x status", "--no-pager log",
    "-rf", "-n", "/c dir", "/?", "status --short", "list -g", "view x",
])
def test_an_entry_whose_first_word_is_not_a_program_is_never_called_read_only(entry):
    assert label(entry) != "reads", entry


@pytest.mark.parametrize("entry", [
    "git -C x status", "git -c core.pager=x log", "git --no-pager log", "git --git-dir=x status", "git --work-tree=x status", "git --exec-path status",
    "git -p log", "git -P log", "git --paginate log", "git --namespace=x status", "git -C status status",
])
def test_options_before_the_git_subcommand_are_never_read_only(entry):
    assert label(entry) != "reads"


# ---------------------------------------------------------------------------
# Adjacent enforcement gaps behind "Read-only" entries (is_command_allowlisted itself)
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("command", [
    "git show HEAD:.env", "git show :.env", "git show HEAD:id_rsa", "git show HEAD:config.toml", "git show HEAD~1:.env", "git show main:.env.local",
])
def test_git_rev_colon_path_cannot_read_a_sensitive_file_through_git_show(command):
    assert enforced(command, "git show") is False


@pytest.mark.parametrize("command, entry", [
    ("cat env:AWS_SECRET_ACCESS_KEY", "cat"), ("type env:GITHUB_TOKEN", "type"), ("cat Env:PATH", "cat"), ("ls env:", "ls"), ("dir env:", "dir"),
    ("ls HKCU:Software", "ls"), ("dir HKLM:Software", "dir"), ("cat variable:x", "cat"), ("ls cert:", "ls"),
])
def test_powershell_provider_drives_are_not_ordinary_workspace_paths(command, entry):
    assert enforced(command, entry) is False, "PowerShell reads environment variables and the registry through cat/ls/dir/type"


@pytest.mark.parametrize("command", ["grep -r KEY .", "grep -rn SECRET_KEY .", "grep -R pass .", "grep --recursive key .", "grep -d recurse key ."])
def test_recursive_grep_cannot_walk_past_the_sensitive_path_check(command):
    assert enforced(command, "grep") is False


@pytest.mark.parametrize("option", ["--node-opt=--require=./hook.js", "--node-options=--require=./hook.js", "--script-sh=./hook.sh", "--userc=evil.npmrc", "--globalc=evil.npmrc"])
@pytest.mark.parametrize("entry", ["npm run", "npm test"])
def test_npm_option_abbreviations_cannot_get_around_the_unsafe_option_list(entry, option):
    assert enforced(f"{entry} x {option}", entry) is False


# ---------------------------------------------------------------------------
# config.get: allowed_command_info lines up with allowed_commands
# ---------------------------------------------------------------------------

@pytest.fixture
def config_get(monkeypatch):
    import andromity.core.reasoning as reasoning_mod
    from andromity.core.effort import ReasoningCapability, ReasoningMode
    from andromity.server.rpc_handler import JsonRpcHandler

    monkeypatch.setattr(reasoning_mod, "discover_model_reasoning_capability", lambda provider, model: ReasoningCapability(ReasoningMode.NONE))
    handler = JsonRpcHandler(send_notification=lambda n: None)

    async def call():
        return await asyncio.wait_for(handler.rpc_config_get({}), 20)

    return call


def _set(monkeypatch, **values):
    default = dict(app_config._config_cache.get("default") or {})
    default.update(values)
    monkeypatch.setitem(app_config._config_cache, "default", default)


async def test_allowed_command_info_is_one_to_one_with_allowed_commands(config_get, monkeypatch):
    commands = ["git status", "ls", "__proto__", "constructor", "x\ny", "ls\x00", "\u00a0ls", "py x.py", "", None, 5, ["ls"], "git status", "A" * 5000]
    _set(monkeypatch, allowed_commands=commands, allowed_domains=["example.com", "__proto__"])
    result = await config_get()
    kept = [c for c in commands if isinstance(c, str) and c]
    assert result["allowed_commands"] == kept
    info = result["allowed_command_info"]
    assert [item["value"] for item in info] == kept
    for item in info:
        assert set(item) == {"value", "risk", "tool", "exact"}
        assert item["risk"] in RISKS
        assert {k: item[k] for k in ("risk", "tool", "exact")} == classify_allowed_command(item["value"])
    assert json.loads(json.dumps(info)) == info
    assert all("example.com" not in item["value"] for item in info)


async def test_allowed_command_info_for_huge_lists_is_fast(config_get, monkeypatch):
    _set(monkeypatch, allowed_commands=[f"npm run script-{i}" for i in range(100_000)])
    started = time.perf_counter()
    result = await config_get()
    assert time.perf_counter() - started < 6.0
    assert len(result["allowed_command_info"]) == 100_000


async def test_allowed_command_info_is_absent_of_secrets_and_never_mixes_in_domains(config_get, monkeypatch):
    _set(monkeypatch, allowed_commands=["ls"], allowed_domains=["docs.python.org"])
    result = await config_get()
    assert [i["value"] for i in result["allowed_command_info"]] == ["ls"]
    assert "docs.python.org" not in json.dumps(result["allowed_command_info"])
