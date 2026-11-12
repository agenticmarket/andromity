"""GitHub REST API Client for Headless CI Workflows.

Provides idempotent comment updates, permission verification, and diff retrieval
using standard library urllib to avoid heavy third-party dependencies.
"""

from __future__ import annotations

import contextlib
import http.client
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import IO, Any, Dict, Iterator, List, Optional, Tuple

from andromity.ci.log_safety import exception_text, safe_log_text

REVIEW_MARKER = "<!-- andromity-pr-review -->"
AUTHORIZED_ASSOCIATIONS = {"OWNER", "MEMBER", "COLLABORATOR"}
DEFAULT_API_URL = "https://api.github.com"
BOT_ACCOUNT_TYPE = "Bot"
COMMENT_UPDATE_FALLBACK_STATUSES = (403, 404)
COMMENT_CHAR_LIMIT = 65_536
COMMENTS_PER_PAGE = 100
MAX_COMMENT_PAGES = 10
MAX_RESPONSE_BYTES = 10 * 1024 * 1024
REQUEST_TIMEOUT_SECONDS = 30
MAX_URL_LENGTH = 1024
MAX_HOST_LENGTH = 253
MAX_PORT = 65535

_JSON_ACCEPT = "application/vnd.github+json"
_DIFF_ACCEPT = "application/vnd.github.v3.diff"
_HOST_LABEL = r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
_BASE_URL = re.compile(
    rf"https?://(?P<host>{_HOST_LABEL}(?:\.{_HOST_LABEL})*)(?::(?P<port>[1-9][0-9]{{0,4}}))?"
    r"(?P<path>(?:/[A-Za-z0-9._~-]{1,64}){0,8})"
)
_REPOSITORY = re.compile(r"([A-Za-z0-9_.-]{1,100})/([A-Za-z0-9_.-]{1,100})")


def is_valid_number(value: object) -> bool:
    """True for a positive integer that is safe to place in an API path (booleans are not numbers)."""
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def normalize_repository(value: object) -> Optional[str]:
    """The 'owner/repo' form of a repository name, or None when it could alter an API path."""
    if not isinstance(value, str):
        return None
    match = _REPOSITORY.fullmatch(value.strip())
    if match is None or any(part in (".", "..") for part in match.groups()):
        return None
    return match.group(0)


def normalize_base_url(value: object, *, allow_path: bool = False) -> Optional[str]:
    """A plain http(s) base URL without credentials, query or fragment, or None when it is not one."""
    if not isinstance(value, str):
        return None
    url = value.strip()
    if url.endswith("/"):
        url = url[:-1]
    match = _BASE_URL.fullmatch(url) if len(url) <= MAX_URL_LENGTH else None
    if match is None or len(match.group("host")) > MAX_HOST_LENGTH:
        return None
    port, path = match.group("port"), match.group("path")
    if port is not None and int(port) > MAX_PORT:
        return None
    if path and (not allow_path or any(segment in (".", "..") for segment in path.split("/"))):
        return None
    return url


def _origin(url: str) -> Tuple[str, str, int]:
    parts = urllib.parse.urlsplit(url)
    try:
        port = parts.port
    except ValueError:
        return "", "", 0
    return parts.scheme, parts.hostname or "", port or (443 if parts.scheme == "https" else 80)


class GitHubAPIError(RuntimeError):
    """A GitHub API response with an error status; the message holds no credentials."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


class _SameOriginRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Follows redirects but never hands the Authorization header to another origin."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: IO[bytes],
        code: int,
        msg: str,
        headers: http.client.HTTPMessage,
        newurl: str,
    ) -> Optional[urllib.request.Request]:
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected is not None and _origin(req.full_url) != _origin(redirected.full_url):
            redirected.remove_header("Authorization")
        return redirected


class GitHubClient:
    """Minimal, robust GitHub API client for CI and PR automation."""

    def __init__(self, token: str, repository: str, api_url: str = DEFAULT_API_URL):
        if not isinstance(token, str) or not token.strip():
            raise ValueError("GitHubClient requires a non-empty token.")
        normalized_repository = normalize_repository(repository)
        if normalized_repository is None:
            raise ValueError("GitHubClient requires a repository in 'owner/repo' form.")
        normalized_api_url = normalize_base_url(api_url, allow_path=True)
        if normalized_api_url is None:
            raise ValueError("GitHubClient requires a plain http(s) API URL.")
        self.token = token.strip()
        self.repository = normalized_repository
        self.api_url = normalized_api_url
        self._login: Optional[str] = None
        self._login_looked_up = False
        urllib.request.install_opener(urllib.request.build_opener(_SameOriginRedirectHandler()))

    def _headers(self, accept: str = _JSON_ACCEPT) -> Dict[str, str]:
        return {
            "Accept": accept,
            "Authorization": f"Bearer {self.token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "Andromity-CI-Agent",
        }

    def _send(
        self,
        url: str,
        method: str = "GET",
        data: Optional[Dict[str, Any]] = None,
        accept: str = _JSON_ACCEPT,
        log_errors: bool = True,
    ) -> Any:
        encoded_data = json.dumps(data).encode("utf-8") if data is not None else None
        headers = self._headers(accept)
        if data is not None:
            headers["Content-Type"] = "application/json"

        shown_url = safe_log_text(url, self.token)
        req = urllib.request.Request(url, data=encoded_data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SECONDS) as resp:
                raw_body = resp.read(MAX_RESPONSE_BYTES)
            if not raw_body:
                return None
            if accept == _DIFF_ACCEPT:
                return raw_body.decode("utf-8", errors="replace")
            try:
                return json.loads(raw_body.decode("utf-8"))
            except ValueError as e:
                raise RuntimeError("GitHub API returned a response that is not valid JSON.") from e
        except urllib.error.HTTPError as e:
            try:
                body = e.read(4096).decode("utf-8", errors="replace")
            except Exception:
                body = ""
            err_msg = safe_log_text(body, self.token)
            if log_errors:
                print(f"[Andromity CI] GitHub API HTTPError {e.code} on {method} {shown_url}: {err_msg}", file=sys.stderr)
            raise GitHubAPIError(e.code, f"GitHub API Error {e.code}: {err_msg}") from e
        except (urllib.error.URLError, OSError, http.client.HTTPException) as e:
            reason = safe_log_text(exception_text(getattr(e, "reason", None) or e), self.token)
            if log_errors:
                print(f"[Andromity CI] Network error on {method} {shown_url}: {reason}", file=sys.stderr)
            raise RuntimeError(f"GitHub API network error: {reason}") from e

    def _request(
        self,
        endpoint: str,
        method: str = "GET",
        data: Optional[Dict[str, Any]] = None,
        accept: str = _JSON_ACCEPT,
    ) -> Any:
        url = f"{self.api_url}/repos/{self.repository}/{endpoint.lstrip('/')}"
        return self._send(url, method, data, accept)

    @staticmethod
    def _require_number(number: object) -> None:
        if not is_valid_number(number):
            raise ValueError("The issue or pull request number must be a positive integer.")

    def get_pr_diff(self, pr_number: int) -> str:
        """Fetch unified diff for the pull request."""
        self._require_number(pr_number)
        diff = self._request(f"pulls/{pr_number}", method="GET", accept=_DIFF_ACCEPT)
        return diff or ""

    def _comment_pages(self, issue_or_pr_number: int) -> Iterator[Dict[str, Any]]:
        self._require_number(issue_or_pr_number)
        for page in range(1, MAX_COMMENT_PAGES + 1):
            page_query = "" if page == 1 else f"&page={page}"
            batch = self._request(
                f"issues/{issue_or_pr_number}/comments?per_page={COMMENTS_PER_PAGE}{page_query}", method="GET"
            )
            if not isinstance(batch, list):
                return
            yield from (comment for comment in batch if isinstance(comment, dict))
            if len(batch) < COMMENTS_PER_PAGE:
                return

    def list_comments(self, issue_or_pr_number: int) -> List[Dict[str, Any]]:
        """List comments on an issue or PR, up to MAX_COMMENT_PAGES pages of COMMENTS_PER_PAGE."""
        return list(self._comment_pages(issue_or_pr_number))

    def _authenticated_login(self) -> Optional[str]:
        """The login the token belongs to, or None when GitHub refuses to say (installation tokens)."""
        if not self._login_looked_up:
            self._login_looked_up = True
            with contextlib.suppress(Exception):
                profile = self._send(f"{self.api_url}/user", log_errors=False)
                login = profile.get("login") if isinstance(profile, dict) else None
                if isinstance(login, str) and login:
                    self._login = login
        return self._login

    @staticmethod
    def _written_by(author: object, login: Optional[str]) -> bool:
        """True for the token's own login; without one, for any bot account, which a person cannot post as."""
        if not isinstance(author, dict) or not isinstance(author.get("login"), str):
            return False
        if login is None:
            return author.get("type") == BOT_ACCOUNT_TYPE
        return author["login"].lower() == login.lower()

    def find_existing_comment(self, issue_or_pr_number: int, marker: str = REVIEW_MARKER) -> Optional[int]:
        """Find the ID of this token's own earlier comment containing the unique marker tag."""
        self._require_number(issue_or_pr_number)
        login = self._authenticated_login()
        for comment in self._comment_pages(issue_or_pr_number):
            body = comment.get("body")
            if (
                isinstance(body, str)
                and marker in body
                and self._written_by(comment.get("user"), login)
                and is_valid_number(comment.get("id"))
            ):
                return comment["id"]
        return None

    def create_or_update_comment(
        self,
        issue_or_pr_number: int,
        body: str,
        marker: str = REVIEW_MARKER,
    ) -> int:
        """Post a comment idempotently: updates existing comment if found, else creates new."""
        self._require_number(issue_or_pr_number)
        formatted_body = body if marker in body else f"{marker}\n{body}"

        existing_id = self.find_existing_comment(issue_or_pr_number, marker)
        if existing_id:
            print(f"[Andromity CI] Updating existing comment ID {existing_id} in-place...")
            try:
                self._request(
                    f"issues/comments/{existing_id}",
                    method="PATCH",
                    data={"body": formatted_body},
                )
                return existing_id
            except GitHubAPIError as e:
                if e.status not in COMMENT_UPDATE_FALLBACK_STATUSES:
                    raise
                print(
                    f"[Andromity CI] Comment ID {existing_id} could not be updated (HTTP {e.status}); "
                    "creating a new comment instead."
                )
        print(f"[Andromity CI] Creating new comment on #{issue_or_pr_number}...")
        res = self._request(
            f"issues/{issue_or_pr_number}/comments",
            method="POST",
            data={"body": formatted_body},
        )
        created_id = res.get("id") if isinstance(res, dict) else None
        return created_id if is_valid_number(created_id) else 0

    @staticmethod
    def is_actor_authorized(author_association: object) -> bool:
        """Check if an author association is allowed to execute gated agent tasks."""
        return (
            isinstance(author_association, str)
            and author_association.isascii()
            and author_association.upper() in AUTHORIZED_ASSOCIATIONS
        )
