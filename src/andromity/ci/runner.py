"""Headless CLI Entrypoint for Andromity GitHub Action (`andromity-ci`).

Parses GitHub Actions runner context, posts the pull request review, and answers the
legacy task mode with a notice that coding tasks are unsupported.
"""

from __future__ import annotations

import json
import os
import sys
from typing import Any, Dict

from andromity.ci.github_client import (
    DEFAULT_API_URL,
    REVIEW_MARKER,
    GitHubClient,
    is_valid_number,
    normalize_base_url,
    normalize_repository,
)
from andromity.ci.log_safety import exception_text, safe_log_text
from andromity.ci.pr_reviewer import DEFAULT_MODEL, generate_pr_review
from andromity.ci.task_runner import execute_agent_task


def load_event_payload(event_path: str) -> Dict[str, Any]:
    """Load GitHub event JSON payload safely."""
    if not event_path or not os.path.exists(event_path):
        return {}
    try:
        with open(event_path, "r", encoding="utf-8") as f:
            payload = json.load(f)
    except Exception as e:
        print(
            f"[Andromity CI] Warning: Could not parse event payload at {safe_log_text(event_path)}: "
            f"{safe_log_text(exception_text(e))}",
            file=sys.stderr,
        )
        return {}
    if not isinstance(payload, dict):
        print("[Andromity CI] Warning: The event payload is not a JSON object; ignoring it.", file=sys.stderr)
        return {}
    return payload


def _mapping(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _text(value: Any, default: str = "") -> str:
    return value if isinstance(value, str) else default


def _env(name: str) -> str:
    return os.environ.get(name, "").strip()


def main() -> int:
    """Main execution function for andromity-ci CLI."""
    try:
        return _run()
    except Exception as e:
        secrets = (_env("INPUT_API_KEY"), _env("INPUT_GITHUB_TOKEN"))
        print(
            f"❌ Unexpected error ({safe_log_text(type(e).__name__)}): "
            f"{safe_log_text(exception_text(e), *secrets)}",
            file=sys.stderr,
        )
        return 1


def _run() -> int:
    print("=" * 60)
    print("🤖 Andromity GitHub Action Runner")
    print("=" * 60)

    api_key = _env("INPUT_API_KEY") or _env("OPENROUTER_API_KEY")
    github_token = _env("INPUT_GITHUB_TOKEN") or _env("GITHUB_TOKEN")

    def shown(value: Any) -> str:
        return safe_log_text(value, api_key, github_token)

    mode = os.environ.get("INPUT_MODE", "review").strip().lower()
    if mode not in ("review", "task"):
        print(f"❌ Invalid mode: '{shown(mode)}'. Must be 'review' or 'task'.", file=sys.stderr)
        return 1
    model = _env("INPUT_MODEL") or DEFAULT_MODEL
    custom_prompt = _env("INPUT_PROMPT")

    repository = _env("GITHUB_REPOSITORY")
    event_path = _env("GITHUB_EVENT_PATH")
    event_name = _env("GITHUB_EVENT_NAME").lower()
    api_url = _env("GITHUB_API_URL") or DEFAULT_API_URL

    api_key_display = "configured" if api_key else "not configured"
    print(f"📦 Repository: {shown(repository) or 'Local/Unknown'}")
    print(f"⚡ Mode: {shown(mode)}")
    print(f"🧠 Model: {shown(model)}")
    print(f"🔑 API Key: {api_key_display}")

    if not github_token:
        print("❌ Error: GITHUB_TOKEN or input.github-token is required to run Andromity CI.", file=sys.stderr)
        return 1

    if normalize_repository(repository) is None:
        print(
            "❌ Error: GITHUB_REPOSITORY must be set to 'owner/repo'. Run Andromity CI inside a GitHub Actions workflow.",
            file=sys.stderr,
        )
        return 1

    if normalize_base_url(api_url, allow_path=True) is None:
        print("❌ Error: GITHUB_API_URL is not a valid http(s) URL.", file=sys.stderr)
        return 1

    if not api_key:
        print("⚠️ Warning: No API key provided. LLM inference will fail unless OPENROUTER_API_KEY is set.", file=sys.stderr)

    payload = load_event_payload(event_path)
    client = GitHubClient(token=github_token, repository=repository, api_url=api_url)

    if mode == "review":
        if event_name == "issue_comment":
            association = _text(_mapping(payload.get("comment")).get("author_association"))
            if not GitHubClient.is_actor_authorized(association):
                print(
                    f"ℹ️ Skipping review: the comment author ({shown(association) or 'unknown'}) is not an "
                    "OWNER, MEMBER or COLLABORATOR.",
                    file=sys.stderr,
                )
                return 0

        pull_request = _mapping(payload.get("pull_request"))
        issue = _mapping(payload.get("issue"))
        if pull_request:
            pr_number = pull_request.get("number")
            pr_title = _text(pull_request.get("title"), "Pull Request")
            pr_body = _text(pull_request.get("body"))
        else:
            print("⚠️ Notice: Event is not a pull_request; checking if PR number was passed directly...")
            pr_number = issue.get("number") or payload.get("number")
            if not pr_number:
                print("ℹ️ No pull request found in event context. Skipping PR review.", file=sys.stderr)
                return 0
            pr_title = _text(issue.get("title"), "Pull Request")
            pr_body = _text(issue.get("body"))

        if not is_valid_number(pr_number):
            print(f"❌ Invalid or missing PR number: {shown(pr_number)}", file=sys.stderr)
            return 1

        print(f"🔍 Fetching diff for PR #{pr_number}: '{shown(pr_title)}'...")
        try:
            diff_text = client.get_pr_diff(pr_number)
        except Exception as e:
            print(f"❌ Failed to fetch PR diff: {shown(exception_text(e))}", file=sys.stderr)
            return 1

        print(f"📝 Analyzing diff ({len(diff_text)} chars) with {shown(model)}...")
        review_markdown = generate_pr_review(
            diff_text=diff_text,
            pr_title=pr_title,
            pr_body=pr_body,
            model=model,
            api_key=api_key,
            custom_prompt=custom_prompt,
        )

        print(f"💬 Posting review to PR #{pr_number}...")
        try:
            comment_id = client.create_or_update_comment(
                issue_or_pr_number=pr_number,
                body=review_markdown,
                marker=REVIEW_MARKER,
            )
            print(f"✅ Successfully posted/updated review comment (ID: {comment_id})!")
        except Exception as e:
            print(f"❌ Failed to post review comment: {shown(exception_text(e))}", file=sys.stderr)
            return 1

        return 0

    comment = _mapping(payload.get("comment"))
    comment_body = _text(comment.get("body")) or custom_prompt
    issue_number = _mapping(payload.get("issue")).get("number") or payload.get("number")
    author_assoc = _text(comment.get("author_association"), "NONE")

    cleaned_instruction = comment_body.replace("@andromity", "").strip()
    if not cleaned_instruction:
        print("ℹ️ No instruction found for Andromity task.", file=sys.stderr)
        return 0

    if not is_valid_number(issue_number):
        print("❌ Error: The event has no valid issue or pull request number to reply on.", file=sys.stderr)
        return 1

    try:
        success = execute_agent_task(
            instruction=cleaned_instruction,
            issue_number=issue_number,
            author_association=author_assoc,
            github_client=client,
            model=model,
            api_key=api_key,
        )
    except Exception as e:
        print(f"❌ Failed to post the task reply: {shown(exception_text(e))}", file=sys.stderr)
        return 1
    return 0 if success else 1


if __name__ == "__main__":
    sys.exit(main())
