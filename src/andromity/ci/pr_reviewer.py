"""PR Reviewer Engine.

Analyzes unified diffs, detects bugs and security risks, and formats professional,
collapsible markdown reviews with native GitHub suggestion blocks.
"""

from __future__ import annotations

import os
import re
import sys
from typing import Any, Optional, Tuple

from andromity.ci.github_client import (
    COMMENT_CHAR_LIMIT,
    REVIEW_MARKER,
    normalize_base_url,
    normalize_repository,
)
from andromity.ci.log_safety import exception_text, redact_secrets, safe_log_text

DEFAULT_MODEL = "openrouter/deepseek/deepseek-v4.1-flash"
MAX_MODEL_DISPLAY = 120
TRUNCATION_NOTE = "\n\n*The review was shortened to fit GitHub's comment size limit.*"
CLOSER_ALLOWANCE = 128
MAX_DETAILS_CLOSERS = 10
PAYMENT_REQUIRED = 402


def _display_model(model: Any) -> str:
    """The model name as one inert line that cannot close an inline code span or form a link."""
    if not isinstance(model, str):
        return ""
    shown = safe_log_text(model, limit=MAX_MODEL_DISPLAY).replace("`", "'")
    return shown.replace("[", "(").replace("]", ")")


def review_footer(model: str = "") -> str:
    """Tell PR readers the review is AI output (EU AI Act Art. 50(1)) and which model wrote it."""
    shown_model = _display_model(model)
    model_note = f" using `{shown_model}`" if shown_model else ""
    return ("---\n<sub>AI-generated review by [Andromity](https://andromity.agenticmarket.dev), an AI coding agent"
            f"{model_note} • [Documentation](https://andromity.agenticmarket.dev/docs)</sub>")


SYSTEM_REVIEW_PROMPT = """You are Andromity, a senior code reviewer and security auditor.
Analyze the provided Pull Request git diff.

Format your review with extreme engineering discipline:
1. Start with an 'Overview & Key Findings' section (3 to 6 bullet points total).
2. Focus on:
   - Logic bugs, race conditions, edge cases, null dereferences
   - Security vulnerabilities (SQLi, command injection, unvalidated inputs)
   - Performance regressions
   - Missing test coverage
3. If proposing a code correction, use GitHub's native suggestion markdown format:
   ```suggestion
   <corrected line(s)>
   ```
4. Wrap detailed file-by-file feedback in collapsible HTML details tags:
   <details>
   <summary><strong>File: path/to/file.ext (Click to expand)</strong></summary>

   - Detailed observations...
   </details>
5. Keep tone objective, precise, and professional. Do NOT include generic filler or conversational greetings."""


_RUN_ID = re.compile(r"[0-9]{1,20}")

_FAILURES: Tuple[Tuple[Tuple[str, ...], str, str], ...] = (
    (
        ("ContextWindowExceededError",),
        "The pull request diff is too large for the context window of `{model}`.",
        "Set the `model` input to a model with a larger context window, or split the pull request into smaller ones.",
    ),
    (
        ("AuthenticationError", "PermissionDeniedError"),
        "The model provider did not accept the API key.",
        "Check the `api-key` secret: it must be set, valid, and allowed to use `{model}`.",
    ),
    (
        ("NotFoundError",),
        "The model provider does not recognize `{model}`.",
        "Check the `model` input for typos and confirm your provider offers this model.",
    ),
    (
        ("RateLimitError",),
        "The model provider is rate limiting requests.",
        "Wait a few minutes, then re-run the workflow.",
    ),
    (
        ("Timeout", "APIConnectionError", "ServiceUnavailableError", "InternalServerError", "BadGatewayError"),
        "The model provider could not be reached, did not answer in time, or is temporarily unavailable.",
        "Re-run the workflow. If it keeps failing, check the provider's status page.",
    ),
    (
        ("BadRequestError", "InvalidRequestError"),
        "The model provider rejected the request.",
        "Check that the `model` input (`{model}`) is a valid model identifier for your provider, "
        "including any provider prefix, then re-run the workflow.",
    ),
)
_GENERIC_FAILURE = (
    "The model provider returned an error.",
    "Re-run the workflow. If it keeps failing, open the workflow run log for details.",
)
_PAYMENT_FAILURE = (
    "The model provider reports that the account is out of credits or has reached a plan limit.",
    "Add credits to your provider account or check the provider plan and billing, then re-run the workflow.",
)
_EMPTY_ANSWER_FAILURE = (
    "The model returned an empty answer.",
    "Re-run the workflow, or set the `model` input to a different model.",
)


def _litellm_exception_types(names: Tuple[str, ...]) -> Tuple[type, ...]:
    try:
        from litellm import exceptions
    except Exception:
        return ()
    return tuple(found for found in (getattr(exceptions, name, None) for name in names) if isinstance(found, type))


def workflow_run_url() -> Optional[str]:
    """Link to the current workflow run, or None outside GitHub Actions."""
    server = normalize_base_url(os.environ.get("GITHUB_SERVER_URL", ""))
    repository = normalize_repository(os.environ.get("GITHUB_REPOSITORY", ""))
    run_id = os.environ.get("GITHUB_RUN_ID", "").strip()
    if server is None or repository is None or not _RUN_ID.fullmatch(run_id):
        return None
    return f"{server}/{repository}/actions/runs/{run_id}"


def _status_code(exc: BaseException) -> Optional[int]:
    try:
        code = getattr(exc, "status_code", None)
    except Exception:
        return None
    return code if isinstance(code, int) else None


def _failure_text(exc: BaseException, shown_model: str) -> Tuple[str, str]:
    if _status_code(exc) == PAYMENT_REQUIRED:
        return _PAYMENT_FAILURE
    for names, reason_template, remedy_template in _FAILURES:
        types = _litellm_exception_types(names)
        if types and isinstance(exc, types):
            return reason_template.format(model=shown_model), remedy_template.format(model=shown_model)
    return _GENERIC_FAILURE


def _notice(reason: str, remedy: str) -> str:
    lines = [
        "### Andromity Review Summary",
        f"- ⚠️ **Notice:** The review could not be generated. {reason}",
        f"- **What to do:** {remedy}",
    ]
    run_url = workflow_run_url()
    if run_url:
        lines.append(f"- Details are in the [workflow run log]({run_url}).")
    return "\n".join(lines) + f"\n\n{review_footer()}"


def failure_notice(exc: BaseException, model: str) -> str:
    """Review comment for a failed model call. Never contains the exception text."""
    return _notice(*_failure_text(exc, _display_model(model)))


def _open_block_closers(text: str) -> str:
    closers = "\n```" if len(re.findall(r"^\s*```", text, re.MULTILINE)) % 2 else ""
    open_details = text.count("<details>") - text.count("</details>")
    return closers + "\n</details>" * max(0, min(open_details, MAX_DETAILS_CLOSERS))


def _fit_review(review: str, footer: str) -> str:
    """Cut the review so the whole comment, marker and footer included, stays within GitHub's size limit."""
    budget = COMMENT_CHAR_LIMIT - len(REVIEW_MARKER) - len("\n") - len("\n\n") - len(footer)
    if len(review) <= budget:
        return review
    head = review[: budget - len(TRUNCATION_NOTE) - CLOSER_ALLOWANCE]
    last_line_end = head.rfind("\n")
    if last_line_end > 0:
        head = head[:last_line_end]
    return head.rstrip() + _open_block_closers(head) + TRUNCATION_NOTE


def generate_pr_review(
    diff_text: str,
    pr_title: str,
    pr_body: str,
    model: str = DEFAULT_MODEL,
    api_key: Optional[str] = None,
    custom_prompt: Optional[str] = None,
) -> str:
    """Generate structured markdown review for a git diff using LiteLLM."""
    if not diff_text.strip():
        return f"""### Overview & Key Findings
- **Status:** No changes detected in PR diff.

{review_footer()}"""

    # Truncate diff if extremely large to prevent context window overflow (>80K chars)
    max_chars = 80_000
    truncated = False
    if len(diff_text) > max_chars:
        diff_text = diff_text[:max_chars]
        truncated = True

    user_content = f"""Pull Request Title: {pr_title}
Pull Request Description:
{pr_body or 'No description provided.'}

Unified Git Diff:
```diff
{diff_text}
```"""
    if truncated:
        user_content += "\n\n*(Note: Diff truncated to 80,000 characters for token efficiency)*"

    if custom_prompt:
        user_content += f"\n\nMaintainer Instructions:\n{custom_prompt}"

    # Setup API key in environment for LiteLLM if provided
    if api_key:
        if "openrouter" in model.lower() or not os.environ.get("OPENROUTER_API_KEY"):
            os.environ["OPENROUTER_API_KEY"] = api_key
        if not os.environ.get("GEMINI_API_KEY"):
            os.environ["GEMINI_API_KEY"] = api_key

    try:
        import litellm

        # Enable silent mode for clean CI logs
        litellm.suppress_debug_info = True

        completion_kwargs = {
            "model": model,
            "messages": [
                {"role": "system", "content": SYSTEM_REVIEW_PROMPT},
                {"role": "user", "content": user_content},
            ],
            "temperature": 0.2,
        }
        resolved_key = api_key or os.environ.get("OPENROUTER_API_KEY") or os.environ.get("GEMINI_API_KEY")
        if resolved_key:
            completion_kwargs["api_key"] = resolved_key
        if model.startswith("openrouter/"):
            # Keeps OpenRouter's own ids, such as openrouter/free, whole.
            completion_kwargs["custom_llm_provider"] = "openrouter"

        response = litellm.completion(**completion_kwargs)
        review_content = response.choices[0].message.content

    except Exception as exc:
        print(
            f"[Andromity CI] Model execution error ({safe_log_text(type(exc).__name__)}): "
            f"{safe_log_text(exception_text(exc), api_key)}",
            file=sys.stderr,
        )
        return failure_notice(exc, model)

    if not isinstance(review_content, str) or not review_content.strip():
        print("[Andromity CI] The model returned an empty answer.", file=sys.stderr)
        return _notice(*_EMPTY_ANSWER_FAILURE)

    footer = review_footer(model)
    review = redact_secrets(review_content.strip(), api_key)
    return f"{_fit_review(review, footer)}\n\n{footer}"
