"""Legacy task mode entry point.

The Action reviews pull requests only; this module replies that coding tasks are unsupported.
"""

from __future__ import annotations

import sys
from typing import Optional

from andromity.ci.github_client import GitHubClient, is_valid_number
from andromity.ci.log_safety import safe_log_text

CO_AUTHOR_TRAILER = "Co-authored-by: Andromity <333054755+andromity-bot@users.noreply.github.com>"


def _sanitize_instruction(instruction: str, max_len: int = 200) -> str:
    """Sanitize user instruction for safe use in commit messages and logs."""
    return safe_log_text(instruction.replace("`", "'"), limit=max_len)


def execute_agent_task(
    instruction: str,
    issue_number: int,
    author_association: str,
    github_client: GitHubClient,
    model: str = "openrouter/deepseek/deepseek-v4.1-flash",
    api_key: Optional[str] = None,
) -> bool:
    """Reject unsupported task execution without mutating the workspace."""
    if not is_valid_number(issue_number):
        print("[Andromity CI] Refusing task: there is no valid issue or pull request number to reply on.", file=sys.stderr)
        return False

    if not github_client.is_actor_authorized(author_association):
        print(
            f"[Andromity CI] Refusing execution: Author association '{safe_log_text(author_association, api_key)}' "
            f"is not an OWNER, MEMBER, or COLLABORATOR.",
            file=sys.stderr,
        )
        github_client.create_or_update_comment(
            issue_number,
            body=(
                "⚠️ **Permission Denied:** Only repository maintainers (Owner, Member, or Collaborator) "
                "can trigger Andromity, to prevent unauthorized API quota consumption. This Action "
                "reviews pull requests; it does not execute coding tasks.\n\n"
                "--- \n<sub>Powered by [Andromity](https://andromity.agenticmarket.dev)</sub>"
            ),
            marker=f"<!-- andromity-task-perm-{issue_number} -->",
        )
        return False

    print(f"[Andromity CI] Authorized maintainer triggered task: '{_sanitize_instruction(instruction)}'")

    github_client.create_or_update_comment(
        issue_number,
        body=(
            "Andromity task mode is unavailable: this Action supports PR reviews, "
            "but does not execute coding tasks or create pull requests. No files "
            "were changed and no model tokens were spent."
        ),
        marker=f"<!-- andromity-task-status-{issue_number} -->",
    )
    return False
