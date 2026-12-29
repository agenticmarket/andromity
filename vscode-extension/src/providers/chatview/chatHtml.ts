import * as vscode from "vscode";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { getNonce } from "../webviewSecurity.js";
import { getWeekCardHtml, getWeekShareDialogHtml } from "../weekCard/weekCardHtml.js";
import { getWeekCardStyles } from "../weekCard/weekCardStyles.js";
import { getChatStyles } from "./chatStyles.js";
import { getChatActivityStyles } from "./chatActivityStyles.js";
import { getChatPolishStyles } from "./chatPolishStyles.js";
import { getChatClientScript } from "./chatClientScript.js";
import { getChatActivityScript } from "./chatActivityRow.js";
import { getChatAmbientScript, WallpaperConfig } from "./chatAmbientScript.js";
import type { SidePanelPreferences } from "../../sidePanelTypes.js";
import { getActionRailHtml } from "./actionRail.js";

export interface ChatViewState {
  currentSessionId: string;
  currentModel: string;
  currentProvider: string;
  currentMode: string;
  currentProfile: string;
  currentReasoning: string;
  models?: { id: string; name: string }[];
  pinnedModels?: { id: string; provider: string; name?: string }[];
  wallpaperConfig?: WallpaperConfig;
  defaultWallpaperUri?: string;
  ollamaStatus?: any;
  workspaceFiles?: string[];
  workspaceFolders?: string[];
  extensionVersion?: string;
  sidePanelOff?: boolean;
  sidePanelPreferences?: SidePanelPreferences;
  actionRail?: boolean;
}

export function formatModelDisplayName(id?: string, models?: { id: string; name: string }[]): string {
  if (!id || id === "Loading model...") return "Choose a model";
  const found = models?.find((m) => m.id === id);
  if (found?.name) return found.name;
  const parts = id.split("/");
  const raw = parts.length > 1 ? parts.slice(1).join("/") : parts[0];
  return raw
    .replace(/-/g, " ")
    .replace(/\b\w/g, (l) => l.toUpperCase())
    .replace(/Gpt/g, "GPT")
    .replace(/Claude/g, "Claude")
    .replace(/Gemini/g, "Gemini");
}

export function getModeSvg(mode?: string): string {
  switch ((mode || "safe").toLowerCase()) {
    case "trust":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"></path><path d="m9 13 2 2 4-4"></path></svg>';
    case "full":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>';
    case "yolo":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 3z"></path></svg>';
    case "safe":
    default:
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><path d="m9 12 2 2 4-4"></path></svg>';
  }
}

export function getProfileSvg(profile?: string): string {
  switch ((profile || "builder").toLowerCase()) {
    case "coder":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg>';
    case "planner":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="10" y1="6" x2="21" y2="6"></line><line x1="10" y1="12" x2="21" y2="12"></line><line x1="10" y1="18" x2="21" y2="18"></line><polyline points="3 6 4 7 6 5"></polyline><polyline points="3 12 4 13 6 11"></polyline><polyline points="3 18 4 19 6 17"></polyline></svg>';
    case "reviewer":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line><path d="m8 11 2 2 4-4"></path></svg>';
    case "builder":
    default:
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.34a1 1 0 0 0 0 1.4l1.56 1.56a1 1 0 0 0 1.4 0l3.08-3.08a4.5 4.5 0 0 1-5.78 5.78l-7.22 7.22a2 2 0 0 1-2.83 0l-.88-.88a2 2 0 0 1 0-2.83l7.22-7.22a4.5 4.5 0 0 1 5.78-5.78l-3.08 3.08Z"></path></svg>';
  }
}

export { getNonce };

let brandLogoData: string | undefined;

/** The Andromity icon as a data URI, so share images drawn on a canvas stay exportable. Empty when it can't be read. */
function brandLogo(extensionUri: vscode.Uri): string {
  if (brandLogoData === undefined) {
    try {
      const logoPath = join(extensionUri.fsPath, "media", "icon.png");
      brandLogoData = existsSync(logoPath) ? "data:image/png;base64," + readFileSync(logoPath).toString("base64") : "";
    } catch {
      brandLogoData = "";
    }
  }
  return brandLogoData;
}

export function getChatViewHtml(webview: vscode.Webview, extensionUri: vscode.Uri, state: ChatViewState): string {
  const nonce = getNonce();
  const doneAudioUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "done.wav"));
  const sidebarIconUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "sidebar-icon.svg"));
  const markedScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "marked.min.js"));
  const defaultWallpaperUri = state.defaultWallpaperUri || webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "wildcat-panther-dusk.jpg")).toString();
  // Codicons: resolve the TTF font to a webview URI so @font-face src works correctly
  // inside the isolated vscode-webview:// iframe (relative URLs in codicon.css won't resolve).
  const codiconFontUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "codicon.ttf"));
  const styles = getChatStyles() + "\n" + getChatActivityStyles() + "\n" + getChatPolishStyles() + "\n" + getWeekCardStyles();
  const activityScript = getChatActivityScript();
  const clientScript = getChatClientScript(sidebarIconUri.toString(), state);
  const ambientScript = getChatAmbientScript(defaultWallpaperUri, state.wallpaperConfig);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource}; img-src ${webview.cspSource} data:; font-src ${webview.cspSource} data:; media-src ${webview.cspSource};">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Andromity</title>
  <style>
    @font-face {
      font-family: "codicon";
      font-display: block;
      src: url("${codiconFontUri}") format("truetype");
    }
    .codicon[class*="codicon-"] {
      font: normal normal normal 14px/1 codicon;
      display: inline-block;
      text-decoration: none;
      text-rendering: auto;
      text-align: center;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
      user-select: none;
    }
    .codicon-file::before             { content: "\\ea7b"; }
    /* Icons used by the Run button, the Air-gap badge and the session panel. */
    .codicon-loading::before          { content: "\\eb19"; }
    .codicon-check::before            { content: "\\eab2"; }
    .codicon-error::before            { content: "\\ea87"; }
    .codicon-wand::before             { content: "\\ebcf"; }
    .codicon-shield::before           { content: "\\eb53"; }
    .codicon-sparkle::before          { content: "\\ec10"; }
    .codicon-person::before           { content: "\\ea67"; }
    .codicon-lightbulb::before        { content: "\\ea61"; }
    .codicon-git-branch::before       { content: "\\ec6f"; }
    .codicon-folder::before           { content: "\\ea83"; }
    .codicon-globe::before            { content: "\\eb01"; }
    .codicon-lock::before             { content: "\\ea75"; }
    .codicon-chevron-right::before    { content: "\\eab6"; }
    @keyframes codicon-spin { 100% { transform: rotate(360deg); } }
    .codicon-loading.codicon-modifier-spin { animation: codicon-spin 1.5s steps(30) infinite; }
    @media (prefers-reduced-motion: reduce) { .codicon-loading.codicon-modifier-spin { animation: none; } }
    .codicon-file-code::before        { content: "\\eae9"; }
    .codicon-file-media::before       { content: "\\eaea"; }
    .codicon-file-zip::before         { content: "\\eaef"; }
    .codicon-markdown::before         { content: "\\eb1d"; }
    .codicon-json::before             { content: "\\eb0f"; }
    .codicon-database::before         { content: "\\eace"; }
    .codicon-settings-gear::before    { content: "\\eb51"; }
    .codicon-symbol-class::before     { content: "\\eb5b"; }
    .codicon-file-pdf::before         { content: "\\eaeb"; }
    .codicon-file-text::before        { content: "\\ec5e"; }
${styles}
  </style>
</head>
<body class="loading${state.sidePanelOff ? ' side-panel-off' : ''}">
  <!-- Ambient Environmental Wallpaper & Particles Canvas -->
  <div id="andromity-ambient-container" class="andromity-ambient-container" aria-hidden="true">
    <canvas id="andromity-water-canvas"></canvas>
    <canvas id="andromity-fx-canvas"></canvas>
    <div id="andromity-cursor-light"></div>
    <div id="andromity-dither-overlay"></div>
    <div id="andromity-gradient-fade"></div>
  </div>

  <!-- Andro-Pet Free Playground Layer (drag, throw, bounce & jump physics) -->
  <div id="mascot-drag-layer" class="mascot-drag-layer"></div>

  <audio id="audio-done" preload="auto" src="${doneAudioUri}"></audio>


  <!-- Image Lightbox Modal Overlay -->
  <div id="image-lightbox-overlay" class="image-lightbox-overlay" style="display:none;" role="dialog" aria-modal="true" aria-label="Image preview" tabindex="-1">
    <div class="image-lightbox-header">
      <div class="image-lightbox-heading">
        <span class="image-lightbox-title" id="image-lightbox-title">Image Preview</span>
        <span class="image-lightbox-counter" id="image-lightbox-counter" aria-live="polite" hidden></span>
      </div>
      <button class="image-lightbox-close" id="btn-lightbox-close" aria-label="Close image preview" title="Close (Esc)">&times;</button>
    </div>
    <button type="button" class="image-lightbox-nav prev" id="btn-lightbox-prev" aria-label="Previous image" title="Previous image (Left arrow)" hidden>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><polyline points="15 18 9 12 15 6"></polyline></svg>
    </button>
    <div class="image-lightbox-container">
      <img id="image-lightbox-img" class="image-lightbox-img" src="" alt="Image Preview">
    </div>
    <button type="button" class="image-lightbox-nav next" id="btn-lightbox-next" aria-label="Next image" title="Next image (Right arrow)" hidden>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>
    </button>
  </div>

  <div class="top-bar">
    <div class="top-bar-left">
      <div class="session-nav" role="group" aria-label="Session history">
        <button type="button" class="session-nav-btn" id="btn-session-back" disabled aria-label="Previous session" title="Previous session (Alt+Left)">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
        </button>
        <button type="button" class="session-nav-btn" id="btn-session-forward" disabled aria-label="Next session" title="Next session (Alt+Right)">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
        </button>
      </div>
      <div class="session-badge-btn" id="btn-session-picker" role="button" tabindex="0" aria-label="Current session, click to switch or manage sessions" title="Sessions (Click to switch or manage sessions)">
        <span class="session-badge-text skeleton skeleton-session" id="active-session-name" aria-busy="true">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>
        <span class="session-activity-dot" id="session-activity-dot" style="display:none;" title="Background session activity"></span>
        <svg class="chevron-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="6 9 12 15 18 9"></polyline>
        </svg>
      </div>
      <div class="session-collab-badge" id="session-collab-badge" style="display:none;" title="Session collaboration"></div>
    </div>
    <div class="top-bar-right">
      <button class="top-bar-icon-btn top-account-btn" id="btn-top-account" aria-label="Cloud account" title="Cloud account — usage and daily allowance">
        <svg class="account-profile-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85">
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
          <circle cx="12" cy="7" r="4"></circle>
        </svg>
        <span class="account-pill-dot" id="account-pill-dot" style="display:none;"></span>
        <span class="account-pill-text sr-only" id="account-pill-text" style="display:none;">Guest</span>
      </button>
      <button class="top-bar-icon-btn" id="btn-top-collab-inbox" style="display:none;" aria-label="Collaboration inbox" title="Messages, questions and handoffs from other sessions" data-action="toggle-collab-inbox">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85">
          <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path>
          <polyline points="22,6 12,13 2,6"></polyline>
        </svg>
        <span class="collab-inbox-badge-count" id="collab-inbox-badge" style="display:none;">0</span>
      </button>

      <button class="top-bar-icon-btn" id="btn-top-side-panel" data-action="show-side-panel" title="Show session panel" aria-label="Show session panel">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85">
          <rect x="3" y="4" width="18" height="16" rx="2"></rect>
          <line x1="15" y1="4" x2="15" y2="20"></line>
        </svg>
      </button>
      <button class="top-bar-icon-btn" id="btn-top-copy-markdown" aria-label="Copy chat as Markdown" title="Copy chat as Markdown" data-action="copy-chat-markdown">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85">
          <rect x="3" y="5" width="18" height="14" rx="2"></rect>
          <path d="M7 15V9l2.5 3L12 9v6"></path>
          <path d="M16 9v6M14 13l2 2 2-2"></path>
        </svg>
      </button>
      <button class="top-bar-icon-btn" id="btn-top-open-tab" aria-label="Open Session in Editor Tab" title="Open Session in Editor Tab (Pop Out)" data-action="open-current-tab">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85">
          <path d="M6 13v6a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-6"></path>
          <polyline points="9 3 3 3 3 9"></polyline>
          <line x1="14" y1="14" x2="3" y2="3"></line>
        </svg>
      </button>
      <button class="top-bar-icon-btn" id="btn-top-timeline" style="display:none;" title="Conversation Timeline & Milestones" data-action="toggle-timeline">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85">
          <circle cx="12" cy="12" r="10"></circle>
          <polyline points="12 6 12 12 16 14"></polyline>
        </svg>
      </button>
      <button class="top-bar-icon-btn" id="btn-top-waterfall" aria-label="Waterfall — Live Execution Trace" title="Waterfall — Live Execution Trace" data-action="open-waterfall">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85">
          <path d="M2 6c.6.5 1.2 1 2.5 1C7 7 7 5 9.5 5c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"></path>
          <path d="M2 12c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"></path>
          <path d="M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"></path>
        </svg>
      </button>
      <button class="top-bar-icon-btn" id="btn-top-compact" style="display:none;" title="Compact context window" data-action="compact-session">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85">
          <polyline points="4 14 10 14 10 20"></polyline>
          <polyline points="20 10 14 10 14 4"></polyline>
          <line x1="14" y1="10" x2="21" y2="3"></line>
          <line x1="3" y1="21" x2="10" y2="14"></line>
        </svg>
      </button>

      <!-- Waterfall First-Session Tooltip Callout -->
      <div class="waterfall-callout-popover" id="waterfall-callout-popover" style="display:none;" role="tooltip" aria-label="Waterfall Trace guide">
        <div class="popover-arrow"></div>
        <div class="popover-header">
          <div class="popover-badge"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px;vertical-align:-1px;"><path d="M2 12h5l3 9 4-18 3 9h5"/></svg>Live Waterfall</div>
          <button class="popover-close-btn" id="btn-dismiss-wf-callout" aria-label="Dismiss waterfall callout" title="Dismiss">&times;</button>
        </div>
        <div class="popover-body">
          Watch real-time execution tracks, TTFB latency, LLM reasoning, and tool calls as your agent runs.
        </div>
        <div class="popover-footer">
          <button class="popover-action-btn" id="btn-action-wf-callout">Open Waterfall</button>
        </div>
      </div>
    </div>
  </div>
${state.actionRail === true ? getActionRailHtml() : ""}
  <div class="account-popover" id="account-popover" style="display:none;" role="dialog" aria-label="Cloud account and daily allowance">
    <div class="account-section-label">Cloud account</div>
    <div class="account-popover-header">
      <div class="account-user-info">
        <div class="account-avatar" id="account-avatar">GU</div>
        <div class="account-titles">
          <span class="account-username" id="account-username">Guest</span>
          <span class="account-plan-badge" id="account-plan-badge">Cloud trial</span>
        </div>
      </div>
      <button class="account-popover-close" id="btn-account-popover-close" aria-label="Close cloud account">&times;</button>
    </div>
    <div class="account-popover-body">
      <div class="account-quota-row">
        <span class="account-quota-label">Cloud access</span>
        <span class="account-quota-val" id="account-quota-val" role="status">Checking…</span>
      </div>
      <div class="account-quota-track" id="account-quota-track" style="display:none;" role="progressbar" aria-label="Cloud trial allowance remaining" aria-valuemin="0" aria-valuemax="100">
        <div class="account-quota-bar" id="account-quota-bar" style="width:0%;"></div>
      </div>
      <div class="account-quota-meta">
        <span id="account-reset-timer"></span>

      </div>
    </div>
    <p class="account-scope-note">Cloud allowance only. Your API keys and Ollama use their own limits.</p>
    <div class="account-popover-footer">
      <button class="btn-account-action primary" id="btn-account-login">Sign in with AgenticMarket</button>
      <button class="btn-account-action secondary" id="btn-account-logout" style="display:none;">Sign Out</button>
      <button class="btn-account-refresh" id="btn-account-refresh" title="Refresh cloud usage" aria-label="Refresh cloud usage">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>
      </button>
    </div>
  </div>

  <!-- Floating Collaboration Inbox Drawer / Popover -->
  <div class="collab-inbox-popover" id="collab-inbox-popover" style="display:none;" role="dialog" aria-modal="true" aria-label="Collaboration Inbox">
    <div class="collab-inbox-header">
      <div class="collab-inbox-header-title">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path>
          <polyline points="22,6 12,13 2,6"></polyline>
        </svg>
        <span>Collaboration Inbox</span>
        <span class="collab-inbox-header-pill" id="collab-inbox-status-pill" style="display:none;">0 items</span>
      </div>
      <div class="collab-inbox-header-actions">
        <button class="collab-inbox-text-btn" id="btn-collab-clear-all" style="display:none;" title="Mark all as read">Mark Read</button>
        <button class="collab-inbox-close-btn" id="btn-close-collab-inbox" aria-label="Close inbox" title="Close (Esc)">&times;</button>
      </div>
    </div>
    <div class="collab-inbox-tabs" style="display:none;">
      <button class="collab-inbox-tab active" data-tab="all">All</button>
      <button class="collab-inbox-tab" data-tab="questions">Questions</button>
      <button class="collab-inbox-tab" data-tab="answers">Answers</button>
      <button class="collab-inbox-tab" data-tab="messages">Messages</button>
      <button class="collab-inbox-tab" data-tab="handoffs">Handoffs</button>
    </div>
    <div class="collab-inbox-list" id="collab-inbox-list">
      <div class="collab-inbox-empty" id="collab-inbox-empty">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
          <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path>
          <polyline points="22,6 12,13 2,6"></polyline>
        </svg>
        <div class="empty-title">No collaboration messages</div>
        <div class="empty-sub">Messages from other sessions appear here.</div>
      </div>
    </div>
  </div>

  <!-- Sessions Flyout Drawer -->
  <div class="sessions-flyout" id="sessions-flyout" style="display:none;">
    <div class="sessions-flyout-header">
      <input type="text" class="sessions-search" id="sessions-search" placeholder="Search sessions by name...">
      <button class="sessions-new-btn" id="btn-sessions-new" title="Create Fresh Session">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        <span>New</span>
      </button>
    </div>
    <div class="sessions-filter-tabs" id="sessions-filter-tabs">
      <button class="sessions-filter-tab active" data-filter="tree" id="filter-tab-main">
        <span>Sessions Tree</span>
        <span class="filter-count" id="count-main-sessions">0</span>
      </button>
      <button class="sessions-filter-tab" data-filter="subagents" id="filter-tab-subagents">
        <span>Subagents Only</span>
        <span class="filter-count" id="count-subagent-sessions">0</span>
      </button>
    </div>
    <div class="sessions-list" id="sessions-list">
      <div style="padding:14px; text-align:center; color:var(--muted); font-size:11px;">Loading sessions...</div>
    </div>
  </div>

  <!-- Scheduled Crons Flyout / Drawer -->
  <div class="crons-flyout" id="crons-flyout" style="display:none;">
    <div class="crons-flyout-header">
      <div class="crons-header-title">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
        <span>Scheduled Tasks</span>
      </div>
      <div style="display:flex; align-items:center; gap:6px;">
        <button class="crons-action-hdr-btn" id="btn-crons-manage" title="Configure in Settings">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px;vertical-align:-1px;"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1 2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
          <span>Settings</span>
        </button>
        <button class="crons-close-btn" id="btn-crons-close" aria-label="Close scheduled tasks drawer" title="Close">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>
    </div>
    <div class="crons-list" id="crons-list">
      <div style="padding:14px; text-align:center; color:var(--muted); font-size:11px;">Loading crons...</div>
    </div>
  </div>

  <!-- Conversation Timeline Flyout / Drawer -->
  <div class="timeline-flyout" id="timeline-flyout" style="display:none;">
    <div class="timeline-header">
      <div class="timeline-header-left">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
        <span class="timeline-header-title">Conversation Timeline</span>
        <span class="timeline-count-badge" id="timeline-turn-count">0 turns</span>
      </div>
      <div class="timeline-header-actions">
        <button class="timeline-action-btn" id="btn-timeline-jump-first" aria-label="Jump to first turn" title="Jump to First Turn">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="18 15 12 9 6 15"></polyline></svg>
        </button>
        <button class="timeline-action-btn" id="btn-timeline-jump-latest" aria-label="Jump to latest turn" title="Jump to Latest Turn">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>
        <button class="timeline-header-close" id="btn-timeline-close" aria-label="Close conversation timeline" title="Close (Esc)">&times;</button>
      </div>
    </div>
    <div class="timeline-toolbar">
      <div class="timeline-search-wrap">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
        <input type="text" class="timeline-search-input" id="timeline-search" placeholder="Search prompts, tools, or files..." />
      </div>
    </div>
    <div class="timeline-list" id="timeline-list">
      <div style="padding:20px; text-align:center; color:var(--muted); font-size:11.5px;">No conversation turns yet.</div>
    </div>
  </div>

  <div class="model-flyout" id="model-flyout" style="display:none;">
    <div class="flyout-header">
      <input type="text" class="flyout-search" id="flyout-search" placeholder="Search models...">
      <button class="flyout-hub-link" id="btn-flyout-open-hub" title="Open Full Model Hub">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"></path></svg>
        <span>Full Hub</span>
      </button>
    </div>
    <div class="flyout-list" id="flyout-list"></div>
  </div>


  <!-- Trust Banner (shown if workspace not trusted) -->
  <div class="trust-banner" id="trust-banner" style="display:none;">
    <div class="trust-banner-header">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
        <line x1="12" y1="9" x2="12" y2="13"></line>
        <line x1="12" y1="17" x2="12.01" y2="17"></line>
      </svg>
      <span>Workspace Trust Required</span>
    </div>
    <div class="trust-banner-desc">
      Do you trust the files in this folder? Andromity requires workspace trust to edit files and execute shell commands safely.
    </div>
    <div class="trust-banner-actions">
      <button class="trust-btn" id="btn-trust-confirm">Trust Folder</button>
      <button class="trust-btn-sec" id="btn-trust-dismiss">Restricted Mode</button>
    </div>
  </div>

  <!-- AI Engine Setup Guide Card (Shown only if daemon fails to connect) -->
  <div class="setup-guide-card" id="setup-guide-card" style="display:none;">
    <div class="setup-guide-header">
      <svg class="setup-guide-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="10"></circle>
        <line x1="12" y1="8" x2="12" y2="12"></line>
        <line x1="12" y1="16" x2="12.01" y2="16"></line>
      </svg>
      <span>AI Engine Setup Needed</span>
    </div>
    <div class="setup-guide-body" id="setup-guide-body">
      Andromity requires Python 3.11+ to run the autonomous coding daemon.
    </div>
    <div class="setup-guide-actions">
      <button class="btn-setup-action primary" data-action="run-setup-check">Run Setup Check</button>
      <button class="btn-setup-action secondary" data-action="install-python-web">Install Python &#x2197;</button>
      <button class="btn-setup-action secondary" data-action="configure-python-path">Configure Path</button>
    </div>
  </div>

  <!-- Compaction Indicator Banner -->
  <div class="compaction-banner" id="compaction-banner" style="display:none;" role="status" aria-live="polite">
    <div class="compaction-banner-inner">
      <div class="compaction-icon-wrap">
        <svg class="compaction-spin-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
          <polyline points="4 14 10 14 10 20"></polyline>
          <polyline points="20 10 14 10 14 4"></polyline>
          <line x1="14" y1="10" x2="21" y2="3"></line>
          <line x1="3" y1="21" x2="10" y2="14"></line>
        </svg>
      </div>
      <div class="compaction-info">
        <div class="compaction-title" id="compaction-title">Compacting Conversation Context...</div>
        <div class="compaction-detail" id="compaction-detail">Summarizing message history into dense semantic memory</div>
      </div>
    </div>
    <div class="compaction-progress-track">
      <div class="compaction-progress-bar"></div>
    </div>
  </div>

  <!-- Chat Viewport Wrapper with Floating Controls -->
  <div class="chat-viewport-wrapper">
    <!-- Playful Mascot Exploration Perches -->
    <div class="top-header-mascot-perch" id="top-header-mascot-perch"></div>
    <div class="edge-mascot-perch" id="edge-mascot-perch"></div>

    <!-- Chat Messages Feed -->
    <div class="chat-container" id="chat-messages" role="log" aria-label="Chat messages" aria-live="polite">
    <!-- Clean Minimalist Zero State & Onboarding Guide -->
    <div class="zero-state" id="zero-state">

      <!-- ONBOARDING SETUP GUIDE (Visible when no API keys are configured) -->
      <div class="onboarding-guide-section" id="onboarding-guide-section" style="display:none;">
        <div class="onboarding-hero">
          <div class="onboarding-brand-logo">
            <img class="zero-logo-img" src="${sidebarIconUri}" width="34" height="34" alt="Andromity" />
          </div>
          <div class="onboarding-title-wrap">
            <div class="onboarding-step-pill" id="onboarding-step-pill">
              <span class="step-dot"></span>
              <span id="onboarding-step-text">Choose how to connect</span>
            </div>
            <h1 class="onboarding-title">Connect your AI</h1>
            <p class="onboarding-subtitle">Bring your API key or run locally with Ollama. Choose the provider that works for you.</p>
          </div>
          <button class="onboarding-close-btn" id="btn-onboarding-dismiss" data-action="dismiss-onboarding" title="Close onboarding guide" aria-label="Close onboarding guide">&times;</button>
        </div>

        <div class="onboarding-card">
          <section class="onboarding-own-provider" id="onboarding-own-provider" aria-label="Connect your own AI provider">
          <!-- Step 1: Provider selection & key form -->
          <div class="onboarding-step-view" id="onboarding-step-1">
            <div class="onboarding-card-header">
              <span class="onboarding-label">Your provider</span>
              <span class="onboarding-sublabel">Use your own API key, or choose Ollama for local models</span>
            </div>

            <div class="onboarding-providers-grid" id="onboarding-providers-grid">
              <button class="onboarding-provider-chip" data-provider="anthropic" data-model="claude-sonnet-4-6" data-portal="https://console.anthropic.com/settings/keys" data-name="Anthropic (Claude)">
                <span class="provider-chip-name">Anthropic</span>
                <span class="provider-chip-badge">Claude</span>
              </button>
              <button class="onboarding-provider-chip" data-provider="openai" data-model="gpt-4o" data-portal="https://platform.openai.com/api-keys" data-name="OpenAI">
                <span class="provider-chip-name">OpenAI</span>
                <span class="provider-chip-badge">GPT</span>
              </button>
              <button class="onboarding-provider-chip" data-provider="google" data-model="gemini-2.5-flash" data-portal="https://aistudio.google.com/app/apikey" data-name="Google Gemini">
                <span class="provider-chip-name">Google</span>
                <span class="provider-chip-badge">Gemini</span>
              </button>
              <button class="onboarding-provider-chip" data-provider="openrouter" data-model="~anthropic/claude-sonnet-latest" data-portal="https://openrouter.ai/keys" data-name="OpenRouter">
                <span class="provider-chip-name">OpenRouter</span>
                <span class="provider-chip-badge">Model catalog</span>
              </button>
              <button class="onboarding-provider-chip" data-provider="ollama" data-model="llama3.2:latest" data-portal="https://ollama.com" data-name="Ollama (Local)">
                <span class="provider-chip-name">Ollama</span>
                <span class="provider-chip-badge">100% Free / Local</span>
              </button>
              <button class="onboarding-provider-chip" data-provider="deepseek" data-model="deepseek-chat" data-portal="https://platform.deepseek.com/api_keys" data-name="DeepSeek">
                <span class="provider-chip-name">DeepSeek</span>
                <span class="provider-chip-badge">Chat &amp; Reasoner</span>
              </button>
            </div>

            <!-- Form area for API Key providers -->
            <div class="onboarding-form-area" id="onboarding-key-form" style="display:none;">
              <div class="onboarding-input-header">
                <span class="onboarding-label" id="onboarding-key-label">Paste your API key</span>
                <a class="onboarding-portal-link" id="onboarding-portal-link" data-action="open-portal" data-url="https://console.anthropic.com/settings/keys" title="Get API Key from provider console">
                  <span>Get API Key</span>
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
                </a>
              </div>
              <div class="onboarding-input-wrap">
                <input type="password" class="onboarding-key-input" id="onboarding-key-input" placeholder="Paste your API key here (sk-ant-...)" autocomplete="off" spellcheck="false" />
                <button class="onboarding-toggle-vis" id="btn-toggle-key-vis" title="Toggle visibility">
                  <svg class="icon-eye-open" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
                </button>
              </div>
              <div class="onboarding-actions-row">
                <button class="btn-onboarding-save" id="btn-onboarding-save">
                  <span>Connect & Continue</span>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </button>
              </div>
            </div>

            <!-- Form area for Ollama (Zero-key local setup) -->
            <div class="onboarding-ollama-area" id="onboarding-ollama-form" style="display:none;">
              <div class="ollama-info-box">
                <div class="ollama-info-icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>
                </div>
                <div class="ollama-info-content">
                  <div class="ollama-info-title">Zero-Key Local AI</div>
                  <div class="ollama-info-desc" id="ollama-info-desc">Runs entirely on your local GPU/CPU. Fully private, offline, and free forever.</div>
                </div>
              </div>
              <div class="ollama-status-chip" id="onboarding-ollama-status-chip">
                <span class="ollama-status-dot" id="onboarding-ollama-status-dot"></span>
                <span class="ollama-status-text" id="onboarding-ollama-status-text">Checking local Ollama service...</span>
              </div>
              <div class="ollama-actions" id="onboarding-ollama-actions" style="display:flex; flex-direction:column; gap:6px; width:100%;">
                <button class="btn-onboarding-save" id="btn-onboarding-ollama-save">
                  <span>Activate Local Ollama</span>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </button>
                <button class="btn-onboarding-save secondary" id="btn-onboarding-ollama-start" style="display:none;">
                  <span>Start Ollama Server</span>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                </button>
                <button class="btn-onboarding-save secondary" id="btn-onboarding-ollama-pull" style="display:none;" data-model="qwen2.5-coder:7b">
                  <span>Pull Coding Model (qwen2.5-coder:7b)</span>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                </button>
                <a href="https://ollama.com/download" target="_blank" class="btn-onboarding-save secondary" id="btn-onboarding-ollama-download" style="display:none; text-decoration:none; justify-content:center;">
                  <span>Download Ollama (Free &amp; Private)</span>
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
                </a>
              </div>
            </div>

            <div class="onboarding-footer-links">
              <button class="btn-link-settings" data-action="open-full-settings">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06-.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                <span>Open Full Model Hub & Settings</span>
              </button>
            </div>
          </div>

          </section>

          <!-- Instant 1-Click Activation Hero Card (Zero Setup Required) -->
          <div class="onboarding-instant-hero" id="onboarding-trial-section">
            <div class="onboarding-instant-badge">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>
              <span>No API key needed</span>
            </div>
            <div class="onboarding-instant-headline">Prefer to try the cloud first?</div>
            <div class="onboarding-instant-subtext">Activate the cloud trial and start a conversation. Andromity selects the model for you.</div>

            <div class="onboarding-instant-btn-group">
              <button class="btn-onboarding-instant-start" id="btn-onboarding-instant-start" title="Activate the Andromity cloud trial">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>
                <span>Start free trial</span>
              </button>
              <button class="btn-onboarding-github-login" id="btn-onboarding-github-login" title="Sign in with AgenticMarket">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z"/></svg>
                <span>Sign in with AgenticMarket</span>
              </button>
            </div>
            <button type="button" class="onboarding-waitlist-offer waitlist-offer" data-action="join-waitlist" hidden><span class="waitlist-offer-label">Need more? Join the waitlist</span></button>
          </div>



          <!-- Step 2: Inline Model Selection (No modal, 100% inside card) -->
          <div class="onboarding-step-view" id="onboarding-step-2" style="display:none;">
            <div class="onboarding-card-header">
              <div class="onboarding-step2-top-bar">
                <span class="onboarding-step2-badge" id="onboarding-step2-badge">Connected</span>
                <button class="onboarding-step2-back" id="btn-onboarding-step2-back" title="Back to Provider Setup">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"></polyline></svg>
                  <span>Change provider</span>
                </button>
              </div>
              <span class="onboarding-label">Choose a starting model</span>
              <span class="onboarding-sublabel">Choose your coding model. You can switch models anytime.</span>
            </div>

            <div class="onboarding-search-wrap">
              <svg class="onboarding-search-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
              <input type="text" class="onboarding-search-input" id="onboarding-step2-search" placeholder="Filter models (e.g. Claude, GPT, DeepSeek)..." autocomplete="off" spellcheck="false" />
            </div>

            <div class="onboarding-models-list" id="onboarding-step2-models-list" role="listbox">
              <!-- Dynamically rendered live model cards -->
            </div>

            <div class="onboarding-step2-actions">
              <button class="btn-step2-skip" id="btn-step2-skip">Use Default</button>
              <button class="btn-onboarding-save" id="btn-step2-confirm">
                <span>Start Coding</span>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg>
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- READY ZERO STATE (Visible when keys are ready) -->
      <div class="ready-hero-section" id="ready-hero-section">
        <div class="zero-hero">
          <div class="zero-brand-logo" aria-hidden="true">
            <img class="zero-logo-img" src="${sidebarIconUri}" width="32" height="32" alt="Andromity" />
          </div>
          <div class="zero-statement-wrap">
            <h1 class="zero-statement-main" id="zero-statement-main">What are we<br>building today?</h1>
            <p class="zero-statement-sub" id="zero-statement-sub">Bring an idea, a bug, or a question. Let's work through it.</p>
          </div>
        </div>

        <div class="minimal-starters-row">
          <button class="starter-chip" data-action="send-starter" data-prompt="Explain the architecture of this project in detail" role="button" tabindex="0" aria-label="Explain architecture">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="12 2 2 7 12 12 22 7 12 2"></polygon>
              <polyline points="2 17 12 22 22 17"></polyline>
              <polyline points="2 12 12 17 22 12"></polyline>
            </svg>
            <span class="starter-copy"><span class="starter-title">Explore the code</span><span class="starter-description">Understand the architecture</span></span>
          </button>
          <button class="starter-chip" data-action="send-starter" data-prompt="Analyze diagnostics and fix any syntax or type errors or security issue in the current project" role="button" tabindex="0" aria-label="Fix diagnostics & errors">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path>
            </svg>
            <span class="starter-copy"><span class="starter-title">Fix a problem</span><span class="starter-description">Find and resolve errors</span></span>
          </button>
          <button class="starter-chip" data-action="send-starter" data-prompt="Write comprehensive unit tests with edge cases for the active code" role="button" tabindex="0" aria-label="Generate unit tests">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9 3h6v3H9zM10 6v7.3a4 4 0 1 0 4 0V6"></path>
              <circle cx="12" cy="17" r="1.5" fill="currentColor"></circle>
            </svg>
            <span class="starter-copy"><span class="starter-title">Add tests</span><span class="starter-description">Cover the edge cases</span></span>
          </button>
          <button class="starter-chip" data-action="open-model-hub" role="button" tabindex="0" aria-label="Browse model catalog">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="3"></circle>
              <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"></path>
            </svg>
            <span class="starter-copy"><span class="starter-title">Choose a model</span><span class="starter-description">Find your coding partner</span></span>
          </button>
        </div>

        <!-- Recent Sessions Section — skeleton until init_state -->
        <div class="recent-sessions-section" id="recent-sessions-section" style="display:flex;">
          <div class="recent-sessions-header">
            <div class="recent-header-left">
              <span class="recent-header-label">Recent Sessions</span>
            </div>
            <div class="recent-header-actions">
              <button class="recent-header-btn" data-action="view-all-sessions" title="View all sessions in drawer">
                <span>All</span>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
              </button>
            </div>
          </div>
          <div class="recent-sessions-list" id="recent-sessions-list" aria-busy="true">
            <div class="recent-session-card skeleton skeleton-card" style="height:44px;"></div>
            <div class="recent-session-card skeleton skeleton-card" style="height:44px;"></div>
            <div class="recent-session-card skeleton skeleton-card" style="height:44px; opacity:0.6;"></div>
          </div>
        </div>

        ${getWeekCardHtml()}

        <div class="zero-gateway-banner" id="zero-gateway-banner">
          <div class="zero-gateway-info">
            <span class="zero-gateway-pulse"></span>
            <div class="zero-gateway-titles">
              <span class="zero-gateway-title">Andromity Auto Cloud Gateway</span>
              <span class="zero-gateway-sub" id="zero-gateway-sub">Multi-cloud edge fallback &bull; Instant free trial</span>
            </div>
          </div>
          <div class="zero-gateway-actions">
            <button class="btn-zero-action" data-action="open-onboarding" title="Switch provider or setup API keys">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1 2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
              <span>Setup / BYOK</span>
            </button>
            <button class="btn-zero-action highlight" id="zero-gateway-signin-btn" data-action="open-github-login" title="Sign in with GitHub">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z"/></svg>
              <span>Sign In</span>
            </button>
            <div class="zero-gateway-active-badge" id="zero-gateway-active-badge" style="display:none;align-items:center;gap:4px;font-size:11px;font-weight:600;color:#10b981;padding:4px 8px;background:rgba(16,185,129,0.12);border-radius:4px;border:1px solid rgba(16,185,129,0.25);">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>
              <span>Active</span>
            </div>
          </div>
        </div>

      </div>

    </div>
  </div>
  </div>

  <aside class="side-panel" id="side-panel" aria-label="Session panel">
    <div class="side-panel-header">
      <div class="side-panel-heading"><span class="side-panel-eyebrow">Workspace overview</span><span class="side-panel-title">Session</span></div>
      <span class="side-panel-tools">
        <button type="button" class="side-panel-tool" data-action="sp-open-menu" title="Choose what to show (or right-click the panel)" aria-label="Choose what to show" aria-haspopup="menu">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"></circle><circle cx="12" cy="12" r="1.8"></circle><circle cx="19" cy="12" r="1.8"></circle></svg>
        </button>
        <button type="button" class="side-panel-tool" data-action="hide-side-panel" title="Hide session panel" aria-label="Hide session panel">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>
        </button>
      </span>
    </div>
    <span class="sp-sr-only" id="sp-reorder-help">Drag to reorder sections, or focus a handle and use Up or Down. Home moves to the top; End moves to the bottom.</span>
    <span class="sp-sr-only" id="sp-reorder-status" role="status" aria-live="polite" aria-atomic="true"></span>
    <div class="side-panel-body" id="side-panel-body">
      <div class="sp-empty-all" id="sp-empty-all" hidden>All cards are hidden. <button type="button" class="sp-link" data-action="sp-show-all">Show all</button></div>
      <section class="sp-card" id="sp-context" aria-label="Context"></section>
      <section class="sp-card" id="sp-changes" aria-label="Changes"></section>
      <section class="sp-card" id="sp-mcp" aria-label="MCP servers"></section>
      <section class="sp-card" id="sp-env" aria-label="Environment"></section>
    </div>
  </aside>

  <div class="sp-menu" id="sp-menu" role="menu" aria-label="Session panel" hidden></div>

  <div id="interactive-slot"></div>

  <div class="queue-container" id="queue-container" style="display:none;"></div>

  <div class="input-section" role="region" aria-label="Chat input">
    <!-- Composer Container: Keeps 
     box, palettes, mascot & scroll-to-bottom button centered with limited width -->
    <div class="composer-container">
      <!-- Floating Slash Command Palette -->
      <div class="slash-palette" id="slash-palette" style="display:none;" role="listbox" aria-label="Slash commands">
        <div class="slash-palette-header">
          <span>Commands</span>
          <button class="palette-close-btn" id="btn-slash-close" aria-label="Close slash commands" title="Close (Esc)">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
        <div class="slash-palette-list" id="slash-palette-list"></div>
      </div>

      <!-- Floating @ Mention Palette (Skills & Tools) -->
      <div class="slash-palette" id="mention-palette" style="display:none;" role="listbox" aria-label="Skills and tools">
        <div class="slash-palette-header">
          <span>Skills &amp; Tools</span>
          <button class="palette-close-btn" id="btn-mention-close" aria-label="Close skills palette" title="Close (Esc)">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
        <div class="slash-palette-list" id="mention-palette-list"></div>
      </div>

      <!-- Animated Mascot Companion ("Andro-Pet") Home Slot -->
      <div class="chat-mascot-home-slot" id="chat-mascot-home-slot">
        <div class="chat-mascot" id="chat-mascot" title="Andro-Pet — Drag me anywhere, throw me, click to pet, Space / double-click to jump, right-click to call me home (/pet toggles)" role="button" tabindex="0" aria-label="Andro-Pet mascot companion. Drag to toss, click to pet, Space to jump, right-click to return home." aria-keyshortcuts="Enter Space" aria-roledescription="playful pet companion">
          <div class="mascot-bubble" id="mascot-bubble" style="display:none;"></div>
          <div class="mascot-sprite" id="mascot-sprite">
            <svg width="32" height="32" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" class="mascot-svg" shape-rendering="crispEdges">
              <!-- Antennae -->
              <g class="mascot-antennae">
                <rect x="7" y="2" width="3" height="3" fill="#38bdf8" class="antenna-bulb left" />
                <rect x="8" y="3" width="1" height="1" fill="#e0f2fe" />
                <rect x="9" y="5" width="2" height="2" fill="#0284c7" />
                <rect x="10" y="7" width="2" height="2" fill="#0284c7" />
                <rect x="11" y="9" width="2" height="2" fill="#0369a1" />

                <rect x="22" y="2" width="3" height="3" fill="#38bdf8" class="antenna-bulb right" />
                <rect x="23" y="3" width="1" height="1" fill="#e0f2fe" />
                <rect x="21" y="5" width="2" height="2" fill="#0284c7" />
                <rect x="20" y="7" width="2" height="2" fill="#0284c7" />
                <rect x="19" y="9" width="2" height="2" fill="#0369a1" />
              </g>

              <!-- Mascot Body -->
              <g class="mascot-body">
                <rect x="14" y="9" width="4" height="2" fill="#38bdf8" />
                <rect x="12" y="11" width="8" height="2" fill="#38bdf8" />
                <rect x="10" y="13" width="12" height="2" fill="#0ea5e9" />
                <rect x="10" y="13" width="2" height="2" fill="#38bdf8" />

                <rect x="8" y="15" width="16" height="3" fill="#0284c7" />
                <rect x="8" y="15" width="2" height="3" fill="#38bdf8" />
                <rect x="22" y="15" width="2" height="3" fill="#0369a1" />

                <rect x="7" y="18" width="18" height="4" fill="#0284c7" />
                <rect x="7" y="18" width="2" height="4" fill="#38bdf8" />
                <rect x="23" y="18" width="2" height="4" fill="#0369a1" />

                <rect x="6" y="22" width="20" height="4" fill="#0284c7" />
                <rect x="6" y="22" width="2" height="4" fill="#38bdf8" />
                <rect x="24" y="22" width="2" height="4" fill="#0369a1" />

                <rect x="5" y="26" width="22" height="3" fill="#0369a1" />
                <rect x="5" y="26" width="2" height="3" fill="#0284c7" />
                <rect x="25" y="26" width="2" height="3" fill="#075985" />

                <rect x="6" y="29" width="7" height="2" fill="#075985" class="mascot-foot left" />
                <rect x="19" y="29" width="7" height="2" fill="#075985" class="mascot-foot right" />
                <rect x="13" y="29" width="6" height="1" fill="#0369a1" />
              </g>

              <!-- Eyes Layer -->
              <g class="mascot-eyes" id="mascot-eyes-group">
                <rect x="12" y="17" width="2" height="5" fill="#0f172a" class="eye-pixel eye-left" />
                <rect x="18" y="17" width="2" height="5" fill="#0f172a" class="eye-pixel eye-right" />
                <rect x="12" y="17" width="1" height="2" fill="#e0f2fe" class="eye-pupil pupil-left" />
                <rect x="18" y="17" width="1" height="2" fill="#e0f2fe" class="eye-pupil pupil-right" />
              </g>

              <!-- Dizzy X-Eyes Layer (revealed after hard landings) -->
              <g class="mascot-xeyes">
                <rect x="12" y="17" width="1" height="1" fill="#0f172a" />
                <rect x="14" y="17" width="1" height="1" fill="#0f172a" />
                <rect x="13" y="18" width="1" height="1" fill="#0f172a" />
                <rect x="12" y="19" width="1" height="1" fill="#0f172a" />
                <rect x="14" y="19" width="1" height="1" fill="#0f172a" />
                <rect x="18" y="17" width="1" height="1" fill="#0f172a" />
                <rect x="20" y="17" width="1" height="1" fill="#0f172a" />
                <rect x="19" y="18" width="1" height="1" fill="#0f172a" />
                <rect x="18" y="19" width="1" height="1" fill="#0f172a" />
                <rect x="20" y="19" width="1" height="1" fill="#0f172a" />
              </g>

              <rect x="9" y="21" width="2" height="1" fill="#f472b6" opacity="0.6" class="mascot-blush" />
              <rect x="21" y="21" width="2" height="1" fill="#f472b6" opacity="0.6" class="mascot-blush" />
            </svg>
          </div>
        </div>
      </div>

      <!-- Floating Scroll-To-Bottom Button -->
      <button class="scroll-bottom-btn" id="btn-scroll-bottom" title="Scroll to bottom" aria-label="Scroll to bottom">
        <span class="scroll-live-wave" aria-hidden="true"><i></i><i></i><i></i></span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"></polyline></svg>
        <span class="unread-badge" id="scroll-unread-badge"></span>
      </button>

      <!-- Collapsible Todo / Plan Tracker (Merged directly with Prompt Box) -->
      <div class="plan-tracker-strip" id="plan-tracker-strip" style="display:none;">
        <div class="tracker-row" id="tracker-header-row" title="Click to collapse / expand todos">
          <div class="tracker-info">
            <span class="tracker-chevron" id="tracker-chevron">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"></polyline></svg>
            </span>
            <span class="tracker-icon">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M9 11l3 3L22 4"></path><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>
            </span>
            <span class="tracker-title" id="tracker-title">Plan Tracker</span>
            <span class="tracker-count" id="tracker-count">0/0 done</span>
          </div>
          <div class="tracker-actions">
            <button class="btn-tracker-open" id="btn-tracker-open" aria-label="Open full plan in editor tab" title="Open Full Plan in Editor Tab">
              <span>View Plan</span>
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M6 13v6a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-6"></path><polyline points="9 3 3 3 3 9"></polyline><line x1="14" y1="14" x2="3" y2="3"></line></svg>
            </button>
            <button class="btn-tracker-close" id="btn-tracker-close" aria-label="Dismiss plan tracker" title="Dismiss tracker">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
            </button>
          </div>
        </div>
        <div class="tracker-progress-track">
          <div class="tracker-progress-bar" id="tracker-progress-bar" style="width:0%;"></div>
        </div>
        <div class="tracker-todos-list" id="tracker-todos-list"></div>
      </div>

      <!-- Collapsible Background Process Strip (Merged directly above Prompt Box, zero cheap borders) -->
      <div class="bg-process-strip" id="bg-process-strip" style="display:none;">
        <div class="tracker-row" id="bg-strip-header" title="Click to collapse / expand running processes">
          <div class="tracker-info" id="bg-strip-info" role="button" tabindex="0" aria-expanded="true" aria-controls="bg-process-list" aria-label="Toggle background tasks">
            <span class="tracker-chevron" id="bg-strip-chevron">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"></polyline></svg>
            </span>
            <span class="tracker-icon bg-strip-icon">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line></svg>
            </span>
            <span class="tracker-title" id="bg-strip-title">Background Tasks</span>
            <span class="tracker-count bg-strip-count status-shimmer" id="bg-strip-count">1 running</span>
            <span class="bg-strip-timer" id="bg-strip-timer" aria-hidden="true">0s</span>
          </div>
          <div class="tracker-actions">
            <button class="btn-tracker-close btn-bg-stop-all" id="btn-bg-stop-all" aria-label="Stop running background processes" title="Stop running background processes">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"></rect></svg>
              Stop all
            </button>
          </div>
        </div>
        <div class="tracker-todos-list bg-process-list" id="bg-process-list"></div>
      </div>

      <div class="prompt-box">
        <div class="agent-working" role="status"><span class="agent-working-wave" aria-hidden="true"><i></i><i></i><i></i></span><span>Working</span></div>
        <div class="image-attachments-container" id="image-attachments-container" style="display:none;"></div>
        <div class="drag-dropped-files-bar" id="drag-dropped-files-bar" style="display:none;"></div>
        <textarea id="prompt-input" autofocus placeholder="Ask Andromity…" rows="1" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-haspopup="listbox" aria-label="Ask Andromity or type slash for commands, @ for skills" title="Enter to send · Shift+Enter for a new line · / commands · @ skills"></textarea>

        <div class="reasoning-popover" id="reasoning-popover" style="display:none;" role="dialog" aria-label="Thinking effort">
          <div class="reasoning-head">
            <span class="reasoning-title">Thinking effort</span>
            <button type="button" class="reasoning-auto" id="reasoning-auto" role="switch" aria-checked="false" aria-label="Auto: let the model decide how long to think">
              <span class="reasoning-auto-switch" aria-hidden="true"></span>Auto
            </button>
          </div>
          <div class="reasoning-slider-container">
            <div class="reasoning-slider-track-wrap" id="reasoning-slider-wrap">
              <div class="reasoning-bubble" id="reasoning-bubble" aria-hidden="true"></div>
              <div class="reasoning-slider-track" id="reasoning-slider-track">
                <div class="reasoning-slider-fill" id="reasoning-slider-fill"></div>
              </div>
              <div class="reasoning-slider-ticks" id="reasoning-slider-ticks" aria-hidden="true"></div>
              <input type="range" class="reasoning-slider-range" id="reasoning-slider-range" min="0" max="0" step="1" value="0" aria-label="Thinking effort level">
            </div>
            <div class="reasoning-slider-labels" id="reasoning-slider-labels" aria-hidden="true"></div>
            <p class="reasoning-hint" id="reasoning-hint"></p>
            <div id="reasoning-budget-row" hidden>
              <label for="reasoning-budget-input">Thinking tokens</label>
              <input type="number" id="reasoning-budget-input" step="1" aria-label="Thinking token budget">
              <button type="button" id="reasoning-budget-apply">Apply</button>
            </div>
          </div>
        </div>

        <!-- Permission Mode Popover Menu -->
        <div class="menu-popover mode-popover" id="mode-popover" style="display:none;" role="menu" aria-label="Permissions">
          <div class="menu-popover-header">Permissions</div>
          <div class="menu-popover-list">
            <button type="button" class="menu-popover-item ${(!state.currentMode || state.currentMode.toLowerCase() === 'safe') ? 'active' : ''}" data-mode="safe" role="menuitem">
              <span class="menu-popover-icon mode-safe">${getModeSvg('safe')}</span>
              <div class="menu-popover-content">
                <div class="menu-popover-title-row">
                  <span class="menu-popover-title">Safe</span>
                </div>
                <span class="menu-popover-desc">Ask before edits, commands, and external actions.</span>
              </div>
              <svg class="menu-popover-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="20 6 9 17 4 12"></polyline>
              </svg>
            </button>
            <button type="button" class="menu-popover-item ${state.currentMode?.toLowerCase() === 'trust' ? 'active' : ''}" data-mode="trust" role="menuitem">
              <span class="menu-popover-icon mode-trust">${getModeSvg('trust')}</span>
              <div class="menu-popover-content">
                <div class="menu-popover-title-row">
                  <span class="menu-popover-title">Trust</span>
                </div>
                <span class="menu-popover-desc">Allow ordinary edits and approved commands; ask for other actions.</span>
              </div>
              <svg class="menu-popover-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="20 6 9 17 4 12"></polyline>
              </svg>
            </button>
            <button type="button" class="menu-popover-item ${state.currentMode?.toLowerCase() === 'full' ? 'active' : ''}" data-mode="full" role="menuitem">
              <span class="menu-popover-icon mode-full">${getModeSvg('full')}</span>
              <div class="menu-popover-content">
                <div class="menu-popover-title-row">
                  <span class="menu-popover-title">Full</span>
                </div>
                <span class="menu-popover-desc">Automatically approve tools within existing restrictions.</span>
              </div>
              <svg class="menu-popover-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="20 6 9 17 4 12"></polyline>
              </svg>
            </button>
            <button type="button" class="menu-popover-item ${state.currentMode?.toLowerCase() === 'yolo' ? 'active' : ''}" data-mode="yolo" role="menuitem">
              <span class="menu-popover-icon mode-yolo">${getModeSvg('yolo')}</span>
              <div class="menu-popover-content">
                <div class="menu-popover-title-row">
                  <span class="menu-popover-title">YOLO</span>
                </div>
                <span class="menu-popover-desc">Automatically approve tools within existing restrictions.</span>
              </div>
              <svg class="menu-popover-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="20 6 9 17 4 12"></polyline>
              </svg>
            </button>
          </div>
        </div>

        <div class="prompt-box-footer">
          <div class="prompt-left-controls">
            <button class="prompt-btn icon-only" id="btn-attach-file" title="Attach file context" aria-label="Attach file context">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="12" y1="5" x2="12" y2="19"></line>
                <line x1="5" y1="12" x2="19" y2="12"></line>
              </svg>
            </button>

            <span class="prompt-airgap-pill" id="airgap-pill" hidden role="status"><i class="codicon codicon-shield" aria-hidden="true"></i> Air-gap</span>
            <button class="prompt-btn mode-${(state.currentMode || 'safe').toLowerCase()}" id="btn-prompt-mode" title="Permission Governance Mode" aria-label="Permission mode" aria-haspopup="menu" aria-expanded="false">
              <span id="prompt-mode-icon" class="prompt-mode-icon">
                ${getModeSvg(state.currentMode)}
              </span>
              <span id="prompt-mode-label">${(state.currentMode || 'SAFE').toUpperCase()}</span>
              <svg class="chevron-down" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </button>
          </div>

          <div class="prompt-right-controls">
            <button class="prompt-btn" id="btn-prompt-model" title="Select or search model" aria-label="Select AI model">
              <span id="prompt-model-label" class="skeleton skeleton-text" style="min-width:92px;" aria-busy="true">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>
              <svg class="chevron-down" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </button>
            <button class="prompt-btn is-unsupported" id="btn-prompt-reasoning" title="Loading model thinking controls" aria-label="Reasoning effort" aria-haspopup="dialog" aria-expanded="false" aria-disabled="true" disabled>
              <span class="effort-glyph" id="effort-glyph" data-lit="0" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
              <span id="prompt-reasoning-label">Auto</span>
              <svg class="chevron-down" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </button>
            <button class="codex-cancel-btn" id="btn-cancel" data-tip="Stop this turn" style="display:none;" aria-label="Stop this turn">
              <svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg>
            </button>
            <button class="codex-send-btn" id="btn-send" data-tip="Send (Enter)" aria-label="Send message">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <line x1="12" y1="19" x2="12" y2="5"></line>
                <polyline points="5 12 12 5 19 12"></polyline>
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>

  <!-- Status Bar Footer -->
  <div class="status-bar" id="status-bar-footer">
    <div class="status-bar-left">
      <button class="prompt-pill-btn" id="btn-prompt-profile" title="Profile" aria-label="Profile" aria-haspopup="menu" aria-expanded="false">
        <span id="prompt-profile-icon" class="prompt-profile-icon">
          ${getProfileSvg(state.currentProfile)}
        </span>
        <span id="prompt-profile-label" class="skeleton skeleton-text" aria-busy="true">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>
        <svg class="chevron-down" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="6 9 12 15 18 9"></polyline>
        </svg>
        <span class="profile-mascot-perch" id="profile-mascot-perch"></span>
      </button>

      <!-- Agent Profile Popover Menu -->
      <div class="menu-popover profile-popover" id="profile-popover" style="display:none;" role="menu" aria-label="Profile">
        <div class="menu-popover-header">Profile</div>
        <div class="menu-popover-list">
          <button type="button" class="menu-popover-item ${(!state.currentProfile || state.currentProfile.toLowerCase() === 'builder') ? 'active' : ''}" data-profile="builder" role="menuitem">
            <span class="menu-popover-icon">${getProfileSvg('builder')}</span>
            <div class="menu-popover-content">
              <div class="menu-popover-title-row">
                <span class="menu-popover-title">Builder</span>
              </div>
              <span class="menu-popover-desc">Implement tasks; plan complex changes first.</span>
            </div>
            <svg class="menu-popover-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
          </button>
          <button type="button" class="menu-popover-item ${state.currentProfile?.toLowerCase() === 'coder' ? 'active' : ''}" data-profile="coder" role="menuitem">
            <span class="menu-popover-icon">${getProfileSvg('coder')}</span>
            <div class="menu-popover-content">
              <div class="menu-popover-title-row">
                <span class="menu-popover-title">Coder</span>
              </div>
              <span class="menu-popover-desc">Implement directly, without a structured planning workflow.</span>
            </div>
            <svg class="menu-popover-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
          </button>
          <button type="button" class="menu-popover-item ${state.currentProfile?.toLowerCase() === 'planner' ? 'active' : ''}" data-profile="planner" role="menuitem">
            <span class="menu-popover-icon">${getProfileSvg('planner')}</span>
            <div class="menu-popover-content">
              <div class="menu-popover-title-row">
                <span class="menu-popover-title">Planner</span>
              </div>
              <span class="menu-popover-desc">Create plans without editing project code or running commands.</span>
            </div>
            <svg class="menu-popover-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
          </button>
          <button type="button" class="menu-popover-item ${state.currentProfile?.toLowerCase() === 'reviewer' ? 'active' : ''}" data-profile="reviewer" role="menuitem">
            <span class="menu-popover-icon">${getProfileSvg('reviewer')}</span>
            <div class="menu-popover-content">
              <div class="menu-popover-title-row">
                <span class="menu-popover-title">Reviewer</span>
              </div>
              <span class="menu-popover-desc">Inspect code and report findings without edits or commands.</span>
            </div>
            <svg class="menu-popover-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
          </button>
        </div>
      </div>
      <div class="token-capacity-widget" id="token-capacity-widget" tabindex="0" role="button" aria-label="Token Usage & Model Capacity">
        <span id="token-label" class="skeleton skeleton-text" style="min-width:56px;" aria-busy="true">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>
        <div class="token-mini-track" id="token-mini-track">
          <div class="token-mini-bar" id="token-mini-bar" style="width: 0%;"></div>
        </div>

        <!-- Rich Context Window Popover Card -->
        <div class="context-popover" id="context-popover">
          <div class="context-popover-top">
            <div class="context-ring-wrap">
              <svg class="context-ring-svg" width="36" height="36" viewBox="0 0 36 36">
                <circle class="context-ring-bg" cx="18" cy="18" r="14" fill="none" style="stroke: rgba(var(--tint), 0.1)" stroke-width="3.5"></circle>
                <circle class="context-ring-fill" id="context-ring-fill" cx="18" cy="18" r="14" fill="none" stroke="#e4e4e7" stroke-width="3.5" stroke-dasharray="87.96" stroke-dashoffset="87.96" stroke-linecap="round" transform="rotate(-90 18 18)"></circle>
              </svg>
              <span class="context-ring-text" id="context-popover-pct">0%</span>
            </div>
            <div class="context-popover-header-info">
              <div class="context-popover-title">Context window</div>
              <div class="context-popover-subtitle" id="context-popover-ratio">0 / 200,000</div>
            </div>
          </div>

          <div class="context-popover-divider"></div>

          <div class="context-popover-rows">
            <div class="context-popover-row">
              <div class="context-row-label">
                <span class="context-dot dot-used"></span>
                <span>Used tokens</span>
              </div>
              <span class="context-row-val" id="context-popover-used">0</span>
            </div>
            <div class="context-popover-row">
              <div class="context-row-label">
                <span class="context-dot dot-avail"></span>
                <span>Available</span>
              </div>
              <span class="context-row-val" id="context-popover-avail">200,000</span>
            </div>
          </div>

          <button class="context-breakdown-toggle" id="context-breakdown-toggle" type="button" aria-expanded="false" aria-controls="context-breakdown">
            <span>Breakdown</span>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>
          </button>
          <div class="context-breakdown" id="context-breakdown" hidden>
            <div class="context-stack" id="context-stack" aria-hidden="true"></div>
            <div class="context-cat-list" id="context-cat-list"></div>
            <div class="context-breakdown-foot">
              <span id="context-compact-note"></span>
              <button class="context-compact-btn" id="context-compact-btn" type="button">Compact now</button>
            </div>
            <div class="context-breakdown-note" id="context-breakdown-note"></div>
          </div>
        </div>
      </div>
    </div>
    <div class="status-bar-right">
      <div class="feedback-dock" id="feedback-dock">
        <div class="feedback-popover" id="feedback-popover" role="dialog" aria-labelledby="feedback-title" hidden>
          <div class="feedback-title" id="feedback-title">Send feedback</div>
          <p class="feedback-hint">Found a bug or want something built? This goes straight to the Andromity team. Only what you type here, your OS and the extension version are sent.</p>
          <textarea id="feedback-text" class="feedback-text" rows="5" maxlength="2000" placeholder="What happened, or what should we build next?" aria-label="Your feedback"></textarea>
          <input type="email" id="feedback-email" class="feedback-text feedback-email" maxlength="254" autocomplete="email" spellcheck="false" placeholder="Your email, so we can get back to you (optional)" aria-label="Your email (optional)">
          <div class="feedback-meta">
            <span class="feedback-status" id="feedback-status" role="status" aria-live="polite"></span>
            <span class="feedback-count" id="feedback-count">0/2000</span>
          </div>
          <div class="feedback-actions">
            <button type="button" class="feedback-btn" id="btn-feedback-cancel">Cancel</button>
            <button type="button" class="feedback-btn" id="btn-feedback-issue" hidden>Open GitHub issue</button>
            <button type="button" class="feedback-btn primary" id="btn-feedback-send" disabled>Send</button>
          </div>
        </div>
        <button type="button" class="feedback-dock-btn" id="btn-feedback-dock" title="Send feedback" aria-label="Send feedback" aria-expanded="false" aria-controls="feedback-popover">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path d="M12 20v-9"/><path d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path d="M6 13H2"/><path d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path d="M22 13h-4"/><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/></svg>
        </button>
      </div>
      <button type="button" class="status-mcp-btn" id="btn-mcp-status" data-action="open-mcp-settings" title="Open MCP settings" aria-label="Open MCP settings">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9 2v6M15 2v6M7 8h10v4a5 5 0 0 1-10 0V8zM12 17v5"></path>
        </svg>
      </button>
      <span id="cost-label" class="skeleton skeleton-text" style="min-width:64px;" aria-busy="true">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>
    </div>
  </div>


  ${getWeekShareDialogHtml(brandLogo(extensionUri))}

  <script nonce="${nonce}" src="${markedScriptUri}"></script>
  <script nonce="${nonce}">
${ambientScript}
  </script>
  <script nonce="${nonce}">
${activityScript}
  </script>
  <script nonce="${nonce}">
${clientScript}
  </script>
</body>
</html>`;
}
