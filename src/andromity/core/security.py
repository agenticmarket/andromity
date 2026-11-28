"""Security, domain allowlisting, and safety guardrails."""
import ipaddress
import socket
import re
from pathlib import Path, PurePath
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse


def get_domain(url: str) -> Optional[str]:
    """Extract lowercase hostname from a URL, never including port or userinfo."""
    try:
        parsed = urlparse(url)
        host = parsed.hostname  # hostname strips port and userinfo; None if unparseable
        if host:
            return host.lower()
    except Exception:
        pass
    return None


def _is_private_ip(host: str) -> bool:
    """Return True if host resolves to a private, loopback, link-local, or cloud metadata address."""
    clean_host = host.strip("[]").strip().lower()
    
    # Handle hex/octal or standard IP formats
    try:
        addr = ipaddress.ip_address(clean_host)
        if (
            addr.is_private
            or addr.is_loopback
            or addr.is_link_local
            or addr.is_multicast
            or addr.is_unspecified
            or addr.is_reserved
            or str(addr) in ("169.254.169.254", "0.0.0.0", "::", "::1")
        ):
            return True
    except ValueError:
        pass

    # Resolve all addresses (IPv4 and IPv6) to prevent round-robin / DNS rebinding bypass
    try:
        infos = socket.getaddrinfo(clean_host, None, socket.AF_UNSPEC, socket.SOCK_STREAM)
        for info in infos:
            sockaddr = info[4]
            ip_str = sockaddr[0]
            try:
                addr = ipaddress.ip_address(ip_str)
                if (
                    addr.is_private
                    or addr.is_loopback
                    or addr.is_link_local
                    or addr.is_multicast
                    or addr.is_unspecified
                    or addr.is_reserved
                    or str(addr) in ("169.254.169.254", "0.0.0.0", "::", "::1")
                ):
                    return True
            except ValueError:
                return True
    except Exception:
        # If domain cannot be resolved or fails safely, fail-closed (treat as unsafe/private)
        return True

    return False


def is_domain_allowed(url: str, allowed_domains: Optional[List[str]] = None) -> bool:
    """Check if the URL's domain is in the allowed domains list or matches wildcard/subdomain."""
    if not allowed_domains:
        return False

    domain = get_domain(url)
    if not domain:
        return False

    for pattern in allowed_domains:
        pattern = pattern.strip().lower()
        if not pattern:
            continue
        # Exact match
        if domain == pattern:
            return True
        # Subdomain match (e.g. pattern "github.com" matches "raw.github.com" or "api.github.com")
        if domain.endswith(f".{pattern}"):
            return True
        # Wildcard pattern match (e.g. "*.python.org")
        if pattern.startswith("*."):
            suffix = pattern[2:]
            if domain == suffix or domain.endswith(f".{suffix}"):
                return True

    return False



SENSITIVE_NAMES = {
    ".env",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
    "authorized_keys",
    "known_hosts",
    "config.toml",
}

SENSITIVE_DIRS = {
    ".ssh",
    ".git",
    ".aws",
    ".gnupg",
}

SENSITIVE_KEYWORD_REGEX = re.compile(
    r"(^|[._\-/])(secret|password|credential|token)s?([._\-/]|$)",
    re.IGNORECASE,
)

SENSITIVE_EXACT_SYSTEM_PATHS = {
    "/etc/shadow",
    "/etc/passwd",
    "/proc/self/environ",
}

_LITERAL_CHARS = frozenset(
    "abcdefghijklmnopqrstuvwxyz"
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    "0123456789"
    "_-.,:=+@/\\~"
)
_QUOTES = ("'", '"')


SOURCE_CODE_EXTS = {
    ".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
    ".go", ".rs", ".c", ".cpp", ".h", ".hpp", ".java", ".cs", ".rb", ".php",
}


_DRIVE = re.compile(r"[A-Za-z]:")


def _policy_name(part: str) -> str:
    """A path component as Windows opens it: no NTFS stream suffix, no trailing dots or spaces."""
    name = part
    if ":" in name and not _DRIVE.fullmatch(name.rstrip("/\\")):
        name = name.split(":", 1)[0]
    stripped = name.rstrip(". ")
    return (stripped or name).lower()


def _policy_parts(path: str) -> List[str]:
    try:
        return [_policy_name(p) for p in PurePath(path.strip().replace("\\", "/")).parts]
    except Exception:
        return []


def _resolved_policy_path(path: str, root: Optional[str]) -> Optional[str]:
    """Where a path really lands, relative to the project when it is inside it.

    Catches symlinks, junctions, 8.3 short names and Windows name normalisation,
    which a check on the string the model sent cannot see.
    """
    if not path or not root:
        return None
    try:
        base = Path(root).resolve()
        candidate = Path(path.strip())
        resolved = (candidate if candidate.is_absolute() else base / candidate).resolve()
        try:
            return resolved.relative_to(base).as_posix()
        except ValueError:
            return resolved.as_posix()
    except (OSError, ValueError, RuntimeError):
        return None


def is_sensitive_path(path: str, root: Optional[str] = None) -> bool:
    if not path:
        return False
    if _is_sensitive_literal(path):
        return True
    resolved = _resolved_policy_path(path, root)
    return bool(resolved) and _is_sensitive_literal(resolved)


def _is_sensitive_literal(path: str) -> bool:
    normalized = path.strip().replace("\\", "/")
    lower = normalized.lower()

    for sys_path in SENSITIVE_EXACT_SYSTEM_PATHS:
        if sys_path in lower:
            return True

    try:
        pure = PurePath(normalized)
    except Exception:
        pure = None

    if pure:
        name_lower = _policy_name(pure.name) if pure.name else ""
        if name_lower in SENSITIVE_NAMES or name_lower.startswith(".env."):
            return True

        for part in pure.parts:
            if _policy_name(part) in SENSITIVE_DIRS:
                return True

        policy_name = PurePath(name_lower) if name_lower else pure
        if policy_name.suffix.lower() in SOURCE_CODE_EXTS:
            return policy_name.stem.lower() in {"secret", "secrets", "password", "passwords", "credential", "credentials"}

        if SENSITIVE_KEYWORD_REGEX.search(name_lower):
            return True
    else:
        if any(name in lower for name in SENSITIVE_NAMES):
            return True

    return False


# Writing these turns a file edit into later command execution (git fsmonitor/hooks,
# project crons and MCP servers, editor tasks, direnv, npm scripts run by allowlisted
# `npm run`), so they always need explicit approval outside FULL/YOLO.
# The second group is the other half of the same loop: an allowlisted runner such as
# `pytest`, `make` or `npm test` executes whatever these files say, so a silent write
# to one would turn an approved command into arbitrary code.
EXECUTION_CONTROL_DIRS = {".git", ".andromity", ".vscode", ".husky", ".github"}
EXECUTION_CONTROL_NAMES = {
    ".envrc", "package.json", ".npmrc", ".yarnrc", ".yarnrc.yml", ".pnpmfile.cjs", ".mcp.json", ".gitmodules",
    "conftest.py", "pytest.ini", "tox.ini", "noxfile.py", "setup.py", "sitecustomize.py",
    "makefile", "gnumakefile", "justfile", "taskfile.yml", "taskfile.yaml",
    "rakefile", "gulpfile.js", "dockerfile", ".pre-commit-config.yaml",
}


def _is_execution_control_literal(path: str) -> bool:
    parts = _policy_parts(path)
    if not parts:
        return False
    return parts[-1] in EXECUTION_CONTROL_NAMES or any(p in EXECUTION_CONTROL_DIRS for p in parts[:-1])


def is_execution_control_path(path: str, root: Optional[str] = None) -> bool:
    if not path:
        return False
    if _is_execution_control_literal(path):
        return True
    resolved = _resolved_policy_path(path, root)
    return bool(resolved) and _is_execution_control_literal(resolved)


MCP_CHANGE_WORDS = ("write", "insert", "update", "delete", "create", "drop", "push", "exec", "post")


def mcp_tool_may_change(tool_name: str) -> bool:
    """TRUST mode asks before an MCP tool whose own name suggests a change.

    Only the tool part of ``mcp__<server>__<tool>`` counts, so a server named
    e.g. ``postgres`` does not make every one of its tools ask.
    """
    tool = tool_name.split("__", 2)[-1].lower()
    return any(word in tool for word in MCP_CHANGE_WORDS)


def _literal_tokens(command: str) -> Optional[List[str]]:
    """Split a command into the exact argv every supported shell produces, or None.

    A guard that tokenises one way while the shell expands, unquotes and rewrites
    the text another way approves a command it has not actually read. So this
    accepts only commands with no shell-significant character left in them:
    whitespace splitting is then the shell's own word splitting, and the result
    holds for bash, sh, zsh, cmd and PowerShell alike. Everything else — a quote
    inside a word, an expansion, a separator, a redirect — returns None and goes
    to a person.
    """
    if not command or "\x00" in command:
        return None

    tokens: List[str] = []
    current: Optional[str] = None
    quote: Optional[str] = None
    quoted_word = False

    for ch in command:
        if quote:
            if ch == quote:
                quote = None
            elif ch in _QUOTES or (ch not in _LITERAL_CHARS and ch not in " \t"):
                return None
            else:
                current = (current or "") + ch
            continue
        if ch in " \t":
            if current is not None:
                tokens.append(current)
                current = None
                quoted_word = False
            continue
        if ch in _QUOTES:
            # A quote may only wrap a whole word: `"a b"` is one argument in every
            # shell, while `".e"nv` is the quote-removal bypass, read as `.env`.
            if current is not None:
                return None
            quote = ch
            quoted_word = True
            current = ""
            continue
        if quoted_word or ch not in _LITERAL_CHARS:
            return None
        current = (current or "") + ch

    if quote:
        return None
    if current is not None:
        tokens.append(current)
    return tokens


def _token_readings(token: str) -> List[str]:
    """Every path one argument can mean, because the guard cannot know the shell.

    A backslash is a path separator to cmd and PowerShell and an escape to bash,
    so ``.e\\nv`` is two different files; an option may carry its value after an
    ``=``, and the part before it is still a path. Each reading is checked, and
    any unsafe one refuses the command.
    """
    readings = {token}
    if "\\" in token:
        readings.add(token.replace("\\", ""))
    pending = list(readings)
    while pending and len(readings) < _MAX_READINGS:
        reading = pending.pop()
        found = []
        if "=" in reading:
            head, _, tail = reading.partition("=")
            found += [head, tail]
        if "," in reading:
            found += reading.split(",")
        bound = _SWITCH_WITH_VALUE.match(reading) or _ATTACHED_SHORT_VALUE.match(reading)
        if bound:
            found.append(bound.group(1))
        for item in found:
            if item and item not in readings:
                readings.add(item)
                pending.append(item)
    return [r for r in readings if r]


# `-Path:.env` (PowerShell binds a parameter after a colon, abbreviated or not), `/f:list` and `-f:list` (findstr
# takes either switch character), `-f.env` (a short option with its value glued on) and `a.txt,.env` (a
# PowerShell array) each name a path that must pass the same checks as a bare argument.
_SWITCH_WITH_VALUE = re.compile(r"^[-/][A-Za-z][A-Za-z0-9-]*:(.+)$")
_ATTACHED_SHORT_VALUE = re.compile(r"^-[A-Za-z](.+)$")
_MAX_READINGS = 64


# Programs that take their work from an argument: a script, a module, a remote
# host, another command. The allowlist cannot describe what they will run, so
# they auto-approve only as the exact prefix the user wrote, never with extra
# arguments. Pipes into these are already impossible — `|` never parses.
_PROGRAMS_THAT_RUN_CODE = {
    "sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "ash", "busybox",
    "cmd", "command", "powershell", "pwsh",
    "python", "python2", "python3", "py", "pypy", "node", "nodejs", "deno", "bun",
    "ruby", "perl", "php", "lua", "rscript", "osascript", "java", "dotnet",
    "env", "xargs", "nohup", "timeout", "nice", "setsid", "stdbuf", "script",
    "sudo", "doas", "su", "runas", "start", "eval", "exec", "source",
    "find", "awk", "gawk", "mawk", "ssh", "scp", "sftp", "rsync", "telnet",
    "docker", "podman", "kubectl", "nc", "ncat", "netcat", "socat", "curl", "wget",
    "sqlite3", "psql", "mysql", "mongosh", "mongo", "redis-cli",
    "npx", "bunx", "pnpx", "uvx",
    ".", "call", "iex", "invoke-expression", "icm", "invoke-command", "ii", "invoke-item", "saps",
    "start-process", "sajb", "start-job", "iwr", "irm", "invoke-webrequest", "invoke-restmethod",
    "wsl", "mshta", "cscript", "wscript", "rundll32", "regsvr32", "forfiles", "conhost", "msiexec",
    "bitsadmin", "certutil", "ftp", "schtasks", "wmic", "msbuild", "installutil", "regasm", "regsvcs", "cmstp",
    "pcalua", "hh",
    "time", "watch", "flock", "strace", "ltrace", "taskset", "ionice", "chrt", "fakeroot", "unbuffer", "runuser",
    "pkexec", "systemd-run", "chroot", "unshare", "nsenter", "gtimeout", "caffeinate", "parallel", "setarch",
    "expect", "gdb", "valgrind", "tmux", "screen", "sed", "gsed",
    "nu", "xonsh", "elvish", "mksh", "yash", "posh", "rbash", "oksh", "ipython", "jupyter", "jruby", "jython", "julia",
    "luajit", "groovy", "scala", "kotlin", "elixir", "erl", "escript", "runghc", "ghci", "tclsh", "wish", "nawk",
    "ts-node", "tsx", "jshell", "racket", "emacs", "vim", "nvim", "r", "swift", "dart", "zig", "crystal", "nim", "raku",
    "guile", "sbcl", "bb", "clojure", "clj",
    "import-module", "ipmo", "add-type", "invoke-wmimethod", "iwmi", "invoke-cimmethod", "start-threadjob",
    "register-scheduledtask", "register-objectevent", "register-wmievent", "new-service", "invoke-pester", "invoke-build",
    "explorer", "wt", "control", "odbcconf", "psexec", "xdg-open", "open", "gio", "numactl", "setpriv", "prlimit",
    "faketime", "xvfb-run", "ssh-agent", "dbus-launch", "dbus-run-session", "fd", "bundle", "bundler", "conda",
    "micromamba", "mamba", "nix", "nix-shell", "mise", "asdf", "pyenv", "rbenv", "volta", "fnm", "direnv", "lerna",
    "gem", "composer",
}
# Sub-commands that run a package, a command, a remote creator or an install script the
# model names: `npm exec x` is as open as `npx x` and `npm install x` runs x's install
# script, while `npm test` runs the project's own script. Found anywhere after the
# program, because an option's value (`npm -w a exec`) can stand where the sub-command is.
_SUBCOMMANDS_THAT_RUN_CODE = {
    "npm": frozenset({"exec", "x", "init", "create", "innit", "explore", "install", "i", "add", "isntall"}),
    "pnpm": frozenset({"dlx", "create", "exec", "add", "install", "i"}),
    "yarn": frozenset({"dlx", "create", "exec", "node", "add", "global"}),
    "uv": frozenset({"run", "tool", "add", "install"}),
    "pip": frozenset({"install", "download", "wheel"}),
    "pipx": frozenset({"run", "install", "inject"}),
    "poetry": frozenset({"run", "add"}),
    "pdm": frozenset({"run", "add"}),
    "hatch": frozenset({"run", "shell"}),
    "pipenv": frozenset({"run", "shell", "install"}),
    "rye": frozenset({"run", "add"}),
    "cargo": frozenset({"install"}),
    "git": frozenset({"filter-branch", "difftool", "mergetool", "bisect", "foreach"}),
}
# npm runs any unambiguous abbreviation of a command: `npm exe` is `npm exec`.
_NPM_ABBREVIABLE = ("exec", "init", "innit", "create", "explore", "install", "isntall")
_ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")


def _program_name(token: str) -> str:
    name = token.replace("\\", "/").rsplit("/", 1)[-1].lower()
    for suffix in (".exe", ".cmd", ".bat", ".com", ".ps1"):
        if name.endswith(suffix):
            name = name[: -len(suffix)]
            break
    return name


def _interpreter_family(program: str) -> str:
    """`python3.11`, `python3.13t`, `pythonw`, `ruby3.2`, `zsh-5.9` and `gawk-5.1.0` are the program they name."""
    return re.sub(r"w$", "", re.sub(r"[-_.]?[0-9][0-9.]*[a-z]?$", "", program))


def _command_words(tokens: List[str]) -> List[str]:
    """The command without leading `NAME=value` assignments, which a POSIX shell applies to the program after them."""
    start = 0
    while start < len(tokens) and _ASSIGNMENT.match(tokens[start]):
        start += 1
    return tokens[start:]


def _effective_program(tokens: List[str]) -> str:
    words = _command_words(tokens)
    return _program_name(words[0]).lstrip("=") if words else ""


def _runs_code(tokens: List[str]) -> bool:
    words = _command_words(tokens)
    if not words:
        return False
    program = _program_name(words[0]).lstrip("=")
    family = _interpreter_family(program)
    if program in _PROGRAMS_THAT_RUN_CODE or family in _PROGRAMS_THAT_RUN_CODE:
        return True
    subcommands = _SUBCOMMANDS_THAT_RUN_CODE.get(program) or _SUBCOMMANDS_THAT_RUN_CODE.get(family)
    if not subcommands:
        return False
    for word in words[1:]:
        if word.startswith("-"):
            continue
        if word in subcommands:
            return True
        if program == "npm" and len(word) >= 2 and any(name.startswith(word) for name in _NPM_ABBREVIABLE):
            return True
    return False


def is_command_allowlisted(
    command: str, allowed: Optional[List[str]] = None, root: Optional[str] = None
) -> bool:
    """True when ``command`` may run without a person approving it.

    ``root`` is the project folder; arguments are resolved against it so a link,
    junction or short name that leaves the workspace is seen for what it is.
    """
    if not command or not allowed:
        return False

    tokens = _literal_tokens(command.strip())
    if not tokens:
        return False

    matched_prefix_tokens: Optional[List[str]] = None
    for prefix in allowed:
        p_tokens = _literal_tokens((prefix or "").strip())
        if not p_tokens:
            continue
        if len(tokens) >= len(p_tokens) and tokens[: len(p_tokens)] == p_tokens:
            matched_prefix_tokens = p_tokens
            break

    if matched_prefix_tokens is None:
        return False

    program = _effective_program(tokens)
    extra_tokens = tokens[len(matched_prefix_tokens):]
    if extra_tokens and _runs_code(tokens):
        return False

    unsafe_option = _UNSAFE_OPTIONS.get(program)
    for token in extra_tokens:
        if unsafe_option and unsafe_option.match(token):
            return False
        readings = _token_readings(token)
        if program == "git":
            readings += [r.split(":", 1)[1] for r in readings if ":" in r and "://" not in r]
        for reading in readings:
            if is_sensitive_path(reading, root) or _escapes_workspace(reading):
                return False

    if program == "git" and "clone" in tokens and any(t.startswith("-u") for t in extra_tokens):
        return False
    return True


class _Options:
    """Options that make a program write, load code or leave the project. `pattern` covers short
    spellings; `long` names are refused in every abbreviation, because git, npm, GNU grep and
    make accept any unambiguous prefix (`--upload-p`, `--script-sh`, `--rec`). Real options
    that only happen to start the same way go in `exact`."""

    def __init__(self, pattern: Optional["re.Pattern[str]"] = None, long: frozenset = frozenset(),
                 exact: frozenset = frozenset()):
        self._pattern = pattern
        self._long = long
        self._exact = exact

    def match(self, token: str) -> bool:
        if self._pattern is not None and self._pattern.match(token):
            return True
        if not self._long or not token.startswith("--"):
            return False
        name = token[2:].split("=", 1)[0].lower()
        if len(name) < 2 or name in self._exact:
            return False
        return any(full.startswith(name) for full in self._long)


# Options that make an otherwise read-only command write files, load code or
# reach outside the repository. A second layer: the program check above is what
# keeps a general-purpose runner out of the allowlist in the first place.
_GREP_RECURSION = _Options(
    re.compile(r"^(?:-[A-Za-z0-9]*[rR][A-Za-z0-9]*$|-d)"),
    frozenset({"recursive", "dereference-recursive", "directories"}),
)
_UNSAFE_OPTIONS = {
    "git": _Options(
        re.compile(r"^(?:-O|-c$|-x)", re.IGNORECASE),
        frozenset({"output", "ext-diff", "textconv", "no-index", "open-files-in-pager", "upload-pack", "receive-pack",
                   "exec", "exec-path", "extcmd", "config", "config-env", "git-dir", "work-tree", "separate-git-dir",
                   "template", "tree-filter", "index-filter", "msg-filter", "env-filter", "commit-filter",
                   "parent-filter", "tag-name-filter", "untracked", "no-exclude-standard"}),
        exact=frozenset({"text", "index", "commit"}),
    ),
    "pytest": _Options(
        re.compile(r"^(?:-p|-c|-o|@)", re.IGNORECASE),
        frozenset({"plugin", "pyargs", "rootdir", "config-file", "confcutdir", "override-ini", "inifile", "pastebin"}),
        exact=frozenset({"co"}),
    ),
    "tar": _Options(
        re.compile(r"^(?:-I|-F|-C$)"),
        frozenset({"use-compress-program", "to-command", "checkpoint-action", "info-script", "new-volume-script",
                   "rsh-command", "rmt-command"}),
    ),
    "npm": _Options(
        re.compile(r"^-C(?:=|$)"),
        frozenset({"script-shell", "node-options", "prefix", "userconfig", "globalconfig", "init-module",
                   "onload-script", "shell", "editor", "browser", "git"}),
        exact=frozenset({"global", "user"}),
    ),
    "make": _Options(re.compile(r"^(?:-f|-I|-E)"), frozenset({"file", "makefile", "include-dir", "eval"})),
    "just": _Options(re.compile(r"^(?:-f|-d|-c)"), frozenset({"justfile", "working-directory", "shell", "command"})),
    "tox": _Options(re.compile(r"^-c"), frozenset({"conf", "configfile", "root"})),
    "nox": _Options(re.compile(r"^-f"), frozenset({"noxfile"})),
    "gradle": _Options(re.compile(r"^(?:-b|-c|-I|-g)"),
                       frozenset({"build-file", "settings-file", "init-script", "gradle-user-home"})),
    "mvn": _Options(re.compile(r"^(?:-f|-s$|-gs$)"), frozenset({"file", "settings", "global-settings"})),
    "rg": _Options(
        re.compile(r"^(?:-[A-Za-z.]*[uL.][A-Za-z.]*$)"),
        frozenset({"pre", "pre-glob", "hidden", "no-ignore", "no-ignore-vcs", "no-ignore-dot", "no-ignore-global",
                   "no-ignore-parent", "no-ignore-files", "unrestricted", "follow", "ignore-file"}),
    ),
    "grep": _GREP_RECURSION,
    "egrep": _GREP_RECURSION,
    "fgrep": _GREP_RECURSION,
    "findstr": _Options(re.compile(r"^[/-][A-Za-z]*s[A-Za-z]*$", re.IGNORECASE)),
    "diff": _Options(re.compile(r"^-[A-Za-z0-9]*r[A-Za-z0-9]*$"), frozenset({"recursive"})),
}

_POWERSHELL_DRIVE = re.compile(
    r"^(?:env|variable|function|alias|hkcu|hklm|cert|wsman|temp):|"
    r"(?:^|\\)(?:registry|filesystem|environment|variable|function|alias|certificate|wsman)::",
    re.IGNORECASE,
)


_WINDOWS_SWITCH = re.compile(r"^/[A-Za-z?]{1,2}(?::[A-Za-z-]*)?$")


def _escapes_workspace(value: str) -> bool:
    """Arguments an allowlisted command may not take without a person looking: other
    folders, home, network shares, PowerShell drives such as `env:` and the registry,
    and globs that the shell expands to unseen paths."""
    if not value:
        return False
    if _WINDOWS_SWITCH.match(value):
        return False
    if value.startswith("~") or any(ch in value for ch in "*?[]") or _POWERSHELL_DRIVE.search(value):
        return True
    if re.match(r"^(?:[A-Za-z]:|[\\/])", value):
        return True
    return any(part == ".." for part in re.split(r"[\\/]", value))


_PROJECT_RUNNERS = frozenset({
    "npm", "pnpm", "yarn", "pytest", "make", "cargo", "gradle", "mvn", "go", "tox", "nox", "just",
})
_PACKAGE_MANAGERS = frozenset({"npm", "pnpm", "yarn"})
_RUNNER_INFO_SUBCOMMANDS = frozenset({"list", "ls", "why", "explain"})
_READ_ONLY_GIT_SUBCOMMANDS = frozenset({
    "status", "diff", "log", "show", "blame", "ls-files", "ls-tree", "rev-parse", "describe", "shortlog",
})
_READ_ONLY_PROGRAMS = frozenset({
    "ls", "dir", "cat", "type", "head", "tail", "echo", "pwd", "wc", "grep", "findstr", "whoami", "which",
    "where", "uname", "stat", "du", "df", "basename", "dirname", "realpath", "diff", "cmp",
})
_VERSION_ONLY_ARGUMENTS = frozenset({"--version", "-V", "--help", "-h"})
_REPORTS_VERSION = frozenset({
    "python", "py", "pypy", "node", "nodejs", "deno", "bun", "ruby", "perl", "php", "java", "dotnet", "bash", "zsh",
    "fish", "pwsh", "docker", "podman", "kubectl", "curl", "wget", "ssh", "sqlite3", "psql", "mysql", "npx", "bunx",
    "pnpx", "uvx", "wsl",
})
_TOOL_ALIASES = {"py": "python", "python2": "python", "python3": "python", "pypy": "python", "nodejs": "node"}


def classify_allowed_command(entry: str) -> Dict[str, Any]:
    """Describe what an ``allowed_commands`` entry lets through without asking.

    Mirrors ``is_command_allowlisted``: ``code`` is a program that runs whatever
    it is given (allowed only as the exact text), ``scripts`` a build or test
    runner that follows the project's own files, ``reads`` a command known to
    only show information, ``inactive`` an entry that can never match because it
    holds shell syntax. Everything not known to be read-only is ``changes``, so an
    unfamiliar program is never presented as harmless.
    """
    tokens = _literal_tokens(entry.strip()) if isinstance(entry, str) else None
    if not tokens:
        first = entry.split(None, 1)[0] if isinstance(entry, str) and entry.split() else ""
        return {"risk": "inactive", "tool": _program_name(first) or "other", "exact": False}

    words = _command_words(tokens)
    program = _effective_program(tokens)
    tool = _TOOL_ALIASES.get(program, program) or "other"
    rest = words[1:]
    sub = rest[0] if rest else ""

    if _runs_code(tokens):
        reports_version = program in _REPORTS_VERSION or _interpreter_family(program) in _REPORTS_VERSION
        harmless = reports_version and len(words) == len(tokens) and len(rest) == 1 and rest[0] in _VERSION_ONLY_ARGUMENTS
        return {"risk": "reads" if harmless else "code", "tool": tool, "exact": True}
    if not words:
        risk = "changes"
    elif "/" in words[0] or "\\" in words[0]:
        risk = "scripts"
    elif program == "git":
        writes = any(_UNSAFE_OPTIONS["git"].match(token) for token in rest[1:])
        risk = "reads" if sub in _READ_ONLY_GIT_SUBCOMMANDS and not writes else "changes"
    elif program in _PROJECT_RUNNERS:
        risk = "reads" if program in _PACKAGE_MANAGERS and sub in _RUNNER_INFO_SUBCOMMANDS else "scripts"
    elif program in _READ_ONLY_PROGRAMS:
        risk = "reads"
    else:
        risk = "changes"
    return {"risk": risk, "tool": tool, "exact": False}


