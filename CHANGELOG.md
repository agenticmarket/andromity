# Changelog

All notable changes to Andromity are tracked here. We follow semantic versioning.

## [Unreleased]

## [0.2.31] — 2026-12-29

### Security
- **Network mode sends nothing before sign-in.** When the engine runs in network mode (`--port`, off by default), a program that connected without the daemon token received events meant for the signed-in client: start commands and addresses of MCP servers (since 0.2.27), command lines of background processes (since 0.2.15) and messages between sessions (since 0.2.8). Its connection alone also started the configured MCP servers. Now nothing is started, listened to or sent until the token is accepted. If you used network mode and wrote a key into an MCP server's command, arguments or address, replace that key. The VS Code extension's normal mode, the terminal app and the GitHub Action are not affected.
- **Signing in to network mode has limits:** 30 seconds, 1 MB for one line, and 32 connections waiting at a time, of which the longest-waiting one makes room. Signed-in clients keep their limits.

### Changed
- **In network mode, work that needs a connected client ends when that client disconnects.** Its scheduled jobs wait until a client asks for that project's scheduled tasks again, as VS Code does when it connects (a job that is running finishes), and a turn that waits for an approval is cancelled. Other running turns still finish.

### Fixed
- **Network mode on Windows keeps listening** when connections are cut off before they are accepted. Three of them were enough to stop it.
- **A disconnected client leaves nothing behind in network mode.** Before, every past connection kept receiving events and could start automatic turns until the engine was restarted.

## [0.2.30] — 2026-12-26

### Added
- **Leave your email with feedback if you want an answer (VS Code).** Send Feedback, the "How's Andromity working for you?" card and the waitlist form have an optional email field. Nothing is sent unless you type it and press send, it is never copied into a GitHub issue, and it is used only to contact you about your feedback and Andromity. See [TELEMETRY.md](TELEMETRY.md).
- **Andromity's AI code review in About (VS Code).** Settings → About & Diagnostics and `/about` link [andromity.com](https://andromity.com), a separate, hosted app that reviews pull requests on GitHub. It is free in beta.

## [0.2.29] — 2026-12-25

### Added
- **A notification when a review arrives (VS Code).** When someone reviews the open pull request of the branch you have checked out, VS Code shows it once, for example "Review finished on pull request #12: 2 High, 1 Medium". It works with any reviewer, human or bot, and shows High, Medium or Low only when the review uses those words itself. **Show** opens the pull request. GitHub is checked slowly, only while you are already signed in to GitHub in VS Code and the window has focus, and never in air-gap mode. Turn it off with `andromity.pullRequest.reviewNotifications`.
- **Fix with Andromity (VS Code).** The notification and the open review threads in Pull Requests and Issues have a button that puts the findings into the box of a blank chat. Nothing runs until you read it and send it. Review text is cleaned and marked as a quote, and your permission mode and folder trust stay as they are.

### Changed
- **Only OpenRouter models that can run the agent are listed.** Models that work only in batches and models without tool support always failed in Andromity, so the list leaves them out.
- **Built-in model names are up to date.** OpenRouter and Groq models that no longer exist are replaced, on OpenRouter by names such as `~anthropic/claude-sonnet-latest` that follow the newest version.
- **`@skill` in a quoted line (`> ...`) no longer attaches the skill.** A quote is someone else's text, not a request.

### Fixed
- **OpenRouter's `~vendor/model-latest`, `openrouter/free` and `openrouter/auto` work.** Part of the name was cut off before the request was sent, so every request failed. Groq's `groq/compound` models and the GitHub Action had the same problem. A saved name that lost its `~` is repaired.
- **DeepSeek's thinking models no longer refuse a chat after a tool call.** DeepSeek wants the reasoning of earlier answers sent back; Andromity now does that, for DeepSeek only.
- **Failed requests say what went wrong and what to do next.** "Turn Interrupted" covered many causes. There are now separate messages for a provider's privacy settings that exclude a model, a model that can't use tools, a region that isn't served, a request the provider rejected, an answer that was cut off, a connection lost in the middle of an answer, and a retired model. A request without a saved key says so, instead of saying the key was rejected, and an error passed on by OpenRouter shows the words of the model's host.
- **Searching one file finds its matches with every search tool**, and results show file names with accents, spaces or colons as they are.

### Security
- **Search and file listing stay inside the project.** Links in a repository, including Windows junctions, are followed only when they lead to a regular file inside the project, whichever search tool is used. `list_dir` marks a link that leaves the project as not followed. Sensitive files are kept out of the results whatever their folder is called.

## [0.2.28] — 2026-11-27

### Added
- **"Your week with Andromity" on the chat's home view (VS Code).** Recent Sessions, **This week** and **Activity** become tabs in one card. It opens on Recent, and on This week only on the first view of a day with new results. This week sums the last seven days from turn receipts, written by code and never by the model: files changed and lines added and removed, tests that ended green, agent time, plans you approved, risky commands that were stopped, sensitive files kept private, and your biggest task. A test run counts as green only when the command's exit status is the test's own (`pytest || true` or `pytest | tee log` is "result unknown"), agent time counts work in parallel sessions once, and a sensitive file counts once however often it was asked for. Titles are shown with secrets masked. When it opens on This week, it moves to the Activity map (the same squares and colours as the Usage tab) once after a few seconds. A week without file changes says so instead of showing zeros, and new people see "Your first week starts here". **Share my week** makes a numbers-only image (square, X or Story sizes) to save or copy; project names appear only if you tick the box. The Usage tab gets the same image as a new card, **This week's work**. **Hide stats** or the switch under Personalisation (`andromity.home.weekCard`) turns This week and Activity off; Recent Sessions then shows on its own and nothing is read to build the stats. A quiet "Do you like this card?" question appears under This week and Activity when there are results, is sent only when you click, and never in air-gap mode.
- **`usage.week` engine call.** Returns the last seven days (local time) of receipt-based totals and 18 weeks of daily activity. It reads only stored sessions, runs off the event loop, is cached until a session changes, and is bounded in sessions, turns and time. A result cut short by a bound or a failed read says so (`truncated`) and is not cached.
- **Copy or download a plan as Markdown (VS Code).** Two buttons in the Plan tab's header copy the plan to the clipboard or save it as a `.md` file.
- **Create a Git repository when you choose to.** In a trusted folder without a repository, VS Code offers once to create one so undo can restore files: **Create repository** runs `git init` and commits the folder's current files as a starting point, and **Don't ask again** remembers the folder. The terminal app shows a note and adds `/git-init`. Andromity never creates a repository in your home folder, a folder that holds it, or a drive root, and removes what it made if Git fails part way.
- **Allowed commands by risk (VS Code).** Settings → Trust & Security labels each always-allowed command by what it can do: runs code, project scripts, may change files, read-only, or never auto-runs (an entry with shell syntax that can never match). Group the list by tool or risk, filter it, and remove a whole group after a confirm click. `config.get` returns the same labels as `allowed_command_info`.

### Changed
- **Andromity no longer creates a Git repository on its own.** Before, the first turn in a trusted folder without one ran `git init`, wrote a `.gitignore` and committed every file. Now it asks first (see above); until then undo restores the conversation but not files.
- **`.andromity/` is kept out of Git without touching your `.gitignore`.** In a folder that has a repository, Andromity adds `.andromity/` to the repository's own `.git/info/exclude`, which is never committed, and undo snapshots never include it.
- **Installing a package the model names asks first.** An allowed `npm install`, `pip install`, `uv add` or similar runs as written; adding a package name to it asks, because installing runs the package's scripts.

### Fixed
- **Editing files works without Git.** With no `git` program, or one that can't start, every file write and edit failed with "Bad git executable". Edits now work; undo snapshots, Changes Review, receipt diffs and pull requests say Git is needed, `system.info` reports `git_available`, and VS Code and the terminal app warn once with a link to install Git.
- **Large workspaces no longer freeze the engine** while Changes Review or the side panel lists changed files. Git status and diff paths were resolved one by one on the engine's main loop; this now runs in the background.
- **The GitHub Action's description no longer promises coding tasks.** It reviews pull requests; task mode only replies that tasks aren't supported.
- **A failed review no longer posts the provider's raw error.** The comment names the cause (key not accepted, unknown model, rate limit, out of credits, diff too large for the model, provider unreachable) with what to do, and links to the run's log.
- **Long reviews are shortened to fit GitHub's comment limit**, an empty model answer posts a notice instead of replacing the previous review, and the Action finds its comment after the first 100 comments.

### Security
- **Allowed commands that run other programs auto-approve only as written.** In TRUST mode, an `allowed_commands` entry for a program that runs its arguments let the model append anything after it. Now it needs the exact text, as `python` and `bash` already did: versioned and suffixed interpreters (`python3.11`, `python3.13t`, `pythonw`), other interpreters and shells, wrappers (`time`, `watch`, `strace`, `nsenter` and others), `sed`, PowerShell cmdlets that run or load code (`iex`, `Start-Process`, `Import-Module`), Windows programs that execute their arguments (`mshta`, `rundll32`, `certutil`, `wsl` and others), launchers and environment managers (`explorer`, `xdg-open`, `conda`, `nix`), package runners (`npx`, `uvx`, `bunx`) and sub-commands that run or install a package (`npm exec`, `npm init`, `pnpm dlx`, `yarn dlx`, `uv run`, `poetry run`), including npm's abbreviations (`npm exe`), options in front of them (`npm -w app exec`) and `NAME=value` prefixes.
- **An allowed command can't read secrets or leave the project through its arguments.** Extra arguments are refused when they name a sensitive file through a git revision (`git show HEAD:.env`), a PowerShell drive (`env:`, `HKCU:`), a PowerShell `-Path:` value or comma list, a findstr `-f:`/`-d:` switch or a value glued to a short option (`grep -f.env`); when they search recursively (`grep -r` in any spelling, `diff -r`, `findstr /s` or `-s`) or include hidden and ignored files (`rg --hidden`, `-uu`); and when they run a program or point a runner at another control file: git options in any abbreviation (`--upload-p`, `--exe`, `rebase -x`, `clone -u`), npm, pytest, tar, make and other runner options (`--script-sh`, `npm -C`, `pytest -c` and `@file`, `make -f`), `git bisect`, `difftool` and `filter-branch`. Writing `.npmrc`, `.yarnrc`, `.yarnrc.yml` or `.pnpmfile.cjs` asks first, like `package.json`.
- **The first commit of a repository Andromity creates holds only the folder's own, non-secret files.** It leaves out every file the tool policy keeps from the model (`.env`, keys, credentials), `.andromity/`, and anything reached through a link or junction that leads outside the folder.
- **The Action's review comment can't be hijacked or blocked.** It only updates a comment it wrote, and posts a new one if an update is refused.
- **Text from pull requests, providers and GitHub is cleaned before it reaches the Action log**, so it can't forge workflow commands or terminal output, and API keys and tokens are masked in encoded forms too.
- **A review started from a comment needs an owner, member or collaborator**, so others can't spend the model key.
- **The GitHub token is never sent to another host on a redirect.** GitHub Enterprise Server works through `GITHUB_API_URL`.

## [0.2.27] — 2026-11-11

### Added
- **Search the Andromity Hub (VS Code).** A search box at the top of the Hub's sidebar finds sections, settings, models, MCP servers, skills and anything else the Hub lists, and tolerates typos. Enter or a click opens the match and highlights it. `/` or Ctrl+F (Cmd+F) jumps to the box.
- **Actions in the full-screen chat tab (VS Code).** The chat opened as an editor tab now has a rail on the left with New Session, Sessions History, Changes Review, Pull Requests and Issues, File Diffs and Settings, and a More menu for Setup Check, Restart Engine, Compact, Undo and Welcome. It expands to show labels and remembers the choice.
- **"Was this receipt useful?" (VS Code).** After a turn receipt shows, a quiet strip asks whether it helped, with an optional note and a Don't ask again button. Answers are sent anonymously and kept apart from the telemetry ID; the question appears at most a few times and never in air-gap mode. Usage telemetry now also counts receipt actions (shown, opened, copied, saved, file opened) by fixed feature names, as listed in TELEMETRY.md.
- **Reasoning effort for custom OpenAI-compatible connections.** A custom connection can declare the effort levels its endpoint supports (`reasoning_efforts` in config.toml, or the new field in the connection form), and the effort picker then offers them and sends `reasoning_effort` with each request. Thanks to Nikunj Maheshwari (#19).
- **A new effort picker (VS Code).** A stepped rail shows only the levels the model supports, with an Auto switch and a short hint per level.
- **Slow-request and freeze logging.** The engine logs requests that take 5 seconds or more, and when its event loop is blocked for 2 seconds or more it logs the code that was running, so a slow start can be diagnosed from the Andromity output.

### Changed
- **Long turns pause and ask instead of stopping.** After 200 tool rounds (was 60), Andromity asks "Keep going?"; Keep going grants another 200 rounds, and sending a new message also continues. Stop here, no answer, or a headless `andromity run` stops the turn as before. `max_tool_rounds` in config.toml still sets the number.
- **Claude shows its thinking as it happens.** Claude 5 models think without returning any text by default. Andromity now asks for the summarized thinking, so the thinking block fills in while the model works, at the same token cost.
- **Models that keep their reasoning hidden are given time to think.** Requests whose reasoning can't stream (such as OpenAI reasoning models) may stay silent for longer before Andromity treats them as stalled: 2 minutes at low effort up to 15 minutes at the highest, and such a stall is not retried. While a reply hasn't started, the chat says the model is thinking and, after 30 seconds, that some models don't show their reasoning.
- **Prompt caching for Anthropic.** The system prompt and the newest message are marked as cache points, so long sessions reuse the earlier conversation instead of sending it at full price every step, and replies start sooner. Cache writes are priced in the cost display.
- **The Ollama notice appears once (VS Code)**, says whether the model runs on this computer or on Ollama's cloud, never switches you to a cloud model on its own, and no longer replaces a model you chose.
- **Model picker (VS Code):** each model shows its full name, provider, id and price on hover, and the price badge gives way to the name.

### Fixed
- **Tool calls to a remote MCP server no longer hang when its connection drops**, for example when its sign-in expires mid-call. The call now ends at once with an error saying the result is unknown and that the server needs to be reconnected or signed in again, instead of staying "running" even after you sign in.
- **The engine no longer freezes for seconds on the first launch after a restart.** Starting a remote MCP server loaded the MCP library on the engine's main thread, which from a cold disk could block every request for 8 seconds or more. It now loads in the background, as does the library used to refresh an expired MCP sign-in. If the MCP library can't be loaded at all, the server's status says so instead of asking you to check its URL.
- **VS Code stopped responding after startup.** Listing MCP servers waited for every server to start, up to 30 seconds each, and enough of those calls blocked creating or opening a session ("RPC timeout (30000ms) for method: session.create"). MCP servers now start in the background, and session, trust, status and prompt calls never wait behind other requests. Importing the model library no longer freezes the engine during the first prompt, request timeouts start only once the engine is running, and the chat no longer waits for the model, provider and skill lists before it appears.
- **Thinking models were cut off at 60 seconds.** A Claude model thinking for more than a minute was treated as stalled and the request was sent again three times.
- **Effort for custom connections never reached the endpoint**, because LiteLLM dropped `reasoning_effort` for model names it doesn't know.
- **Allowed commands from config.toml were missing from Trust & Security (VS Code)**, and removing one could have erased the whole list.
- **An empty or non-UTF-8 MCP config file** (such as `~/.gemini/config/mcp_config.json`) no longer warns on every action or hides the servers in other config files.
- **Untrusted folders no longer log git errors with tracebacks**, and the chat's side panel doesn't run git there.
- **Several Andromity processes opening a new database at once** no longer fail with "database is locked".

## [0.2.26] — 2026-11-10

### Added
- **Turn receipts.** Each turn gets a receipt of what it actually did: files changed, files read, every command with its real exit code, commands that were blocked, declined, timed out or cancelled, sensitive files touched, git hook or config changes, and who approved or declined each risky step. Fixed code builds it from Andromity's own records; the model never writes it. In VS Code a receipt line under each answer that changed files or ran commands opens the receipt tab (also **Andromity: Show Turn Receipt**), the terminal app has `/receipt`, and `andromity receipt` prints it as text, JSON or Markdown for a pull request. Receipts contain no prompts, file contents or command output, and secrets are masked. The JSON format is described in `docs/receipt-v1.schema.json`. Long commands are kept up to 2,000 characters, with secrets masked first. Under Needs your eyes, a flagged command is shown in full, and long commands in the Commands list open with **show all**.
- **Named approvers.** When you approve or decline a command, the receipt names you from your git `user.name`, marked as not verified. Your email is never stored.
- **Sealed receipts.** A receipt's checksum is kept when its turn ends, and a receipt rebuilt later says whether it still matches that record.
- **Create pull request from Changes Review (VS Code).** After reviewing a turn's changes, **Create pull request** in the Changes Review header (also **Andromity: Create Pull Request**) opens a form that is already filled in: a new branch when you're on the default branch (prefix `andromity/`, setting **Pull Request: Branch Prefix**), the turn's files or all changes with a tick box each, a commit message and pull request description drafted by your selected model, optional reviewers, and an AI change record below the description. One click commits, pushes and opens the pull request on GitHub, then shows its link. Branch, commit and push go through VS Code's built-in Git, so your credentials, hooks and signing apply; the pull request uses VS Code's own GitHub sign-in. Before anything changes, the form checks the files are still what you reviewed, scans what is about to be published for keys and tokens, lists the receipt's high findings, and asks you to tick "I've checked these" when there is anything to check. Sensitive files start unticked, already-staged files you didn't tick must be unstaged or included, the form warns above 300 changed lines (setting **Pull Request: Size Warning Lines**) and offers to start the branch from the latest main when it has moved on. It never force-pushes. GitLab, Bitbucket, Azure DevOps, Gitea and GitHub Enterprise remotes are pushed and their own page opens with the description copied; with no remote, or in air-gap mode, it commits on this computer only. Usage telemetry records only which steps and options were used, as `pr_*` feature names; see [TELEMETRY.md](TELEMETRY.md).
- **Review a pull request (VS Code).** **Andromity: Review Pull Request…** lists the repository's open pull requests on GitHub and starts a chat that reviews the one you pick from its description and diff. The pull request's text is passed as untrusted data, and that chat stays read-only and asks before anything else, whatever mode you choose. Nothing from the pull request is checked out or run. **Edit Review to Post** opens the review as a document you can edit; posting adds it as a review comment that never approves or requests changes.
- **Pull Requests and Issues view (VS Code).** **Andromity: Pull Requests and Issues** (also the icon in the chat's title bar and **Pull requests** in Changes Review) opens a tab with the repository's open pull requests and issues on github.com. **For you** lists pull requests waiting for your review or your team's, and your own; **All open** lists everything, 50 at a time, sortable, with GitHub search words such as `label:bug` in the filter box. Each pull request shows its checks (check runs and commit statuses, with required ones marked), review state and GitHub's merge state, plus its description, files with their diffs, conversation and checks. **Review with Andromity** and **Ask Andromity** open a new read-only chat with the item attached as untrusted text: it can read your folder but can't edit files, run commands or post. The view only reads from GitHub: merging, approving, closing and commenting stay on GitHub. Text from GitHub is shown as text only, links must be https and show their real site, and hidden or direction-changing characters are shown as marks. The same two actions appear in the GitHub Pull Requests extension's own lists.
- **AI change record in pull requests (VS Code).** After the push, Andromity matches each file of the pull request, by its contents, to the turns that produced it in any chat of this folder, and adds a short AI change record below the description. It lists only what GitHub doesn't show: items for review, how many files were changed with AI, files modified outside Andromity or not recorded by it, the models used, the permission mode and approvals, the test, lint and build checks that ran (and files with no check after their last change), the number of commands, network access, and MCP servers or sub-agents. It contains no turn numbers, chat names, line counts, cost or checksums; the per-turn receipts stay in Andromity. When a pull request for the branch already exists, your description and the record are added as a comment, and the form says so, including when GitHub refuses the comment. Updating a pull request adds a record for the new commit. A chat holding GitHub text can't fetch web pages, search the web or answer other chats when nothing asks a person first (`andromity --yes`, YOLO).

### Changed
- **Command checks rebuilt against the GuardFall bypasses.** Auto-approval refuses commands with shell-significant characters, checks both sides of `=`, needs an exact allowlist match for programs that run code (such as `bash -c`, `python`, `sudo` and `ssh`), blocks risky options per program (git, pytest, tar, npm), and a turn stops after `max_tool_rounds` (default 60). VS Code's "always allow this command" follows the same rule.
- **A suggested next step reads as your next message (VS Code).** The card under a finished reply shows the exact text **Send** delivers, with **Edit** to change it in the input first. Long suggestions show three lines and **Show all**, and a choice shows its options above the text of the one you pick.
- **The agent starts servers in the background.** The shell tool descriptions name `npm start`, `npm run dev`, `next start` and similar commands as ones to start with `shell_bg`, and say that piping a server into `head` doesn't make it exit.
- **The MCP catalog filters by category (VS Code).** Discover in Settings has a category filter next to the search box, the unfiltered catalog opens with a featured connector, and each category heading shows how many apps it holds.
- **Telemetry is sent by one background sender.** Events wait in an outbox on disk shared by every Andromity process (at most 100 events, for 7 days) and are retried with backoff. Events the telemetry server refuses are dropped, and turning telemetry off deletes any still waiting. The weekly ping is gone. Model and provider names are reduced to safe labels, and anything that looks like a key is removed before a value is shortened. Session duration counts from the first request, a failed request keeps the session marked as having an error, and a cancelled request is recorded as cancelled. The first-run notice shows once in the terminal app and on stderr for `andromity run`. The telemetry server keeps one session summary per session and reads at most 16 KB per request. See [TELEMETRY.md](TELEMETRY.md).

### Fixed
- **The log keeps working when several Andromity processes share it.** When `andromity.log` reached its size limit while another daemon or terminal had it open, Windows refused to rotate it, and from then on every log line was lost and printed an error to the daemon output. Each line is now one append that processes can't write over, one process at a time renames the files when the log is full, and a rotation that can't happen yet is retried later without printing anything.
- **Stop ends everything the turn started.** Stop now cancels the turn before stopping its commands, so no further model request goes out. It also ends background sub-agents started in earlier turns and their shell commands, a scheduled run's sub-agents, and the session-title request, which now has a token limit and a timeout. Deleting a session ends its sub-agents, and starting a turn in a stricter permission mode lowers the mode of sub-agents still running.
- **Commands no longer hang when something they start keeps running.** A server or other program started by a command could outlive the shell and keep its output open, and the command then never returned: not at its timeout, and not when you pressed Stop. On Windows each command now runs in a job object, so everything it starts can be stopped even after its parent exits. When the shell finishes but something it started still holds the output, Andromity waits two seconds, stops everything the command started, and tells the agent to start servers with `shell_bg`. A command that times out now returns the output it had so far, and a timeout sent as text or out of range is read safely.
- **A chat or Waterfall opened while a turn is running shows the turn as it is (VS Code).** Running commands count from when they really started, new tools join the turn's tool group instead of starting a second one, and the Files Changed card waits for the turn to end. The Waterfall shows a tool that is still running as running and closes it with its real duration.
- **Git calls no longer run programs from repository config.** Snapshots, undo, status, diffs, Changes Review and search turn off hooks, fsmonitor, clean and smudge filters and textconv, so a cloned repository can't run code through them. Discard refuses files whose filter was turned off.
- **Reused tool-call ids.** A provider that reuses a tool-call id can no longer give a new call an earlier approval or refusal.
- **Each turn's "Files changed" card keeps its own numbers (VS Code).** The +/- counts under a turn are that turn's own change, from its before and after snapshots, and stay the same after later turns, commits and reloads. Before, every card for a file showed the same running total, which grew with later turns and could show deletions for a new file.
- **Review and question chats stay read-only everywhere.** A chat that holds pull request or issue text is read-only in the engine itself, so the terminal app and every mode follow the same rule. A failed send no longer loses the attached pull request text, and the chat opens in the folder of the repository being reviewed.
- **Changes Review shows exactly what a turn changed (VS Code).** **Turn** now lists the files that turn changed and diffs each one between the turn's own before and after snapshots, so earlier or later edits to the same file no longer appear as the turn's, and a turn stays reviewable after its files are committed or pushed. Each file says whether it is committed or changed since; Discard only appears while a file is still exactly as the turn left it. **All** still shows every uncommitted change.
- **Andromity's snapshot branch can no longer swallow your work.** If `andromity-snapshots` was checked out (for example picked by accident in the branch list), every turn's snapshot moved that branch and committed your files into snapshot commits. While it is checked out, in any worktree or capitalisation, snapshots now go to a private ref, VS Code warns once with a button to switch branch, and Create pull request refuses to ship from it.

### Security
- **Only the gateway chooses its error cards.** A model provider could write the gateway's error format into its own error message or into a stream, and Andromity then showed the free gateway's Daily Limit or sign-in card with that card's buttons. The card type and action now come only from the gateway's own response headers, and the waitlist is offered only for the gateway's daily-limit refusal.
- **Permission modes are checked strictly.** A mode with stray spaces or an unknown name is treated as SAFE everywhere, including for sub-agents. Before, a value such as "safe " matched none of the checks, so shell commands ran without asking. Lowering the mode also lowers sub-agents that are still running, and `/mode` in the terminal app now changes the current session's approvals.
- VS Code: file links in chat and Fingerprint are judged by where they really lead. Symlinks and junctions out of the workspace ask first and name the real file, links to network shares outside the workspace are refused without connecting to them, and relative paths need an open folder. In a folder opened by its network path, links to the folder's own files now open.

## [0.2.25] — 2026-10-31

### Added
- **Test a provider's key (VS Code).** Every provider in **API keys** has a **Test** button. It sends one tiny request, with the connection's own model or a cheap model of that provider, and says whether the key, model and endpoint work, with the provider's own reason, keys removed, when they don't. Saving a key tests it when the engine supports it, and onboarding says **Connected** only when the test passes. A provider that needs a key and has none shows **No key**, and a key the provider rejected shows **Check key**.
- **Catalog models are labelled (VS Code).** Models whose provider has no key show **Needs API key**; choosing one says so and offers **Get key** and **Open API keys**. A model list that comes from the built-in catalog rather than the provider's live list says so, with **Refresh**.
- **Join the waitlist (VS Code).** When the Andromity gateway's daily-limit error offers it, the card shows **Need more? Join the waitlist**, which opens a short form in the chat. Nothing is sent until you press **Join the waitlist**. [TELEMETRY.md](TELEMETRY.md) lists exactly what an entry stores. Air-gap mode turns the waitlist off.
- **Step through a prompt's images (VS Code).** Clicking an image in a sent prompt or in the input box opens it full size with previous and next buttons, the left and right arrow keys and a "2 of 4" counter. Esc closes it.
- The Fingerprint tip can show from your first sessions, and opening the chat is recorded as a feature event (its name only), so the step from install to first prompt can be measured.

### Changed
- **NVIDIA NIM.** The NVIDIA connection now uses NVIDIA's OpenAI-compatible API directly, and model IDs reach NVIDIA exactly as chosen, including ones that start with `openai/`. The built-in model list holds models NVIDIA still serves; seven of the eight it listed before have been retired. The live list leaves out embedding, reward, safety and parsing models and uses a base URL you saved. The key **Test** uses a fast model, and NVIDIA's "Authorization failed" is reported as a key problem. A custom connection of type `nvidia` goes to NVIDIA's URL unless you set another.
- **Retries are Andromity's own.** The provider library no longer retries a failed call by itself, so a refused call reaches the provider once instead of up to three times. Before a reply starts, a retry waits as long as the provider asks (its `Retry-After` header or "retry in N s"), between 1 and 30 seconds. A stopped local server, and an Andromity gateway wait longer than the longest retry step, are reported at once instead of retried.
- **Usage stats (telemetry worker).** The stats split daily users into those who opened the editor and those who ran a prompt (new that day, installed in the last six days, older), add retention by install week, and count failed turns out of all turns for each session, so one failed turn no longer marks a whole session as failed.
- Error telemetry also records where each error came from (`gateway`, `provider`, `local` or `network`) and its kind (`4xx`, `429`, `5xx`, `timeout`, `conn` or `other`) as one `error_src_<source>_<kind>` feature event, never the message text. The telemetry worker keeps these out of the error counts and reports them as `error_stats.sources`.

### Fixed
- **Undo puts your prompt back.** In VS Code, Undo to here now puts the undone prompt back in the input box with its attached files and images, and the terminal app now restores the images as well as the text. A draft already in the input is never replaced: the undo note offers **Put the prompt back** instead. Images come back full size while the session still has them, up to 16 MB in all, and the rest as previews; chats saved before this version get the smaller preview kept with the prompt.
- **Edit and resend keeps images (VS Code).** The editor shows the message's images, each one removable, and sends the ones you keep with the edited text.
- **Undo after a long conversation.** Once a conversation had been compacted, undoing one turn could revert the files of many earlier turns, not just that one. Undo now finds each turn by where it starts in the conversation as it is now, undoes exactly the turns asked for, and says plainly when a turn was summarized and can no longer be undone. A message sent while a turn was running no longer counts as a turn of its own. The turn during which a conversation compacts itself can be undone too; before, its files were left as they were. This applies to VS Code and the terminal app. In the terminal app, a turn that stopped before it started (for example, an image sent to a model that can't read images) no longer gets in the way of undoing earlier turns.
- **Pasted images when a conversation compacts.** If a long conversation compacted itself on the turn you sent an image, the model got your message without the image. It now gets the image too, in VS Code and the terminal app.
- **Images and models that can't read them.** When the chosen model can't read images, your message is sent without them and a small notice says so, with **Switch model** in VS Code. The model is told that images were left out, so it says so instead of guessing. A message with only images isn't sent and adds no turn. Before, the turn ended in an error card, the message was gone after a reload, messages waiting in the queue were paused, and the attempt was counted as an error. A message sent while a turn is running with an image works the same way; before, it stopped the run with a generic error. This applies to VS Code and the terminal app.
- **Error cards for your own API keys.** A limit or error from your own provider key no longer shows the Andromity daily-limit card. Cards name the provider properly (for example OpenRouter, Google Gemini or Groq), say in plain words whether it was a rate or daily limit, a rejected key, a missing model, an account out of credits, an outage at the provider or a network problem, show the provider's own message in the details with keys removed, and suggest the next step.
- **"Provider unavailable" only for real outages.** It now needs a server error from the provider. A connection that never got through (refused, reset, DNS, TLS) shows **Couldn't reach** the provider, and a local server that isn't running (Ollama, LM Studio, llama.cpp or any localhost address) shows the local server card. Request IDs and timestamps that contain 500 or 503 no longer count. A provider's answer that will not change on a second try (a 4xx other than 408 and 429, such as out of credits or a blocked request) is shown at once instead of after half a minute of retries.
- **Andromity Cloud errors follow the gateway's error type.** The card comes from the type and action the gateway sends, in headers or in the error body, and falls back to the wording only when neither is there. A sign-in the gateway no longer accepts shows **Your Andromity sign-in isn't valid anymore**, with **Sign in again** and, in VS Code, **Use without signing in**, which signs out and retries the turn. Gateway-side failures, such as a timeout reaching upstream models, maintenance or an unreachable session store, show **Andromity Cloud is having trouble right now** with **Retry Turn**.
- **A request the provider can't process (HTTP 422)** now ends the turn with the provider's status and its own message. Before, it ended with an internal error after eight attempts. A 422 that names no field to drop is sent once. A model the provider has retired (HTTP 410) shows the model-not-found card.
- **Error details are the provider's own words.** Details on error cards and in key tests no longer include internal library text. Errors from FastAPI-style servers such as vLLM show their message, and validation errors show the field and the reason without echoing your input back. Keys are removed before the text is shortened, so no part of a key is left at the cut, and every client marks a removed key the same way (•••). Very long error messages no longer slow the agent down while they are cleaned.
- **Settings saved without `tomli-w`.** When Andromity ran on a Python without the `tomli-w` package, saving settings turned trusted folders and pinned models into text, and afterwards the model list and the trust check failed. Settings are now saved correctly at any depth, and a file damaged this way is repaired the next time Andromity starts.

## [0.2.24] — 2026-10-26

### Added
- **In-chat check-in (VS Code).** After a reply that went well, at most a few times, the chat asks "How's Andromity working for you?". Love it leads to a review link; It's OK and Not great ask what gets in the way most. The feedback endpoint accepts the answer as optional `sentiment` and `annoyances` fields on the same anonymous note, and the admin panel's **User Feedback** page shows the sentiment split and the most common annoyances for the last 30 days. Run `telemetry-worker/feedback-checkin.sql` once on an existing database.
- The admin panel names the newer error codes (shared capacity busy, daily limit, session already running and others) instead of listing them as unclassified.
- **Send Feedback in VS Code.** A small box sends a note to the Andromity team with the client, OS family and version. It is stored with the country Cloudflare reports for the connection, but not with your telemetry ID or IP address. It is off in air-gap mode. [TELEMETRY.md](TELEMETRY.md) explains what is stored and how to have a note deleted.
- **VS Code tips for features you haven't tried.** After a reply, at most one "Did you know" card a day introduces a feature that fits what the turn did. Turn tips off with the `andromity.featureTips` setting.
- **Chapter rail in the VS Code plan tab.** Click a section mark to jump to it, or step through sections with Alt+Up and Alt+Down.

### Changed
- **Clear messages when shared capacity runs out.** When every upstream provider behind the Andromity gateway is throttled or failing, the gateway answers with one Andromity message, "very high demand right now", with how long capacity should take to return, instead of passing on the provider's own error. Provider wording about account credits, keys and per-account limits, provider account IDs and provider headers no longer reach users. Failures that come from the request itself, such as a prompt that is too long, keep their explanation without the provider's details.
- Gateway errors carry `x-andromity-error-type` and `x-andromity-error-action` headers, plus `Retry-After` when the wait is known, because OpenAI-compatible client libraries keep only an error's message and headers.
- The agent shows a **High demand** card with the gateway's message, the local time capacity is expected back, **Switch Model** first when the wait is long, and **Use Your Own Key**. It no longer spends half a minute retrying when the gateway says capacity returns much later. Gateway errors marked "model unavailable" are now recognised through the same headers; before, they were missed in real use.
- **Safer agent defaults.** The system prompt now covers secrets (never hardcoded, no placeholder keys), refusing system-wiping commands, not working around blocked tools, instruction files that cannot widen permissions, data leaks through URLs and images, and secure coding defaults for profiles that edit code. Subagents get the same rules, and the context passed to them is marked as data.
- **Branches and pull requests.** The builder and coder profiles never commit to the default branch, use `andromity/<topic>` branches, push and open pull requests only when you ask, open drafts for unfinished work, and never merge without you.
- Replies use plainer language, and questions about Andromity point to the docs site.
- Anonymous use of the Andromity provider is counted per install, with a random ID kept separate from the telemetry ID, instead of a shared default.
- VS Code: session, MCP server and background run statuses show as text, and running states shimmer.

### Security
- Write approvals judge a path by where it really lands. Names that Windows rewrites (`.git./config`, trailing spaces, `::$DATA` streams), symlinks and junctions no longer get past the checks that guard `.git`, `.vscode`, `package.json` and the other files that control what runs later.
- In TRUST mode, an allowlisted command needs approval when an argument reaches outside the project (`..`, absolute or network paths, `~`, wildcards) or uses a git option that writes files or runs programs, such as `--output`, `--ext-diff`, `-O` or `-c`.
- Subagents in TRUST mode can't write sensitive or execution-control files, and fetch only allowed domains.
- Scheduled runs in SAFE and TRUST mode don't change execution-control files, fetch only allowed domains, and don't run MCP tools that may change data.
- `grep_search` skips files that `read_file` refuses, such as credential files and `.env`.
- `fetch_url` checks the address it actually connects to, so a name that re-resolves to a private address (DNS rebinding) is refused.
- A project `skills` folder that links outside the project is ignored.
- OAuth sign-in opens only https pages, or http on localhost.
- `write_plan` stores only known step statuses.
- VS Code: **Settings → Trust & Security** lists the commands and domains you chose to always allow, each with **Remove**.
- VS Code: trusting a folder lists the MCP servers its own config will start. Command approvals list risks in plain words, a message that looks like it contains a secret is held until you choose to redact or send it, and **Run** on a chat code block shows the whole command before running one that hides text or would do lasting damage.

### Fixed
- Provider errors are classified by whole HTTP status codes. An error whose request ID or reset time contained "401", "404" or "500" could be shown as a sign-in problem, a missing model or an outage, and could skip the rate-limit retry.
- `andromity run` no longer crashes with a `UnicodeEncodeError` when it prints an error card on a Windows console or into a redirected log that cannot encode symbols such as the timer icon.
- `grep_search` results on Windows show the relative path and line number, instead of the absolute path with the line number inside the text.
- TUI: Ctrl+E (Settings), Ctrl+U (Profile) and Ctrl+D (Viewer) work while you type in the message box.
- TUI: the notice for an untrusted folder says that reading files is blocked too.
- TUI: the status bar says "cost unknown" for a model with no price data, instead of `?$0.0000`.
- TUI: the session browser no longer fills up with the empty session each launch leaves behind, and its **Messages** column counts only the conversation, not the system prompt.
- TUI: `/trust` describes what it unlocks accurately, and the model picker says "1 live model".
- VS Code: signing in or out updates the welcome screen again, a call waiting for approval shows **Needs approval** instead of **Running**, and rate limit errors say when the limit resets.
- VS Code: the Waterfall's **Duration** total no longer drops to 0 when a turn ends, and its inactive tabs no longer show as bright blocks.
- VS Code: loading placeholders no longer clip the session title.

## [0.2.23] — 2026-10-24

### Added
- [SECURITY.md](SECURITY.md) explains how to report a vulnerability privately and what response to expect.
- [TELEMETRY.md](TELEMETRY.md) lists every telemetry event and field, how to turn telemetry off, and how to have your data deleted.

### Changed
- The Andromity provider's model list shows each model's name, description, pricing and context window. Picking a model that is not available to you right now shows a clear message with a **Sign In** or **Switch Model** action instead of retrying.
- Messages between sessions: a plain message now waits in the receiving session's inbox until its next turn, while a question or a handoff wakes it right away. The sender is told which happened.
- The OpenCode connection now needs your own OpenCode API key. It no longer reads OpenCode's credential file and identifies itself as Andromity.
- Tips, news and command content are no longer fetched when telemetry is off or air-gap mode is on.
- The VS Code extension sends no feature events if it cannot read your telemetry setting.
- **A calmer terminal UI.**
  - Colours follow your theme, emoji icons are gone, and the header bar is removed, leaving more room for the chat.
  - The status bar and footer blend into the background. The permission mode shows as a coloured word (`safe`, `trust`, `full`, `yolo`), and long model names are no longer cut short when there is room.
  - Your messages start with `›`, tool and thinking rows are shorter (`✓ read_file 3s`), and messages from other sessions use a simple coloured edge.
  - The message box has a rounded border that lights up when focused.
- **Dialogs share one look.** Every dialog (model, connection, profile, trust, undo, sessions, skills, scheduled jobs, batch review, settings and help) uses the same title bar, spacing and buttons, and longer dialogs scroll on small terminals.
- **Model picker.** Enter or Space picks a provider or model, your current model stays selected when the list refreshes, a custom model ID takes priority over the list, and the lists fit small terminals.
- **VS Code model picker.** Your current model is listed first under **Current** with an **Active** label, and the picker and Model Hub show every model the Andromity provider offers, not just Auto.
- **VS Code session panel on more screens.** It appears from 1100px wide, docked beside the chat, instead of needing 1500px.

### Fixed
- VS Code: prompt-bar buttons stay clickable when other elements overlap them, and the session title no longer cuts off the bottoms of letters like g, j and y.

## [0.2.22] — 2026-10-20

### Added
- **Customizable VS Code session panel.** Wide chat windows show context usage, uncommitted changes, MCP server status and environment controls. Drag a section's handle to reorder it, or use Up/Down, Home and End while the handle is focused. Sections start expanded; their order, collapsed state, visibility and the panel's hide preference are saved across chat tabs and reloads.
- **Air-gap mode.** Turn it on with `[default] airgap = true` in `config.toml` or `ANDROMITY_AIRGAP=1`. Andromity then makes no network connections except to this machine and private hosts in `airgap_allowed_hosts` / `ANDROMITY_AIRGAP_ALLOW`.
  - A guard installed at startup refuses connections, UDP sends and DNS lookups, including on the Windows asyncio path the old guard missed.
  - Cloud providers, web tools, remote and unapproved local MCP servers, connectors, telemetry and background lookups turn off with clear messages.
  - Commands the agent runs get stricter network blocking that an MCP server's `env` can no longer loosen.
  - New `airgap.status` and `airgap.self_test` RPC methods, and an `airgap/blocked` notification.
  - See [docs/air-gap.md](docs/air-gap.md), including what the guard does not cover.
- **Edit scheduled jobs in place.** New `cron.update` and `cron.duplicate` RPC methods keep a job's id and run history; changes apply from the next run.
- **Schedule preview.** `cron.preview` validates a schedule and returns a readable description plus the next run times.
- **More schedule formats:** `weekdays at 09:00`, `mondays and fridays at 5pm`, `every 1h30m`, `every 2 hours`, cron day and month names (`MON-FRI`, `JAN`), and `@hourly`/`@daily`/`@weekly`/`@monthly`.
- **New job settings**, all optional:
  - `catch_up`: run once after downtime (the default) or skip.
  - `max_retries`: default 2.
  - `notify`: `failures` (default), `always` or `never`.
- **Missed runs.** A daily or cron-schedule job that Andromity was closed for runs once when it starts again, if the miss was within 24 hours. Otherwise the history records it as **Missed**.
- **New run statuses:**
  - **Needs attention:** a tool was blocked, or the agent ended with a question nobody could answer.
  - **Skipped:** for example, the workspace is untrusted.
  - **Missed:** Andromity was not running at the scheduled time.
  - Runs also record their trigger (schedule, manual, catch-up or retry) and the tools that were blocked.
- **Run history** keeps the last 100 runs per job.

### Fixed
- **A job's run history was wiped** from the database every time any job was saved. It survived only through the `.andromity/cron_runs` JSON copies.
- **Duplicate runs.**
  - The VS Code engine started a new copy of a running job every 10 seconds.
  - A terminal and a VS Code window open on the same folder each ran the same jobs.
  - Jobs are now claimed in the database before they start, so each scheduled run happens once. Run now on a running job says it is already running.
- **Provider failures were recorded as successes.** Missing key, rate limit and quota failures now fail the run with a plain-language reason. Only temporary errors (rate limits, provider outages) are retried, with growing waits.
- **Auto-pause.** A job pauses itself after 5 failed runs in a row and shows why.
- **Unattended runs.**
  - The agent is told it is unattended and which commands it may run.
  - A blocked command now says "Blocked by this scheduled job's allowed commands" and lists them, instead of "rejected by user".
- **Wrong folder.** Scheduled jobs no longer run in the editor's install folder when VS Code has no folder open. Cron requests without a real project folder are refused, and jobs whose folder disappeared are paused.
- **Stale session view.** Opening a scheduled run's session while it ran could leave a stale copy showing only the prompt. It now shows the live run, and missing run sessions are never recreated empty.
- **Live updates for open scheduled runs.**
  - An open scheduled run streams like a normal chat: `agent/started`, text, thinking and tool events, then exactly one finish signal. That is `agent/done` for success or needs-attention, `agent/error` for a failure or timeout, or `agent/cancelled` when stopped.
  - Chat turns and scheduled runs now share one event-forwarding helper.
  - **Stop** in the chat cancels the run.
  - These notifications carry `scheduled: true`.
- **Wrong permission mode.** A scheduled run's session records the job's permission mode and profile instead of your default. `session.get` adds a `scheduled_run` field with the job, its mode and whether the run is still going.
- **Messages during a run.** Sending a message into a scheduled run that is still going is refused with "This scheduled run is still in progress. You can continue the chat when it finishes." Before, it started a second agent on the same session. Once the run ends, the chat continues normally.
- **Untrusted workspace.** A job no longer records a failed run every 10 seconds. It records one skipped run and pauses until you trust the workspace and resume it.
- **Cron expressions** fired only if a check happened to land inside the matching minute. They now run on time, and their next-run time is correct.
- **Schedule parsing.**
  - Out-of-range fields such as `99 * * * *` were accepted and never ran.
  - Day-of-month and day-of-week now follow standard cron (either can match).
  - `every 1h30m` was read as one hour.
- **Daily jobs** (`daily at HH:MM`) created after that time no longer run immediately.
- A chat no longer shows as running forever when Andromity stopped mid-reply (VS Code closed, the engine crashed or was restarted). Each engine now records itself as the owner of a running chat, and any window can tell when that engine is gone; such chats show as `interrupted`. Chats left running by earlier versions count as interrupted after 30 minutes without activity. A run in another open window is never marked interrupted.

### Changed
- A new interval job waits one interval before its first run. Use **Run now** to start it right away.
- A run stopped by shutdown is recorded as interrupted and does not count as a failure.

## [0.2.21] — 2026-10-18

### Added
- **15 more app connectors**, for 65 in total: Context7, Tavily, Firecrawl, CircleCI, Heroku, Pulumi, PlanetScale, ClickHouse, Clerk, WorkOS, LaunchDarkly, Better Stack, Ahrefs, Make and Calendly. Each is the vendor's official remote MCP server and connects with one browser sign-in.
- **AI disclosure on posts.** When the agent posts text other people read on your behalf (issue and pull request comments, descriptions, messages, emails, wiki pages) through an app connector or a CLI such as `gh`, it ends the text with "Written by Andromity, an AI agent, on behalf of the user who posted this." Drafts it hands back to you are not marked.
- **Assisted-by trailer** (off by default). `[default] include_assisted_by = true`, or **Assisted-by Trailer** in the terminal settings, adds `Assisted-by: Andromity/<version> (<provider>/<model>)` to commits the agent makes. A model switch mid-session updates the trailer.
- Each saved answer records the provider and model that produced it. Session exports name the model on every answer and say they were generated by Andromity, with a `generator` field in JSON and `<meta name="generator">` in HTML.

### Changed
- The GitHub Action's PR review footer says the review is AI-generated and names the model.

## [0.2.20] — 2026-10-15

### Added
- **App connectors.** A catalog of 50 official remote MCP servers (Notion, Linear, Jira & Confluence, Gmail, Google Calendar, Google Drive, Stripe, Sentry, Supabase, Neon and more) that connect with one browser sign-in. In the TUI: `/settings` → MCP → **Connect an app**. Connectors are saved to `~/.andromity/mcp.json`; nothing is saved if sign-in fails or is cancelled. Gmail, Calendar and Drive take your own Google OAuth client ID and secret. GitHub, Airtable, Render and PagerDuty connect with an access token: Andromity checks it with the service, then stores it in the encrypted token store, not in `mcp.json`.
- MCP server entries accept an optional `token_prefix` (default `Bearer `) for servers that expect another `Authorization` scheme, such as PagerDuty's `Token token=`.
- New RPC methods `connectors.list` and `connectors.connect`.
- The terminal's **Connect an app** note links the setup guides at https://andromity.agenticmarket.dev/integrations.

### Fixed
- MCP OAuth discovery rejected servers whose metadata differed only by a trailing slash in the resource or issuer URL, such as Vercel and Google. Google sign-ins now ask for offline access, so their tokens refresh instead of expiring after an hour.
- OpenRouter listed Andromity under two different app names. All Andromity requests now identify as "Andromity" from `https://andromity.agenticmarket.dev`, so OpenRouter counts them as one app.

## [0.2.19] — 2026-10-15

### Fixed
- A background command (`shell_bg`) that exits within its first two seconds is no longer reported to the agent as running. The tool result now includes the exit code and output, with a reminder of the active shell's syntax. On Windows that shell is PowerShell, so a bash loop such as `for i in $(seq 1 180); do …; done` exits at once with a parse error. Previously the agent was told the process had started and kept saying it was running. The agent is no longer woken a second time for an exit it already saw.
- Background processes are registered before their output reader starts, so a process that ends instantly is no longer missed.
- Background process notices are no longer lost:
  - **During a turn:** if a process ends or you stop it while the agent is working, the notice is added to the running turn. Before, it was dropped.
  - **Several at once:** when several processes end within a moment (for example, you stop them all), the agent gets one message listing every one. Before, only the first reached it.
  - **Settings:** these turns use the session's own mode capped at TRUST, plus its profile and model, as before.
- Compacting by hand no longer stores a rough estimate as if the provider had reported it. As with automatic compaction, the size is unknown until the next request. Both kinds of compaction now send an estimate of the compacted context, flagged with `context_estimated`; it covers the system prompt, tool definitions and messages.
- A `config.toml` with a syntax error could lose your API keys. Andromity started with defaults, and the next setting it saved overwrote the file. It now keeps a copy as `config.toml.unreadable-<time>` before anything can be saved, says where in its warning, and reports it through the new `config.status` RPC. The warning goes to stderr instead of stdout.
- MCP:
  - **TRUST mode** checked the whole tool name, server included, for words like `post` or `exec`, so every tool of a server named `postgres` asked for approval. Only the tool's own name counts now.
  - **TUI "Use PAT"** rewrote the server into an `npx mcp-remote … --header` command whose header was never sent, so the token didn't work. The token is now stored like an OAuth or VS Code token and sent on connect.
  - **`mcp-remote` configs** keep their `--header "Name:Value"` arguments when Andromity connects to the URL directly.
- The **Max Parallel Subagents** setting wrote `[subagents] max_parallel`, which nothing read. `config.get` now reports `[subagents] max_concurrent`, the limit the subagent orchestrator uses (default 5).
- TUI text that didn't match the app:
  - **Trust prompt:** it said reading files is always allowed in an untrusted folder; reading is blocked until you trust it. Its dismiss button now reads **Not now** instead of **Read-only**.
  - **Error hints:** they pointed to `Ctrl+M`, `Ctrl+P -> Settings` and an `andromity auth login` command that doesn't exist. They now say `Ctrl+L` to switch model, `Ctrl+E` for Settings, and signing in from the VS Code extension.
  - **Help and command palette:** they listed `Ctrl+J` for switching profile; the key is `Ctrl+U`.

### Security
- Skills that come with a project (`.agents/skills/`, `.andromity/skills/`, `skills/`) are left out of the system prompt until the folder is trusted. Before, an untrusted repository's skill names and descriptions reached the model even though the agent could not open them. Settings still lists them.

### Added
- `session.context` RPC: an estimate of what fills a session's context window, by category. The categories are the system prompt, tool definitions, MCP and deferred tools, skills, the compacted summary, your messages, replies, tool calls and tool results. It also returns the provider-reported size of the last request, the model's window and the auto-compact threshold. The VS Code context popover uses it.
- Anonymous feature-usage events for automatic compaction (`compact_auto`) and TUI slash commands (`tui_<command>`).
- `config.status` RPC: the path of `config.toml`, and the parse error and kept copy if it couldn't be read.
- `config.set_ollama_host` RPC: sets the Ollama address, with the same URL checks as custom providers. The TUI's Ollama Base URL field uses the same checks and now reports an invalid URL instead of ignoring it.

### Changed
- The `shell_exec` tool description now points long-running commands to `shell_bg` instead of suggesting `&` or `Start-Process`.
- The auto-compaction threshold (80% of the context window) is a named constant shared with the context breakdown.
- The telemetry notice in `telemetry.py` lists feature-usage events: feature names only, with the anonymous install ID and session ID.

### Telemetry Dashboard
- A new **Feature Usage** page lists every tracked feature grouped by area, including ones nobody has used. Each feature shows users, uses and adoption, with search and used/unused filters. The overview's feature list is no longer cut at 25 entries, and its stale labels are fixed. These dashboard changes deploy independently of the core release.

## [0.2.18] — 2026-10-09

### Fixed
- Ollama model discovery now returns only models installed on the running server. Offline servers and empty installations no longer fall back to catalog entries or stale cached models.
- Plan approval uses the active session's permission mode instead of the global default. Builder instructions now match automatic plan approval in Full and YOLO.
- Switching permission modes rechecks pending approvals against workspace trust and profile restrictions. Switching to Trust preserves checks for sensitive paths, execution-control files, commands, and external actions.

### Changed
- VS Code chat has clearer permission and working-style menus, model activity indicators, tool targets, and Markdown formatting. See the extension changelog for details.

### Telemetry Dashboard
- Session timelines show recorded error categories, such as “Model not found” and “Provider unavailable”, instead of a generic error badge. Older records without a category show “Error type not recorded”.
- A later successful turn no longer hides an earlier recorded session error. These dashboard changes are deployed independently of the core release and use existing anonymous telemetry without collecting error message text.

## [0.2.17] — 2026-10-09

### Added
- Commits the agent creates end with `Co-authored-by: Andromity <333054755+andromity-bot@users.noreply.github.com>`. Turn this off with `include_co_author = false` under `[default]` in `config.toml` or the Co-author Commits switch in TUI settings.

### Security
- VS Code: SAFE-mode approvals for `write_file`, `edit_file` and `edit_file_multi` show the lines being removed and added, instead of only the file path or raw parameters.
- Auto-woken sessions now run with their own permission mode and profile, capped at TRUST, and never in an untrusted folder.
- Session tools that can wake or steer another session (send, ask, broadcast, watch, shared state writes, handoffs) require workspace trust again and need approval in SAFE mode. Sessions only reach peers in the same project, and only the addressed session (or the user) can answer a question.
- Writes to `.git/`, `.andromity/`, `.vscode/`, `.husky/`, `package.json`, `.envrc` and `.mcp.json` need approval in SAFE and TRUST, since they can trigger later command execution.
- Cron jobs that arrive in a repository's `.andromity/crons.json` are imported disabled, and FULL/YOLO jobs are lowered to SAFE.
- VS Code: the sign-in token only goes to AgenticMarket hosts set in user settings, sign-in links must come from this editor, and model output can no longer render raw HTML or load remote images in chat.

### Fixed
- Inter-session messages, questions and answers now appear in the TUI, and VS Code keeps them for sessions that are not on screen.
- Collaborator badges and per-session renames in VS Code, plus shared-state and handoff notifications.
- Sessions whose last turn was cancelled or failed can be woken again.

### Changed
- Error telemetry records the error category (for example `error_auth`, `error_rate_limit`, `error_ollama_offline`), never the message text.

## [0.2.16] — 2026-10-07

### Fixed
- Preserve LiteLLM proxy runtime modules (`spend_tracking`) in bundled daemon binaries to resolve Linux runtime crashes (`ModuleNotFoundError: No module named 'litellm.proxy'`).
- Prune Next.js frontend chunks and stray test certificates from `litellm/proxy` to resolve VS Code Marketplace automated validation and security scanner rejections.
- Eliminate duplicate binary outputs (`serverb`) and enforce strict packaging exclusions for certificates and keys.
- Validate AgenticMarket account sessions before saving sign-in credentials and clear rejected sessions from the extension and daemon.

### Added
- Automated provider runtime checks (`--check-runtime`) integrated into both the build script and GitHub Actions CI matrix across Windows, Linux, and macOS runners.
- Dedicated regression test suites in Python and TypeScript (`packagingGuards.test.ts`) guarding `.vscodeignore` rules and bundled binary integrity.

## [0.2.15] — 2026-10-06

### Fixed
- Close Git review repository handles after RPC requests so Windows can release workspace directories.
- Refresh the VS Code chat, keep BYOK setup visible, clarify cloud trial status, and preserve manual scrolling while reliably jumping to the latest turn.
- Harden Docker defaults and release workflows with locked dependencies, restricted credentials, pinned Actions, and release validation.
- Reduce telemetry dashboard D1 reads with normalized shared snapshots, compact historical activity, grouped feature/session statistics, and session/day error checks. Ordinary ingestion no longer invalidates statistics snapshots.
- Count telemetry activity across complete windows, apply database cohort filters, and avoid multiplying session totals when multiple turn endings exist.
- Separate gateway first-token timing from full response duration and record failures within streams.
- Generate initial session titles from the user message before appending IDE context, preventing active-document metadata from appearing in titles.
- Reconnect enabled MCP servers when the IDE daemon starts, even when a manager already exists. Failed startup can retry, and changing projects closes previous sessions.
- Support remote MCP HTTP transport, protected resource discovery, and OAuth token endpoint client authentication required by providers such as Supabase.
- Refresh the TUI file sidebar after file creation, deletion, and moves. Reconcile affected visible directories without cascading into unrelated expanded folders; refresh collapsed folders when reopened.

### Added
- Anonymous task outcomes and active turn timing, durable telemetry retries with idempotent ingestion, and MCP startup/cancellation signals. Dashboard statistics and administrative actions require separate server-side credentials and authenticated access.
- IDE RPC support for MCP configuration management and removal of selected installed skills, with workspace trust checks.
- MCP tool names and descriptions for collapsible IDE inspection while keeping schemas lazy.

## [0.2.12] — 2026-09-30

### 🌿 Git & Multi-Repository Targeting
- **Multi-Root Git Commit Generation**: Resolved target repository directly from SCM button context, preventing cross-repo diff contamination in multi-root workspaces.
- **Dedicated Staged vs. Unstaged Diffs**: Prioritizes staged changes cleanly without polluting with unstaged modifications when generating commit messages.
- **Commit Input Error Guard**: Blocked AI error strings and backend exceptions from ever being injected into the Git commit input box.

### 💻 Terminal TUI & Clean CLI Formatting
- **Core Error Decoupling**: Decoupled error classification from HTML presentation in `core/provider.py`.
- **Zero-HTML Terminal Rendering**: Terminal TUI and standalone CLI output clean Markdown blockquotes and native Textual `.session-error-card` with zero raw HTML, `<svg>`, or `<button>` tags.
- **Webview HTML Isolation**: Preserves rich interactive HTML error cards exclusively for webviews.

### 🛡️ UX Hardening & Gateway Quota Transparency
- **UTC Quota Countdown Timer**: Dynamic live countdown badge (`Quota resets in Xh Ym (00:00 UTC)`) indicating exact daily reset times.
- **Raw Exception Suppression**: Omitted raw `litellm.RateLimitError` and internal stack traces on quota limits to maintain a clean, trustworthy developer experience.
- **Zero Hardcoded Numbers**: Removed artificial turn counts (`30`, `5`) across all UI cards; limits and status derive directly from gateway allocations.

### 🔑 Authentication & VS Code Forks
- **Universal IDE Fork Support**: Deep-link login automatically detects editor URI schemes (`cursor://`, `vscodium://`, `windsurf://`, `trae://`, `vscode://`, `code-oss://`).
- **Open-Redirect Hardening**: Validated callback URLs via strict pattern matching to eliminate open-redirect risks while ensuring tokens route safely to the originating editor.
- **Cross-View Auth & Limit Sync**: Unified authentication status and live usage quotas across both sidebar and editor-tab views with bi-directional broadcast.
- **Interactive Action Target Fix**: Wired up `[Sign In]` and `[Open Settings]` click handlers in the webview error card.

### 📐 UI Dimensions & Modal Bounds
- **Prompt-Aligned Interactive Cards**: Constrained `#interactive-slot`, permission approval cards, and clarifying question carousels to match the prompt composer bounds across wide editor layouts.
- **Typo Fix**: Corrected CSS background property in markdown file pills.

---

## [0.2.11] — 2026-09-25

### 🌊 Live Waterfall Execution Profiler
- **Auto-Open Waterfall Option**: Configurable `andromity.waterfall.autoOpen` setting that automatically opens and docks the Live Execution Waterfall panel during multi-step reasoning and subagent runs.
- **Span Synchronization & Real-Time Tracking**: Fixed timeline jitter during concurrent tool calls, ensuring live durations and status codes stream smoothly without dropped spans.
- **Trace Metrics & Habit Telemetry**: Added developer trace habit analysis to measure execution depth and repeat adoption.

### 🤝 Multi-Agent & Session Collaboration
- **Collaborative Session Inbox**: Added dedicated Session Inbox in the webview to read, inspect, and answer incoming messages and mailbox events across concurrent agent sessions.
- **Session Watch & Auto-Awake**: Background sessions can enter `watching` mode and automatically awaken when another agent posts an answer or file handoff.
- **Permission-Card Clarifying Questions**: Replaced blocking modals with sleek inline `permission-card` UI featuring custom radio options for fluid pair-programming.

### 🎨 Session UI & Chat Experience
- **Stepped Reasoning Popover**: Minimal, stepped slider popover (`Off`, `Low`, `Medium`, `High`) for reasoning effort without distracting header clutter.
- **Cursor-Parity File Pills**: Automatic stripping of raw ambient context blocks with clean, interactive file pills and diagnostics badges.
- **Intelligent Auto-Scroll**: Preserves user scroll position when reviewing message history while maintaining automatic scroll-to-bottom for live incoming tokens.
- **Post-Response Meta Footer**: Sleek turn duration badge (`3.2s`), humanized relative timestamps (`now`, `2m ago`), and one-click copy actions.
- **Enhanced Activity Rows**: Activity rows now feature dedicated diff preview buttons, addition/deletion line statistics, and expandable output previews.

### 🤖 Git Co-Authoring
- **Automatic Co-Author Attribution**: Automatically attaches `Co-authored-by: andromity-bot <bot@agenticmarket.dev>` in Git commit trailers generated by the agent for complete transparency in team repositories.

### 🛡️ Telemetry & System Resilience
- **Session UUID Joining Fix**: Fixed regex false positive in key scrubber that incorrectly masked UUID session IDs, restoring event-to-session database linkages.
- **Real Tool Call Tracking**: Repaired telemetry counters for `shell_exec`, `shell_bg`, `find_files`, and `edit_file_multi`, ensuring terminal runs and multi-file edits reflect accurately in developer analytics.
- **Cumulative Multi-Turn Metrics**: Bound tool counters directly to session state so multi-turn sessions accumulate real tool operations instead of resetting to 0.

---

## [0.2.10] — 2026-09-20

### 🎨 UI & Chat Redesign
- **Clean Minimal Theme**: Complete UI overhaul for errors, onboarding, commands, and skills views — sleek, distraction-free layouts with consistent neutral aesthetics.
- **Sleek Markdown Typography**: Neutral high-contrast markdown rendering with clean list and blockquote spacing matching modern IDE standards.
- **Borderless Inline Prompt Controls**: Replaced bordered prompt inputs with clean, borderless inline controls matching Cursor/Codex style; removed drag-drop from the prompt bar.

### 🛡️ Error Recovery & Resilience
- **Resilient Error Cards**: Introduced polished error cards with one-click retry to re-execute the previous agent turn without losing context.
- **Vision Model Guarding**: Added automatic content-type guards to prevent vision-incompatible payloads from reaching text-only models.
- **Transient 5xx Auto-Retry**: Automatic transparent retries on transient server-side errors (5xx) with exponential backoff.

### 🌐 Web Search & Security Hardening
- **Zero-API Resilient Web Search**: Web search now cascades across multiple providers with no single-point-of-failure API dependency.
- **Safe Skill Read Roots**: Restricted skill file reads to declared safe root directories, preventing unauthorized filesystem traversal.
- **Security Hardening**: Additional sandboxing and input validation across web search and skill execution paths.

### 📎 File Context & Attachments
- **Cursor-Parity File Pills**: File context attachments now display as compact clickable pills (matching Cursor/Codex UX), openable directly in the editor.
- **Drag-and-Drop Context Attachments**: Drag files from the VS Code explorer directly into the chat to attach them as context.
- **Robust Window Drag-Drop**: Replaced ambient open-file behavior with explicit, robust drag-and-drop and manual file attachment; removed duplicate Andromity icon and mascot header clutter.
- **Raw Context Stripping**: Automatically strips unnecessary raw context wrappers from attached file content before sending to the model.
- **Ollama Auto-Connect & Model Registration**: Detected local Ollama models are now automatically registered in the model catalog on startup.

### ⏰ Cron & Scheduling
- **Exact Date, Time & Cron Syntax**: Full scheduling support for exact dates, exact times, and raw cron expressions (`0 2 * * *`) from the cron overlay.
- **Daily Time Sync**: Cron overlay syncs current date and time dynamically, eliminating stale schedule previews.
- **Running Status Sync Across Split Views**: Fixed cron job running status desync when Andromity is open in multiple split editor panels.
- **Cron Preset Management**: Allow deleting saved cron presets directly from the scheduling overlay.

### 🧩 IDE & Extension Improvements
- **Secondary Sidebar Placement**: Extension panel can now be pinned to VS Code's secondary sidebar for a wider, more spacious layout.
- **Terminal Error Quickfix**: Detected terminal errors surface an inline quickfix action to let the agent auto-fix in one click.
- **Ambient IDE Context Injection**: Ambient workspace context (open files, cursor positions, diagnostics) is automatically included in agent prompts.
- **Title Logo Button Restored**: Restored the Andromity logo button in the chat title bar with correct routing.
- **Dual Waterfall State**: Waterfall panel correctly handles dual open/closed states across split views without desync.
- **Terminal Capture**: Agent can capture terminal output for use as inline context during task planning.
- **Diff Line Stats**: Changed file cards now display accurate `+additions / -deletions` line statistics.
- **Tool & Plan Approval Routing**: Correctly routes tool execution and plan approval prompts from editor-tab session panels.

---

## [0.2.9] — 2026-09-13

### 🐾 Pixel Mascot Companion & Interactive Pet
- **Smart Adaptive Pixel Pet (`ChatViewProvider`)**: Introduced a playful pixel mascot companion that roams idly across the webview, performs adorable edge peeking animations, and reacts in real-time to agent actions.
- **Task Priority Interrupt & Tool Docking**: Companion dynamically responds to live activity, docking alongside executing tools and updating state during complex reasoning phases.
- **Checklist Styling & Step Visualizer**: Added dynamic checklist styling and tool-flank indicators for clear visual tracking of multi-step agent plans.

### 🎨 UI Improvements & Webview Polishing
- **Modern Activity Rows & Live Status**: Streamlined chat activity displays with high-contrast, theme-adaptive cards, smooth state transitions, and clean typography.
- **Settings & Diagnostic Fast-Path**: Instant pre-warmed diagnostics rendering (<1ms) in Andromity Hub, eliminating layout shifts and loading flashes.
- **Aesthetic Token & Contrast Harmony**: Full WCAG compliance with refined focus rings, polished scrollbars, and seamless dark/light VS Code theme integration.

### 🌊 Waterfall Profiler Synchronization & Stability
- **Real-Time Mid-Turn Trace Sync**: Live event queueing ensures trace events are preserved during initial connection, preventing split turns and dropped spans.
- **Sequence Race Condition Resolution**: Completely resolved mid-turn span duplication and timeline jitter during rapid multi-tool execution.
- **Multi-Tier Search Integration**: Optimized file pattern matching and ripgrep cascading for sub-millisecond workspace exploration.

### 🛠️ Core Agent & CI Reliability
- **Message Content Sanitization**: Enhanced API message formatting and role sequencing to guarantee robust turn boundaries across all supported LLMs.
- **Asset Optimization**: Streamlined documentation and extension WebP assets under 5MB for marketplace compliance.
- **Cross-Platform Test Reliability**: Hardened CI test suites and session teardown across Windows, macOS, and Linux runners.

---

## [0.2.8] — 2026-09-07

### 🌊 Waterfall Live Execution Trace & Profiler
- **Live Visual Waterfall (`WaterfallPanel`)**: Real-time visual waterfall profiling that maps agent reasoning steps, tool call latencies (terminal commands, file operations, web lookups), and subagent lifecycles across a chronological timeline grid.
- **Trace Buffer & Latency Inspection**: Inspect exact duration, status, execution timing, and input/output parameters per span directly inside a dedicated editor panel.
- **Header Action & First-Session Tour**: Direct access via the 🌊 Waterfall icon in the chat header, `/waterfall` slash command, and a non-intrusive onboarding callout.

### VS Code Extension Polish & UX
- **Personalisation & Ambient Wallpaper Engine**: Added comprehensive personalisation controls in Settings with on/off toggles, `/personalisation` and `/wallpaper` slash commands, custom aura intensity, and live particle background modes.
- **Accessible & Aesthetic Focus States**: Refined keyboard focus styling across all custom dropdowns, pill selectors, and input controls to match native VS Code `:focus-visible` aesthetics without intrusive outlines.
- **CJK IME Composition Guard**: Fixed enter-key submission issues during East Asian IME composition (Japanese, Chinese, Korean), preventing premature message sends.
- **WCAG 2.1 Accessibility**: Elevated link contrast ratios, keyboard navigation rings, and ARIA role labeling across all webview elements.
- **Untrusted Workspace Support**: Declared limited untrusted workspace support for secure, sandboxed editing.

### Telemetry & Privacy Hardening
- **Real-Time Privacy Synchronization**: Added real-time event listeners in VS Code (`onDidChangeTelemetryEnabled`, `onDidChangeConfiguration`) to dynamically synchronize telemetry opt-out state to the daemon without restarting.
- **Zero-Bypass Privacy Enforcement**: Strict bypass when `DO_NOT_TRACK=1`, `ANDROMITY_NO_TELEMETRY=1`, `CI=1`, or when telemetry is disabled in VS Code settings. Automatically injects opt-out flags into child daemon environments.
- **Edge Worker Production Deployment**: Live Cloudflare D1 worker endpoints (`/ping`, `/event`) that never collect code, prompts or file paths, with strict rate limiting, and automated health checks.
- **Automated Telemetry Test Suite**: Added dedicated automated unit tests (`tests/test_telemetry.py`) covering all 9 opt-out and toggle conditions.

### Documentation & Global Marketplace Assets
- **Global CDN Asset Migration**: Replaced local walkthrough images in all READMEs with ultra-fast CDN URLs (`https://cdn.agenticmarket.dev/andromity/git/`), ensuring flawless rendering across VS Code Marketplace, Open VSX, GitHub, and PyPI.
- **Multilingual Alignment**: Synchronized all 8 international translations (`zh-CN`, `ru`, `pt-BR`, `ja`, `hi`, `es`, `fr`, `de`) with the updated VS Code & Terminal feature showcase and comparison matrix.
- **High-Converting Quick Install Action**: Standardized clickable Marketplace install badges, direct links, and terminal install commands across all documentation.

---

## [0.2.7] — 2026-09-05

### Git Diff & Staging Integration
- **Index-Aware Staged Diff Viewer**: Clicking a modified file in the review card now properly diffs Working Tree vs. Git Index (`:rel`), matching native VS Code Source Control behavior (`(Working Tree)`) rather than falling back to an empty `HEAD` baseline for newly staged files.
- **Accurate Diff Numstat**: Combines unstaged working tree diffs and staged index changes so newly staged and modified files reflect accurate additions and deletions (`+` / `-`).
- **Disk I/O & Performance Optimization**: Replaced recursive `repo.untracked_files` with `git status --porcelain -unormal` across `git_ops.py` and `rpc_handler.py`, eliminating 100% disk usage and performance freezes during git status checks.
- **Rollback Safety**: Preserves user-created untracked files during snapshot rollbacks while cleanly pruning AI-created turn files.

---

## [0.2.6] — 2026-09-04

### Platform Binaries & CI
- **Native Platform Binaries**: Standalone daemon binaries bundled per-platform (`win32-x64`, `linux-x64`, `darwin-arm64`), removing Python/pip requirements for Linux & macOS.
- **Automated Matrix CI**: GitHub Actions workflow builds and packages slim platform-specific `.vsix` packages automatically upon release.
- **Environment Compatibility**: Switched build pipeline to use `uv` with PEP 668 bypass for clean builds in externally-managed Python environments.

---

## [0.2.5] — 2026-09-03

### Sessions & Subagents
- **Minimalist Running Arc Indicator**: Replaced bulky `RUNNING` text pills and jerky zoom scaling animations with a smooth, minimalist circular arc SVG spinner (`0.85s` linear infinite rotation) next to session and subagent titles.
- **Hierarchical Sessions Tree**: Reorganized the session flyout into an intuitive tree view where subsessions (subagents) are nested directly beneath their parent sessions with expandable/collapsible toggles (`[ ▾ {count} subtasks ]`) and branch connectors (`└─`, `├─`).
- **Active Session Dot**: Replaced raw unicode star (`★`) with an elegant glowing active indicator dot.
- **Smart Expansion & Search**: Searching sessions searches across both parent sessions and child subagent tasks, automatically expanding matching parent nodes.
- **VS Code Activity Bar Tree Parity**: Updated `SessionTreeProvider` to mirror the hierarchical parent/subsession tree structure directly in the VS Code sidebar.

### Multi-Session & Webview Stability
- **Parallel Editor Tabs**: Enabled seamless parallel sessions across multiple VS Code editor tabs without event crosstalk or session collision.
- **Session Lifecycle & Deduplication**: Fixed title rename storms, pruned empty ghost sessions cleanly, and isolated plan updates per session.
- **Conversation Timeline**: Aligned timeline styling with clean card design standards, eliminating excessive glow and gradients.

---

## [0.2.4] — 2026-08-30

### Telemetry & Infrastructure
- **Cloudflare D1 & Worker Redesign**: Modernized telemetry ingestion architecture with Cloudflare D1 SQL storage, and automated rate limiting.
- **Platform Detection**: Added clean OS and client provider breakdown telemetry without sensitive workspace data.

---

## [0.2.3] — 2026-08-25

### Internationalization & Documentation
- **Multi-language Localized READMEs**: Full coverage and cross-navigation for 8 major developer languages (Simplified Chinese, Russian, Brazilian Portuguese, Japanese, German, French, Spanish, and Hindi).
- **Dynamic Media Showcase**: Integrated high-definition video walkthroughs on CDN for immediate preview without repo bloat.

### UI & Styling
- **Thought Bubble Contrast Fix**: Tuned collapsible reasoning header styling to ensure clear contrast when highlighted across all terminal themes.

## [0.2.2] — 2026-08-24

### Terminal UI & Visual Hierarchy
- **Dropped the emoji clutter**: The footer, status bar, and message headers used to have a bunch of random emojis that messed with terminal fonts and character widths. We swapped them out for clean Unicode glyphs (`▪`, `◆`, `✦`, `⠋`, `✓`, `✗`) so everything lines up nicely across different terminal emulators.
- **Better spacing & breathing room**: Fixed tight padding across the chat stream, diff pane, and file tree. Long diffs and dense code blocks are way easier on the eyes now.


### Edge Intelligence & Community Lore
- **Edge-powered hidden commands**: Added dynamic dispatch for 15 unlisted experimental commands (`/ghost`, `/void`, `/roast`, `/council`, `/trial`, `/matrix`, `/tao`, etc.). Directives live on our edge worker rather than hardcoded in the package, keeping the binary light and discovery fresh.
- **`/tips` & `/news`**: Added a quick tip feed tagged by topic (`#perf`, `#debug`, `#git`, `#arch`) and an in-app release bulletin so you can check updates without opening a browser.
- **Calendar-aware easter eggs**: The edge worker can inject temporary seasonal flavor (Halloween, New Year, April Fools, midnight dev shifts) without needing a client package update.

### Cron & Background Tasks
- **Dedicated run logs**: Every scheduled run now dumps its history and logs inside your project under `.andromity/cron_runs/` so you can actually inspect what the agent did while you were away.
- **Status bar countdown**: Added a live footer badge showing how many cron jobs are active and when the next one will trigger.
- **Strict per-job isolation**: Each scheduled task keeps its own permission level, model choice, and context window separate from your main interactive session.

### Telemetry & Privacy
- **Usage metrics**: The optional telemetry ping only sends OS name, version, and model provider distribution. No file names, no code contents, no prompt data.

---

## [0.2.1] — 2026-08-20

### Startup Speed
- **Killed the startup blank screen**: Removed a stray `litellm` import sitting in the settings module that was forcing Python to load the whole dependency graph before rendering anything. Startup dropped from ~5–10s down to sub-second.
- **Lazy settings screen**: The 87KB settings UI only loads into memory when you actually open it (`Ctrl+,` or `/settings`).

### Long-Session Stability
- **Debounced disk writes**: Stopped saving session state on every single streamed token. It now saves on a 1.5s background debounce with an immediate flush on exit or session switch.
- **Sub-widget timer cleanup**: Added proper `on_unmount()` cancellation on dynamic message widgets so leftover timers don't run in the background.
- **DOM pruning**: Chat messages scrolled way past the viewport get serialized into light Python dicts in memory, then rebuilt only when you scroll back up.
- **File watcher thread pool**: Stopped spawning a new thread for every filesystem event; uses a single background worker thread instead.
- **Bounded undo memory**: Capped prompt previews in undo history at 20k characters so pasting giant files doesn't balloon memory.
- **Accurate token counts**: Uses real `context_tokens` from provider APIs for compaction thresholds instead of guessing by character length.

---ro

## [0.2.0] — 2026-08-15

### Initial Release
- Full-screen terminal IDE with split chat, file explorer, diff view, and plan tracker.
- Multi-provider support: Anthropic, OpenAI, Gemini, Ollama (local), DeepSeek, Groq, OpenRouter, NVIDIA NIM.
- Built-in tools for file search/replace, bash execution, directory traversal, and web scraping.
- MCP (Model Context Protocol) integration for external tool servers.
- Three execution permission modes: `SAFE`, `AUTO-EDIT`, and `YOLO`.
- Checkpoints with Git-backed undo for rolling back bad agent changes.
