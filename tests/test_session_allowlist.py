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
