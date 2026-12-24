import * as vscode from "vscode";
import { AndromityCodeActionProvider } from "./integrations/CodeActionProvider.js";
import { EditorBridge } from "./integrations/EditorBridge.js";
import { registerChatIntegration } from "./integrations/ChatParticipant.js";
import { registerInlineEdit } from "./integrations/InlineEdit.js";
import { generateCommitMessage } from "./integrations/GitCommit.js";
import { ChatViewProvider } from "./providers/ChatViewProvider.js";
import { PlanViewProvider } from "./providers/PlanViewProvider.js";
import { SettingsPanel } from "./panels/SettingsPanel.js";
import { PlanEditorPanel } from "./panels/PlanEditorPanel.js";
import { WaterfallPanel, WaterfallTraceStore } from "./panels/WaterfallPanel.js";
import { FingerprintPanel } from "./panels/FingerprintPanel.js";
import { ReceiptPanel } from "./panels/ReceiptPanel.js";
import { ChangesReviewPanel } from "./panels/ChangesReviewPanel.js";
import { SessionTabPanel } from "./panels/SessionTabPanel.js";
import { PythonBridge, formatTimestamp } from "./server/PythonBridge.js";
import { RpcClient } from "./server/RpcClient.js";
import { recordFeatureUse, setFeatureUsageClient, setFeatureUsageGate } from "./telemetry/featureUsage.js";
import { FeedbackNotifications } from "./engagement/feedbackNotifications.js";
import { WaitlistController } from "./engagement/waitlistController.js";
import { AttentionKind, BackgroundSessions, describeToolActivity } from "./backgroundSessions.js";
import { confirmTurnOnAirGap, currentAirGap } from "./airgapState.js";
import { airGapStatusLine } from "./airgap.js";
import { openReviewForPosting, postActiveReview, reviewPullRequest } from "./integrations/pullRequest/reviewPullRequest.js";
import { RepoViewPanel, targetFromTreeItem } from "./panels/RepoViewPanel.js";
import { watchForReviews } from "./integrations/pullRequest/reviewNotifications.js";

let pythonBridge: PythonBridge | null = null;
let statusBarItem: vscode.StatusBarItem;
let currentPlan: any = null;

let lastBoundStatusBarClient: RpcClient | null = null;

/** Status bar state for a failed start/restart — must be set from every
 *  failure path, otherwise the warm-up spinner spins forever. */
function markEngineStartFailed() {
  engineReady = false;
  if (statusBarItem) {
    statusBarItem.text = "$(alert) Andromity";
    statusBarItem.tooltip = "Andromity engine failed to start — run 'Andromity: System Setup Check'";
  }
}

const COMMIT_TRAILER_SETTINGS: Record<string, string> = {
  includeCoAuthor: "include_co_author",
  includeAssistedBy: "include_assisted_by",
};

/** Mirror explicitly configured commit-trailer settings into the daemon's
 *  config.toml so commits made by the agent itself honour the same choice.
 *  Unset values are left alone so a choice made in the TUI is not overwritten. */
function syncCommitTrailerSettings(client: RpcClient | null | undefined) {
  if (!client) return;
  for (const [setting, key] of Object.entries(COMMIT_TRAILER_SETTINGS)) {
    const inspected = vscode.workspace.getConfiguration("andromity").inspect<boolean>(setting);
    // This writes the global config.toml, so an untrusted repo's value must not reach it.
    const value = vscode.workspace.isTrusted === false
      ? inspected?.globalValue
      : inspected?.workspaceFolderValue ?? inspected?.workspaceValue ?? inspected?.globalValue;
    if (value === undefined) continue;
    void client.call("config.set", { section: "default", key, value }).catch(() => {});
  }
}

/** Mirror `andromity.ollamaHost` into config.toml's Ollama connection so the engine
 *  uses the server the extension checks. Only the user-level value counts: a
 *  repository's settings must not redirect Ollama traffic, which carries code. */
function syncOllamaHostSetting(client: RpcClient | null | undefined) {
  if (!client) return;
  const url = vscode.workspace.getConfiguration("andromity").inspect<string>("ollamaHost")?.globalValue;
  if (!url) return;
  void client.call("config.set_ollama_host", { url }).catch((err: any) => {
    void vscode.window.showWarningMessage(`Andromity: andromity.ollamaHost was not applied. ${err?.message || err}`);
  });
}

let configWarningShown = false;

/** A config.toml that fails to parse is replaced by defaults on the next save, so
 *  say so once and point to the copy the engine kept. */
async function warnIfConfigUnreadable(client: RpcClient) {
  if (configWarningShown) return;
  const status = await client
    .call<{ path: string; load_error: string | null; unreadable_copy: string | null }>("config.status", {})
    .catch(() => null);
  if (!status?.load_error) return;
  configWarningShown = true;
  const copy = status.unreadable_copy;
  const detail = copy
    ? ` Your previous file, with your API keys, was kept as ${copy}. Fix its syntax, copy it over config.toml, and restart Andromity.`
    : " Fix its syntax and restart Andromity.";
  const actions = copy ? ["Open Saved Copy", "Open config.toml"] : ["Open config.toml"];
  const choice = await vscode.window.showWarningMessage(
    `Andromity couldn't read config.toml (${status.load_error}) and is using default settings.${detail}`,
    ...actions
  );
  const target = choice === "Open Saved Copy" ? copy : choice === "Open config.toml" ? status.path : null;
  if (target) await vscode.window.showTextDocument(vscode.Uri.file(target));
}

const activeRunningSessions = new Set<string>();

/** Reflects daemon turn state in the status bar across all parallel sessions. */
function bindStatusBarEvents(client: RpcClient) {
  if (lastBoundStatusBarClient === client) return;
  lastBoundStatusBarClient = client;

  // Called for every streamed token: only touch the status bar and context key
  // when something visible changes.
  const markRunning = (activity: (params: any) => string) => (params?: any) => {
    const sid = params?.session_id || "main";
    if (backgroundSessions?.markActivity(sid, activity(params))) renderStatusBar();
    if (activeRunningSessions.has(sid)) return;
    const wasIdle = activeRunningSessions.size === 0;
    activeRunningSessions.add(sid);
    if (wasIdle) {
      void vscode.commands.executeCommand("setContext", "andromity.isAgentRunning", true);
    }
  };

  const markFinished = (params?: any) => {
    if (params?.session_id) {
      activeRunningSessions.delete(params.session_id);
    } else {
      activeRunningSessions.clear();
    }
    backgroundSessions?.markFinished(params?.session_id);
    renderStatusBar();
    if (activeRunningSessions.size === 0) {
      void vscode.commands.executeCommand("setContext", "andromity.isAgentRunning", false);
    }
  };

  const markAttention = (kind: AttentionKind) => (params?: any) => {
    const sid = params?.session_id || "main";
    if (!backgroundSessions) return;
    const alreadyWaiting = backgroundSessions.hasAttention(sid);
    backgroundSessions.markAttention(sid, kind);
    renderStatusBar();
    if (!alreadyWaiting && !params?.scheduled && backgroundSessions.needsNotification(sid)) {
      notifySessionNeedsYou(backgroundSessions, sid, kind);
    }
  };

  client.on("agent/started", markRunning(() => "Working"));
  client.on("agent/textDelta", markRunning(() => "Writing a reply"));
  client.on("agent/toolStart", markRunning((params) => describeToolActivity(params?.tool_name)));
  client.on("agent/toolApprovalRequired", markAttention("approval"));
  client.on("agent/askQuestions", markAttention("question"));
  client.on("agent/done", markFinished);
  client.on("agent/cancelled", markFinished);
  client.on("agent/error", markFinished);
}

let backgroundSessions: BackgroundSessions | null = null;
/** Starting, reconnecting and failed engine states own the status bar until the engine is ready. */
let engineReady = false;

/** Connection attempts the engine refused in air-gap mode since it started. */
let airGapBlockedCount = 0;

function renderStatusBar() {
  if (!statusBarItem || !backgroundSessions || !engineReady) return;
  const view = backgroundSessions.render();
  const airGap = currentAirGap();
  statusBarItem.text = airGap.enabled ? view.text.replace("$(andromity-logo)", "$(shield)") : view.text;
  statusBarItem.tooltip = airGap.enabled ? airGapStatusLine(airGap, airGapBlockedCount) + "\n\n" + view.tooltip : view.tooltip;
  statusBarItem.command = view.openSessionId
    ? { command: "andromity.switchSessionById", title: "Open session", arguments: [view.openSessionId] }
    : "andromity.openChat";
}

/** One quiet notice per waiting request; it opens the session and offers no approve/deny shortcut. */
function notifySessionNeedsYou(sessions: BackgroundSessions, sessionId: string, kind: AttentionKind) {
  const name = sessions.label(sessionId);
  const message = kind === "approval"
    ? `Andromity: "${name}" needs your approval.`
    : `Andromity: "${name}" has a question for you.`;
  void vscode.window.showInformationMessage(message, "Open").then((choice) => {
    if (choice === "Open") void vscode.commands.executeCommand("andromity.switchSessionById", sessionId);
  });
}

// Commands other code runs on the user's behalf; recording them would only echo the action that triggered them.
const UNTRACKED_COMMANDS = new Set([
  "andromity.switchSessionById", "andromity.sendPrompt", "andromity.refreshSessions",
  "andromity.refreshCrons", "andromity.refreshChanges", "andromity.openFileDiff",
]);

/** Registers an andromity.* command and records which commands people actually use (the name only). */
function registerTrackedCommand(id: string, handler: (...args: any[]) => any): vscode.Disposable {
  return vscode.commands.registerCommand(id, (...args: any[]) => {
    if (!UNTRACKED_COMMANDS.has(id)) recordFeatureUse("cmd_" + id.replace(/^andromity\./, ""));
    return handler(...args);
  });
}

export async function activate(context: vscode.ExtensionContext) {
  setFeatureUsageGate(() =>
    (vscode.env.isTelemetryEnabled ?? true) && vscode.workspace.getConfiguration("andromity").get<boolean>("telemetry", true) !== false);
  ReceiptPanel.configureFeedback(context.globalState, String(context.extension.packageJSON.version || ""));
  const outputChannel = vscode.window.createOutputChannel("Andromity");
  context.subscriptions.push(outputChannel);
  const log = (msg: string) => {
    outputChannel.appendLine(`[${formatTimestamp()}] ${msg}`);
  };
  log("[Andromity] Activating extension...");
  void vscode.commands.executeCommand("setContext", "andromity.isAgentRunning", false);

  // 1. Initialize Python Bridge Daemon
  pythonBridge = new PythonBridge(outputChannel);
  context.subscriptions.push({
    dispose: () => {
      pythonBridge?.dispose();
    },
  });

  // 2. Initialize Status Bar Item
  // Daemon loads in the background, so start in "warming up" state and flip to
  // the idle logo only once the engine signals onClientReady.
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = "andromity.openChat";
  statusBarItem.text = "$(sync~spin) Andromity";
  statusBarItem.tooltip = "Andromity Coding Agent — starting engine...";
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  // 3. Register Providers
  const chatProvider = new ChatViewProvider(context.extensionUri, context);
  backgroundSessions = new BackgroundSessions({
    currentSessionId: () => chatProvider.getCurrentSessionId(),
    isChatVisible: () => chatProvider.isViewVisible(),
    isShownInTab: (sid) => SessionTabPanel.getAllPanels().some((panel) => panel.sessionId === sid && panel.visible),
    isWindowFocused: () => vscode.window.state.focused,
    sessionName: (sid) => chatProvider.getSessionName(sid),
  });
  context.subscriptions.push(
    chatProvider.onDidChangeViewState(renderStatusBar),
    vscode.window.onDidChangeWindowState(renderStatusBar),
  );
  chatProvider.setPythonBridge(pythonBridge);
  SettingsPanel.extensionContext = context;
  SettingsPanel.chatProvider = chatProvider;
  const planProvider = new PlanViewProvider(context.extensionUri);
  chatProvider.setPlanViewProvider(planProvider);
  const feedbackNotifications = new FeedbackNotifications(context);
  chatProvider.setFeedbackCheckIn(feedbackNotifications);
  feedbackNotifications.setCheckInPresenter(() => chatProvider.showFeedbackCheckIn());
  const waitlist = new WaitlistController(context);
  chatProvider.setWaitlist(waitlist);
  SettingsPanel.waitlist = waitlist;
  context.subscriptions.push(waitlist.onDidChange(() => {
    chatProvider.broadcastToWebviews(waitlist.stateMessage());
    SettingsPanel.postWaitlistState();
  }));

  context.subscriptions.push(watchForReviews(context, {
    host: chatProvider.reviewHost(),
    show: (target) => { RepoViewPanel.show(context.extensionUri, chatProvider.reviewHost(), { ...target, tab: "conversation" }); },
  }));

  // Plan approve/reject flows through the chat session + queue (TUI parity).
  planProvider.setPlanActionHandler(async (approved, feedback, sessionId) => {
    await chatProvider.handlePlanApproval(approved, feedback, sessionId);
  });

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, chatProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  context.subscriptions.push(
    vscode.window.registerUriHandler({
      async handleUri(uri: vscode.Uri) {
        log(`[Andromity] Received protocol URI: ${uri.with({ query: "", fragment: "" }).toString()}`);
        const fullUriStr = uri.toString(true);
        let decodedStr = fullUriStr;
        try {
          while (decodedStr.includes("%3F") || decodedStr.includes("%3D") || decodedStr.includes("%26")) {
            const next = decodeURIComponent(decodedStr);
            if (next === decodedStr) break;
            decodedStr = next;
          }
        } catch {}

        const pathPart = uri.path.replace(/^\//, "");
        const isAuthUri =
          pathPart === "auth" ||
          pathPart.startsWith("auth") ||
          pathPart === "login" ||
          pathPart === "oauth" ||
          uri.path.includes("/auth") ||
          decodedStr.includes("/auth");

        if (isAuthUri) {
          const queryParams = new URLSearchParams(uri.query);
          const qMatches = decodedStr.match(/[?&](state|token|key|session|api_key|code|username|user|name|email)=([^&?#]+)/g) || [];
          for (const m of qMatches) {
            const eqIdx = m.indexOf("=");
            if (eqIdx !== -1) {
              const k = m.slice(1, eqIdx);
              const v = decodeURIComponent(m.slice(eqIdx + 1));
              if (!queryParams.has(k)) {
                queryParams.set(k, v);
              }
            }
          }

          const state = queryParams.get("state");
          const expectedState = context.secrets ? await context.secrets.get("andromity.oauth_state") : null;

          // Every sign-in starts from openLogin(), which stores a nonce. A callback without a
          // pending nonce is an unsolicited link and could sign the user into someone else's account.
          if (!expectedState || !state || state !== expectedState) {
            log("[Andromity] OAuth CSRF state verification failed");
            vscode.window.showErrorMessage("Andromity sign-in link expired or was not started from this editor. Use Sign in again.");
            return;
          }
          await context.secrets.delete("andromity.oauth_state");

          const rawToken = queryParams.get("token") || queryParams.get("key") || queryParams.get("session") || queryParams.get("api_key") || queryParams.get("code");
          const token = rawToken ? rawToken.trim() : null;
          const rawUsername = queryParams.get("username") || queryParams.get("user") || queryParams.get("name") || undefined;
          const username = rawUsername ? rawUsername.trim().replace(/[^a-zA-Z0-9_\-\.]/g, "").slice(0, 64) : undefined;
          const rawEmail = queryParams.get("email") || undefined;
          const email = rawEmail ? rawEmail.trim().slice(0, 128) : undefined;

          // Validate token character set and length to prevent control character / payload injection
          if (token && !/^[a-zA-Z0-9_\-\.]{12,512}$/.test(token)) {
            log("[Andromity] Rejected malformed token in auth URI callback");
            vscode.window.showErrorMessage("Andromity authentication rejected: Malformed token format received.");
            return;
          }

          if (token) {
            log("[Andromity] OAuth token received via 1-click URI handler");
            if (pythonBridge) await pythonBridge.waitForClient(3000);
            await chatProvider.handleAuthToken(token, username, email);
            if (SettingsPanel.currentPanel) {
              await SettingsPanel.currentPanel.loadData(true);
            }
          } else {
            vscode.window.showWarningMessage("Andromity auth callback received but no token was present in the URL.");
          }
        }
      },
    })
  );

  const integrationDeps = {
    waitForClient: (timeoutMs: number) => pythonBridge?.waitForClient(timeoutMs) ?? Promise.resolve(null),
    getTurnDefaults: () => chatProvider.getTurnDefaults(),
  };
  registerChatIntegration(context, integrationDeps);
  registerInlineEdit(context, integrationDeps);

  // 4. Register Code Actions Provider
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      { scheme: "file" },
      new AndromityCodeActionProvider(),
      { providedCodeActionKinds: AndromityCodeActionProvider.providedCodeActionKinds }
    )
  );

  // 5. Connect Python Daemon and wire to providers on every (re)connection
  let connectedPreviously = false;
  pythonBridge.onClientReady((rpcClient) => {
    setFeatureUsageClient(rpcClient);
    if (connectedPreviously) recordFeatureUse("reconnect_completed");
    connectedPreviously = true;
    chatProvider.setRpcClient(rpcClient);
    planProvider.setRpcClient(rpcClient);
    syncCommitTrailerSettings(rpcClient);
    syncOllamaHostSetting(rpcClient);
    void warnIfConfigUnreadable(rpcClient);
    SettingsPanel.schedulePrewarm(rpcClient);
    SettingsPanel.currentPanel?.setRpcClient(rpcClient);
    // Reconnect live MCP sessions on every daemon launch, independently of the Hub.
    void rpcClient.call<Array<{ name: string; status: string; disabled: boolean }>>(
      "mcp.list", { project_path: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath }, 120000
    ).then(async (servers) => {
      SettingsPanel.updateMcpServers(servers);
      const failed = servers.filter(server => !server.disabled &&
        ["error", "needs_auth", "needs_trust", "legacy_endpoint"].includes(server.status));
      if (!failed.length) return;
      const choice = await vscode.window.showWarningMessage(
        `Andromity: MCP servers need attention: ${failed.map(server => server.name).join(", ")}. Open MCP settings to authenticate, trust the workspace, or retry.`,
        "Open MCP Settings"
      );
      if (choice === "Open MCP Settings") {
        SettingsPanel.createOrShow(context.extensionUri, rpcClient, "mcp");
      }
    }).catch(() => {
      void vscode.window.showWarningMessage("Andromity: MCP startup could not finish. Open MCP settings and retry.");
    });
    PlanEditorPanel.currentPanel?.setRpcClient(rpcClient);
    ChangesReviewPanel.currentPanel?.setRpcClient(rpcClient);
    WaterfallTraceStore.init(rpcClient);
    bindStatusBarEvents(rpcClient);

    // Engine is warm: show the idle logo, plus any background sessions.
    engineReady = true;
    renderStatusBar();

    airGapBlockedCount = 0;
    rpcClient.on("airgap/blocked", (params: any) => {
      airGapBlockedCount++;
      log(`[Andromity] Air-gap mode blocked a ${params?.kind || "connection"} to ${params?.target || "an outside host"}.`);
      renderStatusBar();
    });

    rpcClient.on("agent/planApproval", (params: any) => {
      if (params?.plan) {
        currentPlan = params.plan;
        chatProvider.updateCurrentPlan(params.plan, params.session_id);
        planProvider.updatePlan(params.plan, params.session_id);
        PlanEditorPanel.createOrShow(
          context.extensionUri,
          params.plan,
          rpcClient,
          async (approved, feedback, sid) => {
            await chatProvider.handlePlanApproval(approved, feedback, sid || params.session_id);
          },
          params.session_id
        );
      }
    });

    rpcClient.on("agent/planUpdated", (params: any) => {
      if (params?.plan) {
        currentPlan = params.plan;
        chatProvider.updateCurrentPlan(params.plan, params.session_id);
        planProvider.updatePlan(params.plan, params.session_id);
        PlanEditorPanel.currentPanel?.updatePlan(params.plan, params.session_id);
      }
    });

    rpcClient.on("agent/done", (params: any) => {
      void feedbackNotifications.onTurnCompleted({ outcome: params?.outcome, scheduled: params?.scheduled }).catch(() => {});
    });

    log("[Andromity] Python daemon client wired successfully.");
  });

  const promptSetupGuide = async (errMessage: string) => {
    log(`[Andromity] Setup issue: ${errMessage}`);
    const choice = await vscode.window.showErrorMessage(
      `Andromity: ${errMessage}`,
      "Run Setup Check",
      "Open Settings",
      "View Logs"
    );

    if (choice === "Run Setup Check") {
      vscode.commands.executeCommand("andromity.checkSetup");
    } else if (choice === "Open Settings") {
      vscode.commands.executeCommand("andromity.openSettings");
    } else if (choice === "View Logs") {
      outputChannel.show(true);
    }
  };

  pythonBridge
    .start()
    .catch((err) => {
      log(`[Andromity] Failed to start Python daemon: ${err.message}`);
      markEngineStartFailed();
      promptSetupGuide(err.message);
    });

  // Daemon dropped (crash / restart / TCP close) — show warm-up spinner again
  // until the reconnecting daemon signals onClientReady.
  pythonBridge.onClientDisconnected(() => {
    engineReady = false;
    statusBarItem.text = "$(sync~spin) Andromity";
    statusBarItem.tooltip = "Andromity Coding Agent — reconnecting engine...";
  });

  // Auto-restart bridge when user changes pythonPath or serverPort in settings
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (e.affectsConfiguration("andromity.pythonPath") || e.affectsConfiguration("andromity.serverPort")) {
        log("[Andromity] Python/Server configuration changed. Reloading daemon...");
        try {
          await pythonBridge?.restart();
          vscode.window.showInformationMessage("Andromity daemon reloaded with new configuration.");
        } catch (err: any) {
          markEngineStartFailed();
          promptSetupGuide(err.message);
        }
      }

      if (e.affectsConfiguration("andromity.airGap")) {
        const airGap = currentAirGap();
        log(`[Andromity] Air-gap setting changed (now ${airGap.enabled ? "on, " + airGap.source : "off"}). Restarting the engine...`);
        chatProvider.broadcastAirGapState();
        try {
          engineReady = false;
          await pythonBridge?.restart();
          void vscode.window.showInformationMessage(airGap.enabled
            ? "Air-gap mode is on. Andromity can now reach only this machine" + (airGap.allowedHosts.length ? " and your allowed hosts." : ".")
            : "Air-gap mode is off. Andromity can use the internet again.");
        } catch (err: any) {
          markEngineStartFailed();
          promptSetupGuide(err.message);
        }
        renderStatusBar();
      }

      if (e.affectsConfiguration("andromity.telemetry")) {
        const isEnabled = (vscode.env.isTelemetryEnabled ?? true) && vscode.workspace.getConfiguration("andromity").get<boolean>("telemetry", true);
        try {
          await pythonBridge?.getClient()?.call("config.set", {
            section: "default",
            key: "telemetry",
            value: isEnabled,
          });
          log(`[Andromity] Telemetry configuration synced to daemon: ${isEnabled ? "ON" : "OFF"}`);
        } catch {}
      }

      if (e.affectsConfiguration("andromity.includeCoAuthor") || e.affectsConfiguration("andromity.includeAssistedBy")) {
        syncCommitTrailerSettings(pythonBridge?.getClient());
      }

      if (e.affectsConfiguration("andromity.ollamaHost")) {
        syncOllamaHostSetting(pythonBridge?.getClient());
      }
    })
  );

  // Sync VS Code global telemetry setting changes to the daemon
  if (vscode.env.onDidChangeTelemetryEnabled) {
    context.subscriptions.push(
      vscode.env.onDidChangeTelemetryEnabled(async (enabled) => {
        const isEnabled = enabled && vscode.workspace.getConfiguration("andromity").get<boolean>("telemetry", true);
        try {
          await pythonBridge?.getClient()?.call("config.set", {
            section: "default",
            key: "telemetry",
            value: isEnabled,
          });
          log(`[Andromity] Global VS Code telemetry state changed: ${isEnabled ? "ON" : "OFF"}`);
        } catch {}
      })
    );
  }

  // 6. Register Commands
  context.subscriptions.push(
    registerTrackedCommand("andromity.checkSetup", async () => {
      outputChannel.show(true);
      outputChannel.appendLine("========================================");
      outputChannel.appendLine("  Andromity — System Setup Check");
      outputChannel.appendLine("========================================");

      if (!pythonBridge) {
        outputChannel.appendLine("Daemon bridge is not initialized.");
        return;
      }

      if (pythonBridge.isConnected()) {
        const isBundled = pythonBridge.isUsingBundledBinary();
        const pid = pythonBridge.getRunningPid();
        outputChannel.appendLine(`Engine Mode:    ${isBundled ? "Bundled Standalone Binary (Zero-Python)" : "System Python Subprocess"}`);
        outputChannel.appendLine(`Daemon Status:  ONLINE & CONNECTED ${pid ? `(PID: ${pid})` : ""}`);
        outputChannel.appendLine(`Health:         ✅ 100% Ready (All features active)`);
        outputChannel.appendLine("========================================");
        
        vscode.window.showInformationMessage(
          `✅ Andromity Engine is running smoothly (${isBundled ? "Bundled Binary" : "Python"})!`,
          "Open Settings",
          "Restart Server"
        ).then(async (choice) => {
          if (choice === "Open Settings") {
            vscode.commands.executeCommand("andromity.openSettings");
          } else if (choice === "Restart Server") {
            try {
              await pythonBridge?.restart();
            } catch (e: any) {
              markEngineStartFailed();
              vscode.window.showErrorMessage(`Failed to restart engine: ${e.message}`);
            }
          }
        });
        return;
      }

      // If offline, check what options are available
      const hasBinary = pythonBridge.hasBundledBinary();
      outputChannel.appendLine(`Bundled Binary: ${hasBinary ? "FOUND" : "NOT FOUND"}`);

      const status = await pythonBridge.checkPythonStatus();
      outputChannel.appendLine(`Resolved Python Path: ${status.path}`);
      outputChannel.appendLine(`Python Installed:     ${status.installed ? `YES (${status.version || "detected"})` : "NO"}`);
      outputChannel.appendLine(`Version Supported:    ${status.isVersionSupported ? "YES (3.11+)" : "NO"}`);
      outputChannel.appendLine(`Andromity Package:    ${status.hasAndromityPackage ? "YES" : "NO / Workspace Source Mode"}`);
      if (status.errorMessage) {
        outputChannel.appendLine(`Diagnostic Info:      ${status.errorMessage}`);
      }
      outputChannel.appendLine("========================================");

      if (hasBinary) {
        const choice = await vscode.window.showInformationMessage(
          "Bundled AI Engine binary detected. Start daemon now?",
          "Start Daemon"
        );
        if (choice === "Start Daemon") {
          try {
            await pythonBridge.restart();
          } catch (e: any) {
            markEngineStartFailed();
            vscode.window.showErrorMessage(`Failed to start daemon: ${e.message}`);
          }
        }
      } else if (status.installed && status.isVersionSupported) {
        const restartChoice = await vscode.window.showInformationMessage(
          `✅ Python ${status.version || ""} is ready! (${status.path})`,
          "Restart Daemon",
          "Open Settings"
        );
        if (restartChoice === "Restart Daemon") {
          try {
            await pythonBridge.restart();
            vscode.window.showInformationMessage("Andromity daemon restarted successfully.");
          } catch (e: any) {
            markEngineStartFailed();
            promptSetupGuide(e.message);
          }
        } else if (restartChoice === "Open Settings") {
          vscode.commands.executeCommand("andromity.openSettings");
        }
      } else {
        promptSetupGuide(status.errorMessage || "Python 3.11+ executable not found.");
      }
    }),

    registerTrackedCommand("andromity.openChat", async () => {
      try {
        await vscode.commands.executeCommand("workbench.action.focusAuxiliaryBar");
      } catch {}
      await vscode.commands.executeCommand("andromity.chatView.focus");
    }),

    registerTrackedCommand("andromity.newSession", async () => {
      const client = pythonBridge?.getClient();
      if (client) {
        try {
          const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
          const res = await client.call<any>("session.create", {
            name: `Session ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
            project_path: workspaceFolder,
          });
          if (res?.id) {
            chatProvider.setCurrentSessionId(res.id);
            await vscode.commands.executeCommand("andromity.chatView.focus");
          }
        } catch (e: any) {
          vscode.window.showErrorMessage(`Failed to create session: ${e.message}`);
        }
      } else {
        vscode.window.showWarningMessage("Andromity daemon is not connected yet.");
      }
    }),

    registerTrackedCommand("andromity.switchSessionById", (sessionId: string) => {
      chatProvider.setCurrentSessionId(sessionId);
      vscode.commands.executeCommand("andromity.chatView.focus");
    }),

    registerTrackedCommand("andromity.askAboutSelection", async () => {
      const editorContext = EditorBridge.getActiveContext();
      if (!editorContext.selectedText) {
        vscode.window.showInformationMessage("Select some code first to ask Andromity.");
        return;
      }
      const prompt = await vscode.window.showInputBox({
        prompt: "What would you like to ask Andromity about this selection?",
        placeHolder: "e.g., How can I optimize this algorithm?",
      });
      if (prompt) {
        await chatProvider.sendPromptFromExternal(prompt, editorContext, { taskName: "Code Selection Inquiry" });
      }
    }),

    registerTrackedCommand("andromity.explainCode", async () => {
      const editorContext = EditorBridge.getActiveContext();
      if (!editorContext.selectedText && !editorContext.fileText) {
        vscode.window.showInformationMessage("Select some code or open a file first to explain.");
        return;
      }
      await chatProvider.sendPromptFromExternal("Explain this code step-by-step in detail.", editorContext, { taskName: "Explain Code" });
    }),

    registerTrackedCommand("andromity.fixErrors", async (uri?: vscode.Uri, diagnostics?: vscode.Diagnostic[]) => {
      const editorContext = EditorBridge.getActiveContext();
      let prompt = "Please analyze and fix the errors/diagnostics reported in this code.";
      if (diagnostics && diagnostics.length > 0) {
        const diagText = diagnostics.map(d => `[Line ${d.range.start.line + 1}] ${d.message}`).join("\n");
        prompt += `\n\nReported Diagnostics:\n\`\`\`\n${diagText}\n\`\`\``;
      } else if (editorContext.diagnostics && editorContext.diagnostics.length > 0) {
        const diagText = editorContext.diagnostics.map(d => `[Line ${d.line}] ${d.message}`).join("\n");
        prompt += `\n\nReported Diagnostics:\n\`\`\`\n${diagText}\n\`\`\``;
      }
      await chatProvider.sendPromptFromExternal(prompt, editorContext, { taskName: "Fix Code Diagnostics" });
    }),

    registerTrackedCommand("andromity.generateTests", async () => {
      const editorContext = EditorBridge.getActiveContext();
      if (!editorContext.selectedText && !editorContext.fileText) {
        vscode.window.showInformationMessage("Open a file or select code first to generate unit tests.");
        return;
      }
      const prompt = "Write comprehensive unit tests with edge cases for this code.";
      await chatProvider.sendPromptFromExternal(prompt, editorContext, { taskName: "Generate Unit Tests" });
    }),

    registerTrackedCommand("andromity.undoTurn", async () => {
      await vscode.commands.executeCommand("andromity.chatView.focus");
      await chatProvider.requestUndoTurn();
    }),

    registerTrackedCommand("andromity.undo", async () => {
      await vscode.commands.executeCommand("andromity.chatView.focus");
      await chatProvider.requestUndoTurn();
    }),

    registerTrackedCommand("andromity.sendPrompt", async (promptText: string) => {
      await vscode.commands.executeCommand("andromity.chatView.focus");
      if (promptText) {
        await chatProvider.sendPromptFromExternal(promptText, undefined, { taskName: "External Task" });
      }
    }),

    registerTrackedCommand("andromity.compactSession", async () => {
      await chatProvider.compactSession();
    }),

    registerTrackedCommand("andromity.viewGitDiff", async () => {
      await chatProvider.pickAndShowFileDiff();
    }),

    registerTrackedCommand("andromity.showSessions", async () => {
      await vscode.commands.executeCommand("andromity.chatView.focus");
      chatProvider.toggleSessionsDrawer();
    }),

    registerTrackedCommand("andromity.openPlanTab", async (plan?: any, sessionId?: string) => {
      const activeSid = sessionId || chatProvider.getCurrentSessionId();
      const planToShow = plan || currentPlan || chatProvider.getCurrentPlan();
      PlanEditorPanel.createOrShow(
        context.extensionUri,
        planToShow,
        pythonBridge?.getClient() || null,
        async (approved, feedback, sid) => {
          await chatProvider.handlePlanApproval(approved, feedback, sid || activeSid);
        },
        activeSid
      );
    }),

    registerTrackedCommand("andromity.openCrons", () => {
      SettingsPanel.createOrShow(
        context.extensionUri,
        pythonBridge?.getClient() || null,
        "crons",
        () => chatProvider.refreshConfig()
      );
    }),

    registerTrackedCommand("andromity.openPersonalisation", () => {
      SettingsPanel.createOrShow(
        context.extensionUri,
        pythonBridge?.getClient() || null,
        "personalisation",
        () => {
          chatProvider.broadcastWallpaperConfig();
          chatProvider.broadcastMascotConfig();
        }
      );
    }),

    registerTrackedCommand("andromity.addToChat", (uri?: vscode.Uri, range?: vscode.Range) => {
      const editor = vscode.window.activeTextEditor;
      const target = uri instanceof vscode.Uri ? uri : editor?.document.uri;
      if (!target) return;
      const selection = range ?? editor?.selection;
      const start = (selection?.start.line ?? 0) + 1;
      // A selection ending at column 0 of the next line doesn't include that line.
      const endLine = selection && !selection.isEmpty && selection.end.character === 0 && selection.end.line > selection.start.line
        ? selection.end.line
        : (selection?.end.line ?? 0) + 1;
      chatProvider.attachSelection(target.fsPath, start, endLine);
    }),

    registerTrackedCommand("andromity.attachFileToContext", async (uri?: vscode.Uri) => {
      let targetPath = uri?.fsPath;
      if (!targetPath) {
        targetPath = vscode.window.activeTextEditor?.document?.fileName;
      }
      if (targetPath) {
        chatProvider.attachFile(targetPath);
      } else {
        await chatProvider.pickAndAttachFile();
      }
    }),

    registerTrackedCommand("andromity.openFileDiff", async (filePath: string, isUntracked: boolean) => {
      await chatProvider.openFileDiff(filePath, isUntracked);
    }),

    registerTrackedCommand("andromity.openReview", (filePath?: string) => {
      chatProvider.openReviewWebview(typeof filePath === "string" ? filePath : undefined);
    }),

    registerTrackedCommand("andromity.openChangesReview", (filePath?: string) => {
      chatProvider.openReviewWebview(typeof filePath === "string" ? filePath : undefined);
    }),

    registerTrackedCommand("andromity.createPullRequest", () => {
      chatProvider.createPullRequest();
    }),

    registerTrackedCommand("andromity.reviewPullRequest", async () => {
      await reviewPullRequest(chatProvider.reviewHost());
    }),

    registerTrackedCommand("andromity.postPullRequestReview", async (sessionId?: unknown) => {
      await openReviewForPosting(chatProvider.reviewHost(), typeof sessionId === "string" ? sessionId : undefined);
    }),

    registerTrackedCommand("andromity.postReviewDocument", async () => {
      await postActiveReview();
    }),

    registerTrackedCommand("andromity.openPullRequestsView", () => {
      RepoViewPanel.show(context.extensionUri, chatProvider.reviewHost());
    }),

    registerTrackedCommand("andromity.reviewFromGitHubTree", (node?: unknown) => {
      const target = targetFromTreeItem(node);
      RepoViewPanel.show(context.extensionUri, chatProvider.reviewHost(), target && target.kind === "pr" ? { ...target, sheet: "review" } : undefined);
    }),

    registerTrackedCommand("andromity.askFromGitHubTree", (node?: unknown) => {
      const target = targetFromTreeItem(node);
      RepoViewPanel.show(context.extensionUri, chatProvider.reviewHost(), target ? { ...target, sheet: "ask" } : undefined);
    }),

    registerTrackedCommand("andromity.refreshSessions", () => {
      void chatProvider.fetchAndPostSessions();
    }),

    registerTrackedCommand("andromity.openSessionInTab", (item?: any) => {
      const sessionId = item?.session?.id || item?.id;
      const sessionName = item?.session?.name || item?.name;
      chatProvider.openSessionInTab(sessionId, sessionName);
    }),

    registerTrackedCommand("andromity.openWaterfall", (item?: any) => {
      const sessionId = item?.session?.id || item?.id || chatProvider.getCurrentSessionId();
      const sessionName = item?.session?.name || item?.name || "Chat Session";
      if (sessionId) {
        WaterfallPanel.createOrShow(
          context.extensionUri,
          sessionId,
          sessionName,
          pythonBridge?.getClient() || null,
          context,
          vscode.ViewColumn.Active
        );
      } else {
        vscode.window.showInformationMessage("No active session to open waterfall trace for.");
      }
    }),

    registerTrackedCommand("andromity.openFingerprint", (item?: any) => {
      const sessionId = item?.session?.id || item?.id || chatProvider.getCurrentSessionId();
      const sessionName = item?.session?.name || item?.name || "Chat Session";
      if (sessionId) {
        FingerprintPanel.createOrShow(
          context.extensionUri,
          sessionId,
          sessionName,
          pythonBridge?.getClient() || null,
          context,
          vscode.ViewColumn.Active
        );
      } else {
        vscode.window.showInformationMessage("No active session to open Fingerprint trace for.");
      }
    }),

    registerTrackedCommand("andromity.openReceipt", (item?: any) => {
      const sessionId = item?.session?.id || item?.id || chatProvider.getCurrentSessionId();
      const sessionName = item?.session?.name || item?.name || "Chat Session";
      if (!sessionId) {
        vscode.window.showInformationMessage("Start a chat first. Each finished turn gets a receipt.");
        return;
      }
      recordFeatureUse("receipt_opened_cmd", { sessionId });
      ReceiptPanel.createOrShow(context.extensionUri, sessionId, sessionName, pythonBridge?.getClient() || null);
    }),

    registerTrackedCommand("andromity.fixNotebookCell", async (cell?: vscode.NotebookCell) => {
      let code = "";
      let outputText = "";
      const targetCell = cell || (vscode.window.activeNotebookEditor?.selection ? vscode.window.activeNotebookEditor.notebook.cellAt(vscode.window.activeNotebookEditor.selection.start) : undefined);
      if (targetCell) {
        code = targetCell.document.getText();
        for (const out of targetCell.outputs || []) {
          for (const item of out.items || []) {
            try {
              outputText += new TextDecoder().decode(item.data) + "\n";
            } catch {}
          }
        }
      }
      if (!code) {
        vscode.window.showInformationMessage("Select a notebook cell with an error to diagnose.");
        return;
      }
      let prompt = `This Jupyter notebook cell encountered an error. Please diagnose the issue and provide the corrected code:\n\n\`\`\`python\n${code}\n\`\`\``;
      if (outputText.trim()) {
        prompt += `\n\nExecution Output / Traceback:\n\`\`\`\n${outputText.trim().slice(0, 3000)}\n\`\`\``;
      }
      await vscode.commands.executeCommand("andromity.chatView.focus");
      await chatProvider.sendPromptFromExternal(prompt, undefined, { taskName: "Notebook Cell Fix" });
    }),

    registerTrackedCommand("andromity.explainNotebookCell", async (cell?: vscode.NotebookCell) => {
      let code = "";
      let outputText = "";
      const targetCell = cell || (vscode.window.activeNotebookEditor?.selection ? vscode.window.activeNotebookEditor.notebook.cellAt(vscode.window.activeNotebookEditor.selection.start) : undefined);
      if (targetCell) {
        code = targetCell.document.getText();
        for (const out of targetCell.outputs || []) {
          for (const item of out.items || []) {
            try {
              outputText += new TextDecoder().decode(item.data) + "\n";
            } catch {}
          }
        }
      }
      if (!code) {
        vscode.window.showInformationMessage("Select a notebook cell to explain.");
        return;
      }
      let prompt = `Please explain this Jupyter notebook cell step-by-step:\n\n\`\`\`python\n${code}\n\`\`\``;
      if (outputText.trim()) {
        prompt += `\n\nExecution Output:\n\`\`\`\n${outputText.trim().slice(0, 2000)}\n\`\`\``;
      }
      await vscode.commands.executeCommand("andromity.chatView.focus");
      await chatProvider.sendPromptFromExternal(prompt, undefined, { taskName: "Notebook Explanation" });
    }),

    registerTrackedCommand("andromity.fixTerminalError", async () => {
      let terminalText = "";
      try {
        const prev = await vscode.env.clipboard.readText();
        await vscode.commands.executeCommand("workbench.action.terminal.copySelection");
        let current = await vscode.env.clipboard.readText();
        if (current && current !== prev && current.trim()) {
          terminalText = current;
        } else {
          try {
            await vscode.commands.executeCommand("workbench.action.terminal.copyLastCommandAndOutput");
            current = await vscode.env.clipboard.readText();
            if (current && current !== prev && current.trim()) {
              terminalText = current;
            }
          } catch {}
          if (!terminalText) {
            try {
              await vscode.commands.executeCommand("workbench.action.terminal.selectAll");
              await vscode.commands.executeCommand("workbench.action.terminal.copySelection");
              await vscode.commands.executeCommand("workbench.action.terminal.clearSelection");
              current = await vscode.env.clipboard.readText();
              if (current && current.trim()) {
                const lines = current.trim().split(/\r?\n/);
                terminalText = lines.slice(-60).join("\n");
              }
            } catch {}
          }
        }
      } catch {}

      let prompt = "Please analyze my terminal command failure or error output and explain how to fix it.";
      if (terminalText.trim()) {
        prompt = `Please diagnose and fix this terminal error:\n\n\`\`\`terminal\n${terminalText.trim().slice(0, 4000)}\n\`\`\``;
      }
      await vscode.commands.executeCommand("andromity.chatView.focus");
      await chatProvider.sendPromptFromExternal(prompt, undefined, { taskName: "Terminal Diagnostics" });
    }),

    registerTrackedCommand("andromity.refreshCrons", () => {
      void chatProvider.fetchAndPostCrons();
    }),

    registerTrackedCommand("andromity.copyChatMarkdown", async () => {
      await chatProvider.copyCurrentChatAsMarkdown();
    }),

    registerTrackedCommand("andromity.toggleAirGap", async () => {
      const airGap = currentAirGap();
      if (airGap.locked) {
        void vscode.window.showInformationMessage("Air-gap mode was turned on by your organization (ANDROMITY_AIRGAP) and can't be turned off here.");
        return;
      }
      const config = vscode.workspace.getConfiguration("andromity");
      if (airGap.enabled && airGap.source === "workspace") {
        void vscode.window.showInformationMessage("This project's settings turn air-gap mode on (andromity.airGap.enabled in .vscode/settings.json). Change it there to turn it off.");
        return;
      }
      if (airGap.enabled) {
        const choice = await vscode.window.showWarningMessage(
          "Turn off air-gap mode? Andromity will be able to use the internet again, including cloud models.",
          { modal: true }, "Turn Off");
        if (choice !== "Turn Off") return;
      } else if (!(await confirmTurnOnAirGap({
        provider: chatProvider.getCurrentProvider(), model: chatProvider.getCurrentModel(), running: chatProvider.hasRunningSessions(),
      }))) {
        return;
      }
      await config.update("airGap.enabled", !airGap.enabled, vscode.ConfigurationTarget.Global);
    }),

    registerTrackedCommand("andromity.airGapSelfTest", async () => {
      if (!currentAirGap().enabled) {
        void vscode.window.showInformationMessage("Turn on air-gap mode first. The self-test only runs while it is on, so it never makes a real connection.", "Turn On")
          .then((choice) => { if (choice === "Turn On") void vscode.commands.executeCommand("andromity.toggleAirGap"); });
        return;
      }
      const client = pythonBridge?.getClient();
      if (!client) {
        void vscode.window.showErrorMessage("The Andromity engine is not running. Start it, then run the self-test again.");
        return;
      }
      const result = await client.call<{ checks: Array<{ check: string; ok: boolean; detail: string; skipped?: boolean }>; passed: boolean }>("airgap.self_test", {}, 60000)
        .catch(() => null);
      if (!result) {
        void vscode.window.showErrorMessage("The air-gap self-test could not run. Restart the engine and try again.");
        return;
      }
      log("[Andromity] Air-gap self-test:");
      for (const check of result.checks) log(`  ${check.ok ? "PASS" : "FAIL"}  ${check.check}: ${check.detail}`);
      const failed = result.checks.filter((check) => !check.ok).length;
      const choice = await (failed
        ? vscode.window.showWarningMessage(`Air-gap self-test: ${failed} of ${result.checks.length} checks were not stopped by Andromity. Use your firewall for those.`, "Show Details")
        : vscode.window.showInformationMessage(`Air-gap self-test passed: all ${result.checks.length} checks were blocked or behaved as expected.`, "Show Details"));
      if (choice === "Show Details") outputChannel.show(true);
    }),

    registerTrackedCommand("andromity.refreshChanges", () => {
      if (ChangesReviewPanel.currentPanel) {
        void ChangesReviewPanel.currentPanel.loadChanges();
      }
    }),

    registerTrackedCommand("andromity.deleteSession", async (item: any) => {
      const client = pythonBridge?.getClient();
      if (!client || !item?.session?.id) return;
      const confirm = await vscode.window.showWarningMessage(
        `Delete session "${item.session.name || item.session.id}"?`,
        { modal: true },
        "Delete"
      );
      if (confirm !== "Delete") return;
      try {
        const result = await client.call<{ success: boolean; error?: string }>("session.delete", { session_id: item.session.id });
        if (!result.success) {
          void vscode.window.showErrorMessage(result.error || "Could not delete this chat. Please retry.");
          return;
        }
        void chatProvider.fetchAndPostSessions();
        vscode.window.showInformationMessage("Session deleted.");
      } catch {
        void vscode.window.showErrorMessage("Could not delete this chat. Check the connection and retry.");
      }
    }),

    registerTrackedCommand("andromity.openModelHub", () => {
      SettingsPanel.createOrShow(
        context.extensionUri,
        pythonBridge?.getClient() || null,
        "models",
        () => chatProvider.refreshConfig()
      );
    }),

    registerTrackedCommand("andromity.switchModel", async () => {
      const client = pythonBridge?.getClient();
      if (!client) return;
      try {
        const models = await client.call<any[]>("config.list_models", {});
        const items = [
          {
            label: "$(search) Browse the full Model Hub...",
            description: "Open dedicated full-tab catalog browser",
            detail: "Filter by Free Tier, Coding, Reasoning, Vision, and Providers",
            modelId: "__open_hub__",
            provider: "",
          },
          ...models.slice(0, 50).map((m) => ({
            label: m.name || m.id,
            description: `${m.provider} • ${m.pricing || ""}`,
            detail: m.desc || `Context: ${m.context_limit || "N/A"} tokens`,
            modelId: m.id,
            provider: m.provider,
          })),
        ];
        const selected = await vscode.window.showQuickPick(items, {
          placeHolder: "Select AI Model or Open Full Model Hub",
        });
        if (selected) {
          if (selected.modelId === "__open_hub__") {
            vscode.commands.executeCommand("andromity.openModelHub");
          } else {
            await client.call("config.set", { key: "model", value: selected.modelId });
            if (selected.provider) {
              await client.call("config.set", { key: "provider", value: selected.provider });
            }
            await chatProvider.refreshConfig();
            vscode.window.showInformationMessage(`Active model switched to ${selected.label}`);
          }
        }
      } catch (e: any) {
        vscode.window.showErrorMessage(`Failed to list models: ${e.message}`);
      }
    }),

    registerTrackedCommand("andromity.switchProfile", async () => {
      const client = pythonBridge?.getClient();
      if (!client) return;
      const profiles = [
        { label: "Builder", detail: "Plans architecture first, then implements changes.", profile: "builder" },
        { label: "Coder", detail: "Direct implementation without planning phase.", profile: "coder" },
        { label: "Reviewer", detail: "Read-only mode for audits and inspections.", profile: "reviewer" },
        { label: "Planner", detail: "Produces plans and architectures without editing files.", profile: "planner" },
      ];
      const selected = await vscode.window.showQuickPick(profiles, {
        placeHolder: "Select Agent Profile",
      });
      if (selected) {
        await client.call("config.set", { key: "profile", value: selected.profile });
        await chatProvider.refreshConfig();
        SettingsPanel.currentPanel?.loadData();
        vscode.window.showInformationMessage(`Agent profile switched to ${selected.label}`);
      }
    }),

    registerTrackedCommand("andromity.switchMode", async () => {
      const client = pythonBridge?.getClient();
      const modes = [
        { label: "SAFE", detail: "Requires approval for every file write and shell command.", mode: "safe" },
        { label: "TRUST", detail: "Auto-approves direct file writes in trusted workspace directories.", mode: "trust" },
        { label: "FULL", detail: "Auto-approves all actions and logs them to the UI stream.", mode: "full" },
        { label: "YOLO", detail: "Silent autonomous mode without review prompts.", mode: "yolo" },
      ];
      const selected = await vscode.window.showQuickPick(modes, {
        placeHolder: "Select Trust Governance Permission Mode",
      });
      if (selected) {
        const config = vscode.workspace.getConfiguration("andromity");
        await config.update("permissionMode", selected.mode, vscode.ConfigurationTarget.Global);
        if (client) {
          await client.call("config.set", { key: "permission_mode", value: selected.mode });
        }
        await chatProvider.refreshConfig();
        SettingsPanel.currentPanel?.loadData();
        vscode.window.showInformationMessage(`Permission mode switched to ${selected.label}`);
      }
    }),

    registerTrackedCommand("andromity.openSettings", (initialTab?: any) => {
      SettingsPanel.createOrShow(
        context.extensionUri,
        pythonBridge?.getClient() || null,
        initialTab || "keys",
        () => chatProvider.refreshConfig()
      );
    }),

    registerTrackedCommand("andromity.openAbout", () => {
      SettingsPanel.createOrShow(
        context.extensionUri,
        pythonBridge?.getClient() || null,
        "about",
        () => chatProvider.refreshConfig()
      );
    }),

    registerTrackedCommand("andromity.rateExtension", () => feedbackNotifications.rate()),

    registerTrackedCommand("andromity.sendFeedback", () => feedbackNotifications.sendFeedback()),

    registerTrackedCommand("andromity.shareExtension", () => feedbackNotifications.share()),

    registerTrackedCommand("andromity.restartServer", async () => {
      if (pythonBridge) {
        try {
          await pythonBridge.restart();
          vscode.window.showInformationMessage("Andromity engine restarted successfully.");
        } catch (e: any) {
          markEngineStartFailed();
          vscode.window.showErrorMessage(`Failed to restart engine: ${e.message}`);
        }
      }
    }),

    registerTrackedCommand("andromity.generateCommitMessage", async (...args: any[]) => {
      let client = pythonBridge?.getClient() || null;
      if (!client && pythonBridge) {
        client = await pythonBridge.waitForClient(5000);
      }
      await generateCommitMessage(client, args[0]);
    }),

    registerTrackedCommand("andromity.explainTerminalSelection", async () => {
      // Terminal has no direct selection API — guide user to use chat
      vscode.commands.executeCommand("andromity.chatView.focus");
      vscode.window.showInformationMessage(
        "Copy the terminal error output, then use Andromity: Ask About Selection or paste it in the chat for explanation."
      );
      await chatProvider.sendPromptFromExternal(
        "Explain the last terminal error and propose a fix. (Paste the error output below if available.)",
        undefined,
        { taskName: "Terminal Diagnostics" }
      );
    }),

    registerTrackedCommand("andromity.welcome", () => {
      vscode.commands.executeCommand(
        "workbench.action.openWalkthrough",
        "agenticmarket.andromity-agent#andromity.welcome",
        false
      );
    })
  );

  // 7. Auto-open Getting Started walkthrough on first install
  const WELCOME_KEY = "andromity.hasSeenWalkthrough";
  const hasSeenWalkthrough = context.globalState.get<boolean>(WELCOME_KEY, false);
  if (!hasSeenWalkthrough) {
    vscode.commands
      .executeCommand(
        "workbench.action.openWalkthrough",
        "agenticmarket.andromity-agent#andromity.welcome",
        false
      )
      .then(
        () => {
          context.globalState.update(WELCOME_KEY, true);
          log("[Andromity] Welcome walkthrough launched on first install.");
        },
        (err) => {
          log(`[Andromity] Notice: Could not auto-open walkthrough: ${err}`);
        }
      );
  }

  const AUTO_OPEN_CHAT_KEY = "andromity.hasAutoOpenedChat";
  const hasAutoOpenedChat = context.globalState.get<boolean>(AUTO_OPEN_CHAT_KEY, false);
  const autoOpenSetting = vscode.workspace.getConfiguration("andromity").get<string>("autoOpenSidebar", "always");
  if ((autoOpenSetting === "firstTime" && !hasAutoOpenedChat) || autoOpenSetting === "always") {
    setTimeout(async () => {
      try {
        await vscode.commands.executeCommand("workbench.action.focusAuxiliaryBar");
      } catch {}
      try {
        await vscode.commands.executeCommand("andromity.chatView.focus");
        context.globalState.update(AUTO_OPEN_CHAT_KEY, true);
        log("[Andromity] Auto-opened right-side assistant sidebar.");
      } catch (err: any) {
        log(`[Andromity] Notice: Could not auto-open sidebar: ${err?.message || err}`);
      }
    }, 300);
  }



  context.subscriptions.push(
    registerTrackedCommand("andromity.login", async () => {
      await chatProvider.openLogin();
    })
  );

  context.subscriptions.push(
    registerTrackedCommand("andromity.logout", async () => {
      await chatProvider.logout();
    })
  );
}



export function deactivate() {
  if (pythonBridge) {
    pythonBridge.dispose();
    pythonBridge = null;
  }
}
