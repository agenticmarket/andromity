import pytest

from andromity.core.security import (
    _PROGRAMS_THAT_RUN_CODE,
    classify_allowed_command,
    is_command_allowlisted,
)


@pytest.mark.parametrize(
    "entry, risk, tool, exact",
    [
        ("npm run", "scripts", "npm", False),
        ("npm test", "scripts", "npm", False),
        ("npm run dev", "scripts", "npm", False),
        ("npm list", "reads", "npm", False),
        ("pytest", "scripts", "pytest", False),
        ("git status", "reads", "git", False),
        ("git diff", "reads", "git", False),
        ("git log", "reads", "git", False),
        ("git push", "changes", "git", False),
        ("git", "changes", "git", False),
        ("ls", "reads", "ls", False),
        ("cat", "reads", "cat", False),
        ("echo", "reads", "echo", False),
        ("rm -rf build", "changes", "rm", False),
        ("mkdir", "changes", "mkdir", False),
        ("some-unknown-tool", "changes", "some-unknown-tool", False),
        ("py D:\\saas\\pr-test\\t13.py", "code", "python", True),
        ("python script.py", "code", "python", True),
        ("python --version", "reads", "python", True),
        ("node -e 1", "code", "node", True),
        ("curl https://example.com", "code", "curl", True),
        ("docker ps", "code", "docker", True),
        ("./build.sh", "scripts", "build.sh", False),
        ("C:\\tools\\run.cmd", "scripts", "run", False),
        ("/usr/bin/python3 x.py", "code", "python", True),
        ("git status && rm -rf /", "inactive", "git", False),
        ("echo $(whoami)", "inactive", "echo", False),
        ("ls > out.txt", "inactive", "ls", False),
        ("", "inactive", "other", False),
        ("   ", "inactive", "other", False),
    ],
)
def test_classification(entry, risk, tool, exact):
    assert classify_allowed_command(entry) == {"risk": risk, "tool": tool, "exact": exact}


@pytest.mark.parametrize("value", [None, 5, ["ls"], {"a": 1}, b"ls", object()])
def test_non_strings_never_raise_and_are_inactive(value):
    assert classify_allowed_command(value)["risk"] == "inactive"


def test_every_program_that_runs_code_is_never_called_read_only_with_arguments():
    for program in sorted(_PROGRAMS_THAT_RUN_CODE):
        for arguments in ("script.py", "-c payload", "--version extra", "-v", "file --version"):
            entry = f"{program} {arguments}"
            assert classify_allowed_command(entry)["risk"] == "code", entry


@pytest.mark.parametrize("entry", ["python -V", "node --version", "docker --version", "curl --help"])
def test_only_a_lone_version_or_help_flag_is_read_only_for_a_code_runner(entry):
    result = classify_allowed_command(entry)
    assert result["risk"] == "reads" and result["exact"] is True
    assert is_command_allowlisted(entry, [entry]) is True
    assert is_command_allowlisted(entry + " extra", [entry]) is False


def test_code_entries_really_are_exact_only_in_the_enforcement():
    for entry in ("python script.py", "py D:\\saas\\pr-test\\t13.py", "node build.js", "bash deploy.sh"):
        assert classify_allowed_command(entry)["risk"] == "code"
        assert is_command_allowlisted(entry, [entry]) is True
        assert is_command_allowlisted(entry + " --evil", [entry]) is False


def test_inactive_entries_really_never_match():
    for entry in ("git status && rm x", "ls | sh", "echo $(id)", "cat `id`", "ls; rm x", "cat 'a b"):
        assert classify_allowed_command(entry)["risk"] == "inactive", entry
        assert is_command_allowlisted(entry, [entry]) is False, entry
        assert is_command_allowlisted(entry.split()[0], [entry]) is False, entry


def test_a_read_only_label_is_never_given_to_a_command_that_writes():
    writers = [
        "rm", "mv", "cp", "mkdir", "touch", "del", "erase", "rmdir", "tee", "sed -i", "chmod", "chown", "ln",
        "tar", "unzip", "zip", "sort", "tree", "rg", "file", "date", "hostname", "xcopy", "robocopy", "copy",
        "move", "ren", "rename", "git add", "git commit", "git push", "git checkout", "git reset", "git clean",
        "git branch", "git stash", "git config", "git remote", "git tag", "git fetch", "git pull", "git merge",
        "git rebase", "git restore", "git switch", "git apply", "git am", "git cherry-pick", "git revert",
        "git -c core.pager=x log", "git --no-pager log",
    ]
    for entry in writers:
        assert classify_allowed_command(entry)["risk"] != "reads", entry


def test_the_tool_name_is_a_program_name_not_a_path_or_extension():
    assert classify_allowed_command("C:\\Python\\python.exe x.py")["tool"] == "python"
    assert classify_allowed_command("NPM.CMD run build")["tool"] == "npm"
    assert classify_allowed_command("PY x.py")["tool"] == "python"
