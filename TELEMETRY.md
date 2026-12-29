# Telemetry

Andromity sends usage telemetry so we can see which clients, models and features people use, and where sessions fail. This page lists everything that is sent, how to turn it off, and what is never collected.

Telemetry is **on by default** and can be turned off at any time (see [Turning it off](#turning-it-off)). It never includes your code, prompts or files.

## How you are identified

On first run, Andromity creates a random ID and stores it in `.telemetry_uuid` in its config folder (`%APPDATA%\andromity` on Windows, `~/.andromity` elsewhere, or `ANDROMITY_CONFIG_DIR` if set). Every event carries this ID, so events from the same installation can be linked together.

The ID is not derived from your name, email, account, hostname or hardware. It is **pseudonymous, not anonymous**: it links your events to each other, but not to who you are. Deleting the file gives you a new ID the next time Andromity starts.

The first time the terminal app or `andromity run` sends telemetry, it shows a one-time notice explaining what is sent and how to turn it off. In VS Code, the extension follows VS Code's own telemetry setting.

## Where it goes

Events are sent over HTTPS to `telemetry.agenticmarket.dev`, a Cloudflare Worker whose source is in [`telemetry-worker/`](telemetry-worker/), and stored in a Cloudflare D1 database. The worker derives your **country** from Cloudflare's request metadata. Your IP address is used only for rate limiting and is never stored.

## What is sent

Every event includes the random ID, the client (`vscode`, `tui`, `cli` or `server`), your OS family (`windows`, `darwin` or `linux`) and the Andromity version.

| Event | When | Additional fields |
|---|---|---|
| `session_start` | A chat session starts | Session ID; provider and model name; whether the provider is local or cloud; reasoning effort setting; number of MCP tools enabled; active profile; session duration so far |
| `session_update` | After each request | Session ID; turn count; session duration |
| `session_end` | After each request, with the session's totals so far. The worker keeps one record per session, so the last one sent is the session's summary | Session ID; provider and model name; local or cloud; turn count; whether any request in the session had an error; session duration and a coarse duration bucket; counts of shell, file and web tool calls |
| `task_started`, `task_finished` | A request to the agent starts and finishes | Session ID; a random run ID; provider and model name; outcome (`completed`, `failed` or `cancelled`); active seconds; time to first response in milliseconds |
| `feature_use` | You use a feature (for example opening the waterfall) | Session ID when there is one; the feature's name only |

Session duration is the time from the session's first request to its latest one, counted from when the session was last opened.

Model and provider names are the identifiers you configured (for example `anthropic` and `claude-sonnet-4-6`). If a model is configured as the path of a model file (for example a `.gguf` or `.safetensors` file), only the file's name without its folder or extension is sent; any other path is sent as `local-path` and a URL as `url`. A known vendor's `~vendor/model-latest` name on OpenRouter, such as `~anthropic/claude-sonnet-latest`, is a model name and is sent without the `~`. A provider name that looks like a path, URL or hostname is sent as `unknown`. Values are length-limited and stripped to safe characters before sending, and anything that looks like an API key is removed.

Events that can't be sent right away wait in `.telemetry_outbox.json` in the config folder, for up to 7 days and at most 100 events, and are retried later. Events the worker refuses are dropped rather than retried.

### Pull requests from Changes Review

**Create pull request** in VS Code sends `feature_use` events whose names start with `pr_`, so we can see how far people get and which options they use. Each is a fixed name; none carries a repository, host name, branch, title, description, file name, reviewer, pull request number, link, secret or error text.

| Names | Sent when |
|---|---|
| `pr_form_opened`, `pr_form_closed`, `pr_submitted` | The form opens, closes without shipping, or is submitted |
| `pr_created`, `pr_updated`, `pr_host_page_opened`, `pr_pushed`, `pr_committed_only` | How it ended: a pull request opened, an existing one updated, another host's page opened, pushed only, or committed only |
| `pr_time_under_1m`, `pr_time_1_to_5m`, `pr_time_over_5m` | Time from opening the form to the pull request, in one of three buckets |
| `pr_host_github`, `pr_host_gitlab`, `pr_host_bitbucket`, `pr_host_azure`, `pr_host_gitea`, `pr_host_ghe`, `pr_host_other`, `pr_host_local`, `pr_host_none` | The kind of remote when the form opens |
| `pr_mode_*`, `pr_scope_turn`, `pr_scope_all`, `pr_opt_*` | What was chosen at submit, for example a new branch, starting from the latest main, attaching the receipt or not, a draft, reviewers, a template, or whether the drafted description was edited |
| `pr_check_*` | A check came up: high findings, a secret, a large change, staged files outside the selection, a sensitive file left out |
| `pr_github_*`, `pr_blocked_*`, `pr_receipt_unavailable` | Sign-in state, why the form couldn't start, or that no receipt could be attached |
| `pr_receipts_all_covered`, `pr_receipts_some_covered`, `pr_receipts_none_covered`, `pr_receipts_many_chats` | Whether the pushed files were all, partly or not changed with AI according to Andromity's records (for the AI change record), and whether those turns came from more than one chat. No file names or counts |
| `pr_fail_<step>`, `pr_err_<kind>`, `pr_cancelled_running` | Which step failed and a fixed category, such as `pr_err_push_rejected` |
| `pr_draft_ok`, `pr_draft_failed`, `pr_checks_changed`, `pr_sign_in`, `pr_sign_in_again`, `pr_sign_in_declined`, `pr_retry`, `pr_push_new_name`, `pr_switch_back`, `pr_open_link`, `pr_copy_link`, `pr_open_page`, `pr_publish`, `pr_reviewers_failed` | Drafting results and the buttons used after a step |

### Pull request reviews

**Review Pull Request** sends `feature_use` names starting with `pra_`: `pra_review_started`, `pra_review_posted`, `pra_review_no_prs`, `pra_review_diff_cut`, `pra_review_failed` and `pra_review_post_failed`. Like the `pr_` names, none carries a repository, pull request, author, review text or error text.

### Pull Requests and Issues view

**Pull Requests and Issues** sends `feature_use` names starting with `prv_`: `prv_opened`, `prv_tab_issues`, `prv_filter_foryou`, `prv_filter_all`, `prv_filter_assigned`, `prv_sort`, `prv_load_more`, `prv_open_item`, `prv_files`, `prv_open_github`, `prv_review`, `prv_ask`, `prv_tip_shown` and `prv_tip_opened` (the one-time tip that points at the view), `prv_fix` (a review finding was put in the chat box), `prv_auto_reviews` (the andromity.com link was opened), `prv_review_notice` and `prv_fix_review` (the notification about a new review was shown, or its Fix button was used), and on failure `prv_fail_` followed by one of `signedout`, `notfound`, `sso`, `oauth`, `ratelimit`, `offline`, `error`, `nogit`, `norepo`, `noremote`, `otherhost`, `airgap`, `review` or `ask`. None carries a repository, number, title, author, question or error text.

### Repository prompt

When a trusted folder has no Git repository, VS Code offers once to create one. It sends `repo_prompt_shown`, `repo_prompt_created` and `repo_prompt_declined`, never the folder path or any error text.

### Turn receipts

Receipts send `feature_use` names starting with `receipt_`, so we can see whether people notice and use them: `receipt_line_shown` (a receipt line appeared under an answer, once per session), `receipt_opened`, `receipt_opened_cmd` (opened with the **Andromity: Show Turn Receipt** command as well as counted in `receipt_opened`), `receipt_copy_text`, `receipt_copy_markdown`, `receipt_export_json` and `receipt_open_file`. Copying, saving and opening a file are counted only when they succeed. They also record that the "Was this receipt useful?" question was shown (`receipt_rating_shown`) and that someone chose **Don't ask again** (`receipt_rating_off`). Whether anyone answered, and which way, is not sent as usage telemetry: it is only in the answers stored apart from your telemetry ID (see below). None of these names carries receipt contents, file names, commands, an answer or a note.

### Home card

The chat's home view groups Recent Sessions, **This week** (your week with Andromity) and an **Activity** map as tabs in one card. It opens on Recent, and on This week only on the first view of a day with new results. It sends `feature_use` names starting with `week_card_`, so we can see whether people look at it, share it or switch it off: `week_card_shown` (the This week tab was shown, once per VS Code session), `week_card_slide_activity` (someone opened the Activity tab themselves; the automatic move is not counted), `week_card_share_opened`, `week_card_share_copied` and `week_card_share_saved` (copying or saving counts only when it worked), `week_card_hidden` (the card's **Hide stats** button), `week_card_enabled` and `week_card_disabled` (the setting in Personalisation), `week_card_rating_shown` and `week_card_rating_off` (the "Do you like this card?" question was shown, or **Don't ask again** was chosen). None of these names carries a number from the card, a project, a task title, a command or a file name.

The numbers on the card are built on your computer from Andromity's own records of your sessions and turn receipts, by code and not by a model, and are not sent anywhere. The share image holds numbers only: no code, prompts, file names or commands, and project names only if you tick **Show project names**. It is saved or copied only when you ask. With `andromity.home.weekCard` off, This week and Activity are hidden, Recent Sessions shows on its own as before, and nothing is read to build the stats.

## Feedback you send

**Send Feedback** in VS Code opens a box where you can write a note to the Andromity team. A note is sent only when you submit it, and only with the client, OS family and Andromity version. The worker also stores the country Cloudflare reports for the connection. A note is **not** linked to your telemetry ID, and the worker does not store your IP address. Anything that looks like an API key is removed before it is stored. The box also has an optional field for your email address. If you add it, it is stored with the note, and we use it only to contact you about your feedback and Andromity. When a note can't be sent and you open a GitHub issue instead, your email address is not copied with it.

Now and then, after a reply that went well, the chat asks **How's Andromity working for you?** Nothing is sent unless you pick an answer. Picking one sends your choice (Love it, It's OK or Not great), any of the listed annoyances you tick, the optional note and, if you add it, your email address, stored the same way as a note: with the client, OS family, version and country, not linked to your telemetry ID and without your IP address. Usage telemetry records only whether a check-in was shown, answered or dismissed, never your answer. **Don't ask again** on the card stops the check-in for good.

At the bottom of a receipt, the panel can ask **Was this receipt useful?** Picking **Useful** or **Not useful** sends only that answer (`[receipt up]` or `[receipt down]`), and you may then add a short note, sent as `[receipt note up]` or `[receipt note down]` followed by what you wrote. Both are stored like any other note: with the client, OS family, version and country, not linked to your telemetry ID and without your IP address. An answer counts only once it has been sent; if it could not be sent, the question stays so you can try again. **Skip** sends nothing more, and **Don't ask again** stops the question for good. It is shown at most five times until you answer; after an answer it returns only after you have opened a receipt ten more times, again at most five times, and never after your third answer. If Andromity can't save how often it has asked, it doesn't ask.

Notes, check-ins and receipt answers are sent whether or not telemetry is on, because you send each one yourself. Air-gap mode turns the feedback box, the check-in and the receipt question off. To delete a note you sent, email hello@agenticmarket.dev with the subject line `Feedback deletion` and roughly what it said and when.

Under the home card, **Do you like this card?** works the same way: picking the thumbs up or down sends only `[week up]` or `[week down]`, and an optional short note is sent as `[week note up]` or `[week note down]` followed by what you wrote. Nothing is sent until you click, an answer counts only once it has been sent, and **Don't ask again** stops the question for good. It appears under the This week and Activity tabs, never under Recent, and counts as shown only once the This week tab is seen. It is shown at most five times until you answer; after an answer it returns only after ten more sessions that showed the This week tab, again at most five times, and never after your third answer. It is not asked about a week with no results (no files changed, checks run, risky commands stopped or sensitive files kept private), or if Andromity can't save how often it has asked.

Card answers are sent whether or not telemetry is on, because you send each one yourself, and air-gap mode turns the card question off.

## Joining the waitlist

When the Andromity gateway's daily-limit error offers it, VS Code shows **Need more? Join the waitlist** on that error card. After that first offer, the Andromity provider card in onboarding and in Settings shows it too. It opens a short form in the chat, and nothing is sent until you press **Join the waitlist**. It sends the options you picked for what you would want and where you heard about Andromity, the optional notes you write, and the client, OS family and Andromity version. The worker also stores the country Cloudflare reports for the connection, and the UTC day you joined, not the time. You can add your email address so we can contact you. It is not stored in the waitlist entry: it is sent as a separate note, together with the options you picked, and handled like any feedback you send. An entry is not linked to your telemetry ID, and the worker does not store your IP address. Anything that looks like an API key or an email address is removed from the notes before they are stored. Usage telemetry records only that the offer was shown, never whether you opened the form or joined, and never your answers. Like a note, an entry is sent whether or not telemetry is on, because you send it yourself. Air-gap mode turns the waitlist off.

## What is never collected

- Prompts, responses, code, file contents, file names or paths
- API keys, tokens, environment variables or configuration values
- Your name, email, username, hostname or hardware identifiers
- Your IP address (used in transit for rate limiting, never stored)

## Turning it off

Any one of these stops all telemetry:

- Set `DO_NOT_TRACK=1` or `ANDROMITY_NO_TELEMETRY=1` in your environment.
- Turn off the telemetry setting in Andromity's settings, or set `telemetry = false` under `[default]` in `config.toml`. In VS Code this is also the `andromity.telemetry` setting.
- In VS Code, turning off VS Code's own telemetry setting also stops the extension's feature events.
- Air-gap mode blocks all telemetry and every other request to Andromity's servers.

Telemetry is also off automatically in CI environments.

With telemetry off, Andromity deletes any events still waiting to be sent instead of sending them. When telemetry is off, Andromity also stops fetching tips, news and command content from `telemetry.agenticmarket.dev`.

## Deleting your data

Email hello@agenticmarket.dev with the subject line `Telemetry deletion` and the contents of your `.telemetry_uuid` file. We delete every event linked to that ID.
