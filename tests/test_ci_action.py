"""Unit tests for Andromity GitHub Action CI Subsystem."""

import http.client
import json
import os
import tempfile
import unittest
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from andromity.ci import runner
from andromity.ci.github_client import (
    COMMENT_CHAR_LIMIT,
    COMMENTS_PER_PAGE,
    MAX_COMMENT_PAGES,
    GitHubAPIError,
    GitHubClient,
    REVIEW_MARKER,
    _SameOriginRedirectHandler,
)
from andromity.ci.pr_reviewer import (
    DEFAULT_MODEL,
    review_footer,
    generate_pr_review,
)
from andromity.ci.task_runner import CO_AUTHOR_TRAILER, execute_agent_task


class TestCIAction(unittest.TestCase):
    def test_default_model_is_openrouter_deepseek_flash(self):
        """Verify default model is OpenRouter DeepSeek Flash v4.1."""
        self.assertEqual(DEFAULT_MODEL, "openrouter/deepseek/deepseek-v4.1-flash")

    def test_co_author_trailer_format(self):
        """Verify co-author trailer links to andromity-bot GitHub account (ID 333054755)."""
        self.assertEqual(CO_AUTHOR_TRAILER, "Co-authored-by: Andromity <333054755+andromity-bot@users.noreply.github.com>")
        self.assertIn("andromity-bot@users.noreply.github.com", CO_AUTHOR_TRAILER)
        self.assertNotIn("Andromity AI", CO_AUTHOR_TRAILER)
        self.assertIn("Andromity", CO_AUTHOR_TRAILER)

    def test_actor_authorization(self):
        """Verify least-privilege maintainer gating."""
        self.assertTrue(GitHubClient.is_actor_authorized("OWNER"))
        self.assertTrue(GitHubClient.is_actor_authorized("MEMBER"))
        self.assertTrue(GitHubClient.is_actor_authorized("COLLABORATOR"))
        self.assertTrue(GitHubClient.is_actor_authorized("owner"))

        self.assertFalse(GitHubClient.is_actor_authorized("NONE"))
        self.assertFalse(GitHubClient.is_actor_authorized("FIRST_TIME_CONTRIBUTOR"))
        self.assertFalse(GitHubClient.is_actor_authorized("CONTRIBUTOR"))
        self.assertFalse(GitHubClient.is_actor_authorized(""))

    def test_create_or_update_comment_creates_new(self):
        """Verify GitHubClient issues POST when no existing review comment exists."""
        client = GitHubClient(token="fake-token", repository="agenticmarket/andromity")

        with patch.object(client, "find_existing_comment", return_value=None):
            with patch.object(client, "_request", return_value={"id": 12345}) as mock_req:
                res_id = client.create_or_update_comment(
                    issue_or_pr_number=42,
                    body="Review content",
                    marker=REVIEW_MARKER,
                )
                self.assertEqual(res_id, 12345)
                mock_req.assert_called_once()
                args, kwargs = mock_req.call_args
                self.assertEqual(args[0], "issues/42/comments")
                self.assertEqual(kwargs["method"], "POST")
                self.assertIn(REVIEW_MARKER, kwargs["data"]["body"])

    def test_create_or_update_comment_updates_in_place(self):
        """Verify GitHubClient issues PATCH on existing comment to avoid PR thread spam."""
        client = GitHubClient(token="fake-token", repository="agenticmarket/andromity")

        with patch.object(client, "find_existing_comment", return_value=98765):
            with patch.object(client, "_request", return_value={"id": 98765}) as mock_req:
                res_id = client.create_or_update_comment(
                    issue_or_pr_number=42,
                    body="Updated review content",
                    marker=REVIEW_MARKER,
                )
                self.assertEqual(res_id, 98765)
                mock_req.assert_called_once()
                args, kwargs = mock_req.call_args
                self.assertEqual(args[0], "issues/comments/98765")
                self.assertEqual(kwargs["method"], "PATCH")
                self.assertIn(REVIEW_MARKER, kwargs["data"]["body"])

    def test_pr_reviewer_empty_diff(self):
        """Verify empty diff is handled gracefully without triggering model inference."""
        result = generate_pr_review(
            diff_text="",
            pr_title="Empty PR",
            pr_body="No changes",
        )
        self.assertIn("No changes detected in PR diff", result)
        self.assertIn("andromity.agenticmarket.dev", result)

    def test_pr_reviewer_footer_attribution(self):
        """Verify review footer points to andromity.agenticmarket.dev and uses Andromity branding."""
        footer = review_footer(DEFAULT_MODEL)
        self.assertIn("https://andromity.agenticmarket.dev", footer)
        self.assertIn("https://andromity.agenticmarket.dev/docs", footer)
        self.assertIn("Andromity", footer)
        self.assertNotIn("Andromity AI", footer)

    def test_task_runner_blocks_unauthorized_actor(self):
        """Verify untrusted users cannot trigger arbitrary tasks."""
        mock_client = MagicMock()
        mock_client.is_actor_authorized.return_value = False

        success = execute_agent_task(
            instruction="rm -rf /",
            issue_number=10,
            author_association="NONE",
            github_client=mock_client,
        )
        self.assertFalse(success)
        mock_client.create_or_update_comment.assert_called_once()
        args, kwargs = mock_client.create_or_update_comment.call_args
        self.assertIn("Permission Denied", kwargs["body"])

    def test_task_runner_does_not_claim_or_commit_unsupported_work(self):
        client = MagicMock()
        client.is_actor_authorized.return_value = True
        with patch("subprocess.run") as git_run, patch("litellm.completion") as completion:
            self.assertFalse(execute_agent_task("Update README", 10, "OWNER", client))
        git_run.assert_not_called()
        completion.assert_not_called()
        body = client.create_or_update_comment.call_args.kwargs["body"]
        self.assertIn("task mode is unavailable", body)
        self.assertNotIn("finished processing", body)

    def test_list_comments_uses_per_page_100(self):
        """Verify comment listing requests 100 items per page to prevent missing previous comments."""
        client = GitHubClient(token="fake-token", repository="agenticmarket/andromity")
        with patch.object(client, "_request", return_value=[]) as mock_req:
            client.list_comments(issue_or_pr_number=99)
            mock_req.assert_called_once_with("issues/99/comments?per_page=100", method="GET")

    def test_models_catalog_has_deepseek_flash_v4_1(self):
        """Verify OpenRouter models catalog includes deepseek-v4.1-flash."""
        from andromity.core.models import MODEL_CATALOG
        openrouter_models = MODEL_CATALOG.get("openrouter", {}).get("models", [])
        model_ids = [m["id"] for m in openrouter_models]
        self.assertIn("deepseek/deepseek-v4.1-flash", model_ids)

    def test_action_yml_declares_github_action_path(self):
        """Verify action.yml references github.action_path for third-party composite runs."""
        with open("action.yml", "r", encoding="utf-8") as f:
            content = f.read()
        self.assertIn("${{ github.action_path }}", content)
        self.assertIn("openrouter/deepseek/deepseek-v4.1-flash", content)

    def test_github_client_rejects_empty_token(self):
        """Verify constructor rejects empty or whitespace tokens."""
        with self.assertRaises(ValueError):
            GitHubClient(token="", repository="owner/repo")
        with self.assertRaises(ValueError):
            GitHubClient(token="   ", repository="owner/repo")

    def test_github_client_rejects_empty_repository(self):
        """Verify constructor rejects empty or whitespace repository."""
        with self.assertRaises(ValueError):
            GitHubClient(token="valid-token", repository="")

    def test_instruction_sanitization(self):
        """Verify instruction sanitization strips newlines, control chars, and caps length."""
        from andromity.ci.task_runner import _sanitize_instruction
        # Newlines should be replaced with spaces
        self.assertNotIn("\n", _sanitize_instruction("line1\nline2\rline3"))
        # Backticks should be replaced with single quotes
        self.assertNotIn("`", _sanitize_instruction("run `rm -rf /`"))
        # Long instructions should be truncated
        long_input = "a" * 300
        result = _sanitize_instruction(long_input)
        self.assertLessEqual(len(result), 204)  # 200 + "..."
        self.assertTrue(result.endswith("..."))

    def test_review_marker_is_html_comment(self):
        """Verify review marker is a valid HTML comment that won't render visibly."""
        self.assertTrue(REVIEW_MARKER.startswith("<!--"))
        self.assertTrue(REVIEW_MARKER.endswith("-->"))


class FakeHttpResponse:
    def __init__(self, body: bytes) -> None:
        self.body = body

    def read(self, size: int = -1) -> bytes:
        return self.body

    def __enter__(self) -> "FakeHttpResponse":
        return self

    def __exit__(self, *exc: object) -> bool:
        return False


def model_response(content):
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))])


class TestCIActionHardening(unittest.TestCase):
    def run_main(self, event_name, payload, **env):
        client = MagicMock()
        client.get_pr_diff.return_value = "diff --git a/a b/a\n+1\n"
        client.create_or_update_comment.return_value = 5
        constructor = MagicMock(return_value=client)
        constructor.is_actor_authorized = GitHubClient.is_actor_authorized
        with tempfile.TemporaryDirectory() as tmp:
            event = Path(tmp) / "event.json"
            event.write_text(json.dumps(payload), encoding="utf-8")
            values = {
                "INPUT_API_KEY": "test-key-value",
                "INPUT_GITHUB_TOKEN": "test-token-value",
                "INPUT_MODE": "review",
                "GITHUB_REPOSITORY": "octo/repo",
                "GITHUB_EVENT_PATH": str(event),
                "GITHUB_EVENT_NAME": event_name,
                "GITHUB_API_URL": "",
            }
            values.update(env)
            with patch.dict(os.environ, values), patch.object(runner, "GitHubClient", constructor), patch.object(
                runner, "generate_pr_review", return_value="review text"
            ):
                code = runner.main()
        return code, client, constructor

    @staticmethod
    def comment_event(association):
        return {
            "issue": {"number": 4, "title": "t", "body": "b"},
            "comment": {"body": "@andromity review", "author_association": association},
        }

    def test_issue_comment_review_requires_a_maintainer_comment_author(self):
        for association in ("NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", None, 7):
            with self.subTest(association=association):
                code, client, _ = self.run_main("issue_comment", self.comment_event(association))
                self.assertEqual(code, 0)
                client.get_pr_diff.assert_not_called()
                client.create_or_update_comment.assert_not_called()
        for association in ("OWNER", "MEMBER", "COLLABORATOR"):
            with self.subTest(association=association):
                code, client, _ = self.run_main("issue_comment", self.comment_event(association))
                self.assertEqual(code, 0)
                client.get_pr_diff.assert_called_once_with(4)
                client.create_or_update_comment.assert_called_once()

    def test_pull_request_review_is_not_gated_by_a_comment_author(self):
        payload = {"pull_request": {"number": 9, "title": "t", "body": "b"}}
        code, client, _ = self.run_main("pull_request", payload)
        self.assertEqual(code, 0)
        client.get_pr_diff.assert_called_once_with(9)

    def test_invalid_api_url_is_refused_before_a_client_is_built(self):
        payload = {"pull_request": {"number": 9, "title": "t", "body": "b"}}
        for api_url in ("https://evil.example/../x", "ftp://ghe.example", "https://ghe.example:0", "https://a b"):
            with self.subTest(api_url=api_url):
                code, _, constructor = self.run_main("pull_request", payload, GITHUB_API_URL=api_url)
                self.assertEqual(code, 1)
                constructor.assert_not_called()

    def test_enterprise_api_url_prefixes_every_request(self):
        client = GitHubClient(token="fake-token", repository="octo/repo", api_url="https://ghe.example.com/api/v3/")
        seen = []

        def fake_urlopen(request, timeout=None):
            seen.append(request.full_url)
            return FakeHttpResponse(b"diff")

        with patch.object(urllib.request, "urlopen", fake_urlopen):
            self.assertEqual(client.get_pr_diff(3), "diff")
        self.assertEqual(seen, ["https://ghe.example.com/api/v3/repos/octo/repo/pulls/3"])

    def test_api_url_must_be_a_plain_http_url(self):
        for api_url in ("", "ftp://x.example", "https://x.example/../y", "https://x.example?a=1", "https://u:p@x.example", None):
            with self.subTest(api_url=api_url), self.assertRaises(ValueError):
                GitHubClient(token="fake-token", repository="octo/repo", api_url=api_url)

    @staticmethod
    def comment(comment_id, login, account_type, body=REVIEW_MARKER):
        return {"id": comment_id, "body": body, "user": {"login": login, "type": account_type}}

    def find_with_refused_user_lookup(self, comments):
        client = GitHubClient(token="fake-token", repository="octo/repo")
        with patch.object(client, "_send", side_effect=RuntimeError("refused")), patch.object(
            client, "_request", return_value=comments
        ):
            return client.find_existing_comment(7)

    def test_actions_bot_comment_is_updated_when_the_user_lookup_is_refused(self):
        comments = [
            self.comment(1, "mallory", "User"),
            self.comment(2, "github-actions[bot]", "Bot"),
        ]
        self.assertEqual(self.find_with_refused_user_lookup(comments), 2)

    def test_app_bot_comment_is_updated_when_the_user_lookup_is_refused(self):
        comments = [
            self.comment(1, "mallory", "User"),
            self.comment(2, "andromity-review[bot]", "Bot"),
        ]
        self.assertEqual(self.find_with_refused_user_lookup(comments), 2)

    def test_user_typed_marker_comment_is_ignored_when_the_user_lookup_is_refused(self):
        comments = [
            self.comment(1, "mallory", "User"),
            self.comment(2, "github-actions[bot]", "User"),
            self.comment(3, "organization", "Organization"),
            {"id": 4, "body": REVIEW_MARKER, "user": {"login": "github-actions[bot]"}},
        ]
        self.assertIsNone(self.find_with_refused_user_lookup(comments))

    def test_bot_comment_is_not_adopted_when_the_token_has_a_user_login(self):
        client = GitHubClient(token="fake-token", repository="octo/repo")
        comments = [
            self.comment(1, "github-actions[bot]", "Bot"),
            self.comment(2, "alice", "User"),
            self.comment(3, "alice", "User", body="no marker"),
        ]
        with patch.object(client, "_send", return_value={"login": "Alice"}), patch.object(
            client, "_request", return_value=comments
        ):
            self.assertEqual(client.find_existing_comment(7), 2)

    def test_marker_comments_without_a_usable_author_are_ignored(self):
        comments = [
            None,
            "text",
            {"id": 1, "body": REVIEW_MARKER},
            {"id": 2, "body": REVIEW_MARKER, "user": None},
            self.comment(3, None, "Bot"),
            self.comment(4, "github-actions[bot]", "Bot", body=None),
            self.comment(True, "github-actions[bot]", "Bot"),
        ]
        self.assertIsNone(self.find_with_refused_user_lookup(comments))

    def update_client(self, patch_error):
        client = GitHubClient(token="fake-token", repository="octo/repo")
        outcomes = [patch_error, {"id": 55}]
        return client, patch.object(client, "find_existing_comment", return_value=98), patch.object(
            client, "_request", side_effect=outcomes
        )

    def test_refused_update_falls_back_to_a_new_comment(self):
        for status in (403, 404):
            with self.subTest(status=status):
                client, find, request = self.update_client(GitHubAPIError(status, f"GitHub API Error {status}: no"))
                with find, request as mock_request:
                    self.assertEqual(client.create_or_update_comment(7, "review"), 55)
                methods = [(call.args[0], call.kwargs["method"]) for call in mock_request.call_args_list]
                self.assertEqual(methods, [("issues/comments/98", "PATCH"), ("issues/7/comments", "POST")])

    def test_other_update_failures_still_fail(self):
        for error in (GitHubAPIError(422, "GitHub API Error 422: bad"), GitHubAPIError(500, "x"), RuntimeError("net")):
            with self.subTest(error=error):
                client, find, request = self.update_client(error)
                with find, request as mock_request, self.assertRaises(RuntimeError):
                    client.create_or_update_comment(7, "review")
                self.assertEqual(mock_request.call_count, 1)

    def test_new_comment_failure_after_refused_update_is_raised(self):
        client = GitHubClient(token="fake-token", repository="octo/repo")
        errors = [GitHubAPIError(403, "GitHub API Error 403: no"), GitHubAPIError(403, "GitHub API Error 403: no")]
        with patch.object(client, "find_existing_comment", return_value=98), patch.object(
            client, "_request", side_effect=errors
        ), self.assertRaises(GitHubAPIError):
            client.create_or_update_comment(7, "review")

    def test_comment_listing_follows_pages_up_to_a_bound(self):
        client = GitHubClient(token="fake-token", repository="octo/repo")
        page = [{"id": 1, "body": "x", "user": {"login": "u"}}] * COMMENTS_PER_PAGE
        with patch.object(client, "_request", return_value=page) as request:
            comments = client.list_comments(5)
        self.assertEqual(request.call_count, MAX_COMMENT_PAGES)
        self.assertEqual(len(comments), COMMENTS_PER_PAGE * MAX_COMMENT_PAGES)
        self.assertEqual(request.call_args_list[1].args[0], "issues/5/comments?per_page=100&page=2")

    def test_numbers_that_could_alter_an_api_path_are_refused(self):
        client = GitHubClient(token="fake-token", repository="octo/repo")
        with patch.object(client, "_request") as request:
            for number in (0, -1, True, "7", "7/../user", 7.0, None):
                with self.subTest(number=number):
                    with self.assertRaises(ValueError):
                        client.get_pr_diff(number)
                    with self.assertRaises(ValueError):
                        client.create_or_update_comment(number, "body")
        request.assert_not_called()

    def test_redirects_keep_authorization_only_within_one_origin(self):
        handler = _SameOriginRedirectHandler()
        cases = {
            "https://api.github.com/a": ("https://api.github.com/b", True),
            "https://api.github.com/c": ("https://other.example/b", False),
            "https://api.github.com/d": ("http://api.github.com/b", False),
            "https://api.github.com/e": ("https://api.github.com:8443/b", False),
        }
        for url, (target, keeps) in cases.items():
            with self.subTest(target=target):
                request = urllib.request.Request(url, headers={"Authorization": "Bearer t"})
                redirected = handler.redirect_request(request, None, 302, "Found", http.client.HTTPMessage(), target)
                self.assertEqual(redirected.has_header("Authorization"), keeps)

    def test_oversized_review_keeps_its_footer_and_fits_in_one_comment(self):
        response = model_response("finding\n" * 20_000)
        with patch("litellm.completion", return_value=response):
            review = generate_pr_review("diff --git a/a b/a\n+1\n", "t", "b", model=DEFAULT_MODEL)
        self.assertLessEqual(len(f"{REVIEW_MARKER}\n{review}"), COMMENT_CHAR_LIMIT)
        self.assertTrue(review.endswith(review_footer(DEFAULT_MODEL)))
        self.assertIn("shortened", review)

    def test_review_closes_blocks_left_open_by_the_cut(self):
        response = model_response("<details>\n```\n" + "code\n" * 20_000)
        with patch("litellm.completion", return_value=response):
            review = generate_pr_review("diff --git a/a b/a\n+1\n", "t", "b", model=DEFAULT_MODEL)
        before_note = review.split("*The review was shortened")[0]
        self.assertEqual(before_note.count("```") % 2, 0)
        self.assertEqual(before_note.count("<details>"), before_note.count("</details>"))


if __name__ == "__main__":
    unittest.main()

