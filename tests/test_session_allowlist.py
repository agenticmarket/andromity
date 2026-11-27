import os
import shutil
import subprocess
import tempfile
import pytest
from pathlib import Path

from andromity.core.db import set_custom_db_path, close_conn
from andromity.core.session import Session
from andromity.core.git_ops import ensure_clean_project_andromity


@pytest.fixture(autouse=True)
def isolate_db(tmp_path):
    db_file = tmp_path / "test_allowlist.db"
    set_custom_db_path(db_file)
    yield db_file
    close_conn()


def test_session_allow_command_and_domain(tmp_path):
    session = Session(name="allowlist-test", project_path=str(tmp_path))
    assert session.allowed_commands == []
    assert session.allowed_domains == []

    session.allow_command("npm test")
    session.allow_command("pytest")
    session.allow_domain("api.github.com")

    assert session.is_command_allowed("npm test")
    assert session.is_command_allowed("npm test -- -v")
    assert session.is_command_allowed("pytest tests/test_db.py")
    assert not session.is_command_allowed("rm -rf /")

    assert session.is_domain_allowed("https://api.github.com/repos")
    assert not session.is_domain_allowed("https://malicious.com")

    # Verify SQLite persistence
    loaded = Session.load_by_id(session.id)
    assert loaded is not None
    assert "npm test" in loaded.allowed_commands
    assert "pytest" in loaded.allowed_commands
    assert "api.github.com" in loaded.allowed_domains


def test_clean_project_andromity_leaves_an_untrusted_folder_alone(tmp_path, monkeypatch):
    from andromity.config import config
    project_dir = tmp_path / "untrusted_proj"
    (project_dir / ".andromity").mkdir(parents=True)
    subprocess.run(["git", "init", "-q"], cwd=project_dir, check=True, capture_output=True)
    monkeypatch.setattr(config, "is_trusted", lambda path: False)

    ensure_clean_project_andromity(str(project_dir))

    assert not (project_dir / ".gitignore").exists()
    assert not (project_dir / ".andromity" / ".gitignore").exists()


def test_clean_project_andromity_gitignore(tmp_path, monkeypatch):
    from andromity.config import config
    project_dir = tmp_path / "test_proj"
    project_dir.mkdir(parents=True, exist_ok=True)
    andromity_dir = project_dir / ".andromity"
    andromity_dir.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init", "-q"], cwd=project_dir, check=True, capture_output=True)
    monkeypatch.setattr(config, "is_trusted", lambda path: True)

    ensure_clean_project_andromity(str(project_dir))

    assert not (project_dir / ".gitignore").exists(), "the project's own .gitignore is never written"
    exclude = (project_dir / ".git" / "info" / "exclude").read_text(encoding="utf-8")
    assert ".andromity/" in exclude.splitlines()
    ignored = subprocess.run(["git", "check-ignore", "-q", ".andromity/x"], cwd=project_dir, capture_output=True)
    assert ignored.returncode == 0, "Git ignores Andromity's folder"
    ensure_clean_project_andromity(str(project_dir))
    assert (project_dir / ".git" / "info" / "exclude").read_text(encoding="utf-8").splitlines().count(".andromity/") == 1

    # Internal .andromity/.gitignore must exist
    internal_gi = andromity_dir / ".gitignore"
    assert internal_gi.exists()
    internal_content = internal_gi.read_text(encoding="utf-8")
    assert "cron_runs/" in internal_content
    assert "*.tmp" in internal_content


def test_many_sessions_for_one_project_open_its_repository_at_most_twice(tmp_path, monkeypatch):
    from andromity.config import config
    from andromity.core import git_ops

    project_dir = tmp_path / "busy_proj"
    project_dir.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=project_dir, check=True, capture_output=True)
    monkeypatch.setattr(config, "is_trusted", lambda path: True)
    opened = []
    real_get_repo = git_ops.get_repo
    monkeypatch.setattr(git_ops, "get_repo", lambda path=None: opened.append(path) or real_get_repo(path))

    for index in range(25):
        Session(session_id=f"busy-{index}", project_path=str(project_dir))

    assert len(opened) <= 2, f"the repository was opened {len(opened)} times for 25 sessions"
    assert ".andromity/" in (project_dir / ".git" / "info" / "exclude").read_text(encoding="utf-8").splitlines()


def test_a_folder_without_git_is_never_opened_with_gitpython(tmp_path, monkeypatch):
    from andromity.config import config
    from andromity.core import git_ops

    project_dir = tmp_path / "plain_proj"
    project_dir.mkdir()
    monkeypatch.setattr(config, "is_trusted", lambda path: True)
    monkeypatch.setattr(git_ops, "_has_git_entry", lambda path: False)
    opened = []
    monkeypatch.setattr(git_ops, "get_repo", lambda path=None: opened.append(path))

    for index in range(5):
        Session(session_id=f"plain-{index}", project_path=str(project_dir))

    assert opened == []
    assert not (project_dir / ".git").exists()


def test_snapshots_never_hold_andromity_files_even_when_git_does_not_ignore_them(tmp_path):
    from andromity.core.git_ops import create_pre_edit_snapshot

    project_dir = tmp_path / "snap_proj"
    project_dir.mkdir()
    git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.com"]
    subprocess.run([*git, "init", "-q"], cwd=project_dir, check=True, capture_output=True)
    (project_dir / "a.txt").write_text("a\n")
    subprocess.run([*git, "add", "-A"], cwd=project_dir, check=True, capture_output=True)
    subprocess.run([*git, "commit", "-qm", "one"], cwd=project_dir, check=True, capture_output=True)
    for relative in (".andromity/memory.md", "sub/.andromity/run.json", "new.txt"):
        target = project_dir / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("x\n")

    snapshot = create_pre_edit_snapshot(project_dir)

    names = subprocess.run(["git", "ls-tree", "-r", "--name-only", snapshot], cwd=project_dir, check=True,
                           capture_output=True, text=True).stdout.split()
    assert "new.txt" in names and "a.txt" in names
    assert not [name for name in names if ".andromity" in name.split("/")], names
