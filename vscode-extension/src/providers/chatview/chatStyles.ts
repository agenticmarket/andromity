import { getPromptStyles } from "./chatPromptStyles.js";
import { getTurnRailStyles } from "./turnRail.js";
import { getActionRailStyles } from "./actionRail.js";

/** Shimmering text for live statuses; needs a `--fg` variable in the page. */
export const STATUS_SHIMMER_STYLES = `
    .status-shimmer {
      background: linear-gradient(100deg, currentColor 0%, currentColor 38%, color-mix(in srgb, currentColor 30%, var(--fg)) 50%, currentColor 62%, currentColor 100%);
      background-size: 250% 100%;
      background-position: 100% 0;
      -webkit-background-clip: text;
      background-clip: text;
      -webkit-text-fill-color: transparent;
      animation: statusShimmer 3.2s linear infinite;
    }
    .status-shimmer.status-shimmer-slow { animation-duration: 4.2s; }
    @keyframes statusShimmer {
      0% { background-position: 100% 0; }
      100% { background-position: -150% 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      .status-shimmer { animation: none; background: none; -webkit-text-fill-color: currentColor; }
    }
`;

export function getChatStyles(): string {
  return `

    :root:has(> body.vscode-light), :root:has(> body.vscode-high-contrast-light) {
      --tint: 0, 0, 0;
      --green: var(--vscode-testing-iconPassed, #1a7f37);
      --red: var(--vscode-errorForeground, #cf222e);
      --purple: #8250df;
    }
    :root {
      --tint: 255, 255, 255;
      --bg: var(--vscode-sideBar-background, #18181b);
      --fg: var(--vscode-foreground, #e4e4e7);
      --card-bg: var(--vscode-editor-background, #1e1e1e);
      --input-bg: var(--vscode-input-background, #252526);
      --input-border: var(--vscode-input-border, #3c3c3c);
      --border: var(--vscode-widget-border, rgba(var(--tint), 0.08));
      --accent: var(--vscode-focusBorder, #007fd4);
      --accent-glow: rgba(0, 127, 212, 0.25);
      --green: #3fb950;
      --red: #f85149;
      --purple: #bc8cff;
      --muted: var(--vscode-descriptionForeground, #888888);
      /* Theme-aware surfaces (resolve per VS Code color theme, incl. light) */
      --surface-hover: var(--vscode-list-hoverBackground, rgba(var(--tint), 0.06));
      --surface-active: var(--vscode-list-activeSelectionBackground, rgba(var(--tint), 0.1));
      --surface-header: var(--vscode-sideBar-background, rgba(24, 24, 27, 0.78));
      --popover-bg: var(--vscode-editorWidget-background, rgba(24, 24, 27, 0.98));
      --popover-border: var(--vscode-widget-border, rgba(var(--tint), 0.1));
      --popover-shadow: var(--vscode-widget-shadow, rgba(0, 0, 0, 0.65));
      --radius: 5px;
      --chat-max-width: 900px;
      --font-ui: 'Inter', 'Geist', -apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      --font-mono: 'JetBrains Mono', 'Geist Mono', 'Fira Code', 'Cascadia Code', 'SF Mono', Consolas, 'Courier New', monospace;
      --font: var(--font-ui);
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    /* Accessible Markdown Hyperlinks (WCAG 2.1 AA Criterion 1.4.1 & 1.4.3) */
    .chat-container a,
    .message a,
    .onboarding-card a {
      color: var(--vscode-textLink-foreground, #38bdf8);
      text-decoration: underline;
      text-underline-offset: 2.5px;
      transition: color 0.15s ease;
    }
    .chat-container a:hover,
    .message a:hover,
    .onboarding-card a:hover {
      color: var(--vscode-textLink-activeForeground, #7dd3fc);
    }

    body {
      font-family: var(--font);
      font-feature-settings: "cv02", "cv03", "cv04", "cv11", "ss01", "ss02";
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
      text-rendering: optimizeLegibility;
      letter-spacing: -0.011em;
      font-size: var(--vscode-font-size, 15px);
      color: var(--fg);
      background: var(--bg);
      display: flex;
      flex-direction: column;
      height: 100vh;
      overflow: hidden;
    }

    /* Ambient Environmental Wallpaper & Particle Effects */
    .andromity-ambient-container {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      overflow: hidden;
      pointer-events: none;
      z-index: 0;
      background-color: var(--bg);
    }

    #andromity-water-canvas {
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      display: block;
      pointer-events: none;
      z-index: 1;
    }

    #andromity-fx-canvas {
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      display: block;
      pointer-events: none;
      z-index: 2;
    }

    #andromity-cursor-light {
      position: absolute;
      top: 0;
      left: 0;
      width: 360px;
      height: 360px;
      margin-top: -180px;
      margin-left: -180px;
      border-radius: 50%;
      background: radial-gradient(circle, rgba(9, 249, 148, 0.14) 0%, rgba(56, 189, 248, 0.05) 45%, transparent 70%);
      pointer-events: none;
      z-index: 3;
      transform: translate3d(-1000px, -1000px, 0);
      mix-blend-mode: screen;
      will-change: transform;
      transition: opacity 0.3s ease;
    }

    /* Dot Matrix Retro Grid Overlay */
    #andromity-dither-overlay {
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 4;
      background-image: radial-gradient(rgba(0, 0, 0, 0.42) 1px, transparent 0);
      background-size: 3px 3px;
      opacity: 0.85;
      mix-blend-mode: multiply;
      display: block;
    }

    /* Ambient Gradient Fade to solid background */
    #andromity-gradient-fade {
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 5;
      background: linear-gradient(
        to bottom,
        rgba(8, 9, 11, 0.06) 0%,
        rgba(8, 9, 11, 0.28) 42%,
        rgba(8, 9, 11, 0.74) 75%,
        var(--bg) 96%
      );
    }

    /*  Top Bar: Minimal, Sleek, Professional */
    .top-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 7px 10px;
      border-bottom: 1px solid var(--border);
      background: var(--surface-header);
      color: var(--fg);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      gap: 6px;
      flex-shrink: 0;
      position: relative;
      z-index: 10;
    }

    .top-bar-left {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex: 1;
    }

    .top-bar-right {
      display: flex;
      align-items: center;
      gap: 3px;
      flex-shrink: 0;
    }

    .top-bar-icon-btn {
      background: transparent;
      border: 1px solid transparent;
      color: var(--muted);
      border-radius: 6px;
      width: 34px;
      height: 34px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      padding: 0;
      transition: all 0.15s ease;
      flex-shrink: 0;
      position: relative;
    }

    .top-bar-icon-btn svg {
      width: 15px;
      height: 15px;
      stroke-width: 1.85;
      flex-shrink: 0;
    }

    .top-bar-icon-btn:hover {
      color: var(--fg);
      background: var(--surface-hover);
      border-color: var(--popover-border);
    }

    /* Session Badge */
    .session-badge-btn {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      height: 34px;
      box-sizing: border-box;
      background: transparent;
      border: 1px solid transparent;
      border-radius: 6px;
      padding: 0 8px;
      color: var(--fg);
      cursor: pointer;
      font-size: 13px;
      font-weight: 600;
      width: 100%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      transition: all 0.15s ease;
      user-select: none;
    }
    .session-badge-btn:hover {
      background: var(--surface-hover);
    }
    .session-badge-icon {
      width: 13px;
      height: 13px;
      color: var(--accent);
      flex-shrink: 0;
    }
    .session-badge-text {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 13px;
      font-weight: 600;
      letter-spacing: -0.01em;
      /* Room for descenders (g, j, y), which overflow: hidden would otherwise clip. */
      line-height: 1.35;
    }

    /* Model Pill */
    .model-badge-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      background: rgba(var(--tint), 0.05);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 3px 8px;
      color: var(--fg);
      cursor: pointer;
      font-size: 11px;
      font-weight: 500;
      max-width: 100%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      transition: all 0.15s ease;
    }

    .model-badge-btn:hover {
      background: rgba(var(--tint), 0.1);
      border-color: var(--accent);
    }

    .model-badge-icon {
      width: 12px;
      height: 12px;
      color: var(--accent);
      flex-shrink: 0;
    }

    .model-badge-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .chevron-icon {
      width: 12px;
      height: 12px;
      color: var(--muted);
      flex-shrink: 0;
      transition: color 0.15s ease, transform 0.15s ease;
    }
    .session-badge-btn:hover .chevron-icon {
      color: var(--fg);
    }

    /* Mode Badge */
    .mode-badge-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: rgba(63, 185, 80, 0.12);
      border: 1px solid rgba(63, 185, 80, 0.3);
      border-radius: 4px;
      padding: 2px 6px;
      color: var(--green);
      font-size: 10px;
      font-weight: 600;
      cursor: pointer;
      letter-spacing: 0.3px;
      flex-shrink: 0;
      transition: all 0.15s ease;
    }

    .mode-badge-btn svg { width: 10px; height: 10px; }
    .mode-badge-btn:hover { background: rgba(63, 185, 80, 0.2); }

    .mode-badge-btn.mode-safe {
      background: rgba(63, 185, 80, 0.12);
      border-color: rgba(63, 185, 80, 0.35);
      color: var(--green);
    }
    .mode-badge-btn.mode-safe:hover { background: rgba(63, 185, 80, 0.22); }

    .mode-badge-btn.mode-trust {
      background: rgba(88, 166, 255, 0.12);
      border-color: rgba(88, 166, 255, 0.35);
      color: #58a6ff;
    }
    .mode-badge-btn.mode-trust:hover { background: rgba(88, 166, 255, 0.22); }

    .mode-badge-btn.mode-full {
      background: rgba(188, 140, 255, 0.12);
      border-color: rgba(188, 140, 255, 0.35);
      color: #bc8cff;
    }
    .mode-badge-btn.mode-full:hover { background: rgba(188, 140, 255, 0.22); }

    .mode-badge-btn.mode-yolo {
      background: rgba(240, 136, 62, 0.12);
      border-color: rgba(240, 136, 62, 0.35);
      color: #f0883e;
    }
    .mode-badge-btn.mode-yolo:hover { background: rgba(240, 136, 62, 0.22); }

    /* ─── Sessions Drawer / Flyout ────────────────────────────────────────── */
    .sessions-flyout {
      position: absolute;
      top: 48px;
      left: 0;
      right: 0;
      margin-left: auto;
      margin-right: auto;
      width: min(560px, calc(100% - 24px));
      background: var(--popover-bg);
      border: 1px solid var(--popover-border);
      border-radius: 10px;
      box-shadow: 0 16px 40px var(--popover-shadow), 0 0 0 1px var(--popover-border);
      color: var(--fg);
      z-index: 120;
      display: flex;
      flex-direction: column;
      max-height: min(420px, calc(100vh - 160px));
      overflow: hidden;
      animation: flyoutSlideDown 0.16s cubic-bezier(0.16, 1, 0.3, 1);
    }

    @keyframes flyoutSlideDown {
      from { opacity: 0; transform: translateY(-6px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .sessions-flyout-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px;
      border-bottom: 1px solid var(--popover-border);
      background: var(--surface-hover);
    }

    .sessions-search {
      flex: 1;
      background: var(--vscode-input-background, var(--vscode-editorWidget-background, transparent));
      border: 1px solid var(--vscode-input-border, var(--popover-border));
      color: var(--vscode-input-foreground, var(--fg));
      padding: 7px 11px;
      border-radius: 6px;
      font-size: 12.5px;
      outline: none;
      transition: all 0.15s ease;
      font-family: inherit;
    }
    .sessions-search:focus {
      border-color: var(--vscode-focusBorder, #38bdf8);
      box-shadow: 0 0 0 2px var(--accent-glow);
    }
    .sessions-search::placeholder {
      color: var(--vscode-input-placeholderForeground, var(--fg));
      opacity: 0.6;
    }

    .sessions-new-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 32px;
      padding: 0 12px;
      background: var(--vscode-button-background, #0a66c2);
      color: var(--vscode-button-foreground, #ffffff);
      border: 1px solid var(--vscode-button-background, #0a66c2);
      border-radius: 6px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.15s ease;
    }
    .sessions-new-btn:hover {
      background: var(--vscode-button-hoverBackground, #0a66c2);
      border-color: var(--vscode-button-hoverBackground, #0a66c2);
      color: var(--vscode-button-foreground, #ffffff);
    }

    .sessions-filter-tabs {
      display: flex;
      gap: 6px;
      padding: 8px 12px 6px;
      border-bottom: 1px solid var(--popover-border);
      background: transparent;
    }
    .sessions-filter-tab {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--fg);
      opacity: 0.8;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.12s ease;
    }
    .sessions-filter-tab:hover {
      color: var(--fg);
      background: var(--surface-hover);
      opacity: 1;
    }
    .sessions-filter-tab.active {
      background: var(--surface-active);
      color: var(--fg);
      border-color: var(--popover-border);
      opacity: 1;
      font-weight: 600;
    }
    .sessions-filter-tab .filter-count {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 10px;
      background: var(--surface-active);
      color: var(--fg);
      opacity: 0.85;
      font-weight: 500;
    }
    .sessions-filter-tab.active .filter-count {
      background: var(--vscode-focusBorder, #38bdf8);
      color: var(--vscode-button-foreground, #0c4a6e);
      opacity: 1;
      font-weight: 600;
    }
    body.vscode-light .sessions-filter-tab.active .filter-count,
    body.vscode-light .sessions-new-btn {
      background: var(--vscode-button-background, #0a66c2);
      color: var(--vscode-button-foreground, #ffffff);
      border-color: var(--vscode-button-background, #0a66c2);
    }
    body.vscode-light .sessions-filter-tab:hover .filter-count {
      background: var(--vscode-button-hoverBackground, #0a66c2);
    }
    body.vscode-light .sessions-search {
      background: var(--vscode-input-background, #ffffff);
    }

    .sessions-list {
      overflow-y: auto;
      padding: 6px 8px 10px;
      max-height: 380px;
    }

    .session-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 9px 12px;
      margin: 2px 0;
      border-radius: 6px;
      font-size: 13px;
      cursor: pointer;
      color: var(--fg);
      transition: all 0.12s ease;
      border: 1px solid transparent;
      gap: 8px;
    }
    .session-item:hover {
      background: var(--surface-hover);
      border-color: var(--popover-border);
    }
    .session-item.active,
    .session-item.active:hover {
      background: var(--vscode-list-activeSelectionBackground, rgba(56, 189, 248, 0.12));
      border-color: transparent;
      color: var(--vscode-list-activeSelectionForeground, var(--fg));
      font-weight: 600;
    }
    body.vscode-high-contrast .session-item.active {
      background: var(--vscode-list-activeSelectionBackground, Highlight);
      color: var(--vscode-list-activeSelectionForeground, HighlightText);
      border-color: var(--vscode-focusBorder, Highlight);
    }

    .session-item-info {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }

    .session-item-title {
      font-weight: 500;
      font-size: 13px;
      line-height: 1.35;
      color: inherit;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .session-title-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
      min-width: 0;
    }

    @keyframes sessionSpin {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }
${STATUS_SHIMMER_STYLES}
    .session-badge-status {
      display: inline-flex;
      align-items: center;
      font-size: 11px;
      font-weight: 500;
      color: var(--muted);
      flex-shrink: 0;
      line-height: 1.3;
      white-space: nowrap;
    }
    .session-badge-status.session-status-running { color: var(--vscode-charts-blue, #38bdf8); }
    .session-badge-status.session-status-unread {
      color: var(--vscode-charts-blue, #38bdf8);
      font-weight: 600;
    }
    .session-badge-status.session-status-paused,
    .session-badge-status.session-status-paused_limit_reached,
    .session-badge-status.session-status-interrupted {
      color: var(--vscode-charts-yellow, #fbbf24);
    }
    .session-badge-status.session-status-error { color: var(--vscode-charts-red, #f87171); }
    .session-badge-status.session-status-approval_required { color: var(--vscode-charts-orange, #fb923c); }
    .session-item-meta {
      font-size: 11px;
      color: var(--fg);
      opacity: 0.62;
      display: flex;
      align-items: center;
      gap: 10px;
      margin-top: 1px;
    }
    .session-item-time {
      color: var(--fg);
      opacity: 0.62;
      font-size: 11px;
      white-space: nowrap;
      display: inline-flex;
      align-items: center;
    }
    .session-item-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      opacity: 0;
      transition: opacity 0.12s ease;
      flex-shrink: 0;
    }
    .session-item:hover .session-item-actions,
    .session-subsession-item:hover .session-item-actions,
    .session-item:focus-within .session-item-actions {
      opacity: 1;
    }
    .session-action-icon {
      background: transparent;
      border: 1px solid transparent;
      color: var(--muted);
      cursor: pointer;
      width: 28px;
      height: 28px;
      border-radius: 5px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: all 0.12s ease;
      padding: 0;
      flex-shrink: 0;
    }
    .session-action-icon svg {
      width: 15px;
      height: 15px;
      stroke-width: 1.85;
      flex-shrink: 0;
    }
    .session-action-icon:hover {
      color: var(--fg);
      background: rgba(var(--tint), 0.1);
      border-color: rgba(var(--tint), 0.12);
    }
    .session-action-delete:hover {
      color: var(--red);
      background: rgba(239, 68, 68, 0.15);
      border-color: rgba(239, 68, 68, 0.25);
    }

    /* Hierarchical Subsessions Tree */
    .session-tree-group {
      display: flex;
      flex-direction: column;
      margin-bottom: 2px;
    }
    .session-subsessions-list {
      margin-left: 14px;
      padding-left: 10px;
      border-left: 1.5px solid rgba(var(--tint), 0.12);
      display: flex;
      flex-direction: column;
      gap: 3px;
      margin-top: 2px;
      margin-bottom: 5px;
    }
    .session-subsessions-list.collapsed {
      display: none;
    }
    .session-subsession-item {
      padding: 5px 8px;
      font-size: 11px;
      border-radius: 4px;
      background: var(--surface-hover);
      border: 1px solid var(--popover-border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: pointer;
      color: var(--fg);
      transition: background 0.12s, border-color 0.12s;
    }
    .session-subsession-item:hover {
      background: var(--surface-active);
      border-color: var(--vscode-focusBorder, var(--popover-border));
    }
    .session-subsession-item.active {
      background: var(--vscode-list-activeSelectionBackground, rgba(6, 182, 212, 0.12));
      border-color: var(--vscode-focusBorder, rgba(6, 182, 212, 0.3));
      color: var(--vscode-list-activeSelectionForeground, var(--fg));
      font-weight: 600;
    }
    .subsession-branch-symbol {
      color: var(--muted);
      opacity: 0.45;
      font-family: monospace;
      font-size: 11px;
      margin-right: 2px;
      flex-shrink: 0;
    }
    .subsession-tag {
      font-size: 8.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.3px;
      padding: 1px 4px;
      border-radius: 3px;
      background: rgba(99, 102, 241, 0.15);
      color: #818cf8;
      border: 1px solid rgba(99, 102, 241, 0.25);
      flex-shrink: 0;
    }
    .subsession-toggle-btn {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      background: rgba(99, 102, 241, 0.1);
      border: 1px solid rgba(99, 102, 241, 0.2);
      color: #a5b4fc;
      border-radius: 9px;
      padding: 1px 6px;
      font-size: 9px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.15s;
    }
    .subsession-toggle-btn:hover {
      background: rgba(99, 102, 241, 0.2);
      border-color: rgba(99, 102, 241, 0.4);
      color: #c7d2fe;
    }
    .subsession-chevron {
      transition: transform 0.18s ease;
      flex-shrink: 0;
    }
    .subsession-chevron.expanded {
      transform: rotate(180deg);
    }

    .sessions-load-more-wrap {
      padding: 6px 8px;
      text-align: center;
      border-top: 1px solid var(--border);
      background: var(--surface-hover);
    }
    .btn-load-more-sessions {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 10px;
      background: rgba(var(--tint), 0.05);
      border: 1px solid var(--border);
      color: var(--fg);
      font-size: 11px;
      border-radius: 4px;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .btn-load-more-sessions:hover {
      background: rgba(var(--tint), 0.1);
      border-color: var(--accent);
    }

    /* ─── Scheduled Crons Overlay ────────────────────────────────────────── */
    .crons-flyout {
      position: absolute;
      top: 36px;
      left: 0;
      right: 0;
      margin-left: auto;
      margin-right: auto;
      width: calc(100% - 24px);
      max-width: 540px;
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      box-shadow: 0 10px 28px rgba(0,0,0,0.5);
      z-index: 120;
      display: flex;
      flex-direction: column;
      max-height: 320px;
      overflow: hidden;
    }
    .crons-flyout-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
      background: rgba(var(--tint), 0.02);
    }
    .crons-header-title {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      font-weight: 600;
      color: var(--fg);
    }
    .crons-action-hdr-btn {
      background: rgba(var(--tint), 0.06);
      border: 1px solid var(--border);
      color: var(--muted);
      cursor: pointer;
      padding: 2px 7px;
      border-radius: 4px;
      font-size: 10px;
      display: flex;
      align-items: center;
      gap: 3px;
      transition: all 0.15s ease;
    }
    .crons-action-hdr-btn:hover {
      color: var(--fg);
      background: rgba(var(--tint), 0.1);
      border-color: rgba(var(--tint), 0.2);
    }
    .crons-close-btn {
      background: transparent;
      border: none;
      color: var(--muted);
      cursor: pointer;
      min-width: 24px;
      min-height: 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 4px;
      transition: all 0.12s ease;
    }
    .crons-close-btn:hover { color: var(--fg); }
    .crons-list {
      overflow-y: auto;
      padding: 6px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .cron-card {
      padding: 9px 11px;
      border-radius: 6px;
      background: rgba(var(--tint), 0.02);
      border: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 5px;
      transition: border-color 0.15s ease;
    }
    .cron-card:hover {
      border-color: rgba(var(--tint), 0.15);
    }
    .cron-card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .cron-card-title-group {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .cron-card-name {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--fg);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cron-card-schedule {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 10px;
      color: var(--accent);
      background: rgba(9, 249, 148, 0.08);
      border: 1px solid rgba(9, 249, 148, 0.2);
      padding: 1px 5px;
      border-radius: 4px;
      flex-shrink: 0;
    }
    .cron-status-pill {
      font-size: 9px;
      font-weight: 600;
      text-transform: uppercase;
      padding: 1px 6px;
      border-radius: 8px;
      flex-shrink: 0;
    }
    .cron-status-active { background: rgba(63, 185, 80, 0.15); color: var(--green); }
    .cron-status-paused { background: rgba(148, 163, 184, 0.15); color: var(--pending-fg); }
    .cron-status-running { background: rgba(56, 189, 248, 0.2); color: #38bdf8; }
    .cron-prompt {
      font-size: 11px;
      color: var(--muted);
      line-height: 1.35;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .cron-card-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 10px;
      color: var(--muted);
      margin-top: 2px;
      padding-top: 4px;
      border-top: 1px dashed rgba(var(--tint), 0.06);
    }
    .cron-card-actions {
      display: flex;
      align-items: center;
      gap: 5px;
    }
    .cron-btn-action {
      background: rgba(var(--tint), 0.05);
      border: 1px solid var(--border);
      border-radius: 4px;
      color: var(--fg);
      font-size: 10px;
      padding: 2px 7px;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 3px;
      transition: all 0.15s ease;
    }
    .cron-btn-action:hover {
      background: rgba(var(--tint), 0.12);
      border-color: rgba(var(--tint), 0.25);
    }
    .cron-btn-action.run-btn {
      color: var(--green);
      background: rgba(63, 185, 80, 0.1);
      border-color: rgba(63, 185, 80, 0.3);
    }
    .cron-btn-action.run-btn:hover {
      background: rgba(63, 185, 80, 0.2);
    }

    /* ─── Cron Run Notification Card in Chat ────────────────────────── */
    .cron-event-card {
      margin: 8px 12px;
      padding: 10px 12px;
      border-radius: 8px;
      background: rgba(18, 18, 24, 0.85);
      border: 1px solid rgba(var(--tint), 0.1);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
      display: flex;
      flex-direction: column;
      gap: 6px;
      animation: bannerSlideIn 0.25s ease;
    }
    .cron-event-card.success {
      border-left: 3px solid var(--green);
    }
    .cron-event-card.failed {
      border-left: 3px solid var(--red);
    }
    .cron-event-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11.5px;
      font-weight: 600;
    }
    .cron-event-body {
      font-size: 11px;
      color: var(--muted);
      line-height: 1.4;
    }

    /* ─── Collapsible Todo / Plan Tracker (Merged seamlessly with Prompt Box) ─────────────── */
    .plan-tracker-strip {
      margin: 0;
      padding: 7px 12px 6px 12px;
      background: var(--vscode-editorWidget-background, rgba(24, 24, 27, 0.95));
      border: 1px solid rgba(var(--tint), 0.08);
      border-bottom: 1px solid rgba(var(--tint), 0.05);
      border-top-left-radius: 12px;
      border-top-right-radius: 12px;
      border-bottom-left-radius: 0;
      border-bottom-right-radius: 0;
      box-shadow: 0 -2px 10px rgba(0, 0, 0, 0.15);
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      gap: 5px;
      width: 100%;
      box-sizing: border-box;
      transition: border-color 0.15s ease, background 0.15s ease;
    }
    .plan-tracker-strip.collapsed {
      padding-bottom: 5px;
    }
    .has-plan-tracker .prompt-box,
    .composer-container:has(.plan-tracker-strip:not([style*="display: none"]):not([style*="display:none"])) .prompt-box {
      border-top-left-radius: 0 !important;
      border-top-right-radius: 0 !important;
      border-top: none !important;
    }
    .composer-container.has-plan-tracker:focus-within .plan-tracker-strip,
    .composer-container:has(.prompt-box:focus-within) .plan-tracker-strip {
      border-color: rgba(var(--tint), 0.18);
      border-bottom-color: rgba(var(--tint), 0.07);
    }
    .composer-container.has-plan-tracker:has(.prompt-box.is-generating) .plan-tracker-strip,
    .composer-container:has(.prompt-box.is-generating) .plan-tracker-strip {
      border-color: rgba(9, 249, 148, 0.45);
      border-bottom-color: rgba(9, 249, 148, 0.2);
    }
    .plan-tracker-strip:hover {
      border-color: var(--vscode-focusBorder, rgba(var(--tint), 0.15));
    }
    .tracker-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      user-select: none;
    }
    .tracker-info {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      color: var(--vscode-foreground, #e4e4e7);
      min-width: 0;
      flex: 1;
      cursor: pointer;
    }
    .tracker-chevron {
      color: var(--vscode-descriptionForeground, #a1a1aa);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: transform 0.2s ease;
      flex-shrink: 0;
      opacity: 0.7;
    }
    .plan-tracker-strip.collapsed .tracker-chevron {
      transform: rotate(-90deg);
    }
    .tracker-icon {
      color: var(--vscode-symbolIcon-classForeground, #38bdf8);
      flex-shrink: 0;
      display: inline-flex;
      align-items: center;
      opacity: 0.85;
      transition: color 0.15s ease;
    }
    .plan-tracker-strip.is-complete .tracker-icon {
      color: #10b981;
    }
    .tracker-title {
      font-weight: 500;
      letter-spacing: -0.01em;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--vscode-foreground, #e4e4e7);
    }
    .tracker-count {
      color: var(--vscode-descriptionForeground, #a1a1aa);
      font-size: 11px;
      font-family: var(--font-mono);
      background: rgba(var(--tint), 0.04);
      border: 1px solid rgba(var(--tint), 0.06);
      padding: 1px 6px;
      border-radius: 4px;
      white-space: nowrap;
      transition: all 0.15s ease;
    }
    .tracker-count.bg-strip-count {
      color: var(--vscode-charts-blue, #38bdf8);
      font-family: inherit;
      font-weight: 500;
      background: none;
      border: none;
      padding: 0;
    }
    .plan-tracker-strip.is-complete .tracker-count {
      color: #10b981;
      background: rgba(16, 185, 129, 0.08);
      border-color: rgba(16, 185, 129, 0.18);
    }
    .tracker-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .btn-tracker-open {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: transparent;
      border: 1px solid var(--vscode-button-secondaryBorder, rgba(var(--tint), 0.1));
      color: var(--vscode-descriptionForeground, #a1a1aa);
      font-size: 11px;
      font-weight: 500;
      padding: 2px 8px;
      border-radius: 4px;
      cursor: pointer;
      transition: all 0.12s ease;
    }
    .btn-tracker-open:hover {
      background: rgba(var(--tint), 0.06);
      border-color: rgba(var(--tint), 0.2);
      color: var(--vscode-foreground, #ffffff);
    }
    .btn-tracker-close {
      background: transparent;
      border: none;
      color: var(--vscode-descriptionForeground, #71717a);
      cursor: pointer;
      padding: 2px 3px;
      border-radius: 4px;
      display: flex;
      align-items: center;
      justify-content: center;
      opacity: 0.65;
      transition: all 0.12s ease;
    }
    .btn-tracker-close:hover {
      color: var(--vscode-foreground, #f4f4f5);
      background: rgba(var(--tint), 0.08);
      opacity: 1;
    }
    .tracker-progress-track {
      width: 100%;
      height: 2px;
      background: rgba(var(--tint), 0.06);
      border-radius: 1px;
      overflow: hidden;
      margin-top: 1px;
    }
    .tracker-progress-bar {
      height: 100%;
      background: var(--vscode-progressBar-background, #38bdf8);
      border-radius: 1px;
      transition: width 0.25s cubic-bezier(0.4, 0, 0.2, 1), background-color 0.2s ease;
    }
    .plan-tracker-strip.is-complete .tracker-progress-bar {
      background: #10b981;
    }
    .tracker-todos-list {
      display: flex;
      flex-direction: column;
      margin-top: 4px;
      max-height: 180px;
      overflow-y: auto;
      padding-right: 2px;
    }
    .plan-tracker-strip.collapsed .tracker-todos-list {
      display: none;
    }
    .tracker-todo-item {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 5px 6px;
      font-size: 11.5px;
      line-height: 1.4;
      color: var(--vscode-foreground, #e4e4e7);
      border-bottom: 1px solid rgba(var(--tint), 0.03);
      border-radius: 4px;
      transition: background 0.12s ease;
    }
    .tracker-todo-item:last-child {
      border-bottom: none;
    }
    .tracker-todo-item:hover {
      background: rgba(var(--tint), 0.03);
    }
    .tracker-todo-item.is-done {
      color: var(--vscode-descriptionForeground, #71717a);
    }
    .tracker-todo-item.is-done .tracker-todo-text {
      text-decoration: line-through;
      opacity: 0.65;
    }
    .tracker-todo-item.is-active {
      background: rgba(56, 189, 248, 0.05);
      color: #38bdf8;
      font-weight: 500;
    }
    .tracker-todo-item.is-failed {
      background: rgba(239, 68, 68, 0.06);
      color: #ef4444;
    }
    .tracker-todo-icon-wrap {
      margin-top: 1px;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 15px;
      height: 15px;
    }
    .tracker-todo-text {
      flex: 1;
      min-width: 0;
      word-break: break-word;
    }

    /* ─── Background Process Strip (Merged seamlessly with Prompt Box) ──────── */
    /* ─── Background Process Strip (Merged seamlessly with Prompt Box, zero cheap borders) ──────── */
    .bg-process-strip {
      margin: 0;
      padding: 7px 12px 6px 12px;
      background: var(--vscode-editorWidget-background, rgba(24, 24, 27, 0.95));
      border: 1px solid rgba(var(--tint), 0.08);
      border-bottom: 1px solid rgba(var(--tint), 0.05);
      border-top-left-radius: 12px;
      border-top-right-radius: 12px;
      border-bottom-left-radius: 0;
      border-bottom-right-radius: 0;
      box-shadow: 0 -2px 10px rgba(0, 0, 0, 0.15);
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      gap: 5px;
      width: 100%;
      box-sizing: border-box;
      transition: border-color 0.15s ease, background 0.15s ease;
    }
    .bg-process-strip.collapsed {
      padding-bottom: 5px;
    }
    .bg-process-strip.collapsed .bg-process-list {
      display: none !important;
    }
    .bg-process-strip.collapsed .tracker-chevron {
      transform: rotate(-90deg);
    }
    .has-bg-process .prompt-box,
    .composer-container:has(.bg-process-strip:not([style*="display: none"]):not([style*="display:none"])) .prompt-box {
      border-top-left-radius: 0 !important;
      border-top-right-radius: 0 !important;
      border-top: none !important;
    }
    .composer-container:has(.plan-tracker-strip:not([style*="display: none"]):not([style*="display:none"])):has(.bg-process-strip:not([style*="display: none"]):not([style*="display:none"])) .bg-process-strip {
      border-top-left-radius: 0 !important;
      border-top-right-radius: 0 !important;
      border-top: none !important;
    }
    .composer-container.has-bg-process:focus-within .bg-process-strip,
    .composer-container:has(.prompt-box:focus-within) .bg-process-strip {
      border-color: rgba(var(--tint), 0.18);
      border-bottom-color: rgba(var(--tint), 0.07);
    }
    .bg-process-strip:hover {
      border-color: var(--vscode-focusBorder, rgba(var(--tint), 0.15));
    }
    .bg-strip-icon {
      color: var(--accent, #58a6ff);
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .bg-strip-timer {
      display: none;
      font-size: 10px;
      font-family: var(--font-mono, monospace);
      color: var(--vscode-descriptionForeground, #a1a1aa);
      margin-left: 2px;
    }
    .btn-bg-stop-all {
      width: auto;
      padding: 3px 6px;
      gap: 5px;
      font-size: 11px;
      color: #f85149 !important;
      opacity: 0.8;
      transition: all 0.12s ease;
    }
    .btn-bg-stop-all:hover {
      opacity: 1;
      background: rgba(248, 81, 73, 0.15) !important;
      color: #ff7b72 !important;
    }
    .btn-bg-stop-all:disabled {
      opacity: 0.5;
      cursor: wait;
    }
    .bg-process-list {
      display: flex;
      flex-direction: column;
      margin-top: 4px;
      max-height: 180px;
      overflow-y: auto;
      padding-right: 2px;
    }
    .bg-process-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 6px;
      font-size: 11.5px;
      line-height: 1.4;
      color: var(--vscode-foreground, #e4e4e7);
      border-bottom: 1px solid rgba(var(--tint), 0.03);
      border-radius: 4px;
      transition: background 0.12s ease;
      cursor: pointer;
    }
    .bg-process-item:last-child {
      border-bottom: none;
    }
    .bg-process-item:hover {
      background: rgba(var(--tint), 0.04);
    }
    .bg-item-left {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      flex: 1;
    }
    .bg-item-id {
      font-family: var(--font-mono, monospace);
      font-size: 10px;
      color: #38bdf8;
      background: rgba(56, 189, 248, 0.1);
      border: 1px solid rgba(56, 189, 248, 0.2);
      padding: 0px 5px;
      border-radius: 3px;
      flex-shrink: 0;
      font-weight: 500;
    }
    .bg-item-cmd {
      font-family: var(--font-mono, monospace);
      font-size: 11px;
      color: var(--vscode-foreground, #e4e4e7);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
      min-width: 0;
    }
    .bg-item-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .bg-item-elapsed {
      font-family: var(--font-mono, monospace);
      font-size: 10.5px;
      color: var(--vscode-descriptionForeground, #a1a1aa);
    }
    .bg-item-stop-btn {
      width: auto;
      padding: 4px 8px;
      font-size: 11px;
      border-radius: 3px;
      color: #f85149;
    }
    .bg-item-stop-btn:hover {
      background: rgba(248, 81, 73, 0.15);
      color: #ff7b72;
    }
    .bg-item-open {
      background: transparent;
      border: 0;
      border-radius: 4px;
      padding: 4px 0;
      text-align: left;
      color: inherit;
      cursor: pointer;
      font: inherit;
      overflow: hidden;
    }
    .bg-open-hint { color: var(--vscode-descriptionForeground, #a1a1aa); font-size: 10px; white-space: nowrap; }
    .bg-item-open:hover .bg-open-hint { color: var(--vscode-textLink-foreground, #58a6ff); }
    .bg-item-open:focus-visible, #bg-strip-info:focus-visible, .bg-item-stop-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder, #58a6ff); outline-offset: 2px; }
    @media (max-width: 400px) { .bg-open-hint { display: none; } }
    @media (max-width: 320px) {
      .bg-process-strip {
        padding: 5px 8px;
      }
      .bg-item-left {
        gap: 5px;
      }
      .bg-item-cmd {
        max-width: 100px;
      }
    }

    /* ─── Compaction In-Progress Indicator Banner ────────────────────────────── */
    .compaction-banner {
      display: flex;
      flex-direction: column;
      background: linear-gradient(135deg, rgba(6, 182, 212, 0.12) 0%, rgba(139, 92, 246, 0.12) 100%);
      border: 1px solid rgba(6, 182, 212, 0.35);
      border-radius: var(--radius);
      margin: 8px auto 4px auto;
      width: calc(100% - 24px);
      max-width: var(--chat-max-width, 860px);
      box-sizing: border-box;
      padding: 9px 12px;
      position: relative;
      overflow: hidden;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
      animation: bannerSlideIn 0.25s cubic-bezier(0.16, 1, 0.3, 1);
      z-index: 50;
      flex-shrink: 0;
    }

    .compaction-banner.success {
      background: linear-gradient(135deg, rgba(16, 185, 129, 0.15) 0%, rgba(6, 182, 212, 0.1) 100%);
      border-color: rgba(16, 185, 129, 0.4);
    }

    .compaction-banner-inner {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .compaction-icon-wrap {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 26px;
      height: 26px;
      border-radius: 6px;
      background: rgba(6, 182, 212, 0.18);
      color: #38bdf8;
      flex-shrink: 0;
    }

    .compaction-banner.success .compaction-icon-wrap {
      background: rgba(16, 185, 129, 0.2);
      color: #34d399;
    }

    .compaction-spin-svg {
      animation: compactSpin 2.5s infinite linear;
    }

    .compaction-banner.success .compaction-spin-svg {
      animation: none;
    }

    @keyframes compactSpin {
      0% { transform: rotate(0deg) scale(1); }
      50% { transform: rotate(180deg) scale(1.1); }
      100% { transform: rotate(360deg) scale(1); }
    }

    .compaction-info {
      flex: 1;
      min-width: 0;
    }

    .compaction-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--fg);
      letter-spacing: -0.01em;
      line-height: 1.3;
    }

    .compaction-detail {
      font-size: 11px;
      color: var(--muted);
      margin-top: 2px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .compaction-progress-track {
      width: 100%;
      height: 3px;
      background: rgba(var(--tint), 0.08);
      border-radius: 2px;
      margin-top: 8px;
      overflow: hidden;
      position: relative;
    }

    .compaction-progress-bar {
      height: 100%;
      width: 100%;
      background: linear-gradient(90deg, transparent, #06b6d4, #8b5cf6, transparent);
      background-size: 200% 100%;
      animation: compactShimmer 1.8s infinite linear;
      border-radius: 2px;
    }

    .compaction-banner.success .compaction-progress-bar {
      background: #10b981;
      animation: none;
    }

    @keyframes compactShimmer {
      0% { background-position: 200% 0; }
      100% { background-position: -200% 0; }
    }

    @keyframes bannerSlideIn {
      from { opacity: 0; transform: translateY(-8px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .top-bar-icon-btn.compacting {
      color: #38bdf8 !important;
      animation: sessionSpin 1s infinite linear;
      pointer-events: none;
      opacity: 0.8;
    }

    @keyframes pulseCompact {
      0%, 100% { opacity: 0.4; }
      50% { opacity: 1; }
    }

    .inline-compaction-card {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      background: rgba(6, 182, 212, 0.08);
      border: 1px solid rgba(6, 182, 212, 0.25);
      border-radius: 6px;
      margin: 8px 0;
      font-size: 11.5px;
      color: #67e8f9;
      animation: bannerSlideIn 0.2s ease-out;
    }

    .compaction-summary-card {
      background: rgba(147, 51, 234, 0.08);
      border: 1px solid rgba(147, 51, 234, 0.25);
      border-radius: 8px;
      margin: 8px 0 12px 0;
      overflow: hidden;
      font-size: 11.5px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
    }
    .compaction-summary-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 12px;
      background: rgba(147, 51, 234, 0.12);
      color: #d8b4fe;
      font-weight: 500;
      cursor: pointer;
      user-select: none;
    }
    .compaction-summary-header:hover {
      background: rgba(147, 51, 234, 0.18);
    }
    .compaction-summary-tag {
      font-size: 9px;
      font-weight: 600;
      padding: 1px 5px;
      border-radius: 3px;
      background: rgba(147, 51, 234, 0.3);
      color: #f3e8ff;
      letter-spacing: 0.5px;
    }
    .compaction-summary-header .compaction-chevron {
      margin-left: auto;
      width: 11px;
      height: 11px;
      transition: transform 0.15s ease;
    }
    .compaction-summary-card.expanded .compaction-chevron {
      transform: rotate(90deg);
    }
    .compaction-summary-body {
      padding: 10px 12px;
      color: var(--fg);
      font-size: 11.5px;
      line-height: 1.5;
      display: none;
      border-top: 1px solid rgba(147, 51, 234, 0.15);
      max-height: 320px;
      overflow-y: auto;
    }
    .compaction-summary-card.expanded .compaction-summary-body {
      display: block;
    }

    .session-activity-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #09f994;
      box-shadow: 0 0 8px #09f994;
      display: inline-block;
      margin-left: 2px;
      animation: pulseCompact 1.5s infinite;
      flex-shrink: 0;
    }

    .compacted-history-banner {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 5px 12px;
      margin: 8px auto 12px auto;
      background: rgba(var(--tint), 0.04);
      border: 1px solid rgba(var(--tint), 0.08);
      border-radius: 20px;
      font-size: 11px;
      color: var(--muted);
      width: fit-content;
      user-select: none;
    }

    /* ─── Model Quick Switcher Flyout ────────────────────────────────────────── */
    .model-flyout {
      position: absolute;
      top: 48px;
      left: 0;
      right: 0;
      margin-left: auto;
      margin-right: auto;
      width: calc(100% - 24px);
      max-width: var(--chat-max-width, 860px);
      box-sizing: border-box;
      background: var(--card-bg, #18181b);
      border: 1px solid rgba(var(--tint), 0.1);
      border-radius: 10px;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(var(--tint), 0.05);
      z-index: 120;
      display: flex;
      flex-direction: column;
      max-height: 480px;
      overflow: hidden;
      animation: flyoutSlideDown 0.16s cubic-bezier(0.16, 1, 0.3, 1);
    }

    .flyout-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px;
      border-bottom: 1px solid rgba(var(--tint), 0.06);
      background: rgba(var(--tint), 0.02);
    }

    .flyout-search {
      flex: 1;
      background: rgba(var(--tint), 0.04);
      border: 1px solid rgba(var(--tint), 0.08);
      color: var(--fg);
      padding: 7px 11px;
      border-radius: 6px;
      font-size: 12.5px;
      outline: none;
      transition: all 0.15s ease;
      font-family: inherit;
    }

    .flyout-search:focus {
      border-color: rgba(56, 189, 248, 0.5);
      background: rgba(var(--tint), 0.06);
      box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.12);
    }

    .flyout-search::placeholder {
      color: var(--muted);
      opacity: 0.65;
    }

    .flyout-hub-link {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      height: 32px;
      padding: 0 12px;
      background: rgba(56, 189, 248, 0.12);
      color: #38bdf8;
      border: 1px solid rgba(56, 189, 248, 0.28);
      border-radius: 6px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.15s ease;
    }

    .flyout-hub-link:hover {
      background: rgba(56, 189, 248, 0.22);
      border-color: rgba(56, 189, 248, 0.45);
      color: #7dd3fc;
    }

    .flyout-list {
      overflow-y: auto;
      padding: 6px 8px 10px;
      max-height: 410px;
    }

    .flyout-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 9px 12px;
      margin: 2px 0;
      border-radius: 6px;
      font-size: 12.5px;
      cursor: pointer;
      color: var(--fg);
      transition: all 0.12s ease;
      border: 1px solid transparent;
      gap: 10px;
    }

    .flyout-item:hover {
      background: rgba(var(--tint), 0.05);
      border-color: rgba(var(--tint), 0.06);
    }

    .flyout-item:hover .flyout-item-meta,
    .flyout-item:focus-within .flyout-item-meta {
      display: none;
    }

    .flyout-item.active {
      background: rgba(56, 189, 248, 0.08);
      border-color: rgba(56, 189, 248, 0.22);
      color: #38bdf8;
      font-weight: 600;
    }

    .flyout-item-info {
      flex: 1 0 58%;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .flyout-item-name {
      font-size: 12.5px;
      font-weight: 500;
      color: var(--fg, #e4e4e7);
      line-height: 1.35;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .flyout-item.active .flyout-item-name {
      color: #38bdf8;
    }

    .flyout-active-label {
      font-size: 10.5px;
      font-weight: 600;
      letter-spacing: 0.02em;
      color: #38bdf8;
      padding: 1px 6px;
      border-radius: 4px;
      border: 1px solid rgba(56, 189, 248, 0.35);
      flex-shrink: 0;
    }

    .flyout-active-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #38bdf8;
      box-shadow: 0 0 6px #38bdf8;
      flex-shrink: 0;
      display: inline-block;
    }

    .flyout-item-meta {
      font-size: 11px;
      color: var(--muted, #71717a);
      white-space: nowrap;
      background: rgba(var(--tint), 0.04);
      padding: 2px 6px;
      border-radius: 4px;
      border: 1px solid rgba(var(--tint), 0.06);
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .flyout-item-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex: 0 1 auto;
      min-width: 0;
    }

    .flyout-item-actions > :not(.flyout-item-meta) {
      flex-shrink: 0;
    }

    .flyout-tag {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-family: inherit;
      font-size: 10px;
      font-weight: 600;
      line-height: 1.3;
      padding: 1px 6px;
      border-radius: 4px;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .flyout-tag.key {
      color: #d29922;
      background: rgba(210, 153, 34, 0.12);
      border: 1px solid rgba(210, 153, 34, 0.35);
    }

    .flyout-tag.catalog {
      color: var(--muted, #71717a);
      background: transparent;
      border: 1px solid rgba(var(--tint), 0.12);
      cursor: pointer;
    }

    .flyout-tag.catalog:hover {
      color: var(--fg, #e4e4e7);
      border-color: rgba(var(--tint), 0.25);
    }

    .flyout-notice {
      margin: 4px 6px 2px;
      padding: 5px 8px;
      font-size: 11px;
      color: var(--muted, #71717a);
      border: 1px dashed rgba(var(--tint), 0.15);
      border-radius: 4px;
    }

    .flyout-section-title {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 10px 4px;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: var(--muted, #71717a);
      text-transform: uppercase;
      user-select: none;
    }

    .flyout-section-count {
      font-size: 9.5px;
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(var(--tint), 0.07);
      color: var(--fg, #e4e4e7);
      font-weight: 600;
    }

    .flyout-pin-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      border-radius: 4px;
      border: none;
      background: transparent;
      color: var(--muted, #71717a);
      cursor: pointer;
      opacity: 0.25;
      transition: all 0.15s ease;
      padding: 0;
      line-height: 1;
    }

    .flyout-item:hover .flyout-pin-btn {
      opacity: 0.75;
    }

    .flyout-pin-btn:hover {
      opacity: 1 !important;
      background: rgba(var(--tint), 0.1);
      color: #f59e0b;
      transform: scale(1.1);
    }

    .flyout-pin-btn.pinned {
      opacity: 1;
      color: #f59e0b;
    }

    .flyout-pin-btn.pinned:hover {
      color: #ef4444;
      background: rgba(239, 68, 68, 0.12);
    }

    /* ─── Chat Viewport & Centered Mid Column ────────────────────────────────────────── */
    .chat-viewport-wrapper {
      position: relative;
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      min-width: 0;
      width: 100%;
    }

    /* ─── Chat Feed ─────────────────────────────────────────────────────────────────── */
    .chat-container {
      min-width: 0;
      word-break: break-word;
      overflow-wrap: break-word;
      flex: 1;
      overflow-y: auto;
      overflow-x: hidden;
      width: 100%;
      box-sizing: border-box;
      padding: 14px 12px 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      position: relative;
    }

    /* Centered, limited-width chat section for full-screen & wide displays */
    .chat-container > * {
      width: 100% !important;
      max-width: var(--chat-max-width, 860px) !important;
      margin-left: auto !important;
      margin-right: auto !important;
      box-sizing: border-box !important;
    }

    /* ─── Zero State: Minimalist & Left-Aligned (Inspiration-Matched) ─────────────────────────── */
    .zero-state {
      margin: 0 auto;
      padding: 32px 18px 20px;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      text-align: left;
      gap: 24px;
      width: 100%;
      max-width: var(--chat-max-width, 860px);
      box-sizing: border-box;
      animation: fadeInZero 0.2s ease-out;
    }

    @keyframes fadeInZero {
      from { opacity: 0; transform: translateY(3px); }
      to { opacity: 1; transform: translateY(0); }
    }

    /* ─── Onboarding Guide Section (Flat & Monochrome Minimalist) ────────── */
    .onboarding-guide-section {
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 14px;
      animation: fadeInZero 0.2s ease-out;
    }
    .onboarding-hero {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .onboarding-close-btn {
      position: absolute;
      top: 0;
      right: 0;
      background: transparent;
      border: none;
      color: var(--muted, #888888);
      font-size: 18px;
      line-height: 1;
      padding: 4px 6px;
      cursor: pointer;
      border-radius: 4px;
      transition: all 0.15s ease;
    }
    .onboarding-close-btn:hover {
      color: var(--fg, #ffffff);
      background: var(--hover, rgba(var(--tint), 0.08));
    }
    /* ─── Zero State Gateway Quick Banner ─── */
    .zero-gateway-banner {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 12px;
      background: var(--vscode-editorWidget-background, transparent);
      border: 1px solid var(--popover-border);
      border-radius: var(--radius, 6px);
      box-sizing: border-box;
      transition: border-color 0.15s ease;
    }
    .zero-gateway-banner:hover {
      border-color: var(--vscode-focusBorder, #007fd4);
    }
    .zero-gateway-info {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
    }
    .zero-gateway-pulse {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #10b981;
      box-shadow: 0 0 8px rgba(16, 185, 129, 0.6);
      flex-shrink: 0;
    }
    .zero-gateway-titles {
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
    }
    .zero-gateway-title {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--fg);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .zero-gateway-sub {
      font-size: 10.5px;
      color: var(--fg);
      opacity: 0.7;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .zero-gateway-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .btn-zero-action {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      font-weight: 500;
      color: var(--fg);
      background: var(--vscode-button-secondaryBackground, transparent);
      border: 1px solid var(--vscode-button-secondaryBorder, var(--popover-border));
      border-radius: 4px;
      padding: 4px 8px;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .btn-zero-action:hover {
      background: var(--vscode-button-secondaryHoverBackground, rgba(var(--tint), 0.12));
    }
    .btn-zero-action.highlight {
      background: var(--vscode-button-background, #2563eb);
      color: #ffffff;
      border-color: transparent;
    }
    .btn-zero-action.highlight:hover {
      background: var(--vscode-button-hoverBackground, #1d4ed8);
    }
    .onboarding-step-pill {
      display: inline-block;
      font-size: 11px;
      font-weight: 500;
      color: var(--muted, #888888);
      background: transparent;
      border: none;
      padding: 0;
      margin: 0 0 2px 0;
      width: auto;
      text-transform: none;
      letter-spacing: normal;
    }
    .onboarding-step-pill .step-dot {
      display: none;
    }
    .onboarding-title {
      font-size: 16px;
      font-weight: 600;
      color: var(--fg, #ffffff);
      margin: 0;
      letter-spacing: -0.2px;
    }
    .onboarding-subtitle {
      font-size: 12px;
      color: var(--muted, #888888);
      margin: 0;
      line-height: 1.45;
    }
    .onboarding-card {
      background: var(--vscode-editorWidget-background, rgba(var(--tint), 0.02));
      border: 1px solid var(--vscode-widget-border, var(--border, rgba(var(--tint), 0.08)));
      border-radius: var(--radius, 6px);
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    /* ─── Instant 1-Click Onboarding Hero ─── */
    .onboarding-instant-hero {
      background: linear-gradient(135deg, rgba(16, 185, 129, 0.09) 0%, rgba(59, 130, 246, 0.05) 50%, rgba(139, 92, 246, 0.08) 100%);
      border: 1px solid rgba(16, 185, 129, 0.3);
      border-radius: var(--radius, 8px);
      padding: 13px 14px;
      display: flex;
      flex-direction: column;
      gap: 9px;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.16);
      position: relative;
      overflow: hidden;
    }
    .onboarding-instant-hero::before {
      content: '';
      position: absolute;
      top: -30px;
      right: -30px;
      width: 90px;
      height: 90px;
      background: radial-gradient(circle, rgba(16, 185, 129, 0.2) 0%, transparent 70%);
      pointer-events: none;
    }
    .onboarding-instant-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2.5px 8px;
      border-radius: 9999px;
      font-size: 10px;
      font-weight: 600;
      background: rgba(16, 185, 129, 0.15);
      color: #34d399;
      border: 1px solid rgba(16, 185, 129, 0.35);
      width: fit-content;
      letter-spacing: 0.02em;
    }
    .onboarding-instant-badge svg {
      color: #34d399;
    }
    .onboarding-instant-headline {
      font-size: 13.5px;
      font-weight: 600;
      color: var(--fg, #ffffff);
      letter-spacing: -0.01em;
      margin: 0;
    }
    .onboarding-instant-subtext {
      font-size: 11px;
      color: var(--muted, #94a3b8);
      line-height: 1.4;
      margin: 0;
    }
    .onboarding-instant-btn-group {
      display: flex;
      flex-direction: column;
      gap: 7px;
      margin-top: 3px;
    }
    .btn-onboarding-instant-start {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      width: 100%;
      padding: 9px 14px;
      background: linear-gradient(135deg, #10b981 0%, #059669 100%);
      color: #ffffff;
      font-size: 12px;
      font-weight: 600;
      border: none;
      border-radius: 5px;
      cursor: pointer;
      box-shadow: 0 2px 10px rgba(16, 185, 129, 0.35);
      transition: all 0.15s ease;
      font-family: inherit;
    }
    .btn-onboarding-instant-start:hover {
      filter: brightness(1.08);
      transform: translateY(-1px);
      box-shadow: 0 4px 14px rgba(16, 185, 129, 0.48);
    }
    .btn-onboarding-instant-start:active {
      transform: translateY(0);
      filter: brightness(0.96);
    }
    .btn-onboarding-instant-start svg {
      color: #ffffff;
      fill: #ffffff;
    }
    .btn-onboarding-github-login {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      width: 100%;
      padding: 8px 14px;
      background: rgba(var(--tint), 0.05);
      color: var(--fg, #e2e8f0);
      font-size: 11.5px;
      font-weight: 500;
      border: 1px solid rgba(var(--tint), 0.12);
      border-radius: 5px;
      cursor: pointer;
      transition: all 0.15s ease;
      font-family: inherit;
    }
    .btn-onboarding-github-login:hover {
      background: rgba(var(--tint), 0.1);
      border-color: rgba(var(--tint), 0.22);
      color: #ffffff;
      transform: translateY(-1px);
    }
    .btn-onboarding-github-login:active {
      transform: translateY(0);
      opacity: 0.9;
    }
    .onboarding-or-divider {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 2px 0;
    }
    .onboarding-or-line {
      flex: 1;
      height: 1px;
      background: var(--border, rgba(var(--tint), 0.08));
    }
    .onboarding-or-text {
      font-size: 9.5px;
      font-weight: 600;
      letter-spacing: 0.05em;
      color: var(--muted, #64748b);
      white-space: nowrap;
    }
    .onboarding-andromity-area {
      display: flex;
      flex-direction: column;
      gap: 8px;
      width: 100%;
    }
    .andromity-info-box {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 9px 11px;
      border-radius: 5px;
      background: rgba(16, 185, 129, 0.06);
      border: 1px solid rgba(16, 185, 129, 0.2);
    }
    .andromity-info-icon {
      color: #34d399;
      display: flex;
      align-items: center;
      margin-top: 1px;
    }
    .andromity-info-content {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .andromity-info-title {
      font-size: 11.5px;
      font-weight: 600;
      color: #34d399;
    }
    .andromity-info-desc {
      font-size: 11px;
      color: var(--muted, #94a3b8);
      line-height: 1.35;
    }
    .top-account-btn {
      position: relative;
    }
    .top-account-btn .account-profile-svg {
      width: 15px;
      height: 15px;
      stroke-width: 1.85;
      flex-shrink: 0;
      color: var(--muted, #94a3b8);
      transition: color 0.15s ease;
    }
    .top-account-btn:hover .account-profile-svg {
      color: var(--fg, #e4e4e7);
    }
    .account-pill-dot {
      display: none;
    }
    .account-pill-dot.limit {
      display: block !important;
      position: absolute;
      bottom: 5px;
      right: 5px;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #ef4444;
      border: 1.5px solid var(--vscode-editor-background, #18181b);
      box-shadow: 0 0 5px rgba(239, 68, 68, 0.7);
    }
    .account-popover {
      position: absolute;
      top: 42px;
      right: 12px;
      width: 290px;
      background: var(--vscode-editorWidget-background, #1e1e1e);
      border: 1px solid var(--border, rgba(var(--tint), 0.12));
      border-radius: 8px;
      box-shadow: 0 8px 30px rgba(0, 0, 0, 0.45);
      padding: 14px;
      z-index: 1000;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .account-popover-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .account-user-info {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
    }
    .account-avatar {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      background: rgba(16, 185, 129, 0.15);
      color: #34d399;
      border: 1px solid rgba(16, 185, 129, 0.3);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      font-weight: 600;
      flex-shrink: 0;
      font-family: var(--font-mono);
    }
    .account-titles {
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
    }
    .account-username {
      font-size: 12px;
      font-weight: 600;
      color: var(--fg, #ffffff);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .account-plan-badge {
      font-size: 10px;
      font-family: var(--font-mono);
      color: var(--muted, #94a3b8);
    }
    .account-popover-close {
      background: none;
      border: none;
      color: var(--muted, #888888);
      cursor: pointer;
      font-size: 16px;
      line-height: 1;
      padding: 2px 4px;
      border-radius: 4px;
    }
    .account-popover-close:hover {
      color: var(--fg, #ffffff);
      background: rgba(var(--tint), 0.08);
    }
    .account-popover-body {
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding: 10px 12px;
      background: rgba(0, 0, 0, 0.2);
      border: 1px solid var(--border, rgba(var(--tint), 0.06));
      border-radius: 6px;
    }
    .account-quota-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      font-family: var(--font-mono);
    }
    .account-quota-label {
      color: var(--muted, #888888);
    }
    .account-quota-val {
      font-weight: 600;
      color: var(--fg, #ffffff);
    }
    .account-quota-track {
      width: 100%;
      height: 4px;
      background: rgba(var(--tint), 0.08);
      border-radius: 9999px;
      overflow: hidden;
    }
    .account-quota-bar {
      height: 100%;
      background: #10b981;
      border-radius: 9999px;
      transition: width 0.3s ease;
    }
    .account-quota-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 9.5px;
      color: var(--muted, #64748b);
      font-family: var(--font-mono);
      margin-top: 2px;
    }
    .account-popover-footer {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .btn-account-action {
      flex: 1;
      padding: 6px 12px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      font-family: inherit;
      transition: all 0.15s ease;
    }
    .btn-account-action.primary {
      background: #10b981;
      color: #000000;
      font-weight: 600;
      border: none;
    }
    .btn-account-action.primary:hover {
      filter: brightness(1.1);
    }
    .btn-account-action.secondary {
      background: rgba(var(--tint), 0.06);
      color: #ef4444;
      border: 1px solid rgba(239, 68, 68, 0.3);
    }
    .btn-account-action.secondary:hover {
      background: rgba(239, 68, 68, 0.12);
    }
    .btn-account-refresh {
      background: rgba(var(--tint), 0.05);
      border: 1px solid var(--border, rgba(var(--tint), 0.1));
      color: var(--muted, #888888);
      border-radius: 4px;
      padding: 6px 8px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .btn-account-refresh:hover {
      color: var(--fg, #ffffff);
      background: rgba(var(--tint), 0.1);
    }
    .onboarding-card-header {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .onboarding-label {
      font-size: 11px;
      font-weight: 600;
      color: var(--fg, #ffffff);
      letter-spacing: -0.01em;
    }
    .onboarding-sublabel {
      font-size: 11px;
      color: var(--muted, #888888);
    }
    .onboarding-providers-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 6px;
    }
    .onboarding-provider-chip {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
      padding: 7px 9px;
      border-radius: var(--radius, 4px);
      border: 1px solid var(--border, rgba(var(--tint), 0.08));
      background: rgba(var(--tint), 0.02);
      color: var(--fg, #e4e4e7);
      cursor: pointer;
      text-align: left;
      transition: background 0.12s ease, border-color 0.12s ease;
      position: relative;
      font-family: inherit;
    }
    .onboarding-provider-chip:hover {
      background: rgba(var(--tint), 0.05);
      border-color: rgba(var(--tint), 0.15);
    }
    .onboarding-provider-chip.active {
      background: rgba(var(--tint), 0.06);
      border-color: var(--vscode-focusBorder, var(--accent, #007fd4));
      color: var(--fg, #ffffff);
    }
    .provider-chip-name {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--fg, #ffffff);
    }
    .provider-chip-badge {
      font-size: 10px;
      color: var(--muted, #888888);
    }
    .onboarding-provider-chip.active .provider-chip-badge {
      color: var(--muted, #888888);
    }
    .onboarding-form-area, .onboarding-ollama-area {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding-top: 8px;
      border-top: 1px solid var(--border, rgba(var(--tint), 0.06));
    }
    .onboarding-input-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .onboarding-portal-link {
      font-size: 10.5px;
      color: var(--vscode-textLink-foreground, #38bdf8);
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      cursor: pointer;
      transition: color 0.12s;
    }
    .onboarding-portal-link:hover {
      color: var(--vscode-textLink-activeForeground, #7dd3fc);
      text-decoration: underline;
    }
    .onboarding-input-wrap {
      display: flex;
      align-items: center;
      position: relative;
      width: 100%;
    }
    .onboarding-key-input {
      width: 100%;
      background: var(--vscode-input-background, #1e1e1e);
      border: 1px solid var(--vscode-input-border, rgba(var(--tint), 0.1));
      border-radius: var(--radius, 4px);
      padding: 7px 28px 7px 9px;
      color: var(--vscode-input-foreground, #ffffff);
      font-size: 11.5px;
      font-family: var(--vscode-editor-font-family, monospace);
      outline: none;
      transition: border-color 0.12s;
    }
    .onboarding-key-input:focus {
      border-color: var(--vscode-focusBorder, var(--accent, #007fd4));
    }
    .onboarding-toggle-vis {
      position: absolute;
      right: 7px;
      background: transparent;
      border: none;
      color: var(--muted, #71717a);
      cursor: pointer;
      padding: 2px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .onboarding-toggle-vis:hover {
      color: var(--fg, #ffffff);
    }
    .btn-onboarding-save {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      padding: 6px 12px;
      background: var(--vscode-button-background, #007fd4);
      color: var(--vscode-button-foreground, #ffffff);
      font-size: 11.5px;
      font-weight: 500;
      border: 1px solid var(--vscode-button-border, transparent);
      border-radius: var(--radius, 4px);
      cursor: pointer;
      transition: background 0.12s ease, opacity 0.12s ease;
      font-family: inherit;
      margin-top: 2px;
    }
    .btn-onboarding-save:hover {
      background: var(--vscode-button-hoverBackground, #026ec1);
    }
    .btn-onboarding-save:active {
      opacity: 0.85;
    }
    .ollama-info-box {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 5px;
      background: rgba(var(--tint), 0.02);
      border: 1px solid var(--border, rgba(var(--tint), 0.08));
    }
    .ollama-info-icon {
      font-size: 15px;
    }
    .ollama-info-content {
      display: flex;
      flex-direction: column;
      gap: 1px;
    }
    .ollama-info-title {
      font-size: 11px;
      font-weight: 600;
      color: var(--fg, #e4e4e7);
    }
    .btn-onboarding-save.secondary {
      background: var(--vscode-button-secondaryBackground, rgba(var(--tint), 0.08));
      color: var(--vscode-button-secondaryForeground, var(--fg, #ffffff));
      border: 1px solid var(--border, rgba(var(--tint), 0.12));
    }
    .btn-onboarding-save.secondary:hover {
      background: var(--vscode-button-secondaryHoverBackground, rgba(var(--tint), 0.14));
      border-color: rgba(var(--tint), 0.2);
    }
    .ollama-status-chip {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 6px 10px;
      border-radius: var(--radius, 4px);
      background: rgba(var(--tint), 0.03);
      border: 1px solid var(--border, rgba(var(--tint), 0.08));
      font-size: 11px;
      color: var(--fg, #e4e4e7);
      margin-top: 2px;
      margin-bottom: 2px;
    }
    .ollama-status-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--muted, #71717a);
      flex-shrink: 0;
      transition: background-color 0.2s ease, box-shadow 0.2s ease;
    }
    .ollama-status-dot.online {
      background: #22c55e;
      box-shadow: 0 0 6px rgba(34, 197, 94, 0.4);
    }
    .ollama-status-dot.warning {
      background: #f59e0b;
      box-shadow: 0 0 6px rgba(245, 158, 11, 0.4);
    }
    .ollama-status-dot.offline {
      background: #ef4444;
      box-shadow: 0 0 6px rgba(239, 68, 68, 0.3);
    }
    .ollama-status-dot.checking {
      background: #60a5fa;
      animation: pulseDot 1.2s infinite ease-in-out;
    }
    @keyframes pulseDot {
      0%, 100% { opacity: 0.4; }
      50% { opacity: 1; }
    }
    .ollama-status-text {
      font-size: 11px;
      color: var(--fg, #e4e4e7);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ollama-info-desc {
      font-size: 10.5px;
      color: var(--muted, #888888);
      line-height: 1.35;
    }
    .onboarding-footer-links {
      display: flex;
      justify-content: center;
      padding-top: 2px;
    }
    .btn-link-settings {
      background: transparent;
      border: none;
      color: var(--muted, #71717a);
      font-size: 10.5px;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      cursor: pointer;
      transition: color 0.12s;
    }
    .btn-link-settings:hover {
      color: var(--fg, #ffffff);
      text-decoration: underline;
    }

    /* ─── Onboarding Step 2: Inline Live Model Selector (Seamless Minimalist) ── */
    .onboarding-step-view {
      display: flex;
      flex-direction: column;
      gap: 14px;
      animation: onboardingFadeIn 0.16s ease-out;
    }
    @keyframes onboardingFadeIn {
      from { opacity: 0; transform: translateY(3px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .onboarding-step2-top-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 3px;
    }
    .onboarding-step2-badge {
      display: inline-flex;
      align-items: center;
      font-size: 11px;
      font-weight: 500;
      color: var(--muted, #888888);
      text-transform: none;
      letter-spacing: normal;
      padding: 0;
      background: transparent;
      border: none;
    }
    .onboarding-step2-badge.unverified {
      color: #d29922;
    }
    .onboarding-step2-back {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 10.5px;
      font-weight: 500;
      color: var(--muted, #888888);
      background: transparent;
      border: none;
      cursor: pointer;
      padding: 2px 6px;
      border-radius: var(--radius, 4px);
      transition: all 0.12s;
    }
    .onboarding-step2-back:hover {
      color: var(--fg, #ffffff);
      background: rgba(var(--tint), 0.06);
    }
    .onboarding-search-wrap {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 5px 8px;
      border-radius: var(--radius, 4px);
      background: var(--vscode-input-background, #18181b);
      border: 1px solid var(--vscode-input-border, rgba(var(--tint), 0.08));
    }
    .onboarding-search-wrap:focus-within {
      border-color: var(--vscode-focusBorder, var(--accent, #007fd4));
    }
    .onboarding-search-icon {
      color: var(--muted, #888888);
      flex-shrink: 0;
    }
    .onboarding-search-input {
      flex: 1;
      background: transparent;
      border: none;
      outline: none;
      color: var(--vscode-input-foreground, #ffffff);
      font-size: 11px;
      font-family: inherit;
    }
    .onboarding-search-input::placeholder {
      color: var(--muted, #888888);
    }
    .onboarding-models-list {
      display: flex;
      flex-direction: column;
      gap: 3px;
      max-height: 220px;
      overflow-y: auto;
      padding-right: 2px;
    }
    .onboarding-model-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 8px;
      border-radius: var(--radius, 4px);
      border: 1px solid var(--border, rgba(var(--tint), 0.04));
      background: rgba(var(--tint), 0.02);
      cursor: pointer;
      transition: all 0.1s ease;
      gap: 8px;
    }
    .onboarding-model-item:hover {
      background: rgba(var(--tint), 0.05);
      border-color: rgba(var(--tint), 0.1);
    }
    .onboarding-model-item.active {
      background: rgba(var(--tint), 0.06);
      border-color: var(--vscode-focusBorder, var(--accent, #007fd4));
    }
    .onboarding-model-item-info {
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
      flex: 1;
    }
    .onboarding-model-item-name {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--fg, #ffffff);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .onboarding-model-item.active .onboarding-model-item-name {
      color: var(--fg, #ffffff);
    }
    .model-badge-rec {
      font-size: 10px;
      font-weight: 400;
      color: var(--muted, #888888);
      background: transparent;
      border: none;
      padding: 0;
      text-transform: none;
      letter-spacing: normal;
    }
    .onboarding-model-item-desc {
      font-size: 10.5px;
      color: var(--muted, #888888);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .onboarding-model-item-meta {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 1px;
      flex-shrink: 0;
    }
    .onboarding-model-ctx-pill {
      font-size: 10px;
      padding: 0;
      background: transparent;
      border: none;
      color: var(--muted, #888888);
    }
    .onboarding-model-item.active .onboarding-model-ctx-pill {
      color: var(--muted, #888888);
    }
    .onboarding-model-pricing-pill {
      font-size: 10px;
      color: var(--muted, #888888);
      padding: 0;
      background: transparent;
      border: none;
    }
    .onboarding-step2-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 4px;
      padding-top: 8px;
      border-top: 1px solid var(--border, rgba(var(--tint), 0.06));
    }
    .btn-step2-skip {
      background: var(--vscode-button-secondaryBackground, rgba(var(--tint), 0.05));
      border: 1px solid var(--vscode-button-secondaryBorder, var(--border, rgba(var(--tint), 0.1)));
      color: var(--vscode-button-secondaryForeground, var(--fg, #e4e4e7));
      font-size: 11px;
      font-weight: 500;
      padding: 5px 10px;
      border-radius: var(--radius, 4px);
      cursor: pointer;
      transition: all 0.12s;
      font-family: inherit;
    }
    .btn-step2-skip:hover {
      background: var(--vscode-button-secondaryHoverBackground, rgba(var(--tint), 0.09));
      color: var(--fg, #ffffff);
    }
    .ready-hero-section {
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 24px;
    }

    .zero-hero {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 16px;
      width: 100%;
    }

    .zero-brand-logo {
      display: flex;
      align-items: center;
      justify-content: flex-start;
    }

    .zero-logo-img {
      width: 32px;
      height: 32px;
      object-fit: contain;
      display: block;
      filter: none;
      transition: transform 0.2s ease;
    }

    .zero-logo-img:hover {
      transform: scale(1.04);
    }

    .zero-statement-wrap {
      display: flex;
      flex-direction: column;
      gap: 6px;
      width: 100%;
    }

    .zero-statement-main {
      font-size: 26px;
      font-weight: 600;
      line-height: 1.25;
      color: var(--fg);
      letter-spacing: -0.6px;
      margin: 0;
      font-family: var(--font);
    }

    .zero-statement-sub {
      font-size: 13px;
      font-weight: 400;
      color: var(--fg);
      opacity: 0.72;
      line-height: 1.4;
      margin: 0;
      letter-spacing: -0.1px;
    }
    body.vscode-high-contrast .zero-statement-main,
    body.vscode-high-contrast .zero-statement-sub {
      opacity: 1;
    }

    /* ─── Recent Sessions Section ────────────────────────────────────────── */
    .recent-sessions-section {
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-top: 6px;
    }

    .recent-sessions-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      padding: 0 2px;
    }

    .recent-header-label {
      font-size: 11px;
      font-weight: 600;
      color: var(--fg);
      opacity: 0.75;
      text-transform: uppercase;
      letter-spacing: 0.8px;
    }

    .recent-header-actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .recent-header-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: var(--surface-hover);
      border: 1px solid var(--popover-border);
      color: var(--fg);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      padding: 3px 8px;
      border-radius: 5px;
      transition: all 0.15s ease;
    }

    .recent-header-btn:hover {
      background: var(--surface-active);
      border-color: var(--vscode-focusBorder, #007fd4);
    }

    .recent-sessions-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      width: 100%;
    }

    .recent-session-card {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 9px 12px;
      background: var(--vscode-editorWidget-background, transparent);
      border: 1px solid var(--popover-border);
      border-radius: 7px;
      cursor: pointer;
      text-align: left;
      transition: all 0.15s cubic-bezier(0.16, 1, 0.3, 1);
    }

    .recent-session-card:hover {
      background: var(--surface-hover);
      border-color: var(--vscode-focusBorder, #007fd4);
      transform: translateX(2px);
    }

    .recent-session-main {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .recent-session-title {
      font-size: 12.5px;
      font-weight: 500;
      color: var(--fg);
      line-height: 1.35;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .recent-session-card:hover .recent-session-title {
      color: var(--vscode-textLink-foreground, var(--fg));
    }

    .recent-session-sub {
      font-size: 11px;
      color: var(--fg);
      opacity: 0.68;
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .recent-session-side {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .recent-session-date {
      font-size: 11px;
      color: var(--fg);
      opacity: 0.68;
      white-space: nowrap;
    }

    /* ─── Minimal Starter Prompt Chips ────────────────────────────────────── */
    .minimal-starters-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      width: 100%;
      margin-top: 4px;
    }

    .starter-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: var(--vscode-editorWidget-background, transparent);
      border: 1px solid var(--popover-border);
      border-radius: 6px;
      padding: 6px 10px;
      color: var(--fg);
      opacity: 0.82;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.15s ease;
      font-family: var(--font);
    }

    .starter-chip svg {
      color: currentColor;
      opacity: 0.7;
      flex-shrink: 0;
      transition: color 0.15s ease, opacity 0.15s ease;
    }

    .starter-chip:hover {
      background: var(--surface-hover);
      border-color: var(--vscode-focusBorder, #007fd4);
      color: var(--fg);
      opacity: 1;
    }

    .starter-chip:hover svg {
      color: var(--vscode-textLink-foreground, var(--accent));
      opacity: 1;
    }
    body.vscode-high-contrast .starter-chip,
    body.vscode-high-contrast .zero-gateway-banner,
    body.vscode-high-contrast .recent-session-card {
      background: transparent;
      border-width: 1px;
    }

    /* ”--€ Status Bar Footer ”----------------------------------------------€ */
    /* ─── Status Bar Footer ─────────────────────────────────────────────── */
    .status-bar {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 3px 12px;
      border-top: 1px solid var(--border);
      background: var(--bg);
      font-size: 11px;
      color: var(--muted);
      flex-shrink: 0;
      height: 25px;
      z-index: 10000;
      overflow: visible;
    }

    .status-bar-left {
      position: relative;
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 auto;
      overflow: visible;
      z-index: 10001;
    }

    .status-bar-right {
      position: relative;
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex-shrink: 0;
      overflow: visible;
      z-index: 10001;
    }

    .token-capacity-widget {
      position: relative;
      display: flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      padding: 2px 6px;
      border-radius: 4px;
      transition: background 0.15s;
      z-index: 10002;
      overflow: visible;
    }

    .token-capacity-widget:hover {
      background: rgba(var(--tint), 0.08);
      color: var(--fg);
    }

    .token-icon {
      width: 12px;
      height: 12px;
      color: var(--muted);
    }

    .token-mini-track {
      width: 44px;
      height: 4px;
      background: rgba(var(--tint), 0.08);
      border-radius: 2px;
      overflow: hidden;
      display: inline-flex;
    }

    .token-mini-bar {
      height: 100%;
      background: linear-gradient(90deg, #06b6d4, #10b981);
      border-radius: 2px;
      transition: width 0.3s ease;
    }

    /* ─── Rich Context Window Hover Popover ─────────────────────────────────── */
    .context-popover {
      position: absolute;
      bottom: calc(100% + 10px);
      left: 0;
      width: 250px;
      background: #151518;
      border: 1px solid rgba(var(--tint), 0.14);
      border-radius: 12px;
      padding: 13px 15px;
      box-shadow: 0 18px 44px rgba(0, 0, 0, 0.85), 0 4px 12px rgba(0, 0, 0, 0.5);
      z-index: 99999999;
      opacity: 0;
      visibility: hidden;
      transform: translateY(6px);
      transition: opacity 0.18s cubic-bezier(0.16, 1, 0.3, 1), transform 0.18s cubic-bezier(0.16, 1, 0.3, 1), visibility 0.18s;
      pointer-events: none;
      font-family: var(--font);
    }

    .token-capacity-widget:hover .context-popover,
    .token-capacity-widget:focus .context-popover,
    .token-capacity-widget:focus-within .context-popover,
    .token-capacity-widget.active .context-popover {
      opacity: 1;
      visibility: visible;
      transform: translateY(0);
      pointer-events: auto;
    }

    .context-popover-top {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .context-ring-wrap {
      position: relative;
      width: 36px;
      height: 36px;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    .context-ring-svg {
      width: 36px;
      height: 36px;
    }

    .context-ring-text {
      position: absolute;
      font-size: 10px;
      font-weight: 700;
      color: #f4f4f5;
      text-align: center;
      letter-spacing: -0.2px;
    }

    .context-popover-header-info {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }

    .context-popover-title {
      font-size: 13.5px;
      font-weight: 600;
      color: #f4f4f5;
      letter-spacing: -0.2px;
      line-height: 1.2;
    }

    .context-popover-subtitle {
      font-size: 11.5px;
      font-weight: 500;
      color: #a1a1aa;
      letter-spacing: -0.1px;
      font-variant-numeric: tabular-nums;
    }

    .context-popover-divider {
      height: 1px;
      background: rgba(var(--tint), 0.08);
      margin: 11px 0 9px;
    }

    .context-popover-rows {
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .context-popover-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
    }

    .context-row-label {
      display: flex;
      align-items: center;
      gap: 8px;
      color: #a1a1aa;
      font-weight: 400;
    }

    .context-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      display: inline-block;
      flex-shrink: 0;
    }

    .dot-used {
      background: #e4e4e7;
    }

    .dot-avail {
      background: #3f3f46;
    }

    .context-row-val {
      font-weight: 600;
      color: #f4f4f5;
      font-variant-numeric: tabular-nums;
      font-size: 12px;
    }

    /* Context popover: theme colours and the expandable breakdown */
    .context-popover {
      background: var(--popover-bg);
      border-color: var(--popover-border);
      box-shadow: 0 18px 44px var(--popover-shadow);
      color: var(--fg);
      max-height: calc(100vh - 90px);
      overflow-y: auto;
      transition: opacity 0.18s cubic-bezier(0.16, 1, 0.3, 1), transform 0.18s cubic-bezier(0.16, 1, 0.3, 1), visibility 0.18s, width 0.18s ease;
    }
    .context-popover.expanded { width: 300px; }
    .context-popover .context-popover-title,
    .context-popover .context-ring-text,
    .context-popover .context-row-val { color: var(--fg); }
    .context-popover .context-popover-subtitle,
    .context-popover .context-row-label { color: var(--muted); }
    .context-popover .context-popover-divider { background: var(--border); }
    .context-popover .context-ring-bg { stroke: color-mix(in srgb, var(--fg) 14%, transparent); }
    .context-popover .dot-used { background: var(--fg); }
    .context-popover .dot-avail { background: color-mix(in srgb, var(--fg) 22%, transparent); }

    .context-breakdown-toggle {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      margin-top: 10px;
      padding: 6px 0 0;
      border: 0;
      border-top: 1px solid var(--border);
      background: none;
      color: var(--muted);
      font: inherit;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .context-breakdown-toggle:hover { color: var(--fg); }
    .context-breakdown-toggle:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; }
    .context-breakdown-toggle svg { transition: transform 0.18s ease; }
    .context-breakdown-toggle.open svg { transform: rotate(180deg); }

    .context-breakdown { margin-top: 9px; }
    .context-stack {
      position: relative;
      display: flex;
      height: 7px;
      border-radius: 4px;
      overflow: visible;
      background: color-mix(in srgb, var(--fg) 10%, transparent);
      margin-bottom: 10px;
    }
    .context-stack-seg { height: 100%; min-width: 2px; }
    .context-stack-seg:first-child { border-radius: 4px 0 0 4px; }
    .context-stack-mark {
      position: absolute;
      top: -3px;
      bottom: -3px;
      width: 2px;
      border-radius: 1px;
      background: var(--fg);
      opacity: 0.55;
    }
    .context-cat-list { display: flex; flex-direction: column; gap: 5px; }
    .context-cat-row {
      display: grid;
      grid-template-columns: 10px 1fr auto 46px;
      align-items: center;
      gap: 8px;
      font-size: 11.5px;
    }
    .context-cat-swatch { width: 9px; height: 9px; border-radius: 2px; }
    .context-cat-row.free .context-cat-swatch { border: 1px solid color-mix(in srgb, var(--fg) 30%, transparent); }
    .context-cat-row.buffer .context-cat-swatch {
      background: repeating-linear-gradient(45deg, color-mix(in srgb, var(--fg) 35%, transparent) 0 2px, transparent 2px 4px) !important;
    }
    .context-cat-label { color: var(--fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .context-cat-row.free .context-cat-label, .context-cat-row.buffer .context-cat-label { color: var(--muted); }
    .context-cat-val { font-variant-numeric: tabular-nums; color: var(--fg); }
    .context-cat-pct { font-variant-numeric: tabular-nums; color: var(--muted); text-align: right; }
    .context-breakdown-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-top: 10px;
      padding-top: 8px;
      border-top: 1px solid var(--border);
      font-size: 11.5px;
      color: var(--muted);
    }
    .context-compact-btn {
      border: 1px solid var(--border);
      background: var(--surface-hover);
      color: var(--fg);
      font: inherit;
      font-size: 11px;
      padding: 3px 9px;
      border-radius: 5px;
      cursor: pointer;
      white-space: nowrap;
    }
    .context-compact-btn:hover:not(:disabled) { border-color: var(--accent); }
    .context-compact-btn:disabled { opacity: 0.45; cursor: default; }
    .context-breakdown-note { margin-top: 7px; font-size: 10.5px; line-height: 1.4; color: var(--muted); }


    /* Messages */
    .message {
      display: flex;
      flex-direction: column;
      gap: 6px;
      animation: fadeIn 0.2s ease-out;
      word-break: break-word;
    }

    @keyframes fadeIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }

    /* Messages */
    .message-wrap {
      display: flex;
      flex-direction: column;
      margin: 8px auto;
      width: 100%;
      max-width: var(--chat-max-width, 860px);
      min-width: 0;
      box-sizing: border-box;
      position: relative;
    }

    .message-wrap.assistant {
      align-items: flex-start;
    }

    .message-wrap.assistant > .tool-sequence,
    .message-wrap.assistant > .tool-sequence-wrap {
      width: 100% !important;
      align-self: stretch !important;
      box-sizing: border-box !important;
    }

    .message.assistant {
      background: transparent;
      max-width: 100%;
      width: 100%;
      min-width: 0;
      box-sizing: border-box;
      font-size: 13px;
      line-height: 1.5;
    }

    /* Assistant Header with Andromity Brand Icon */
    .assistant-header {
      display: flex;
      align-items: center;
      gap: 7px;
      margin-bottom: 6px;
      user-select: none;
    }
    .assistant-avatar {
      width: 20px;
      height: 20px;
      border-radius: 4px;
      background: rgba(var(--tint), 0.06);
      border: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .assistant-avatar svg {
      width: 13px;
      height: 13px;
    }
    .assistant-avatar img {
      width: 14px;
      height: 14px;
      object-fit: contain;
      display: block;
    }
    .assistant-name {
      font-size: 12px;
      font-weight: 600;
      color: var(--fg);
      letter-spacing: 0.2px;
    }
    .andromity-turn-loader {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 11.5px;
      color: var(--muted, #8b949e);
      padding: 3px 0 5px;
      line-height: 1.4;
    }
    .thinking-spinner {
      display: inline-block;
      width: 11px;
      height: 11px;
      border: 1.5px solid rgba(var(--tint), 0.16);
      border-top-color: var(--accent, #388bfd);
      border-radius: 50%;
      animation: thinkingSpin 0.75s linear infinite;
      flex-shrink: 0;
      overflow: hidden;
      font-size: 0;
      line-height: 0;
    }
    @keyframes thinkingSpin {
      to { transform: rotate(360deg); }
    }

    /* ─── Post-Response Meta Strip ────────────────────────────────────────
       One compact line beneath the answer:  [clock] 5m 44s · 04:43 PM  [Copy]
       - Revealed on hover, and pinned on the newest completed turn so the
         result is anchored immediately after a response finishes.
       - Durations are humanized (5m 44s); the exact seconds live in the
         tooltip, so precision is never lost.
       - Tabular numerals keep the strip from jittering while values update.
    ──────────────────────────────────────────────────────────────────────── */
    .message-footer {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 6px;
      padding: 0 2px;
      min-height: 18px;
      font-size: 11px;
      line-height: 1.4;
      color: var(--muted);
      opacity: 0;
      visibility: hidden;
      transition: opacity 0.15s ease, visibility 0.15s ease;
      z-index: 2;
    }
    .message-wrap:hover .message-footer,
    .message-footer.visible,
    .message-footer:focus-within {
      opacity: 1;
      visibility: visible;
    }
    /* Pinned strip stays a touch quieter than the answer itself */
    .message-footer.visible {
      opacity: 0.9;
    }

    /* Meta group: [clock] duration · exact local time */
    .message-meta {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.1px;
    }
    .message-meta-sep {
      opacity: 0.4;
      user-select: none;
    }
    .message-time {
      font-size: 11px;
      color: var(--muted);
    }
    .turn-duration-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      color: var(--muted);
      font-family: var(--font-mono);
      font-size: 10.5px;
      font-weight: 500;
      letter-spacing: 0.2px;
    }
    .turn-duration-badge svg {
      flex-shrink: 0;
      opacity: 0.75;
    }

    /* Action group: quiet ghost pill that only asserts itself on hover */
    .message-actions {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      min-width: 0;
    }
    .msg-copy-btn {
      background: transparent;
      border: none;
      color: var(--muted);
      cursor: pointer;
      font-family: var(--font-ui);
      font-size: 11px;
      font-weight: 500;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 6px;
      border-radius: 4px;
      opacity: 0.75;
      transition: background 0.12s ease, color 0.12s ease, opacity 0.12s ease;
    }
    .msg-copy-btn svg {
      flex-shrink: 0;
    }
    .msg-copy-btn:hover {
      opacity: 1;
      color: var(--fg);
      background: rgba(var(--tint), 0.06);
    }
    .msg-copy-btn:focus-visible {
      opacity: 1;
      outline: 1px solid var(--accent);
      outline-offset: 1px;
    }
    .msg-copy-btn.copied {
      opacity: 1;
      color: var(--green);
      background: rgba(63, 185, 80, 0.12);
    }
    .msg-receipt-btn.has-attention {
      opacity: 1;
      color: var(--vscode-editorWarning-foreground, #cca700);
    }
    .msg-receipt-btn.has-high {
      color: var(--red);
    }
    .msg-receipt-btn[hidden] {
      display: none;
    }

    /* Receipt line: one plain sentence under an answer that did work; it wraps rather than cut off a count. */
    .receipt-line {
      display: block;
      max-width: 100%;
      margin: 10px 0 2px;
      padding: 0;
      background: none;
      border: none;
      color: var(--muted);
      font-family: var(--font-ui);
      font-size: 12px;
      line-height: 1.5;
      text-align: left;
      cursor: pointer;
    }
    .receipt-line:hover {
      color: var(--fg);
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    .receipt-line:focus-visible {
      outline: 1px solid var(--accent);
      outline-offset: 2px;
      border-radius: 2px;
    }
    .receipt-line.has-attention .receipt-line-verdict {
      color: var(--vscode-editorWarning-foreground, #cca700);
      font-weight: 600;
    }
    .receipt-line.has-high .receipt-line-verdict {
      color: var(--red);
    }
    .receipt-line-failed {
      color: var(--red);
    }

    /* User bubbles: footer sits right-aligned under the prompt bubble */
    .message-wrap.user .message-footer {
      justify-content: flex-end;
      opacity: 0.7;
      visibility: visible;
    }
    .message-wrap.user:hover .message-footer,
    .message-wrap.user .message-footer.visible {
      opacity: 1;
      visibility: visible;
    }
    .message-wrap.user .msg-copy-btn {
      display: inline-flex;
    }

    /* Thinking bubble -- TUI parity: auto-expand while streaming, auto-collapse when done, clickable anytime */
    .thinking-card {
      background: transparent;
      border: none;
      border-left: 1px solid rgba(188, 140, 255, 0.35);
      border-radius: 0;
      padding: 0;
      margin: 4px 0;
    }
    .thinking-header {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 400;
      font-style: italic;
      color: var(--muted);
      cursor: pointer;
      user-select: none;
      padding: 4px 8px;
      border-radius: 4px;
      transition: background 0.15s, color 0.15s;
    }
    .thinking-header:hover {
      color: var(--fg);
      background: rgba(var(--tint), 0.04);
    }
    .thinking-pulse {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--purple);
      box-shadow: 0 0 6px var(--purple);
      animation: pulse 1.2s infinite;
      flex-shrink: 0;
    }
    @keyframes pulse { 0%, 100% { opacity: 0.3; } 50% { opacity: 1; } }
    .thinking-content {
      font-size: 12px;
      font-style: italic;
      color: var(--muted);
      margin: 0 0 0 18px;
      padding: 4px 10px 8px;
      white-space: pre-wrap;
      line-height: 1.55;
      max-height: 240px;
      overflow-y: auto;
      scrollbar-width: none;
      -ms-overflow-style: none;
      display: none;
      border-left: 1px dashed rgba(188,140,255,0.25);
    }
    .thinking-content::-webkit-scrollbar {
      display: none;
    }
    .thinking-card.expanded .thinking-content { display: block; }
    .thinking-card.expanded .thinking-chevron { transform: rotate(90deg); }
    .thinking-chevron {
      margin-left: auto;
      width: 10px; height: 10px;
      color: var(--muted);
      transition: transform 0.15s;
      flex-shrink: 0;
    }

    /* Markdown Typography & Blocks */
    .assistant-text {
      font-size: 13px;
      line-height: 1.65;
      color: var(--fg);
      word-break: break-word;
      overflow-wrap: break-word;
      max-width: 100%;
      min-width: 0;
      width: 100%;
      box-sizing: border-box;
    }
    .assistant-text p {
      margin: 0 0 12px;
      line-height: 1.65;
    }
    .assistant-text p:last-child {
      margin-bottom: 0;
    }
    .assistant-text strong {
      font-weight: 600;
      color: #ffffff;
    }
    .assistant-text em {
      font-style: italic;
      color: var(--fg);
    }
    .assistant-text del {
      text-decoration: line-through;
      opacity: 0.6;
    }
    .assistant-text :not(pre) > code,
    .assistant-text p code,
    .assistant-text li code,
    .assistant-text td code,
    .assistant-text th code,
    .assistant-text blockquote code {
      font-family: var(--font-mono);
      font-size: 12px;
      font-feature-settings: "calt", "zero";
      letter-spacing: 0;
      background: var(--vscode-textCodeBlock-background, rgba(var(--tint), 0.025));
      color: var(--fg, #e6edf3);
      padding: 1px 4px;
      border-radius: 3px;
      border: 1px solid var(--vscode-widget-border, rgba(var(--tint), 0.03));
      word-break: break-word;
    }
    /* Clickable file & folder links in assistant responses — clean inline styling with icons */
    .md-file-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: var(--vscode-textCodeBlock-background, rgba(var(--tint), 0.015));
      border: 1px solid var(--vscode-widget-border, rgba(var(--tint), 0.035));
      border-radius: 4px;
      padding: 0 5px;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11.5px;
      line-height: 1.5;
      vertical-align: middle;
      margin-top: -2px;
      cursor: pointer;
      user-select: text;
      text-decoration: none;
      transition: background 0.12s ease, border-color 0.12s ease, transform 0.1s ease;
      white-space: nowrap;
      max-width: min(320px, 100%);
      overflow: hidden;
    }
    .md-file-pill:hover {
      background: var(--vscode-list-hoverBackground, rgba(var(--tint), 0.05));
      border-color: var(--vscode-focusBorder, rgba(var(--tint), 0.14));
      text-decoration: none;
    }
    .md-file-pill:active {
      transform: translateY(0px);
    }
    .md-file-pill .pill-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      font-size: 13px;
      line-height: 1;
      opacity: 0.75;
    }
    .md-file-pill.is-dir .pill-icon {
      color: var(--vscode-charts-blue, #38bdf8);
    }
    .md-file-pill.is-file .pill-icon {
      /* color is set inline per-file-type via badgeInfo.color */
    }
    .md-file-pill .pill-badge {
      display: inline-flex;
      align-items: center;
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.02em;
      line-height: 1;
      flex-shrink: 0;
    }
    .md-file-pill .pill-name {
      font-family: var(--vscode-editor-font-family, monospace);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .md-file-link {
      cursor: pointer;
    }
    .md-file-link:hover {
      text-decoration: underline;
    }
    .assistant-text h1 {
      font-size: 16px;
      font-weight: 650;
      letter-spacing: -0.02em;
      margin: 14px 0 6px;
      color: #ffffff;
      line-height: 1.35;
    }
    .assistant-text h2 {
      font-size: 16px;
      font-weight: 600;
      letter-spacing: -0.018em;
      margin: 24px 0 10px;
      color: #ffffff;
      line-height: 1.4;
    }
    .assistant-text h2:first-child { margin-top: 0; }
    .assistant-text h3 {
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.015em;
      margin: 22px 0 9px;
      color: #ffffff;
      line-height: 1.4;
    }
    .assistant-text h4 {
      font-size: 13px;
      font-weight: 600;
      margin: 8px 0 4px;
      color: #ffffff;
      line-height: 1.35;
    }
    .assistant-text h5, .assistant-text h6 {
      font-size: 11.5px;
      font-weight: 600;
      margin: 8px 0 3px;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .assistant-text blockquote {
      border-left: 2px solid var(--vscode-textBlockQuote-border, #888);
      padding: 10px 14px;
      margin: 16px 0;
      background: var(--vscode-textBlockQuote-background, rgba(var(--tint), 0.012));
      color: var(--fg);
      font-style: normal;
    }
    .assistant-text blockquote p { margin: 0; }
    .assistant-text hr {
      border: none;
      border-top: 1px solid rgba(var(--tint), 0.08);
      margin: 20px 0;
    }
    .assistant-text ul,
    .assistant-text ol {
      margin: 8px 0 14px;
      padding-left: 22px;
    }
    .assistant-text li {
      margin: 5px 0;
      padding-left: 1px;
      line-height: 1.65;
    }
    /* Markers stay quiet and column-aligned: monospaced, tabular numerals,
       so "7." / "8." / "10." never nudge the item text sideways. */
    .assistant-text li::marker {
      color: var(--muted);
      font-family: var(--font-mono);
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.2px;
    }
    /* Loose list items wrap their body in <p>; collapse the extra rhythm */
    .assistant-text li > p {
      margin: 3px 0;
    }
    .assistant-text li > p:first-child {
      margin-top: 0;
    }
    .assistant-text li > p:last-child {
      margin-bottom: 0;
    }
    .assistant-text li > ul,
    .assistant-text li > ol {
      margin: 5px 0 8px;
    }
    .md-spacer {
      height: 8px;
    }
    .md-line {
      margin: 2px 0;
      line-height: 1.6;
    }
    .md-bullet {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      margin: 3px 0 3px 4px;
      line-height: 1.6;
    }
    .md-dot {
      color: var(--muted, #8b949e);
      font-size: 13px;
      line-height: 1.3;
      user-select: none;
      flex-shrink: 0;
      opacity: 0.75;
    }
    .md-num {
      color: var(--muted, #8b949e);
      font-size: 12px;
      font-weight: 500;
      min-width: 14px;
      user-select: none;
      flex-shrink: 0;
      opacity: 0.85;
    }
    .md-text {
      flex: 1;
    }
    .md-quote {
      border-left: 2px solid rgba(var(--tint), 0.2);
      padding: 4px 12px;
      margin: 8px 0;
      background: transparent;
      color: var(--muted);
      font-style: italic;
    }

    /* Markdown Tables & Universal Table Styling */
    .table-scroll-wrapper {
      width: 100%;
      overflow-x: auto;
      margin: 10px 0 18px;
      border-radius: 5px;
      border: 1px solid rgba(var(--tint), 0.08);
      background: transparent;
    }
    .assistant-text table,
    .md-table,
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      text-align: left;
      border-spacing: 0;
      margin: 0;
    }
    .assistant-text thead,
    .md-table thead,
    thead {
      background: var(--vscode-list-hoverBackground, rgba(var(--tint), 0.012));
    }
    .assistant-text th,
    .md-table th,
    th {
      font-weight: 600;
      padding: 9px 12px;
      border-bottom: 1px solid var(--border);
      color: var(--fg);
      white-space: nowrap;
      font-size: 12px;
      letter-spacing: 0;
    }
    .assistant-text td,
    .md-table td,
    td {
      padding: 9px 12px;
      border-bottom: 1px solid rgba(var(--tint), 0.05);
      color: var(--fg);
      line-height: 1.6;
      vertical-align: top;
    }
    .assistant-text tr:nth-child(even) td,
    .md-table tr:nth-child(even) td {
      background: transparent;
    }
    .assistant-text tr:hover td,
    .md-table tr:hover td {
      background: var(--vscode-list-hoverBackground, rgba(var(--tint), 0.012));
    }
    .assistant-text tr:last-child td,
    .md-table tr:last-child td {
      border-bottom: none;
    }
    .assistant-text table { min-width: min(420px, 100%); }
    .assistant-text td:first-child { min-width: 125px; }
    .assistant-text td p { margin: 0; }

    /* Markdown Horizontal Rules & Task Lists */
    .md-hr {
      border: none;
      border-top: 1px solid rgba(var(--tint), 0.08);
      margin: 12px 0;
    }
    .assistant-text ul:has(.md-task-item),
    .assistant-text ul:has(input[type="checkbox"]) {
      list-style-type: none;
      padding-left: 0;
    }
    .assistant-text li.md-task-item,
    .assistant-text li:has(input[type="checkbox"]),
    .md-task-item {
      list-style-type: none;
      display: flex;
      align-items: flex-start;
      gap: 8px;
      margin: 4px 0;
      font-size: 12.5px;
      line-height: 1.55;
    }
    .assistant-text .md-checkbox,
    .assistant-text input[type="checkbox"],
    .md-checkbox {
      appearance: none;
      -webkit-appearance: none;
      width: 14px;
      height: 14px;
      border-radius: 3.5px;
      border: 1.2px solid rgba(var(--tint), 0.28);
      background: rgba(var(--tint), 0.04);
      margin: 2.5px 0 0 0;
      cursor: default;
      flex-shrink: 0;
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s ease;
      box-sizing: border-box;
    }
    .assistant-text .md-checkbox:checked,
    .assistant-text input[type="checkbox"]:checked,
    .md-checkbox:checked {
      background: var(--accent, #388bfd);
      border-color: var(--accent, #388bfd);
    }
    .assistant-text .md-checkbox:checked::after,
    .assistant-text input[type="checkbox"]:checked::after,
    .md-checkbox:checked::after {
      content: '';
      display: block;
      width: 3.5px;
      height: 7px;
      border: solid #ffffff;
      border-width: 0 1.6px 1.6px 0;
      transform: rotate(45deg);
      margin-bottom: 2px;
    }
    .assistant-text li.md-task-item.completed,
    .assistant-text li.md-task-item.completed *,
    .md-task-item.completed,
    .md-task-item.completed .md-task-text,
    .md-task-text.completed {
      text-decoration: line-through;
      color: var(--muted, #8b949e);
      opacity: 0.6;
    }
    .md-image {
      max-width: 100%;
      height: auto;
      border-radius: 6px;
      border: 1px solid var(--border);
      margin: 6px 0;
      display: block;
    }
    details {
      background: rgba(var(--tint), 0.03);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 6px 10px;
      margin: 6px 0;
      font-size: 12px;
    }
    summary {
      font-weight: 600;
      cursor: pointer;
      color: var(--fg);
      user-select: none;
    }
    summary:hover {
      color: var(--accent);
    }
    .code-block-container {
      margin: 10px 0;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: rgba(0, 0, 0, 0.25);
      overflow: hidden;
      max-width: 100%;
      min-width: 0;
      width: 100%;
      box-sizing: border-box;
    }
    .code-block-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 5px 10px;
      background: rgba(var(--tint), 0.05);
      border-bottom: 1px solid var(--border);
      font-size: 10.5px;
      color: var(--muted);
      max-width: 100%;
      box-sizing: border-box;
    }
    .code-lang-tag {
      font-weight: 600;
      letter-spacing: 0.5px;
      color: var(--muted);
    }
     .code-block-actions {
      display: flex;
      gap: 6px;
      opacity: 0;
      transition: opacity 0.15s;
    }
    .code-block-container:hover .code-block-actions,
    .code-block-container:focus-within .code-block-actions { opacity: 1; }
    .code-block-toolbar {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .code-btn.code-run-btn {
      color: var(--green);
      border-color: var(--border);
    }
    .code-btn.code-run-btn:hover {
      color: var(--green);
      background: rgba(var(--tint), 0.08);
    }
    .code-btn.code-run-btn[data-run-state="failed"] { color: var(--red); }
    .code-btn.code-run-btn[data-run-state="running"] { color: var(--muted); }
    .code-btn.code-fix-btn {
      color: var(--vscode-button-foreground, #fff);
      background: var(--vscode-button-background, #007fd4);
      border-color: transparent;
    }
    .code-btn.code-fix-btn:hover {
      color: var(--vscode-button-foreground, #fff);
      background: var(--vscode-button-hoverBackground, #026ec1);
    }
    .code-btn {
      padding: 2px 7px;
      font-size: 10.5px;
      background: transparent;
      border: 1px solid transparent;
      color: var(--muted);
      border-radius: 4px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      transition: all 0.15s;
    }
    .code-btn:hover {
      background: rgba(var(--tint), 0.08);
      color: var(--fg);
      border-color: var(--border);
    }
    .code-block-pre {
      margin: 0;
      padding: 10px 12px;
      overflow-x: auto;
      max-width: 100%;
      min-width: 0;
      box-sizing: border-box;
      background: rgba(0, 0, 0, 0.35);
      border: none;
      font-family: var(--font-mono);
      font-size: 12px;
      line-height: 1.55;
      letter-spacing: -0.015em;
      font-feature-settings: "calt", "zero";
      white-space: pre;
      word-break: normal;
    }
    .code-block-pre code {
      background: transparent !important;
      color: var(--vscode-editor-foreground, #e4e4e7);
      padding: 0 !important;
      border: none !important;
      border-radius: 0 !important;
      font-family: inherit;
      font-size: inherit;
      white-space: pre;
      display: block;
    }
    .code-block-pre code .tok-keyword {
      color: var(--vscode-symbolIcon-keywordForeground, #c586c0) !important;
      font-weight: 600;
    }
    .code-block-pre code .tok-string {
      color: var(--vscode-debugTokenExpression-string, #ce9178) !important;
    }
    .code-block-pre code .tok-comment {
      color: var(--vscode-editorLineNumber-foreground, #6a9955) !important;
      font-style: italic;
      opacity: 0.85;
    }
    .code-block-pre code .tok-number {
      color: var(--vscode-debugTokenExpression-number, #b5cea8) !important;
    }
    .code-block-pre code .tok-fn {
      color: var(--vscode-symbolIcon-functionForeground, #dcdcaa) !important;
    }

    /* Plan Ready Pill (shown in chat when a plan is created/updated) */
    .plan-ready-pill {
      display: flex;
      align-items: center;
      gap: 9px;
      margin: 8px 0 4px;
      padding: 7px 11px;
      background: var(--vscode-editorWidget-background, var(--card-bg, #18181b));
      border: 1px solid var(--vscode-widget-border, var(--card-border, rgba(var(--tint), 0.08)));
      border-radius: 6px;
      font-size: 12px;
      color: var(--vscode-foreground, #f4f4f5);
      width: 100%;
      box-sizing: border-box;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.14);
      transition: all 0.15s ease;
    }
    .plan-ready-pill:hover {
      background: rgba(var(--tint), 0.04);
      border-color: rgba(var(--tint), 0.16);
    }
    .plan-ready-pill .pill-icon {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      border-radius: 4px;
      background: rgba(56, 189, 248, 0.1);
      color: #38bdf8;
      flex-shrink: 0;
    }
    .plan-ready-pill .pill-title {
      flex: 1;
      min-width: 0;
      font-weight: 500;
      color: var(--vscode-foreground, #f4f4f5);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      letter-spacing: -0.01em;
    }
    .plan-ready-pill .pill-progress {
      font-size: 11px;
      font-family: var(--font-mono);
      color: var(--vscode-descriptionForeground, #a1a1aa);
      margin-left: 6px;
      font-weight: 400;
    }
    .plan-ready-pill .pill-btn {
      background: transparent;
      color: var(--vscode-descriptionForeground, #a1a1aa);
      border: 1px solid var(--vscode-button-secondaryBorder, rgba(var(--tint), 0.1));
      border-radius: 4px;
      padding: 3px 8px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      transition: all 0.12s ease;
      font-family: var(--font-ui);
    }
    .plan-ready-pill .pill-btn:hover {
      background: rgba(var(--tint), 0.06);
      border-color: rgba(var(--tint), 0.2);
      color: var(--vscode-foreground, #ffffff);
    }

    /* Tool Card -- TUI parity: expand while running, collapse when done, toggle on click */
    .tool-card {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 5px;
      padding: 6px 10px;
      margin: 4px 0;
      font-size: 11.5px;
    }
    .tool-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-weight: 500;
      cursor: pointer;
      user-select: none;
    }
    .tool-header:hover {
      color: var(--fg);
    }
    .tool-title-group {
      min-width: 0;
      flex: 1;
      display: flex;
      align-items: center;
      gap: 6px;
      font-family: var(--vscode-editor-font-family, monospace);
    }
    .tool-title-group > span:first-of-type { flex-shrink: 0; }
    .tool-target {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 11px;
      color: var(--vscode-descriptionForeground, #999);
    }
    .tool-tag {
      font-size: 9px;
      padding: 1px 6px;
      border-radius: 3px;
      background: rgba(0, 127, 212, 0.15);
      color: var(--accent);
      font-weight: 600;
      letter-spacing: 0.5px;
    }
    .tool-chevron {
      width: 10px;
      height: 10px;
      color: var(--muted);
      transition: transform 0.15s;
      flex-shrink: 0;
      margin-left: 6px;
    }
    .tool-card.expanded .tool-chevron {
      transform: rotate(90deg);
    }
    .tool-body {
      max-width: 100%;
      min-width: 0;
      overflow-x: auto;
      word-break: break-word;
      overflow-wrap: break-word;
      color: var(--muted);
      font-family: var(--vscode-editor-font-family, "Consolas", monospace);
      font-size: 11.5px;
      line-height: 1.45;
      margin-top: 6px;
      padding-top: 6px;
      border-top: 1px solid rgba(var(--tint), 0.05);
      white-space: pre-wrap;
      max-height: 160px;
      overflow-y: auto;
      scrollbar-width: none;
      -ms-overflow-style: none;
      display: none;
    }
    .tool-body::-webkit-scrollbar {
      display: none;
    }
    .tool-card.expanded .tool-body {
      display: block;
    }

    /* Tool Sequence -- TUI parity: group tools under working/worked collapsible */
    .tool-sequence {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      margin: 6px 0;
      overflow: hidden;
      width: 100%;
      align-self: stretch;
      max-width: 100%;
      box-sizing: border-box;
      min-width: 0;
    }
    .tool-seq-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 10px;
      font-size: 11.5px;
      font-weight: 500;
      color: var(--muted);
      cursor: pointer;
      user-select: none;
      background: rgba(var(--tint), 0.02);
      width: 100%;
      max-width: 100%;
      box-sizing: border-box;
      min-width: 0;
    }
    .tool-seq-header:hover { background: rgba(var(--tint), 0.05); color: var(--fg); }
    .tool-seq-icon { font-size: 12px; }
    .tool-seq-title { flex: 1; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tool-seq-chevron { width: 12px; height: 12px; color: var(--muted); transition: transform 0.15s; }
    .tool-sequence.collapsed .tool-seq-chevron { transform: rotate(90deg); }
    .tool-sequence.collapsed .tool-seq-body { display: none; }
    .tool-seq-body { padding: 4px 6px; display: flex; flex-direction: column; gap: 4px; width: 100%; align-self: stretch; max-width: 100%; overflow-x: hidden; box-sizing: border-box; min-width: 0; }
    .tool-seq-copy {
      font-size: 10px;
      padding: 2px 7px;
      background: transparent;
      border: 1px solid var(--border);
      color: var(--muted);
      border-radius: 4px;
      cursor: pointer;
    }
    .tool-seq-copy:hover { color: var(--fg); background: rgba(var(--tint), 0.06); }
    .tool-sequence .tool-card { margin: 0; border-radius: 4px; }
    .tool-sequence .thinking-card { margin: 0; }

    /* Subagent Card -- Clean, Elegant, Live In-place Status */
    .subagent-card {
      background: rgba(var(--tint), 0.03);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 8px 10px;
      margin: 6px 0;
      font-size: 11.5px;
    }
    .subagent-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      cursor: pointer;
      user-select: none;
    }
    .subagent-header-left {
      display: flex;
      align-items: center;
      gap: 6px;
      font-weight: 600;
    }
    .subagent-header-right {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .subagent-icon {
      color: var(--accent);
    }
    .subagent-role {
      color: var(--fg);
      text-transform: capitalize;
    }
    .subagent-status {
      font-size: 9.5px;
      font-weight: 700;
      padding: 1px 6px;
      border-radius: 3px;
      text-transform: uppercase;
      letter-spacing: 0.3px;
    }
    .subagent-status.running {
      background: rgba(6, 182, 212, 0.15);
      color: var(--accent);
    }
    .subagent-status.done {
      background: rgba(63, 185, 80, 0.15);
      color: var(--green);
    }
    .subagent-status.failed {
      background: rgba(239, 68, 68, 0.15);
      color: var(--red);
    }
    .subagent-chevron {
      color: var(--muted);
      transition: transform 0.15s;
    }
    .subagent-card.collapsed .subagent-chevron {
      transform: rotate(-90deg);
    }
    .subagent-card.collapsed .subagent-body {
      display: none;
    }
    .subagent-body {
      margin-top: 6px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .subagent-task {
      color: var(--fg);
      font-size: 11.5px;
      line-height: 1.4;
      background: rgba(var(--tint), 0.02);
      padding: 4px 6px;
      border-radius: 4px;
      border: 1px solid rgba(var(--tint), 0.04);
    }
    .subagent-task-label {
      font-weight: 600;
      color: var(--muted);
      margin-right: 4px;
    }
    .subagent-live-status {
      display: flex;
      align-items: center;
      gap: 6px;
      color: var(--accent);
      font-size: 11px;
      padding: 3px 0;
    }
    .subagent-spinner {
      width: 10px;
      height: 10px;
      border: 1.5px solid rgba(6, 182, 212, 0.2);
      border-top-color: var(--accent);
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    .subagent-result-box {
      background: rgba(0, 0, 0, 0.2);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 6px 8px;
      font-size: 11.5px;
      color: var(--fg);
      margin-top: 4px;
      max-height: 200px;
      overflow-y: auto;
    }
    .subagent-result-title {
      font-size: 10.5px;
      font-weight: 600;
      color: var(--muted);
      margin-bottom: 2px;
      text-transform: uppercase;
      letter-spacing: 0.3px;
    }
    .subagent-tools-container {
      display: flex;
      flex-direction: column;
      gap: 3px;
      margin-top: 4px;
    }
    .subagent-tool-item {
      background: rgba(var(--tint), 0.02);
      border: 1px solid rgba(var(--tint), 0.05);
      border-radius: 4px;
      overflow: hidden;
      font-size: 11px;
    }
    .subagent-tool-item-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 3px 6px;
      cursor: pointer;
      user-select: none;
      font-family: var(--vscode-editor-font-family, monospace);
    }
    .subagent-tool-item-header:hover {
      background: rgba(var(--tint), 0.04);
    }
    .subagent-tool-name {
      color: var(--accent);
      display: flex;
      align-items: center;
      gap: 4px;
      font-weight: 500;
    }
    .subagent-tool-desc {
      color: var(--muted);
      font-size: 10.5px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 260px;
    }
    .subagent-tool-item-body {
      display: none;
      padding: 4px 6px;
      background: rgba(0, 0, 0, 0.2);
      border-top: 1px solid rgba(var(--tint), 0.04);
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 10.5px;
      max-height: 120px;
      overflow-y: auto;
      white-space: pre-wrap;
      word-break: break-all;
      color: var(--muted);
    }
    .subagent-tool-item.expanded .subagent-tool-item-body {
      display: block;
    }

    /* Interactive Cards -- approval / questions */
    .approval-card {
      background: var(--card-bg, #1e1e1e);
      border: 1px solid var(--border, rgba(var(--tint), 0.12));
      border-radius: 4px;
      padding: 12px;
      margin: 8px 0;
      font-size: 12px;
      width: 100%;
      box-sizing: border-box;
    }

    /* ─── Clarifying Questions Carousel ─────────────────────────────────── */
    .questions-card {
      /* Extends .permission-card with smooth carousel support */
      margin: 8px 0;
      width: 100%;
      box-sizing: border-box;
    }

    .questions-step-badge {
      font-size: 11px;
      font-family: var(--font-mono, monospace);
      color: var(--muted, #71717a);
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 12px;
      background: rgba(var(--tint), 0.05);
      border: 1px solid rgba(var(--tint), 0.08);
      letter-spacing: 0.2px;
    }

    .questions-header-right {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .questions-close-btn {
      background: transparent;
      border: none;
      color: var(--muted);
      font-size: 16px;
      line-height: 1;
      padding: 2px 6px;
      border-radius: 4px;
      cursor: pointer;
    }
    .questions-close-btn:hover {
      color: var(--fg);
      background: var(--surface-hover);
    }
    .questions-close-btn:focus-visible {
      outline: 1px solid var(--vscode-focusBorder, var(--accent));
      outline-offset: 1px;
    }
    .question-other-input {
      width: 100%;
      box-sizing: border-box;
      margin-top: 4px;
      padding: 7px 10px;
      font-size: 12px;
      font-family: inherit;
      color: var(--fg);
      background: var(--input-bg);
      border: 1px solid var(--input-border);
      border-radius: 6px;
      outline: none;
    }
    .question-other-input:focus {
      border-color: var(--vscode-focusBorder, var(--accent));
    }
    .question-other-input::placeholder {
      color: var(--muted);
    }

    .carousel-slides {
      display: flex;
      flex-direction: column;
    }

    .question-prompt-box {
      margin-bottom: 10px;
      font-family: inherit;
      font-size: 12.5px;
      line-height: 1.45;
      color: var(--fg, #f4f4f5);
      display: flex;
      align-items: baseline;
      gap: 6px;
      word-break: break-word;
    }

    .question-num-tag {
      color: #38bdf8;
      font-weight: 600;
      flex-shrink: 0;
    }

    .question-prompt-text {
      color: var(--fg, #f4f4f5);
      font-weight: 500;
    }

    .question-options-group {
      margin-bottom: 2px;
    }

    .question-option-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 14px;
      cursor: pointer;
      transition: background 0.12s ease, border-color 0.12s ease;
      border-bottom: 1px solid rgba(var(--tint), 0.04);
      user-select: none;
      margin: 0;
    }

    .question-option-row:last-child {
      border-bottom: none;
    }

    .question-option-row:hover,
    .question-option-row:focus-visible {
      background: rgba(var(--tint), 0.06);
      outline: none;
    }

    .question-option-row:has(input:checked) {
      background: rgba(56, 189, 248, 0.08);
      border-left: 3px solid #38bdf8;
      padding-left: 11px;
    }

    .question-radio-custom {
      position: relative;
      width: 16px;
      height: 16px;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    .question-radio-custom input {
      position: absolute;
      opacity: 0;
      margin: 0;
      cursor: pointer;
      width: 100%;
      height: 100%;
      z-index: 2;
    }

    .custom-radio-indicator {
      width: 15px;
      height: 15px;
      border-radius: 50%;
      border: 1.5px solid rgba(var(--tint), 0.28);
      background: rgba(var(--tint), 0.03);
      display: flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s ease;
    }

    .question-option-row:hover .custom-radio-indicator {
      border-color: rgba(var(--tint), 0.5);
    }

    .question-radio-custom input:checked + .custom-radio-indicator {
      border-color: #38bdf8;
      background: #38bdf8;
      box-shadow: 0 0 10px rgba(56, 189, 248, 0.5);
    }

    .question-radio-custom input:checked + .custom-radio-indicator::after {
      content: '';
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: #090d16;
    }

    .question-checkbox-custom .custom-radio-indicator {
      border-radius: 4px;
    }

    .question-checkbox-custom input:checked + .custom-radio-indicator::after {
      content: '';
      width: 4px;
      height: 7px;
      border: solid #090d16;
      border-width: 0 1.8px 1.8px 0;
      border-radius: 0;
      transform: rotate(45deg);
      margin-top: -1px;
      background: transparent;
    }

    .question-input-wrapper {
      margin-top: 4px;
    }

    .question-textarea {
      width: 100%;
      padding: 8px 12px;
      font-size: 12px;
      font-family: inherit;
      color: var(--fg, #f4f4f5);
      background: rgba(0, 0, 0, 0.4);
      border: 1px solid rgba(var(--tint), 0.08);
      border-radius: 6px;
      outline: none;
      resize: vertical;
      box-sizing: border-box;
      transition: border-color 0.15s;
    }

    .question-textarea:focus {
      border-color: #38bdf8;
      box-shadow: 0 0 0 1px #38bdf8;
    }

    .carousel-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 10px;
      border-top: 1px solid rgba(var(--tint), 0.06);
    }

    .btn-carousel-prev,
    .btn-carousel-next,
    .btn-carousel-submit {
      padding: 6px 16px;
      font-size: 11.5px;
      font-weight: 600;
      border-radius: 6px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s ease;
      font-family: inherit;
      user-select: none;
    }

    .btn-carousel-prev {
      background: var(--vscode-button-secondaryBackground, rgba(var(--tint), 0.06));
      border: 1px solid var(--border, rgba(var(--tint), 0.12));
      color: var(--fg, #e4e4e7);
    }

    .btn-carousel-prev:hover {
      background: var(--vscode-button-secondaryHoverBackground, rgba(var(--tint), 0.12));
      color: #ffffff;
      border-color: rgba(var(--tint), 0.25);
    }

    .btn-carousel-next,
    .btn-carousel-submit {
      background: var(--vscode-button-background, #0e639c);
      color: var(--vscode-button-foreground, #ffffff);
      border: 1px solid transparent;
      box-shadow: 0 2px 10px rgba(0, 127, 212, 0.3);
    }

    .btn-carousel-next:hover,
    .btn-carousel-submit:hover {
      background: var(--vscode-button-hoverBackground, #1177bb);
      box-shadow: 0 4px 14px rgba(0, 127, 212, 0.45);
    }

    .approval-header {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 8px;
    }
    .approval-icon {
      width: 26px; height: 26px;
      border-radius: 6px;
      background: rgba(210, 153, 34, 0.15);
      border: 1px solid rgba(210, 153, 34, 0.35);
      display: flex; align-items: center; justify-content: center;
      color: #d29922;
      flex-shrink: 0;
    }
    .approval-kicker {
      font-size: 10px; font-weight: 700; letter-spacing: 0.6px;
      text-transform: uppercase; color: #d29922;
      margin-bottom: 2px;
    }
    .approval-title { font-size: 12.5px; font-weight: 600; color: var(--fg); }
    .approval-tool-meta {
      display: flex; align-items: center; gap: 6px; margin-top: 6px; flex-wrap: wrap;
    }
    .approval-tool-pill {
      display: inline-flex; align-items: center; gap: 5px;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px; font-weight: 500;
      padding: 3px 8px; border-radius: 4px;
      background: rgba(var(--tint), 0.06); border: 1px solid var(--border);
      color: var(--fg);
    }
    .approval-tool-pill.status-pill {
      font-size: 9.5px;
      font-weight: 700;
      padding: 2px 6px;
      border-radius: 3px;
    }
    .approval-tool-pill.status-pill.orange {
      background: rgba(210, 153, 34, 0.15);
      color: #d29922;
      border-color: rgba(210, 153, 34, 0.35);
    }
    .approval-tool-pill.status-pill.green {
      background: rgba(63, 185, 80, 0.15);
      color: var(--green);
      border-color: rgba(63, 185, 80, 0.35);
    }
    .approval-tool-pill.status-pill.blue {
      background: rgba(56, 139, 253, 0.15);
      color: #58a6ff;
      border-color: rgba(56, 139, 253, 0.35);
    }
    .approval-tool-pill.status-pill.red {
      background: rgba(248, 81, 73, 0.15);
      color: var(--red);
      border-color: rgba(248, 81, 73, 0.35);
    }
    .approval-path {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px; color: var(--muted);
      background: rgba(0,0,0,0.25); border: 1px solid var(--border);
      padding: 3px 7px; border-radius: 4px;
      max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .approval-desc {
      font-size: 11.5px; color: var(--muted); line-height: 1.45; margin: 8px 0 0;
    }
    .approval-args {
      margin-top: 8px; padding: 8px 10px;
      background: rgba(0,0,0,0.25); border: 1px solid var(--border);
      border-radius: 6px; font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px; color: var(--muted);
      max-height: 100px; overflow-y: auto; white-space: pre-wrap; word-break: break-all;
      display: none;
    }
    .approval-card.show-args .approval-args { display: block; }
    .approval-toggle-args {
      margin-top: 6px; font-size: 10.5px; color: var(--accent);
      cursor: pointer; user-select: none; display: inline-flex; align-items: center; gap: 4px;
    }
    .approval-toggle-args:hover { text-decoration: underline; }
    .approval-buttons {
      display: flex;
      gap: 8px;
      margin-top: 12px;
    }

    .btn-approve, .btn-reject {
      padding: 6px 16px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 11.5px;
      font-weight: 600;
      border: 1px solid transparent;
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      transition: all 0.15s ease;
    }

    .btn-approve {
      background: var(--vscode-button-background, #0e639c);
      color: var(--vscode-button-foreground, #ffffff);
    }
    .btn-approve:hover {
      background: var(--vscode-button-hoverBackground, #1177bb);
      box-shadow: 0 2px 10px rgba(0, 127, 212, 0.4);
    }
    .btn-reject {
      background: var(--vscode-button-secondaryBackground, rgba(var(--tint), 0.06));
      color: var(--vscode-button-secondaryForeground, var(--fg));
      border-color: var(--border);
    }
    .btn-reject:hover {
      background: rgba(239, 68, 68, 0.15);
      color: #ef4444;
      border-color: rgba(239, 68, 68, 0.3);
    }
    .btn-ghost {
      margin-left: auto; padding: 6px 10px; font-size: 11px;
      background: transparent; border: 1px solid var(--border);
      color: var(--muted); border-radius: 6px; cursor: pointer;
    }
    .btn-ghost:hover { color: var(--fg); background: rgba(var(--tint), 0.05); }

    /* ─── Image Lightbox Modal Overlay ─────────────────────────────────────── */
    .image-lightbox-overlay {
      position: fixed;
      inset: 0;
      background: rgba(8, 8, 10, 0.88);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      z-index: 1000000;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 18px;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s cubic-bezier(0.16, 1, 0.3, 1);
    }

    .image-lightbox-overlay.open {
      opacity: 1;
      pointer-events: auto;
    }

    .image-lightbox-overlay:focus { outline: none; }

    .image-lightbox-header {
      position: absolute;
      top: 16px;
      left: 20px;
      right: 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      z-index: 1000002;
      pointer-events: auto;
    }

    .image-lightbox-title {
      font-size: 13px;
      font-weight: 600;
      color: #f4f4f5;
      background: rgba(20, 20, 24, 0.85);
      padding: 5px 12px;
      border-radius: 6px;
      border: 1px solid rgba(var(--tint), 0.12);
      letter-spacing: -0.1px;
    }

    .image-lightbox-close {
      background: rgba(20, 20, 24, 0.85);
      border: 1px solid rgba(var(--tint), 0.18);
      color: #f4f4f5;
      border-radius: 50%;
      width: 32px;
      height: 32px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 20px;
      cursor: pointer;
      transition: background 0.15s ease, transform 0.15s ease, color 0.15s ease, border-color 0.15s ease;
      line-height: 1;
    }

    .image-lightbox-close:hover {
      background: rgba(239, 68, 68, 0.25);
      border-color: #ef4444;
      color: #ef4444;
      transform: scale(1.1);
    }

    .image-lightbox-container {
      position: relative;
      max-width: 92vw;
      max-height: 85vh;
      display: flex;
      align-items: center;
      justify-content: center;
      transform: scale(0.95);
      transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1);
      cursor: zoom-out;
    }

    .image-lightbox-overlay.open .image-lightbox-container {
      transform: scale(1);
    }

    .image-lightbox-img {
      max-width: 100%;
      max-height: 85vh;
      object-fit: contain;
      border-radius: 10px;
      border: 1px solid rgba(var(--tint), 0.14);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.9), 0 4px 16px rgba(0, 0, 0, 0.5);
    }

    .image-lightbox-heading {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .image-lightbox-counter {
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      color: #d4d4d8;
      background: rgba(20, 20, 24, 0.85);
      padding: 5px 10px;
      border-radius: 6px;
      border: 1px solid rgba(var(--tint), 0.12);
    }

    .image-lightbox-nav {
      position: absolute;
      top: 50%;
      transform: translateY(-50%);
      width: 38px;
      height: 38px;
      border-radius: 50%;
      background: rgba(20, 20, 24, 0.85);
      border: 1px solid rgba(var(--tint), 0.18);
      color: #f4f4f5;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      z-index: 1000002;
      transition: background 0.15s ease, border-color 0.15s ease;
    }

    .image-lightbox-nav.prev { left: 14px; }
    .image-lightbox-nav.next { right: 14px; }
    .image-lightbox-nav[hidden] { display: none; }
    .image-lightbox-overlay.has-nav .image-lightbox-container { max-width: calc(100vw - 112px); }

    .image-lightbox-nav:hover {
      background: rgba(45, 45, 50, 0.95);
      border-color: var(--accent);
    }

    .image-lightbox-nav:focus-visible,
    .image-lightbox-close:focus-visible {
      outline: 2px solid var(--vscode-focusBorder, var(--accent));
      outline-offset: 2px;
    }

    /* Prompt Queue */
    .queue-container {
      display: flex;
      flex-direction: column;
      gap: 3px;
      padding: 8px 10px 6px;
      background: transparent;
      border-top: 1px solid var(--border);
      width: calc(100% - 20px);
      max-width: var(--chat-max-width, 860px);
      margin: 0 auto;
      box-sizing: border-box;
    }

    .queue-chip {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 28px;
      font-size: 12px;
      color: var(--text);
      padding: 2px 4px;
      border-radius: 6px;
      min-width: 0;
    }
    .queue-chip:hover { background: var(--vscode-list-hoverBackground, rgba(127, 127, 127, 0.08)); }
    .queue-header { display: flex; align-items: center; justify-content: space-between; min-height: 22px; padding: 0 4px; font-size: 11px; color: var(--muted); }
    .queue-count { margin-left: 4px; opacity: 0.7; font-variant-numeric: tabular-nums; }
    .queue-items { max-height: 156px; overflow-y: auto; }
    .queue-index { width: 14px; flex: 0 0 14px; text-align: center; font-size: 10px; color: var(--muted); opacity: 0.7; font-variant-numeric: tabular-nums; }
    .queue-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .queue-attachment, .queue-status { flex: 0 0 auto; font-size: 10px; color: var(--muted); white-space: nowrap; }
    .queue-status { color: var(--vscode-textLink-foreground, var(--muted)); }
    .queue-actions { display: flex; flex: 0 0 auto; gap: 2px; }
    .queue-action, .queue-resume { display: inline-flex; align-items: center; justify-content: center; padding: 0; border: none; border-radius: 5px; background: transparent; color: var(--muted); cursor: pointer; }
    .queue-action { width: 24px; height: 24px; }
    .queue-action svg { width: 14px; height: 14px; pointer-events: none; }
    .queue-action:hover, .queue-resume:hover { color: var(--text); background: var(--vscode-toolbar-hoverBackground, rgba(127, 127, 127, 0.12)); }
    .queue-remove:hover { color: var(--vscode-errorForeground, #e36b6b); }
    .queue-action:focus-visible, .queue-resume:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
    .queue-action:disabled { cursor: default; opacity: 0.45; background: transparent; }
    .queue-resume { gap: 4px; padding: 3px 5px; font-size: 11px; }
    .queue-resume svg { width: 12px; height: 12px; }

    /* ─── Animated Pixel-Art Mascot Companion ("Andro-Pet") ─────────────── */
    .chat-mascot-home-slot {
      position: absolute;
      top: -24px;
      left: 20px;
      width: 32px;
      height: 32px;
      z-index: 120;
      pointer-events: none;
    }

    .assistant-mascot-perch {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 32px;
      height: 32px;
      margin-left: 8px;
      vertical-align: middle;
      pointer-events: auto;
    }
    .assistant-mascot-perch:empty {
      display: none;
    }

    .tool-sequence-wrap {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      width: 100%;
      align-self: stretch;
      max-width: 100%;
      box-sizing: border-box;
      margin: 6px 0;
      position: relative;
    }
    .tool-sequence-wrap .tool-sequence {
      flex: 1;
      width: 100%;
      align-self: stretch;
      min-width: 0;
      margin: 0;
    }
    .tool-seq-mascot-perch {
      width: 34px;
      min-width: 34px;
      height: 34px;
      flex-shrink: 0;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      position: sticky;
      top: 12px;
      z-index: 15;
      padding-top: 2px;
      pointer-events: auto;
    }
    .tool-seq-mascot-perch:empty {
      display: none;
    }

    /* Playful Roamer Additional Perches */
    .profile-mascot-perch {
      display: inline-flex;
      position: absolute;
      top: -26px;
      left: 6px;
      width: 32px;
      height: 32px;
      pointer-events: auto;
      z-index: 125;
    }
    .profile-mascot-perch:empty {
      display: none;
    }

    .top-header-mascot-perch {
      position: absolute;
      top: 8px;
      right: 36px;
      width: 32px;
      height: 32px;
      z-index: 130;
      pointer-events: auto;
    }
    .top-header-mascot-perch:empty {
      display: none;
    }

    .edge-mascot-perch {
      position: absolute;
      top: 38%;
      right: -14px;
      width: 32px;
      height: 32px;
      z-index: 130;
      pointer-events: auto;
    }
    .edge-mascot-perch:empty {
      display: none;
    }

    .chat-mascot {
      position: relative;
      width: 32px;
      height: 32px;
      z-index: 120;
      cursor: pointer;
      user-select: none;
      pointer-events: auto;
      transform-origin: bottom center;
      outline: none;
      display: inline-block;
    }
    .chat-mascot.is-jumping {
      z-index: 999;
      pointer-events: none;
    }
    .chat-mascot:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
      border-radius: 4px;
    }
    .chat-mascot.hidden {
      display: none !important;
    }

    /* Pixel art SVG rendering */
    .mascot-svg {
      width: 32px;
      height: 32px;
      image-rendering: pixelated;
      shape-rendering: crispEdges;
      transition: transform 0.2s ease;
    }

    /* Idle Breathing & Bobbing (idle-only: every active state owns its own animation) */
    .chat-mascot:not(.is-jumping):not(.is-walking):not(.is-flying):not(.is-dragging):not(.is-grabbed):not(.is-landing):not(.is-crouch):not(.is-dizzy):not(.is-zooming) .mascot-svg {
      animation: mascotBreathe 3s ease-in-out infinite alternate;
    }
    @keyframes mascotBreathe {
      0% { transform: scale(1, 1); }
      100% { transform: scale(1.04, 0.96) translateY(0.5px); }
    }

    /* Blinking Eyes */
    .chat-mascot .mascot-eyes {
      transform-origin: 15px 19px;
      animation: mascotBlink 4.5s ease-in-out infinite;
    }
    @keyframes mascotBlink {
      0%, 94%, 100% { transform: scaleY(1); }
      96%, 98% { transform: scaleY(0.1); }
    }

    /* Looking down when user is typing in prompt */
    .chat-mascot.looking-down .mascot-svg {
      transform: translateY(1.5px) rotate(-3deg);
    }
    .chat-mascot.looking-down .mascot-eyes {
      transform: translateY(1.5px);
      animation: none;
    }

    /* Antennae gentle sway */
    /* Static glow + opacity pulse: animating filter re-rasterised the glow every frame while idle. */
    .chat-mascot .antenna-bulb {
      fill: #7dd3fc;
      filter: drop-shadow(0 0 2px #06b6d4);
      animation: antennaPulse 2s ease-in-out infinite alternate;
    }
    @keyframes antennaPulse {
      0% { opacity: 0.7; }
      100% { opacity: 1; }
    }

    /* Working / Generating state */
    .chat-mascot.is-working .mascot-svg {
      animation: mascotWorking 0.6s ease-in-out infinite alternate;
    }
    @keyframes mascotWorking {
      0% { transform: translateY(0) rotate(-2deg); }
      100% { transform: translateY(-3px) rotate(2deg); }
    }
    .chat-mascot.is-working .antenna-bulb {
      fill: #22d3ee;
      filter: drop-shadow(0 0 6px #06b6d4);
    }

    /* Jumping Animation */
    .chat-mascot.is-jumping .mascot-svg {
      animation: mascotHopArc 0.45s cubic-bezier(0.34, 1.56, 0.64, 1);
    }
    @keyframes mascotHopArc {
      0% { transform: scale(1, 1); }
      25% { transform: scale(1.15, 0.85) translateY(2px); }
      60% { transform: scale(0.88, 1.15) translateY(-8px); }
      85% { transform: scale(1.1, 0.9) translateY(1px); }
      100% { transform: scale(1, 1); }
    }

    /* Interactive Click Bounce */
    .chat-mascot.is-petted .mascot-svg {
      animation: mascotPetted 0.5s cubic-bezier(0.34, 1.56, 0.64, 1);
    }
    @keyframes mascotPetted {
      0% { transform: scale(1, 1); }
      30% { transform: scale(1.25, 0.75) translateY(3px); }
      60% { transform: scale(0.85, 1.2) translateY(-14px) rotate(5deg); }
      80% { transform: scale(1.1, 0.9) translateY(2px) rotate(-2deg); }
      100% { transform: scale(1, 1); }
    }

    /* Celebration Spin */
    .chat-mascot.is-celebrating .mascot-svg {
      animation: mascotCelebrate 0.8s cubic-bezier(0.34, 1.56, 0.64, 1);
    }
    @keyframes mascotCelebrate {
      0% { transform: scale(1, 1) translateY(0); }
      30% { transform: scale(0.9, 1.2) translateY(-18px) rotate(180deg); }
      70% { transform: scale(1.1, 0.9) translateY(-6px) rotate(360deg); }
      100% { transform: scale(1, 1) translateY(0) rotate(360deg); }
    }

    /* Subtle Idle Walking along prompt box */
    .chat-mascot.is-walking .mascot-svg {
      animation: mascotWaddle 0.25s linear infinite alternate;
    }
    @keyframes mascotWaddle {
      0% { transform: rotate(-5deg) translateY(-1px); }
      100% { transform: rotate(5deg) translateY(-1px); }
    }

    /* Peeking State (Screen Edge Peek) */
    .chat-mascot.is-peeking .mascot-svg {
      transform: translateX(10px) rotate(-10deg);
      animation: mascotPeekWiggle 2.5s ease-in-out infinite alternate;
    }
    @keyframes mascotPeekWiggle {
      0% { transform: translateX(10px) rotate(-12deg); }
      50% { transform: translateX(4px) rotate(-4deg); }
      100% { transform: translateX(14px) rotate(-14deg); }
    }

    /* Catnap Sleeping State */
    .chat-mascot.is-sleeping .mascot-svg {
      animation: mascotSleep 3.5s ease-in-out infinite alternate;
      filter: brightness(0.85);
    }
    .chat-mascot.is-sleeping .mascot-eyes {
      transform: scaleY(0.15) translateY(10px);
      animation: none !important;
    }
    .chat-mascot.is-sleeping .antenna-bulb {
      animation: none !important;
      fill: #0284c7 !important;
      filter: none !important;
    }
    @keyframes mascotSleep {
      0% { transform: scale(1, 0.96) translateY(2px); }
      100% { transform: scale(1.04, 0.92) translateY(3px); }
    }

    /* Floating Thought / Reaction Bubble */
    .mascot-bubble {
      position: absolute;
      bottom: calc(100% + 4px);
      left: 50%;
      transform: translateX(-50%);
      background: rgba(15, 23, 42, 0.92);
      border: 1px solid rgba(56, 189, 248, 0.35);
      border-radius: 8px;
      padding: 2px 7px;
      font-size: 11px;
      color: #e0f2fe;
      white-space: nowrap;
      pointer-events: none;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
      display: flex;
      align-items: center;
      gap: 4px;
      animation: mascotBubblePop 0.2s cubic-bezier(0.16, 1, 0.3, 1);
      z-index: 130;
    }
    .mascot-bubble::after {
      content: '';
      position: absolute;
      top: 100%;
      left: 50%;
      transform: translateX(-50%);
      border: 4px solid transparent;
      border-top-color: rgba(15, 23, 42, 0.92);
    }
    @keyframes mascotBubblePop {
      0% { opacity: 0; transform: translateX(-50%) scale(0.7) translateY(4px); }
      100% { opacity: 1; transform: translateX(-50%) scale(1) translateY(0); }
    }
    /* ── Playful Drag, Throw, Bounce & Jump Physics ("Andro-Pet Playground") ─── */
    .mascot-drag-layer {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      overflow: hidden;
      pointer-events: none;
      z-index: 3000;
    }
    .mascot-drag-layer .chat-mascot {
      position: absolute;
      left: 0;
      top: 0;
      pointer-events: auto;
    }
    /* Promote the pet to its own compositor layer only while it is actually moving. */
    .chat-mascot.is-dragging,
    .chat-mascot.is-flying {
      will-change: transform;
    }

    .chat-mascot {
      touch-action: none;
      -webkit-user-drag: none;
      cursor: grab;
    }
    .chat-mascot.is-grabbed,
    .chat-mascot.is-dragging { cursor: grabbing; }

    /* Grabbed: lifted off the prompt ledge, wide eyes, dangling antennae */
    .chat-mascot.is-grabbed .mascot-svg {
      animation: mascotHangWobble 0.9s ease-in-out infinite alternate;
    }
    @keyframes mascotHangWobble {
      0% { transform: rotate(-5deg) scale(1.06, 0.97); }
      100% { transform: rotate(5deg) scale(1.06, 0.97); }
    }
    .chat-mascot.is-grabbed .mascot-eyes {
      transform: scaleY(1.3);
      animation: none;
    }
    .chat-mascot.is-grabbed .mascot-antennae {
      transform-origin: 16px 10px;
      animation: antennaDangle 1.1s ease-in-out infinite alternate;
    }
    @keyframes antennaDangle {
      0% { transform: rotate(-7deg); }
      100% { transform: rotate(7deg); }
    }

    /* Carried: squirms in the hand, smear squash while swung around */
    .chat-mascot.is-dragging .mascot-svg {
      animation: mascotCarrySmear 0.5s ease-in-out infinite alternate;
    }
    @keyframes mascotCarrySmear {
      0% { transform: scale(0.94, 1.08) rotate(-2deg); }
      100% { transform: scale(1.06, 0.94) rotate(2deg); }
    }

    /* Airborne: rotation and stretch are driven inline by the physics loop */
    .chat-mascot.is-flying .mascot-svg { animation: none; }

    /* In-Air Falling: surprised squirm, wide eyes, streaming antennae */
    .chat-mascot.is-falling .mascot-svg {
      animation: mascotFallSquirm 0.28s ease-in-out infinite alternate;
    }
    @keyframes mascotFallSquirm {
      0% { transform: scale(0.9, 1.14) rotate(-3deg); }
      100% { transform: scale(1.08, 0.94) rotate(3deg); }
    }
    .chat-mascot.is-falling .mascot-eyes {
      transform: scaleY(1.35) translateY(1px);
    }
    .chat-mascot.is-falling .mascot-antennae {
      transform-origin: 16px 10px;
      animation: mascotAntennaStream 0.25s ease-in-out infinite alternate;
    }
    @keyframes mascotAntennaStream {
      0% { transform: rotate(-12deg) translateY(-2px); }
      100% { transform: rotate(12deg) translateY(-2px); }
    }

    /* Bouncing: snappy squash & stretch rebound */
    .chat-mascot.is-bouncing .mascot-svg {
      animation: mascotBounceSquish 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
    }
    @keyframes mascotBounceSquish {
      0% { transform: scale(1.38, 0.62) translateY(2px); }
      35% { transform: scale(0.85, 1.25) translateY(-3px); }
      70% { transform: scale(1.1, 0.94) translateY(0); }
      100% { transform: scale(1, 1) translateY(0); }
    }

    /* Impact squash & stretch */
    .chat-mascot.is-landing .mascot-svg {
      animation: mascotLandSquash 0.26s cubic-bezier(0.22, 1.4, 0.36, 1);
    }
    @keyframes mascotLandSquash {
      0% { transform: scale(1.42, 0.58) translateY(3px); }
      45% { transform: scale(0.86, 1.2) translateY(-2px); }
      80% { transform: scale(1.06, 0.96) translateY(0); }
      100% { transform: scale(1, 1) translateY(0); }
    }

    /* Crouch anticipation before a jump */
    .chat-mascot.is-crouch .mascot-svg {
      transform-origin: bottom center;
      animation: mascotCrouch 0.14s ease-out;
    }
    @keyframes mascotCrouch {
      0% { transform: scale(1, 1); }
      100% { transform: scale(1.16, 0.72) translateY(4px); }
    }

    /* Dizzy stars after a hard impact */
    .chat-mascot.is-dizzy .mascot-svg {
      animation: mascotDizzySpin 0.9s ease-in-out 2;
    }
    .chat-mascot.is-dizzy .mascot-eyes {
      opacity: 0;
      animation: none;
    }
    .chat-mascot .mascot-xeyes {
      opacity: 0;
      transition: opacity 0.08s linear;
    }
    .chat-mascot.is-dizzy .mascot-xeyes { opacity: 1; }
    @keyframes mascotDizzySpin {
      0% { transform: rotate(0deg) scale(1, 1); }
      20% { transform: rotate(-16deg) scale(1.08, 0.94); }
      50% { transform: rotate(14deg) scale(0.96, 1.05); }
      80% { transform: rotate(-8deg) scale(1.04, 0.98); }
      100% { transform: rotate(0deg) scale(1, 1); }
    }

    /* Zoomies trick dash */
    .chat-mascot.is-zooming .mascot-svg {
      animation: mascotZoomies 0.36s linear infinite;
    }
    @keyframes mascotZoomies {
      0% { transform: rotate(0deg) scale(1, 1) translateY(0); }
      25% { transform: rotate(14deg) scale(1.1, 0.9) translateY(-2px); }
      50% { transform: rotate(0deg) scale(0.94, 1.06) translateY(1px); }
      75% { transform: rotate(-14deg) scale(1.1, 0.9) translateY(-2px); }
      100% { transform: rotate(0deg) scale(1, 1) translateY(0); }
    }

    /* Resting where it landed, until the auto-toddle-home kicks in */
    .chat-mascot.is-resting .mascot-svg {
      animation: mascotBreathe 2.4s ease-in-out infinite alternate;
    }

    /* Impact dust puff & reaction particles (pooled, auto-removed) */
    .mascot-particle {
      position: absolute;
      width: 3px;
      height: 3px;
      border-radius: 1px;
      pointer-events: none;
      will-change: transform, opacity;
    }
    .mascot-particle.dust {
      background: var(--muted, #94a3b8);
      animation: mascotDustPuff 0.5s ease-out forwards;
    }
    .mascot-particle.sparkle {
      background: #7dd3fc;
      box-shadow: 0 0 4px rgba(125, 211, 252, 0.85);
      animation: mascotSparklePop 0.55s ease-out forwards;
    }
    .mascot-particle.heart {
      background: #f472b6;
      box-shadow: 0 0 4px rgba(244, 114, 182, 0.7);
      animation: mascotHeartFloat 0.85s ease-out forwards;
    }
    .mascot-particle.star {
      background: #fbbf24;
      box-shadow: 0 0 4px rgba(251, 191, 36, 0.75);
      animation: mascotStarTwinkle 0.7s ease-out forwards;
    }
    @keyframes mascotDustPuff {
      0% { opacity: 0.75; transform: translate(0, 0) scale(1); }
      100% { opacity: 0; transform: translate(var(--px, 0px), var(--py, -6px)) scale(0.4); }
    }
    @keyframes mascotSparklePop {
      0% { opacity: 0.95; transform: translate(0, 0) scale(0.6); }
      100% { opacity: 0; transform: translate(var(--px, 0px), var(--py, -10px)) scale(1.25); }
    }
    @keyframes mascotHeartFloat {
      0% { opacity: 0.95; transform: translate(0, 0) scale(0.8); }
      100% { opacity: 0; transform: translate(var(--px, 0px), var(--py, -18px)) scale(1.2); }
    }
    @keyframes mascotStarTwinkle {
      0% { opacity: 1; transform: translate(0, 0) rotate(0deg) scale(1); }
      100% { opacity: 0; transform: translate(var(--px, 0px), var(--py, -14px)) rotate(90deg) scale(0.5); }
    }

    @media (prefers-reduced-motion: reduce) {
      .chat-mascot:not(.is-jumping):not(.is-walking) .mascot-svg,
      .chat-mascot .mascot-eyes,
      .chat-mascot.is-working .mascot-svg,
      .chat-mascot.is-jumping .mascot-svg,
      .chat-mascot.is-petted .mascot-svg,
      .chat-mascot.is-celebrating .mascot-svg,
      .chat-mascot.is-walking .mascot-svg,
      .chat-mascot.is-resting .mascot-svg,
      .chat-mascot.is-grabbed .mascot-svg,
      .chat-mascot.is-grabbed .mascot-eyes,
      .chat-mascot.is-grabbed .mascot-antennae,
      .chat-mascot.is-dragging .mascot-svg,
      .chat-mascot.is-falling .mascot-svg,
      .chat-mascot.is-falling .mascot-antennae,
      .chat-mascot.is-bouncing .mascot-svg,
      .chat-mascot.is-landing .mascot-svg,
      .chat-mascot.is-crouch .mascot-svg,
      .chat-mascot.is-dizzy .mascot-svg,
      .chat-mascot.is-zooming .mascot-svg {
        animation: none !important;
      }
      .mascot-particle {
        display: none !important;
      }
    }

    /* Input Section (Codex-style prompt card) */
    .input-section {
      padding: 8px 10px 6px 10px;
      background: var(--bg);
      display: flex;
      flex-direction: column;
      gap: 6px;
      flex-shrink: 0;
      position: relative;
    }

    /* Slash Command & Mention Palette Overlay */
    .slash-palette {
      position: absolute;
      bottom: calc(100% - 2px);
      left: 12px;
      right: 12px;
      background: var(--vscode-editorWidget-background, var(--card-bg));
      border: 1px solid var(--vscode-widget-border, var(--border));
      border-radius: var(--radius, 6px);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4), 0 2px 8px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.25));
      z-index: 250;
      max-height: 280px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
    }
    .slash-palette-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 10px;
      font-size: 11px;
      font-weight: 600;
      color: var(--vscode-descriptionForeground, var(--muted));
      border-bottom: 1px solid var(--vscode-widget-border, var(--border));
      background: var(--vscode-editorWidget-headerBackground, rgba(var(--tint), 0.02));
    }
    .palette-close-btn {
      background: transparent;
      border: none;
      color: var(--vscode-descriptionForeground, var(--muted));
      cursor: pointer;
      width: 20px;
      height: 20px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: var(--radius, 3px);
      transition: all 0.12s ease;
      padding: 0;
    }
    .palette-close-btn:hover {
      color: var(--vscode-foreground, var(--fg));
      background: var(--vscode-toolbar-hoverBackground, rgba(var(--tint), 0.08));
    }
    .skills-card-close-btn {
      background: transparent;
      border: none;
      color: var(--vscode-descriptionForeground, var(--muted));
      transition: all 0.12s ease;
    }
    .skills-card-close-btn:hover {
      color: var(--vscode-foreground, var(--fg));
      background: var(--vscode-toolbar-hoverBackground, rgba(var(--tint), 0.08));
    }
    .slash-palette-list {
      display: flex;
      flex-direction: column;
      padding: 4px;
      gap: 1px;
    }
    .slash-item {
      display: flex;
      align-items: center;
      justify-content: flex-start;
      gap: 16px;
      padding: 6px 10px;
      border-radius: var(--radius, 4px);
      cursor: pointer;
      font-size: 12px;
      color: var(--vscode-foreground, var(--fg));
      transition: background 0.1s ease;
    }
    .slash-item:hover {
      background: var(--vscode-list-hoverBackground, rgba(var(--tint), 0.06));
    }
    .slash-item.mention-empty {
      justify-content: space-between;
      cursor: default;
    }
    .slash-item.mention-empty:hover {
      background: transparent;
    }
    .slash-item.active {
      background: var(--vscode-list-activeSelectionBackground, rgba(var(--tint), 0.12));
      color: var(--vscode-list-activeSelectionForeground, var(--fg));
    }
    .slash-cmd {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
      font-weight: 600;
      color: var(--vscode-symbolIcon-functionForeground, var(--accent, #38bdf8));
      min-width: 96px;
      flex-shrink: 0;
    }
    .slash-item.active .slash-cmd {
      color: var(--vscode-list-activeSelectionForeground, var(--vscode-symbolIcon-functionForeground, #38bdf8));
    }
    .slash-desc {
      color: var(--vscode-descriptionForeground, var(--muted));
      font-size: 11.5px;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
    }
    .slash-item.active .slash-desc {
      color: var(--vscode-list-activeSelectionForeground, var(--vscode-descriptionForeground, var(--muted)));
      opacity: 0.85;
    }

    /* Skills & Command In-Chat Panel Cards */
    .skills-card,
    .help-card,
    .about-card {
      width: 100%;
      background: var(--vscode-editorWidget-background, var(--card-bg));
      border: 1px solid var(--vscode-widget-border, var(--border));
      border-radius: var(--radius, 4px);
      padding: 12px;
      margin: 8px 0;
      font-size: 12px;
      box-sizing: border-box;
      animation: errorCardFadeIn 0.15s ease-out;
    }
    .skills-card-header,
    .help-card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 8px;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--vscode-widget-border, var(--border));
    }
    .skills-card-title,
    .help-card-title {
      display: flex;
      align-items: center;
      gap: 6px;
      font-weight: 600;
      color: var(--fg);
      font-size: 12px;
    }
    .skill-item-row,
    .help-item-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 8px;
      border-radius: var(--radius, 4px);
      transition: background 0.12s;
      cursor: pointer;
    }
    .skill-item-row:hover,
    .help-item-row:hover {
      background: rgba(var(--tint), 0.05);
    }
    .skill-item-tag {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      font-weight: 600;
      color: var(--vscode-symbolIcon-functionForeground, var(--accent, #007fd4));
      background: rgba(var(--tint), 0.04);
      border: 1px solid var(--border, rgba(var(--tint), 0.08));
      border-radius: 3px;
      padding: 1px 5px;
    }
    .help-item-tag {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      font-weight: 600;
      color: var(--accent, #007fd4);
      background: rgba(var(--tint), 0.04);
      border: 1px solid var(--border, rgba(var(--tint), 0.08));
      border-radius: 3px;
      padding: 1px 5px;
    }
    .btn-card-action {
      background: var(--vscode-button-secondaryBackground, rgba(var(--tint), 0.05));
      color: var(--vscode-button-secondaryForeground, var(--fg, #e4e4e7));
      border: 1px solid var(--vscode-button-secondaryBorder, var(--border, rgba(var(--tint), 0.1)));
      border-radius: var(--radius, 4px);
      padding: 2px 8px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.12s;
      font-family: inherit;
    }
    .btn-card-action:hover {
      background: var(--vscode-button-secondaryHoverBackground, rgba(var(--tint), 0.09));
      color: var(--fg, #ffffff);
    }

    /* ─── Composer Container & Centered Input Bar ────────────────────────── */
    .composer-container {
      position: relative;
      width: 100%;
      max-width: var(--chat-max-width, 860px);
      margin: 0 auto;
      padding: 0px;
      box-sizing: border-box;
      flex-shrink: 0;
    }

    .scheduled-run-notice {
      margin: 0 0 6px 0;
      padding: 6px 10px;
      font-size: 11.5px;
      line-height: 1.4;
      color: var(--vscode-descriptionForeground);
      border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.35));
      border-radius: 6px;
    }
    .scheduled-run-notice.running {
      color: var(--vscode-foreground);
      border-color: var(--vscode-focusBorder);
    }
    .prompt-box {
      position: relative;
      background: rgba(var(--tint), 0.035);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      border: 1px solid rgba(var(--tint), 0.08);
      border-radius: 12px;
      padding: 8px 10px 8px 10px;
      display: flex;
      margin: 0;
      box-sizing: border-box;
      flex-direction: column;
      box-shadow: 0 -3px 12px rgba(0, 0, 0, 0.22);
      transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }

    .prompt-box:focus-within {
      border-color: rgba(var(--tint), 0.18);
      box-shadow: 0 -3px 12px rgba(0, 0, 0, 0.22), 0 0 0 1px rgba(var(--tint), 0.05);
    }

    /* Ambient Generation Aura */
    .prompt-box.is-generating {
      border-color: rgba(9, 249, 148, 0.40);
      box-shadow: 0 0 24px rgba(9, 249, 148, 0.14), 0 0 42px rgba(56, 189, 248, 0.06), inset 0 0 10px rgba(9, 249, 148, 0.04);
    }

    @media (prefers-reduced-motion: reduce) { .prompt-box.is-generating { animation: none !important; } }
    @keyframes promptAuraGlow {
      0% {
        border-color: rgba(9, 249, 148, 0.25);
        box-shadow: 0 0 8px rgba(9, 249, 148, 0.08), inset 0 0 6px rgba(9, 249, 148, 0.02);
      }
      100% {
        border-color: rgba(9, 249, 148, 0.6);
        box-shadow: 0 0 22px rgba(9, 249, 148, 0.22), 0 0 35px rgba(56, 189, 248, 0.1), inset 0 0 12px rgba(9, 249, 148, 0.06);
      }
    }

    /* ─── Image Attachment Chips in Input Area ──────────────────────────────── */
    .image-attachments-container {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      padding: 4px 0 8px 0;
    }

    .image-attachment-chip {
      position: relative;
      display: inline-flex;
      align-items: center;
      background: rgba(var(--tint), 0.06);
      border: 1px solid rgba(var(--tint), 0.12);
      border-radius: 8px;
      overflow: hidden;
      cursor: zoom-in;
      transition: transform 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
    }

    .image-attachment-chip:hover {
      transform: translateY(-1px);
      border-color: rgba(9, 249, 148, 0.5);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
    }

    .image-attachment-thumb {
      width: 46px;
      height: 46px;
      object-fit: cover;
      display: block;
      transition: opacity 0.15s ease;
    }

    .image-attachment-chip:hover .image-attachment-thumb {
      opacity: 0.9;
    }

    .image-attachment-remove {
      position: absolute;
      top: 3px;
      right: 3px;
      background: rgba(0, 0, 0, 0.85);
      color: #ffffff;
      border: 1px solid rgba(var(--tint), 0.2);
      border-radius: 50%;
      width: 17px;
      height: 17px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 10px;
      line-height: 1;
      cursor: pointer;
      transition: background 0.15s ease, transform 0.15s ease, border-color 0.15s ease;
      z-index: 3;
    }

    .image-attachment-remove:hover {
      background: #ef4444;
      border-color: #ef4444;
      transform: scale(1.12);
    }



    #prompt-input {
      width: 100%;
      background: transparent;
      border: none;
      color: var(--fg);
      font-family: inherit;
      font-size: 13.5px;
      outline: none;
      resize: none;
      min-height: 38px;
      max-height: 160px;
      line-height: 1.5;
      padding: 2px 2px 6px 2px;
    }
    #prompt-input::placeholder {
      color: rgba(var(--tint), 0.35);
    }

    .prompt-box-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-top: 4px;
      padding-top: 2px;
      user-select: none;
    }

    .prompt-left-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
      min-width: 0;
    }
    .prompt-right-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      flex: 1 1 auto;
      min-width: 0;
      justify-content: flex-end;
      overflow: hidden;
    }

    /* Icon button (+ button) */
    .prompt-icon-btn {
      background: transparent;
      border: none;
      color: var(--muted);
      cursor: pointer;
      width: 22px;
      height: 22px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 5px;
      transition: all 0.15s;
    }
    .prompt-icon-btn:hover {
      color: var(--fg);
      background: rgba(var(--tint), 0.08);
    }

    /* Clean Minimal Inline Controls (Cursor & Codex Aesthetics) */
    .prompt-btn,
    .prompt-pill-btn {
      background: transparent;
      border: none;
      color: var(--muted, #8b949e);
      border-radius: 4px;
      font-size: 11.5px;
      padding: 3px 6px;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      z-index: 10;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
      min-width: 0;
      max-width: 100%;
      transition: color 0.15s ease, background 0.15s ease;
      font-family: inherit;
    }
    .prompt-btn:hover,
    .prompt-pill-btn:hover {
      color: var(--fg);
      background: var(--surface-hover);
    }
    .prompt-btn.icon-only,
    .prompt-pill-btn.icon-only {
      padding: 3px 5px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .prompt-btn svg,
    .prompt-pill-btn svg {
      width: 13px;
      height: 13px;
      flex-shrink: 0;
      opacity: 0.8;
      transition: opacity 0.15s ease;
    }
    .prompt-btn:hover svg,
    .prompt-pill-btn:hover svg {
      opacity: 1;
    }
    .prompt-btn .chevron-down,
    .prompt-pill-btn .chevron-down {
      width: 10px;
      height: 10px;
      opacity: 0.6;
      margin-left: 2px;
    }
    .prompt-btn span,
    .prompt-pill-btn span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
      /* overflow:hidden clips glyph descenders unless the line box is tall enough */
      line-height: 16px;
      padding-bottom: 1px;
    }
    #btn-prompt-model { max-width: 180px; }
    #btn-prompt-reasoning { min-width: 58px; justify-content: center; gap: 4px; }
    #btn-prompt-reasoning.active {
      background: var(--surface-active);
      color: var(--fg);
      border-radius: 4px;
    }
    #btn-prompt-reasoning #prompt-reasoning-label { min-width: 24px; text-align: center; }
    #btn-prompt-model { min-width: 0; }
    #prompt-model-label { max-width: 140px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    /* ─── Thinking effort: glyph on the prompt bar and gradient-rail popover ─────── */
    :root {
      --effort-sat: 78%;
      --effort-lum: 64%;
      --effort-bubble-lum: 72%;
      --effort-ink: #101012;
    }
    :root:has(> body.vscode-light), :root:has(> body.vscode-high-contrast-light) {
      --effort-sat: 72%;
      --effort-lum: 40%;
      --effort-bubble-lum: 32%;
      --effort-ink: #ffffff;
    }
    .reasoning-popover,
    #btn-prompt-reasoning {
      --effort-hue: 230;
      --effort-p: 0;
      --effort-c: hsl(var(--effort-hue) var(--effort-sat) var(--effort-lum));
      --effort-bc: hsl(var(--effort-hue) var(--effort-sat) var(--effort-bubble-lum));
    }
    .reasoning-popover.is-off,
    #btn-prompt-reasoning.is-off {
      --effort-c: var(--muted);
      --effort-bc: var(--muted);
    }

    .prompt-btn .effort-glyph {
      display: inline-flex;
      align-items: flex-end;
      gap: 1.5px;
      height: 12px;
      padding-bottom: 0;
      overflow: visible;
      line-height: 0;
      flex: none;
    }
    .effort-glyph i {
      width: 2.5px;
      border-radius: 1px;
      background: rgba(var(--tint), 0.22);
      transition: background 0.15s ease;
    }
    .effort-glyph i:nth-child(1) { height: 4px; }
    .effort-glyph i:nth-child(2) { height: 6.5px; }
    .effort-glyph i:nth-child(3) { height: 9px; }
    .effort-glyph i:nth-child(4) { height: 12px; }
    .effort-glyph[data-lit="1"] i:nth-child(-n + 1),
    .effort-glyph[data-lit="2"] i:nth-child(-n + 2),
    .effort-glyph[data-lit="3"] i:nth-child(-n + 3),
    .effort-glyph[data-lit="4"] i {
      background: var(--effort-c);
    }
    #btn-prompt-reasoning.is-auto .effort-glyph i {
      background: transparent;
      box-shadow: inset 0 0 0 1px rgba(var(--tint), 0.38);
    }
    #btn-prompt-reasoning #prompt-reasoning-label {
      max-width: 16ch;
    }

    .reasoning-popover {
      --effort-thumb: 18px;
      position: absolute;
      bottom: calc(100% + 8px);
      right: 4px;
      width: 320px;
      max-width: calc(100vw - 28px);
      background: var(--vscode-editorWidget-background, rgba(24, 24, 27, 0.96));
      border: 1px solid var(--vscode-widget-border, rgba(var(--tint), 0.12));
      border-radius: 10px;
      padding: 12px 12px 10px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(var(--tint), 0.05);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      z-index: 300;
      display: flex;
      flex-direction: column;
      animation: reasoningPopoverSlideUp 0.14s cubic-bezier(0.16, 1, 0.3, 1);
      user-select: none;
    }

    @keyframes reasoningPopoverSlideUp {
      from {
        opacity: 0;
        transform: translateY(4px) scale(0.98);
      }
      to {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .reasoning-popover { animation: none; }
      .reasoning-popover *, .effort-glyph i { transition: none !important; }
    }

    .reasoning-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 2px;
    }
    .reasoning-title {
      font-size: 11px;
      color: var(--muted);
    }
    .reasoning-auto {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 0;
      border: 0;
      border-radius: 4px;
      background: none;
      color: var(--muted);
      font: inherit;
      font-size: 11.5px;
      cursor: pointer;
    }
    .reasoning-auto:hover,
    .reasoning-auto.on {
      color: var(--fg);
    }
    .reasoning-auto:disabled {
      opacity: 0.45;
      cursor: default;
    }
    .reasoning-auto:focus-visible {
      outline: 1px solid var(--vscode-focusBorder, #007fd4);
      outline-offset: 2px;
    }
    .reasoning-auto-switch {
      position: relative;
      width: 24px;
      height: 14px;
      border-radius: 9999px;
      background: rgba(var(--tint), 0.18);
      transition: background 0.15s ease;
    }
    .reasoning-auto-switch::after {
      content: "";
      position: absolute;
      top: 2px;
      left: 2px;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--fg);
      transition: transform 0.15s ease, background 0.15s ease;
    }
    .reasoning-auto.on .reasoning-auto-switch {
      background: var(--vscode-button-background, #0e639c);
    }
    .reasoning-auto.on .reasoning-auto-switch::after {
      transform: translateX(10px);
      background: var(--vscode-button-foreground, #ffffff);
    }

    .reasoning-slider-container {
      display: flex;
      flex-direction: column;
    }

    .reasoning-slider-track-wrap {
      position: relative;
      height: 60px;
      transition: opacity 0.15s ease;
    }
    .reasoning-slider-track-wrap[hidden],
    .reasoning-slider-labels[hidden] {
      display: none;
    }

    .reasoning-slider-track {
      position: absolute;
      left: calc(var(--effort-thumb) / 2);
      right: calc(var(--effort-thumb) / 2);
      top: 38px;
      height: 6px;
      margin-top: -3px;
      border-radius: 9999px;
      background: rgba(var(--tint), 0.1);
      pointer-events: none;
    }
    .reasoning-slider-fill {
      position: absolute;
      inset: 0;
      border-radius: inherit;
      background: linear-gradient(90deg, hsl(195 var(--effort-sat) var(--effort-lum)), hsl(285 var(--effort-sat) var(--effort-lum)));
      clip-path: inset(0 calc((1 - var(--effort-p)) * 100%) 0 0 round 9999px);
    }

    .reasoning-slider-ticks {
      position: absolute;
      inset: 0;
      pointer-events: none;
    }
    .reasoning-tick-point {
      position: absolute;
      top: 38px;
      left: calc(var(--effort-thumb) / 2 + (100% - var(--effort-thumb)) * var(--x));
      width: 6px;
      height: 6px;
      margin: -3px 0 0 -3px;
      border-radius: 50%;
      background: rgba(var(--tint), 0.3);
    }
    .reasoning-tick-point.lit {
      background: #ffffff;
    }

    .reasoning-bubble {
      position: absolute;
      top: 2px;
      left: calc(var(--effort-thumb) / 2 + (100% - var(--effort-thumb)) * var(--effort-p));
      transform: translateX(calc(var(--effort-p) * -100%));
      padding: 2px 8px;
      border-radius: 6px;
      background: var(--effort-bc);
      color: var(--effort-ink);
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
      pointer-events: none;
    }
    .reasoning-bubble::after {
      content: "";
      position: absolute;
      left: clamp(8px, calc(var(--effort-p) * 100%), calc(100% - 8px));
      bottom: -3px;
      width: 7px;
      height: 7px;
      margin-left: -3.5px;
      transform: rotate(45deg);
      border-radius: 1px;
      background: inherit;
    }

    .reasoning-slider-range {
      position: absolute;
      left: 0;
      top: 38px;
      width: 100%;
      height: var(--effort-thumb);
      margin: calc(var(--effort-thumb) / -2) 0 0;
      padding: 0;
      appearance: none;
      -webkit-appearance: none;
      background: transparent;
      outline: none;
      cursor: pointer;
      z-index: 2;
    }
    .reasoning-slider-range::-webkit-slider-runnable-track {
      height: var(--effort-thumb);
      background: transparent;
    }
    .reasoning-slider-range::-moz-range-track {
      height: var(--effort-thumb);
      background: transparent;
    }
    .reasoning-slider-range::-webkit-slider-thumb {
      -webkit-appearance: none;
      appearance: none;
      box-sizing: border-box;
      width: var(--effort-thumb);
      height: var(--effort-thumb);
      border-radius: 50%;
      background: #ffffff;
      border: 3px solid var(--effort-c);
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);
      cursor: grab;
      transition: transform 0.12s ease;
    }
    .reasoning-slider-range::-moz-range-thumb {
      box-sizing: border-box;
      width: var(--effort-thumb);
      height: var(--effort-thumb);
      border-radius: 50%;
      background: #ffffff;
      border: 3px solid var(--effort-c);
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);
      cursor: grab;
    }
    .reasoning-slider-range:hover::-webkit-slider-thumb {
      transform: scale(1.1);
    }
    .reasoning-slider-range:active::-webkit-slider-thumb {
      cursor: grabbing;
    }
    .reasoning-slider-range:focus-visible::-webkit-slider-thumb {
      outline: 2px solid var(--vscode-focusBorder, #007fd4);
      outline-offset: 2px;
    }
    .reasoning-slider-range:disabled {
      cursor: default;
    }

    .reasoning-slider-labels {
      position: relative;
      height: 16px;
      margin-top: -2px;
      transition: opacity 0.15s ease;
    }
    .reasoning-step-btn {
      position: absolute;
      top: 0;
      left: calc(var(--effort-thumb) / 2 + (100% - var(--effort-thumb)) * var(--x));
      transform: translateX(-50%);
      max-width: 7ch;
      overflow: hidden;
      text-overflow: ellipsis;
      padding: 0;
      border: none;
      background: none;
      color: var(--muted);
      font: inherit;
      font-size: 10px;
      white-space: nowrap;
      cursor: pointer;
    }
    .reasoning-step-btn:hover {
      color: var(--fg);
    }
    .reasoning-step-btn.active {
      color: var(--fg);
      font-weight: 600;
    }
    .reasoning-slider-labels.dense .reasoning-step-btn:not(.at) {
      visibility: hidden;
    }
    .reasoning-popover.is-auto .reasoning-slider-track-wrap,
    .reasoning-popover.is-custom .reasoning-slider-track-wrap {
      opacity: 0.45;
    }

    @media (forced-colors: active) {
      .reasoning-slider-track,
      .reasoning-tick-point,
      .reasoning-auto-switch,
      .effort-glyph i {
        forced-color-adjust: none;
        background: GrayText;
      }
      .reasoning-slider-fill,
      .reasoning-tick-point.lit,
      .reasoning-auto.on .reasoning-auto-switch,
      .effort-glyph[data-lit="1"] i:nth-child(-n + 1),
      .effort-glyph[data-lit="2"] i:nth-child(-n + 2),
      .effort-glyph[data-lit="3"] i:nth-child(-n + 3),
      .effort-glyph[data-lit="4"] i {
        forced-color-adjust: none;
        background: Highlight;
      }
      .reasoning-auto-switch {
        border: 1px solid CanvasText;
      }
      .reasoning-auto-switch::after {
        forced-color-adjust: none;
        background: CanvasText;
      }
      .reasoning-auto.on .reasoning-auto-switch::after {
        background: HighlightText;
      }
      .reasoning-slider-range::-webkit-slider-thumb {
        forced-color-adjust: none;
        background: Canvas;
        border-color: Highlight;
      }
      .reasoning-bubble {
        forced-color-adjust: none;
        background: Highlight;
        color: HighlightText;
      }
    }

    .reasoning-hint {
      margin: 10px 0 0;
      min-height: 16px;
      font-size: 11.5px;
      line-height: 1.4;
      color: var(--muted);
    }

    #reasoning-budget-row:not([hidden]) {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 8px;
      font-size: 11px;
    }
    #reasoning-budget-input {
      min-width: 0;
      width: 110px;
      padding: 4px;
      color: var(--vscode-input-foreground);
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 4px;
    }
    #reasoning-budget-apply {
      padding: 4px 8px;
      color: var(--vscode-button-foreground);
      background: var(--vscode-button-background);
      border: none;
      border-radius: 4px;
      cursor: pointer;
    }

    #btn-prompt-reasoning.is-unsupported {
      opacity: 0.55;
      cursor: not-allowed;
      display: none;
    }

    /* Seamless Permission Mode Indicator (Clean Minimal, Merged with Prompt Bar) */
    /* Seamless Permission Mode Indicator (Clean Minimal, Merged with Prompt Bar) */
    #btn-prompt-mode {
      background: transparent;
      border: none;
      font-weight: 500;
      font-size: 11.5px;
      padding: 3px 6px;
      letter-spacing: 0.2px;
      border-radius: 4px;
      transition: color 0.15s ease, background 0.15s ease;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 3px;
    }
    #btn-prompt-mode .prompt-mode-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      line-height: 1;
    }
    #btn-prompt-mode .prompt-mode-icon svg {
      width: 13px;
      height: 13px;
      stroke-width: 2;
      opacity: 0.88;
      transition: transform 0.15s ease, opacity 0.15s ease;
    }
    #btn-prompt-mode .chevron-down {
      width: 10px;
      height: 10px;
      stroke-width: 2.5;
      opacity: 0.6;
      margin-left: 2px;
      transition: transform 0.15s ease, opacity 0.15s ease;
    }
    #btn-prompt-mode:hover .prompt-mode-icon svg {
      opacity: 1;
      transform: scale(1.08);
    }
    #btn-prompt-mode:hover .chevron-down,
    #btn-prompt-mode.active .chevron-down {
      opacity: 0.95;
    }
    #btn-prompt-mode.active .chevron-down {
      transform: rotate(180deg);
    }
    #btn-prompt-mode:hover,
    #btn-prompt-mode.active {
      background: var(--surface-hover);
    }

    #btn-prompt-mode.mode-safe {
      color: #3fb950;
    }
    #btn-prompt-mode.mode-safe:hover,
    #btn-prompt-mode.mode-safe.active {
      color: #4ade80;
      background: rgba(63, 185, 80, 0.1);
    }

    #btn-prompt-mode.mode-trust {
      color: #58a6ff;
    }
    #btn-prompt-mode.mode-trust:hover,
    #btn-prompt-mode.mode-trust.active {
      color: #79c0ff;
      background: rgba(88, 166, 255, 0.1);
    }

    #btn-prompt-mode.mode-full {
      color: #bc8cff;
    }
    #btn-prompt-mode.mode-full:hover,
    #btn-prompt-mode.mode-full.active {
      color: #d2a8ff;
      background: rgba(188, 140, 255, 0.1);
    }

    #btn-prompt-mode.mode-yolo {
      color: #f0883e;
    }
    #btn-prompt-mode.mode-yolo:hover,
    #btn-prompt-mode.mode-yolo.active {
      color: #ffa657;
      background: rgba(240, 136, 62, 0.1);
    }

    /* ─── Shared Clean Popover Menus (Mode & Profile) ───────────────────────── */
    .menu-popover {
      position: absolute;
      background: var(--popover-bg);
      border: 1px solid var(--popover-border);
      border-radius: 8px;
      padding: 5px;
      color: var(--fg);
      box-shadow: 0 12px 32px var(--popover-shadow), 0 0 0 1px var(--popover-border);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      z-index: 310;
      display: flex;
      flex-direction: column;
      animation: menuPopoverSlideUp 0.14s cubic-bezier(0.16, 1, 0.3, 1);
      user-select: none;
      box-sizing: border-box;
      max-height: calc(100vh - 32px);
      overflow-y: auto;
      overscroll-behavior: contain;
    }

    @keyframes menuPopoverSlideUp {
      from {
        opacity: 0;
        transform: translateY(4px) scale(0.98);
      }
      to {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
    }

    .mode-popover {
      bottom: calc(100% + 8px);
      left: 6px;
      width: 290px;
      max-width: calc(100vw - 24px);
      z-index: 10020;
      background: var(--vscode-editorWidget-background, #202020);
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
    }
    .input-section:has(.mode-popover[style*="display: flex"]) {
      z-index: 10010;
    }
    .mode-popover .menu-popover-item { padding: 8px; }
    .mode-popover .menu-popover-note { padding: 8px; font-size: 10.5px; }
    .menu-docs-link { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; white-space: nowrap; }

    .profile-popover {
      bottom: calc(100% + 8px);
      left: 0;
      width: 280px;
      max-width: calc(100vw - 24px);
    }

    .menu-popover-header {
      font-size: 9.5px;
      font-weight: 600;
      letter-spacing: 0.6px;
      text-transform: uppercase;
      color: var(--fg);
      opacity: 0.6;
      padding: 5px 8px 4px;
      user-select: none;
    }

    .menu-popover-list {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .menu-popover-item {
      display: flex;
      align-items: flex-start;
      gap: 9px;
      padding: 10px 9px;
      border-radius: 5px;
      background: transparent;
      border: none;
      color: var(--vscode-foreground, #e4e4e7);
      text-align: left;
      cursor: pointer;
      font-family: inherit;
      width: 100%;
      box-sizing: border-box;
      transition: background 0.12s ease;
    }

    .menu-popover-item:hover {
      background: var(--surface-hover);
    }
    .menu-popover-item:focus-visible {
      outline: 1px solid var(--vscode-focusBorder, #007fd4);
      outline-offset: -2px;
    }
    .menu-popover-note {
      padding: 9px;
      margin-top: 5px;
      border-top: 1px solid var(--popover-border);
      color: var(--vscode-descriptionForeground, #999);
      font-size: 11px;
      line-height: 1.5;
    }

    .menu-popover-item.active {
      background: var(--surface-active);
    }

    .menu-popover-icon {
      width: 18px;
      height: 18px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      margin-top: 1px;
      color: var(--fg);
      opacity: 0.85;
    }

    .menu-popover-icon svg {
      width: 14px;
      height: 14px;
      stroke-width: 2;
    }

    .menu-popover-icon.mode-safe { color: #3fb950; }
    .menu-popover-icon.mode-trust { color: #58a6ff; }
    .menu-popover-icon.mode-full { color: #bc8cff; }
    .menu-popover-icon.mode-yolo { color: #f0883e; }

    .menu-popover-content {
      display: flex;
      flex-direction: column;
      gap: 2px;
      flex: 1;
      min-width: 0;
    }

    .menu-popover-title-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .menu-popover-title {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--fg);
      line-height: 1.2;
    }

    .menu-popover-tag {
      font-size: 9px;
      font-weight: 500;
      text-transform: uppercase;
      letter-spacing: 0.3px;
      padding: 0 4px;
      border-radius: 3px;
      background: var(--surface-hover);
      color: var(--fg);
      opacity: 0.75;
      line-height: 14px;
    }

    .menu-popover-tag.warn {
      background: rgba(240, 136, 62, 0.14);
      color: var(--vscode-editorWarning-foreground, #b45309);
      opacity: 1;
    }

    .menu-popover-desc {
      font-size: 11.5px;
      color: var(--fg);
      opacity: 0.8;
      line-height: 1.45;
      white-space: normal;
    }

    .menu-popover-check {
      width: 13px;
      height: 13px;
      stroke-width: 2.5;
      color: #38bdf8;
      flex-shrink: 0;
      align-self: center;
      margin-left: 4px;
      opacity: 0;
      transition: opacity 0.12s ease;
    }

    .menu-popover-item.active .menu-popover-check {
      opacity: 1;
    }

    /* ─── Light Theme Adjustments ─────────────────────────────────────────── */
    body.vscode-light .menu-popover-header {
      opacity: 0.75;
    }
    body.vscode-light .menu-popover-title,
    body.vscode-high-contrast .menu-popover-title {
      font-weight: 600;
    }
    body.vscode-light .menu-popover-desc {
      opacity: 0.8;
    }
    body.vscode-light .menu-popover-tag {
      opacity: 0.85;
    }
    body.vscode-light .menu-popover {
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18), 0 0 0 1px var(--popover-border);
    }
    body.vscode-high-contrast .menu-popover {
      border-width: 2px;
      box-shadow: none;
    }
    body.vscode-light .menu-popover-check {
      color: var(--vscode-textLink-foreground, #0a66c2);
    }
    body.vscode-light .menu-popover-icon.mode-safe { color: #1a7f37; }
    body.vscode-light .menu-popover-icon.mode-trust { color: #0a66c2; }
    body.vscode-light .menu-popover-icon.mode-full { color: #7c3aed; }
    body.vscode-light .menu-popover-icon.mode-yolo { color: #b45309; }
    body.vscode-light #btn-prompt-mode.mode-safe { color: #1a7f37; }
    body.vscode-light #btn-prompt-mode.mode-trust { color: #0a66c2; }
    body.vscode-light #btn-prompt-mode.mode-full { color: #7c3aed; }
    body.vscode-light #btn-prompt-mode.mode-yolo { color: #b45309; }
    body.vscode-light .top-bar {
      background: var(--vscode-sideBar-background, #f3f3f3);
    }
    body.vscode-high-contrast .top-bar {
      background: var(--vscode-sideBar-background, transparent);
    }

    .user-attached-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      margin-bottom: 7px;
    }
    .user-file-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      background: rgba(var(--tint), 0.05);
      border: 1px solid rgba(var(--tint), 0.09);
      border-left: 2px solid var(--chip-color, rgba(var(--tint), 0.2));
      color: var(--vscode-foreground, #cdd6f4);
      font-size: 11px;
      font-weight: 500;
      padding: 3px 8px 3px 6px;
      border-radius: 6px;
      user-select: none;
      cursor: pointer;
      transition: background 0.12s ease, border-color 0.12s ease, transform 0.1s ease;
    }
    .user-file-chip:hover {
      background: rgba(var(--tint), 0.09);
      border-color: rgba(var(--tint), 0.18);
      border-left-color: var(--chip-color, rgba(var(--tint), 0.4));
      transform: translateY(-1px);
    }
    .user-file-chip .chip-icon {
      display: inline-flex;
      align-items: center;
      font-size: 13px;
      line-height: 1;
      flex-shrink: 0;
      opacity: 0.9;
    }
    .user-file-chip .chip-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 180px;
      font-family: var(--vscode-editor-font-family, monospace);
    }
    .user-file-chip .chip-line {
      opacity: 0.5;
      font-size: 10px;
      font-family: var(--vscode-editor-font-family, monospace);
    }

    /* Attached Files Bar (inside prompt box) */
    .drag-dropped-files-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 4px 8px;
      max-height: 80px;
      overflow-y: auto;
      border-bottom: 1px solid rgba(var(--tint), 0.05);
      margin-bottom: 2px;
    }
    .attached-files-list {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      flex: 1 1 auto;
      min-width: 0;
    }
    .dropped-file-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: rgba(var(--tint), 0.04);
      border: 1px solid rgba(var(--tint), 0.08);
      color: var(--vscode-foreground, #cdd6f4);
      font-size: 11px;
      padding: 2px 4px 2px 6px;
      border-radius: 6px;
      cursor: pointer;
      user-select: none;
      transition: background 0.12s ease, border-color 0.12s ease, transform 0.1s ease;
      max-width: 200px;
    }
    .dropped-file-chip:hover {
      background: rgba(var(--tint), 0.08);
      border-color: rgba(var(--tint), 0.18);
      transform: translateY(-1px);
    }
    .dropped-file-chip .chip-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      line-height: 1;
      flex-shrink: 0;
      opacity: 0.9;
    }
    .dropped-file-chip .chip-name {
      font-size: 11px;
      font-family: var(--vscode-editor-font-family, monospace);
      max-width: 130px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--vscode-foreground, #cdd6f4);
    }
    .dropped-file-chip .chip-remove-btn {
      background: transparent;
      border: none;
      color: rgba(var(--tint), 0.3);
      cursor: pointer;
      padding: 1px 3px;
      margin-left: 1px;
      border-radius: 4px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 10px;
      line-height: 1;
      flex-shrink: 0;
      transition: color 0.12s, background 0.12s;
    }
    .dropped-file-chip .chip-remove-btn:hover {
      color: #ef4444;
      background: rgba(239, 68, 68, 0.12);
    }
    .attached-files-clear-btn {
      background: transparent;
      border: none;
      color: rgba(var(--tint), 0.3);
      font-size: 10.5px;
      cursor: pointer;
      padding: 2px 6px;
      border-radius: 4px;
      white-space: nowrap;
      flex-shrink: 0;
      transition: color 0.12s, background 0.12s;
    }
    .attached-files-clear-btn:hover {
      color: #ef4444;
      background: rgba(239, 68, 68, 0.08);
    }

    /* Ollama Auto-Detected Banner */
    .ollama-detected-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      background: linear-gradient(135deg, rgba(16, 185, 129, 0.12), rgba(6, 182, 212, 0.12));
      border: 1px solid rgba(16, 185, 129, 0.3);
      color: #34d399;
      font-size: 11.5px;
      padding: 8px 12px;
      border-radius: 8px;
      margin: 8px 10px 4px 10px;
    }
    .ollama-detected-banner strong {
      color: #6ee7b7;
    }
    .ollama-detected-banner .banner-dismiss {
      background: transparent;
      border: none;
      color: var(--muted);
      cursor: pointer;
      font-size: 14px;
      padding: 0 4px;
    }
    .ollama-detected-banner .banner-dismiss:hover {
      color: var(--fg);
    }

    .key-required-note {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 6px 10px;
      margin: 0 0 6px 0;
      padding: 7px 10px;
      font-size: 11.5px;
      line-height: 1.4;
      color: var(--vscode-foreground);
      background: rgba(210, 153, 34, 0.08);
      border: 1px solid rgba(210, 153, 34, 0.35);
      border-radius: 6px;
    }
    .key-required-actions {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .key-required-btn {
      font: inherit;
      font-size: 11px;
      padding: 3px 8px;
      border-radius: 4px;
      cursor: pointer;
      color: var(--vscode-button-secondaryForeground, var(--fg));
      background: var(--vscode-button-secondaryBackground, rgba(var(--tint), 0.08));
      border: 1px solid rgba(var(--tint), 0.12);
    }
    .key-required-btn:hover {
      background: var(--vscode-button-secondaryHoverBackground, rgba(var(--tint), 0.14));
    }
    .key-required-note .banner-dismiss {
      background: transparent;
      border: none;
      color: var(--muted);
      cursor: pointer;
      font-size: 14px;
      padding: 0 4px;
    }
    .key-required-note .banner-dismiss:hover {
      color: var(--fg);
    }

    /* Send & Cancel Circular Buttons */
    .codex-send-btn {
      width: 24px;
      height: 24px;
      border-radius: 50%;
      border: none;
      background: rgba(var(--tint), 0.1);
      color: rgba(var(--tint), 0.35);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s;
      flex-shrink: 0;
      padding: 0;
    }
    .codex-send-btn.has-text {
      background: #ffffff;
      color: #000000;
    }
    .codex-send-btn.has-text:hover {
      background: #e2e8f0;
      transform: translateY(-1px);
    }

    .codex-cancel-btn {
      width: 24px;
      height: 24px;
      border-radius: 50%;
      border: 1px solid rgba(248, 81, 73, 0.4);
      background: rgba(248, 81, 73, 0.2);
      color: var(--red);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s;
      flex-shrink: 0;
      padding: 0;
    }
    .codex-cancel-btn:hover {
      background: rgba(248, 81, 73, 0.35);
    }
    .codex-cancel-btn svg, .codex-send-btn svg {
      width: 12px;
      height: 12px;
    }

    /* Status Bar */
    .status-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 5px 10px;
      font-size: 11px;
      color: var(--vscode-statusBar-foreground, #d4d4d8);
      border-top: 1px solid var(--border);
      background: var(--bg);
      flex-shrink: 0;
      gap: 8px;
    }
    .status-bar-left {
      position: relative;
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 auto;
      overflow: visible;
    }
    .status-bar-right {
      position: relative;
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex-shrink: 0;
      overflow: visible;
    }
    #prompt-profile-label { max-width: 90px; overflow: hidden; text-overflow: ellipsis; }
    .status-bar .prompt-pill-btn {
      padding: 1px 6px;
      font-size: 10px;
      height: 18px;
      border-radius: 4px;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      cursor: pointer;
    }
    .status-bar .prompt-pill-btn svg {
      width: 10px;
      height: 10px;
    }
    .status-bar .prompt-pill-btn .prompt-profile-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .status-bar .prompt-pill-btn .prompt-profile-icon svg {
      width: 10.5px;
      height: 10.5px;
      stroke-width: 2;
    }
    .status-bar .prompt-pill-btn .chevron-down {
      width: 9px;
      height: 9px;
      stroke-width: 2.5;
      opacity: 0.55;
      margin-left: 2px;
      transition: transform 0.15s ease, opacity 0.15s ease;
    }
    .status-bar .prompt-pill-btn:hover .chevron-down,
    .status-bar .prompt-pill-btn.active .chevron-down {
      opacity: 0.95;
    }
    .status-bar .prompt-pill-btn.active .chevron-down {
      transform: rotate(180deg);
    }

    /* Trust Prompt Banner */
    .trust-banner {
      background: rgba(210, 153, 34, 0.12);
      border: 1px solid rgba(210, 153, 34, 0.35);
      border-radius: var(--radius);
      padding: 12px 14px;
      margin: 12px auto;
      width: calc(100% - 24px);
      max-width: var(--chat-max-width, 860px);
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .trust-banner-header {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      font-weight: 600;
      color: #d29922;
    }
    .trust-banner-header svg { width: 16px; height: 16px; color: #d29922; }
    .trust-banner-desc { font-size: 11px; color: var(--muted); line-height: 1.4; }
    .trust-banner-actions { display: flex; gap: 8px; margin-top: 4px; }
    .trust-btn {
      padding: 5px 12px;
      font-size: 11px;
      font-weight: 600;
      border-radius: 4px;
      border: none;
      cursor: pointer;
      background: #d29922;
      color: #000;
      transition: background 0.15s;
    }
    .trust-btn:hover { background: #e3a830; }
    .trust-btn-sec {
      padding: 5px 10px;
      font-size: 11px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--fg);
      cursor: pointer;
    }
    .trust-btn-sec:hover { background: rgba(var(--tint), 0.06); }

    /* AI Engine Setup Guide Card */
    .setup-guide-card {
      margin: 10px auto;
      width: calc(100% - 24px);
      max-width: var(--chat-max-width, 860px);
      box-sizing: border-box;
      padding: 12px 14px;
      border-radius: var(--radius);
      background: rgba(234, 179, 8, 0.08);
      border: 1px solid rgba(234, 179, 8, 0.3);
      display: flex;
      flex-direction: column;
      gap: 8px;
      animation: fadeIn 0.2s ease-out;
    }
    .setup-guide-header {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12.5px;
      font-weight: 600;
      color: #eab308;
    }
    .setup-guide-icon {
      width: 16px;
      height: 16px;
      color: #eab308;
      flex-shrink: 0;
    }
    .setup-guide-body {
      font-size: 11.5px;
      line-height: 1.45;
      color: var(--fg);
      opacity: 0.9;
    }
    .setup-guide-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 4px;
    }
    .btn-setup-action {
      padding: 4px 10px;
      font-size: 11px;
      font-weight: 500;
      border-radius: 4px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s ease;
      border: 1px solid transparent;
    }
    .btn-setup-action.primary {
      background: var(--vscode-button-background, #0e639c);
      color: var(--vscode-button-foreground, #ffffff);
    }
    .btn-setup-action.primary:hover {
      background: var(--vscode-button-hoverBackground, #1177bb);
    }
    .btn-setup-action.secondary {
      background: var(--vscode-button-secondaryBackground, rgba(var(--tint), 0.06));
      color: var(--vscode-button-secondaryForeground, var(--fg));
      border-color: var(--border);
    }
    .btn-setup-action.secondary:hover {
      background: rgba(var(--tint), 0.12);
    }

    /* Skeleton loading — shown until init_state arrives (no flash of wrong model/mode) */
    .skeleton {
      background: linear-gradient(90deg, rgba(var(--tint), 0.04) 25%, rgba(var(--tint), 0.08) 37%, rgba(var(--tint), 0.04) 63%);
      background-size: 400% 100%;
      animation: skeleton-shimmer 1.4s ease infinite;
      border-radius: 4px;
      color: transparent !important;
      pointer-events: none;
      user-select: none;
    }
    .skeleton.skeleton-text { height: 11px; min-width: 64px; display:inline-block; }
    .skeleton.skeleton-pill { height: 16px; min-width: 72px; border-radius: 12px; display:inline-flex; }
    .skeleton.skeleton-session { height: 13px; width: 110px; border-radius: 4px; }
    .skeleton.skeleton-card { height: 42px; border-radius: 6px; margin: 6px 0; }
    @keyframes skeleton-shimmer { 0% { background-position: 100% 0; } 100% { background-position: 0 0; } }
    /* ─── Interactive Slot (Permissions, Clarifying Questions, Plan Approvals) ─── */
    #interactive-slot {
      position: relative;
      width: calc(100% - 20px);
      max-width: var(--chat-max-width, 860px);
      margin: 0 auto;
      padding: 0;
      box-sizing: border-box;
      flex-shrink: 0;
    }

    .permission-card {
      background: var(--card-bg, #18181b);
      border: 1px solid var(--card-border, rgba(var(--tint), 0.08));
      border-radius: 10px;
      margin: 8px 0;
      padding: 12px 14px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
      animation: bannerSlideIn 0.22s cubic-bezier(0.16, 1, 0.3, 1);
      display: flex;
      flex-direction: column;
      gap: 12px;
      font-family: var(--font-ui);
      width: 100%;
      box-sizing: border-box;
    }

    .permission-header {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .permission-title-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .permission-icon-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 600;
      color: var(--fg, #f4f4f5);
      letter-spacing: -0.01em;
    }

    .permission-icon-box {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      border-radius: 5px;
      background: rgba(var(--tint), 0.06);
      color: var(--fg);
      flex-shrink: 0;
    }

    .permission-icon-box.command {
      background: rgba(6, 182, 212, 0.15);
      color: #38bdf8;
    }

    .permission-icon-box.file {
      background: rgba(59, 130, 246, 0.15);
      color: #60a5fa;
    }

    .permission-icon-box.search {
      background: rgba(168, 85, 247, 0.15);
      color: #c084fc;
    }

    .permission-icon-box.web {
      background: rgba(245, 158, 11, 0.15);
      color: #fbbf24;
    }

    .permission-icon-box.plan {
      background: rgba(168, 85, 247, 0.15);
      color: #c084fc;
    }

    .permission-icon-box.question {
      background: rgba(56, 189, 248, 0.15);
      color: #38bdf8;
    }

    .permission-close-btn {
      background: transparent;
      border: none;
      color: var(--muted, #71717a);
      cursor: pointer;
      padding: 4px;
      border-radius: 4px;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s ease;
    }

    .permission-close-btn:hover {
      color: var(--fg, #f4f4f5);
      background: rgba(var(--tint), 0.08);
    }

    .permission-code-box {
      background: rgba(0, 0, 0, 0.4);
      border: 1px solid rgba(var(--tint), 0.06);
      border-radius: 6px;
      padding: 8px 10px;
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.45;
      color: #e4e4e7;
      word-break: break-word;
      white-space: pre-wrap;
      max-height: 160px;
      overflow-y: auto;
    }

    .permission-risks {
      list-style: none;
      margin: 8px 0 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .permission-risk {
      display: flex;
      align-items: flex-start;
      gap: 7px;
      font-size: 11.5px;
      line-height: 1.4;
      color: var(--vscode-descriptionForeground, var(--muted));
    }

    .permission-risk::before {
      content: '';
      flex-shrink: 0;
      width: 6px;
      height: 6px;
      margin-top: 5px;
      border-radius: 50%;
      background: currentColor;
      opacity: 0.85;
    }

    .permission-risk.risk-danger {
      color: var(--vscode-errorForeground, #f85149);
      font-weight: 600;
    }

    .permission-risk.risk-warn {
      color: var(--vscode-editorWarning-foreground, #cca700);
    }

    .permission-remember-note {
      padding: 6px 12px 8px;
      font-size: 11px;
      line-height: 1.4;
      color: var(--vscode-descriptionForeground, var(--muted));
    }

    .permission-diff-box {
      background: rgba(0, 0, 0, 0.4);
      border: 1px solid rgba(var(--tint), 0.06);
      border-radius: 6px;
      padding: 4px 0;
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.45;
      max-height: 180px;
      overflow: auto;
    }

    .perm-diff-lines {
      display: inline-block;
      min-width: 100%;
    }

    .perm-diff-line {
      white-space: pre;
      padding: 0 10px;
      color: #e4e4e7;
    }

    .perm-diff-add {
      background: rgba(9, 249, 148, 0.08);
      color: #09f994;
    }

    .perm-diff-del {
      background: rgba(248, 81, 73, 0.1);
      color: #f85149;
    }

    .perm-diff-hunk,
    .perm-diff-more {
      color: var(--muted, #a1a1aa);
    }

    .perm-diff-more {
      white-space: normal;
      padding: 4px 10px 0;
      font-family: var(--font-ui, inherit);
    }

    .permission-params-toggle {
      font-size: 11px;
      color: var(--muted, #a1a1aa);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      user-select: none;
      width: fit-content;
      transition: color 0.15s;
    }

    .permission-params-toggle:hover {
      color: var(--fg, #ffffff);
    }

    .permission-params-body {
      background: rgba(0, 0, 0, 0.3);
      border: 1px solid rgba(var(--tint), 0.05);
      border-radius: 4px;
      padding: 6px 8px;
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--muted);
      max-height: 120px;
      overflow-y: auto;
    }

    .permission-options-group {
      background: rgba(var(--tint), 0.02);
      border: 1px solid rgba(var(--tint), 0.06);
      border-radius: 8px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    .permission-option-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 9px 12px;
      cursor: pointer;
      transition: background 0.12s ease, border-color 0.12s ease;
      border-bottom: 1px solid rgba(var(--tint), 0.04);
      user-select: none;
    }

    .permission-option-row:last-child {
      border-bottom: none;
    }

    .permission-option-row:hover,
    .permission-option-row:focus-visible {
      background: rgba(var(--tint), 0.06);
      outline: none;
    }

    .permission-option-row.option-deny:hover,
    .permission-option-row.option-deny:focus-visible {
      background: rgba(239, 68, 68, 0.08);
    }

    .option-row-main {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
      flex: 1;
    }

    .option-row-title {
      font-size: 12.5px;
      font-weight: 500;
      color: var(--fg, #f4f4f5);
      letter-spacing: -0.01em;
    }

    .option-row-title.deny-text {
      color: #f87171;
      font-weight: 600;
    }

    .option-row-sub {
      font-size: 11px;
      font-family: var(--font-mono);
      color: var(--muted, #71717a);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .option-row-badge {
      display: flex;
      align-items: center;
      gap: 3px;
      flex-shrink: 0;
    }

    .perm-kbd {
      background: rgba(var(--tint), 0.06);
      border: 1px solid rgba(var(--tint), 0.12);
      border-radius: 4px;
      padding: 2px 5px;
      font-size: 10px;
      font-family: var(--font-mono);
      color: var(--muted, #a1a1aa);
      box-shadow: 0 1px 2px rgba(0,0,0,0.2);
    }

    /* ─── Plan Approval Card & Preview (Matching Permission Aesthetic) ─── */
    .plan-desc-text {
      font-size: 12px;
      color: var(--muted, #a1a1aa);
      line-height: 1.45;
      margin-top: -2px;
    }

    .plan-code-box {
      max-height: 220px;
      overflow-y: auto;
      padding: 8px 10px;
    }

    .plan-steps-preview {
      display: flex;
      flex-direction: column;
      margin: 4px 0;
      border: 1px solid rgba(var(--tint), 0.05);
      border-radius: 6px;
      background: rgba(0, 0, 0, 0.15);
      overflow: hidden;
    }

    .plan-step-item {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 7px 10px;
      font-size: 12px;
      line-height: 1.4;
      color: var(--fg, #e4e4e7);
      border-bottom: 1px solid rgba(var(--tint), 0.04);
      transition: background 0.12s ease;
    }

    .plan-step-item:last-child {
      border-bottom: none;
    }

    .plan-step-item:hover {
      background: rgba(var(--tint), 0.02);
    }

    .plan-step-item.is-done {
      color: var(--muted, #71717a);
    }

    .plan-step-item.is-done .plan-step-txt {
      text-decoration: line-through;
      opacity: 0.75;
    }

    .plan-step-item.is-active {
      background: rgba(6, 182, 212, 0.08);
      color: #38bdf8;
      font-weight: 500;
    }

    .plan-step-item.is-failed {
      background: rgba(239, 68, 68, 0.08);
      color: #ef4444;
    }

    .plan-step-icon-wrap {
      margin-top: 2px;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 16px;
      height: 16px;
    }

    .plan-step-txt {
      flex: 1;
      min-width: 0;
      word-break: break-word;
    }

    .plan-feedback-wrapper {
      margin-top: 2px;
    }

    .plan-feedback-field {
      width: 100%;
      box-sizing: border-box;
      background: rgba(0, 0, 0, 0.35);
      border: 1px solid rgba(var(--tint), 0.08);
      border-radius: 6px;
      padding: 7px 10px;
      font-size: 11.5px;
      color: var(--fg, #f4f4f5);
      font-family: var(--font-ui);
      outline: none;
      transition: border-color 0.15s ease, background 0.15s ease;
    }

    .plan-feedback-field:focus {
      border-color: rgba(168, 85, 247, 0.5);
      background: rgba(0, 0, 0, 0.5);
    }

    .plan-feedback-field::placeholder {
      color: var(--muted, #71717a);
    }

    /* ─── Floating Scroll to Bottom Button ─────────────────────────────── */
    .scroll-bottom-btn {
      position: absolute;
      bottom: calc(100% + 8px);
      left: 50%;
      transform: translateX(-50%) translateY(6px);
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: rgba(30, 30, 32, 0.92);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      border: 1px solid rgba(var(--tint), 0.15);
      color: var(--fg);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
      z-index: 25;
      transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
      opacity: 0;
      pointer-events: none;
    }
    .scroll-bottom-btn.visible {
      opacity: 1;
      pointer-events: auto;
      transform: translateX(-50%) translateY(0);
    }
    .scroll-bottom-btn:hover {
      background: rgba(45, 45, 48, 0.98);
      border-color: var(--accent-green, #09f994);
      transform: translateX(-50%) translateY(-2px);
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.55);
    }
    .scroll-bottom-btn svg {
      width: 14px;
      height: 14px;
      color: var(--fg);
      transition: transform 0.15s ease;
    }
    .scroll-bottom-btn:hover svg {
      transform: translateY(1px);
    }
    .scroll-bottom-btn .unread-badge {
      position: absolute;
      top: -2px;
      right: -2px;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #09f994;
      box-shadow: 0 0 6px #09f994;
      display: none;
    }
    .scroll-bottom-btn .unread-badge.has-unread {
      display: block;
    }

    /* ─── Turn Action Pills & File Edit Badges ─────────────────────────── */
    .turn-actions-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
      margin-bottom: 4px;
      align-items: center;
      width: 100%;
    }

    .file-edited-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 8px;
      background: rgba(var(--tint), 0.04);
      border: 1px solid rgba(var(--tint), 0.1);
      border-radius: 6px;
      font-size: 11.5px;
      color: var(--fg);
      cursor: pointer;
      transition: all 0.15s ease;
      user-select: none;
    }
    .file-edited-chip:hover {
      background: rgba(var(--tint), 0.08);
      border-color: var(--vscode-focusBorder, #38bdf8);
      transform: translateY(-1px);
    }
    .file-edited-chip svg {
      width: 12px;
      height: 12px;
      color: #38bdf8;
      flex-shrink: 0;
    }
    .file-edited-chip .chip-filename {
      font-family: var(--font-mono);
      font-size: 11px;
      color: #f4f4f5;
    }
    .file-edited-chip .chip-diff-label {
      font-size: 9.5px;
      font-weight: 600;
      padding: 1px 4px;
      border-radius: 3px;
      background: rgba(56, 189, 248, 0.15);
      color: #38bdf8;
      text-transform: uppercase;
      letter-spacing: 0.3px;
    }

    /* ─── Files Changed Review Card ────────────────────────────────────── */
    .files-changed-card {
      width: 100%;
      background: rgba(var(--tint), 0.02);
      border: 1px solid rgba(var(--tint), 0.07);
      border-radius: 8px;
      padding: 9px 12px;
      margin: 8px 0 4px 0;
      box-sizing: border-box;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
      transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }
    .files-changed-card:hover {
      border-color: rgba(var(--tint), 0.11);
      box-shadow: 0 3px 12px rgba(0, 0, 0, 0.28);
    }

    .files-changed-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 6px;
      padding-bottom: 4px;
    }

    .files-changed-title {
      font-size: 12px;
      font-weight: 500;
      color: var(--fg, #e4e4e7);
      letter-spacing: -0.01em;
    }

    .files-changed-review-btn {
      background: transparent;
      border: none;
      color: var(--muted, #a1a1aa);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      padding: 2px 6px;
      border-radius: 4px;
      transition: all 0.12s ease;
    }
    .files-changed-review-btn:hover {
      color: #ffffff;
      background: rgba(var(--tint), 0.06);
    }

    .files-changed-list {
      display: flex;
      flex-direction: column;
      gap: 1px;
    }

    .files-changed-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 6px;
      margin: 0 -3px;
      border-radius: 5px;
      cursor: pointer;
      transition: background 0.12s ease;
      gap: 9px;
      user-select: none;
    }
    .files-changed-row:hover {
      background: rgba(var(--tint), 0.045);
    }

    .files-changed-row-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1;
    }

    .files-changed-lang-tag {
      font-family: var(--font-mono, monospace);
      font-size: 10.5px;
      font-weight: 600;
      min-width: 24px;
      flex-shrink: 0;
      text-transform: lowercase;
      letter-spacing: -0.01em;
      background: none;
      border: none;
      padding: 0;
      line-height: 1;
      opacity: 0.85;
      color: var(--muted, #a1a1aa);
    }
    .files-changed-row:hover .files-changed-lang-tag {
      opacity: 1;
    }
    .files-changed-lang-tag.lang-py {
      color: #38bdf8;
    }
    .files-changed-lang-tag.lang-ts,
    .files-changed-lang-tag.lang-tsx {
      color: #38bdf8;
    }
    .files-changed-lang-tag.lang-js,
    .files-changed-lang-tag.lang-jsx,
    .files-changed-lang-tag.lang-mjs,
    .files-changed-lang-tag.lang-cjs {
      color: #facc15;
    }
    .files-changed-lang-tag.lang-json {
      color: #c084fc;
    }
    .files-changed-lang-tag.lang-css,
    .files-changed-lang-tag.lang-scss,
    .files-changed-lang-tag.lang-less {
      color: #f472b6;
    }
    .files-changed-lang-tag.lang-md,
    .files-changed-lang-tag.lang-markdown {
      color: #cbd5e1;
    }
    .files-changed-lang-tag.lang-html,
    .files-changed-lang-tag.lang-htm {
      color: #fb923c;
    }
    .files-changed-lang-tag.lang-txt {
      color: #94a3b8;
    }
    .files-changed-lang-tag.lang-rs {
      color: #f97316;
    }
    .files-changed-lang-tag.lang-go {
      color: #22d3ee;
    }
    .files-changed-lang-tag.lang-sh,
    .files-changed-lang-tag.lang-bash,
    .files-changed-lang-tag.lang-zsh {
      color: #4ade80;
    }
    .files-changed-lang-tag.lang-sql {
      color: #818cf8;
    }

    .files-changed-name {
      font-family: var(--font-mono, monospace);
      font-size: 12px;
      color: var(--fg, #e4e4e7);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .files-changed-row:hover .files-changed-name {
      color: #ffffff;
    }

    .files-changed-row-stats {
      display: flex;
      align-items: center;
      gap: 5px;
      font-family: var(--font-mono, monospace);
      font-size: 11px;
      font-weight: 500;
      flex-shrink: 0;
    }

    .files-stat-add {
      color: #4ade80;
    }

    .files-stat-del {
      color: #f87171;
    }

    .files-changed-more-btn {
      background: transparent;
      border: none;
      color: var(--muted, #71717a);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      padding: 4px 6px;
      margin-top: 2px;
      text-align: left;
      border-radius: 4px;
      transition: color 0.12s ease;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      user-select: none;
    }
    .files-changed-more-btn:hover {
      color: var(--fg, #e4e4e7);
    }

    /* ─── Conversation Timeline Drawer / Popover ────────────────────────── */
    /* ─── Conversation Timeline Drawer / Popover (Permission-Card Clean Look) ─── */
    .timeline-flyout {
      position: absolute;
      top: 40px;
      right: 10px;
      width: 340px;
      max-height: 500px;
      background: var(--card-bg, #18181b);
      border: 1px solid var(--card-border, rgba(var(--tint), 0.08));
      border-radius: 8px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      z-index: 100;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      font-family: var(--font-ui);
    }
    .timeline-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 9px 12px;
      border-bottom: 1px solid rgba(var(--tint), 0.08);
      background: rgba(var(--tint), 0.02);
    }
    .timeline-header-left {
      display: flex;
      align-items: center;
      gap: 7px;
      color: var(--fg, #f4f4f5);
    }
    .timeline-header-title {
      font-size: 12px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .timeline-count-badge {
      font-size: 10px;
      font-weight: 500;
      padding: 1px 6px;
      border-radius: 4px;
      background: rgba(var(--tint), 0.06);
      border: 1px solid rgba(var(--tint), 0.08);
      color: var(--muted);
    }
    .timeline-header-actions {
      display: flex;
      align-items: center;
      gap: 3px;
    }
    .timeline-action-btn {
      background: transparent;
      border: 1px solid transparent;
      color: var(--muted);
      cursor: pointer;
      padding: 3px 5px;
      border-radius: 4px;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background 0.12s ease, color 0.12s ease;
    }
    .timeline-action-btn:hover {
      color: var(--fg, #f4f4f5);
      background: rgba(var(--tint), 0.06);
    }
    .timeline-header-close {
      background: transparent;
      border: none;
      color: var(--muted);
      cursor: pointer;
      font-size: 15px;
      line-height: 1;
      min-width: 24px;
      min-height: 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 4px;
      margin-left: 2px;
      transition: background 0.12s ease, color 0.12s ease;
    }
    .timeline-header-close:hover {
      color: var(--fg, #f4f4f5);
      background: rgba(var(--tint), 0.06);
    }
    .timeline-toolbar {
      padding: 7px 10px;
      border-bottom: 1px solid rgba(var(--tint), 0.08);
      background: transparent;
    }
    .timeline-search-wrap {
      display: flex;
      align-items: center;
      gap: 6px;
      background: rgba(var(--tint), 0.03);
      border: 1px solid rgba(var(--tint), 0.08);
      border-radius: 5px;
      padding: 4px 8px;
      color: var(--muted);
      transition: border-color 0.12s ease;
    }
    .timeline-search-wrap:focus-within {
      border-color: rgba(var(--tint), 0.2);
      color: var(--fg, #f4f4f5);
    }
    .timeline-search-input {
      flex: 1;
      background: transparent;
      border: none;
      color: var(--fg, #f4f4f5);
      font-size: 11px;
      outline: none;
      font-family: inherit;
    }
    .timeline-search-input::placeholder {
      color: var(--muted);
      opacity: 0.6;
    }
    .timeline-list {
      flex: 1;
      overflow-y: auto;
      padding: 10px 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      position: relative;
    }
    .timeline-node {
      position: relative;
      padding-left: 24px;
      cursor: pointer;
      user-select: none;
    }
    .timeline-node:not(:last-child)::before {
      content: '';
      position: absolute;
      left: 7px;
      top: 19px;
      bottom: -8px;
      width: 1px;
      background: rgba(var(--tint), 0.12);
      z-index: 1;
    }
    .timeline-dot {
      position: absolute;
      left: 3px;
      top: 10px;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--card-bg, #18181b);
      border: 1.5px solid rgba(var(--tint), 0.25);
      z-index: 2;
      transition: border-color 0.12s ease, background 0.12s ease;
    }
    .timeline-node:hover .timeline-dot {
      border-color: var(--fg, #f4f4f5);
      background: var(--fg, #f4f4f5);
    }
    .timeline-node.active .timeline-dot {
      border-color: #38bdf8;
      background: #38bdf8;
    }
    .timeline-node-card {
      background: rgba(var(--tint), 0.02);
      border: 1px solid rgba(var(--tint), 0.06);
      border-radius: 6px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    .timeline-node:hover .timeline-node-card {
      background: rgba(var(--tint), 0.05);
      border-color: rgba(var(--tint), 0.14);
    }
    .timeline-node.active .timeline-node-card {
      border-color: rgba(var(--tint), 0.18);
      background: rgba(var(--tint), 0.04);
    }
    .timeline-node-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 10.5px;
      color: var(--muted);
    }
    .timeline-node-turn {
      font-weight: 600;
      color: var(--fg, #f4f4f5);
      font-family: var(--font-mono);
      font-size: 11px;
    }
    .timeline-node-time {
      font-size: 10px;
      color: var(--muted);
    }
    .timeline-node-title {
      font-size: 11.5px;
      color: var(--fg, #f4f4f5);
      font-weight: 500;
      line-height: 1.35;
      overflow: hidden;
      text-overflow: ellipsis;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
    }
    .timeline-node-response-preview {
      font-size: 10.5px;
      color: var(--muted);
      line-height: 1.3;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      padding-left: 6px;
      border-left: 2px solid rgba(var(--tint), 0.08);
    }
    .timeline-node-badges {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 4px;
      margin-top: 2px;
    }
    .timeline-mini-badge {
      font-size: 9.5px;
      font-weight: 500;
      padding: 1px 5px;
      border-radius: 4px;
      background: rgba(var(--tint), 0.04);
      border: 1px solid rgba(var(--tint), 0.07);
      color: var(--muted);
      display: inline-flex;
      align-items: center;
      gap: 3px;
    }
    .timeline-mini-badge.tools {
      background: rgba(var(--tint), 0.06);
      border-color: rgba(var(--tint), 0.1);
      color: var(--fg, #f4f4f5);
    }
    .timeline-mini-badge.files {
      background: rgba(var(--tint), 0.06);
      border-color: rgba(var(--tint), 0.1);
      color: var(--fg, #f4f4f5);
    }
    .timeline-mini-badge.tool-tag {
      background: rgba(var(--tint), 0.03);
      border-color: rgba(var(--tint), 0.06);
      color: var(--muted);
      font-family: var(--font-mono);
      font-size: 9px;
    }
    .session-ghost-empty { font-size: 10px; color: var(--muted); font-style: italic; margin-left: 6px; }

    :root {
      --collab-violet: var(--vscode-charts-purple, var(--purple, #bc8cff));
      --collab-green: var(--vscode-charts-green, var(--green, #3fb950));
      --collab-blue: var(--vscode-charts-blue, #38bdf8);
      --collab-amber: var(--vscode-charts-yellow, #d29922);
    }
    .session-card-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      font-size: 10.5px;
      font-weight: 500;
      border-radius: 4px;
      cursor: pointer;
      border: 1px solid var(--border);
      background: var(--vscode-button-secondaryBackground, var(--surface-hover));
      color: var(--vscode-button-secondaryForeground, var(--fg));
      transition: background 0.12s ease, border-color 0.12s ease;
      white-space: nowrap;
      line-height: 1.3;
      user-select: none;
      font-family: inherit;
    }
    .session-card-btn:hover {
      background: var(--vscode-button-secondaryHoverBackground, var(--surface-active));
    }
    .session-card-btn svg {
      flex-shrink: 0;
      opacity: 0.85;
    }
    .session-card-wake-btn {
      color: var(--collab-violet);
      background: color-mix(in srgb, var(--collab-violet) 10%, transparent);
      border-color: color-mix(in srgb, var(--collab-violet) 35%, transparent);
    }
    .session-card-wake-btn:hover {
      background: color-mix(in srgb, var(--collab-violet) 18%, transparent);
      border-color: color-mix(in srgb, var(--collab-violet) 55%, transparent);
    }
    .collab-type-icon {
      display: inline-flex;
      flex-shrink: 0;
      color: var(--muted);
    }
    .collab-type-badge {
      font-size: 10px;
      font-weight: 500;
      line-height: 16px;
      padding: 0 6px;
      border-radius: 10px;
      border: 1px solid var(--border);
      color: var(--muted);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .collab-type-icon.question, .collab-type-badge.question { color: var(--collab-violet); }
    .collab-type-icon.answer, .collab-type-badge.answer { color: var(--collab-green); }
    .collab-type-icon.handoff, .collab-type-badge.handoff { color: var(--collab-blue); }
    .collab-type-badge.question, .collab-type-badge.answer, .collab-type-badge.handoff {
      border-color: color-mix(in srgb, currentColor 35%, transparent);
    }
    .collab-inbox-item-from {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .message.user.prompt-card.collab-wake-prompt,
    body.andromity-session-tab .message.user.prompt-card.collab-wake-prompt {
      border-left: 2px solid var(--collab-violet);
    }
    .collab-wake-head {
      font-size: 11px;
      font-weight: 600;
      color: var(--collab-violet);
      margin-bottom: 4px;
    }

    /* Suggested next step: an unsent draft of the user's next message, under the reply when a turn ends */
    .next-step-card {
      margin: 12px 0 4px;
      padding: 6px 6px 7px 14px;
      border: 1px dashed var(--vscode-input-border, rgba(var(--tint), 0.2));
      border-radius: 10px;
      background: rgba(var(--tint), 0.015);
    }
    .next-step-head {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .next-step-label {
      display: flex;
      align-items: center;
      gap: 5px;
      flex: 1;
      min-width: 0;
      font-size: 11px;
      color: var(--muted);
    }
    .next-step-icon,
    .next-step-kicker,
    .next-step-sep {
      flex: none;
    }
    .next-step-title {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .next-step-card.has-choices .next-step-label {
      align-items: flex-start;
    }
    .next-step-card.has-choices .next-step-icon {
      margin-top: 3px;
    }
    .next-step-card.has-choices .next-step-title {
      color: var(--fg);
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .next-step-options {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin: 6px 0;
    }
    .next-step-option {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-family: inherit;
      font-size: 11.5px;
      line-height: 18px;
      padding: 0 9px;
      border-radius: 10px;
      border: 1px solid var(--vscode-input-border, rgba(var(--tint), 0.2));
      background: transparent;
      color: var(--muted);
      cursor: pointer;
    }
    .next-step-option:hover {
      color: var(--fg);
    }
    .next-step-option[aria-pressed="true"] {
      color: var(--fg);
      border-color: color-mix(in srgb, var(--accent) 60%, transparent);
      background: color-mix(in srgb, var(--accent) 16%, transparent);
    }
    .next-step-prompt {
      margin-top: 3px;
      padding-right: 8px;
      font-size: 13px;
      line-height: 1.5;
      color: var(--fg);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 3;
      overflow: hidden;
    }
    .next-step-prompt.expanded {
      display: block;
      max-height: 240px;
      overflow-y: auto;
    }
    .next-step-foot {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-top: 6px;
    }
    .next-step-more {
      padding: 0;
      border: 0;
      background: none;
      font-family: inherit;
      font-size: 11.5px;
      color: var(--vscode-textLink-foreground, var(--accent));
      cursor: pointer;
    }
    .next-step-more:hover {
      text-decoration: underline;
    }
    .secret-warning {
      margin: 0 0 8px;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--vscode-inputValidation-warningBorder, rgba(251, 191, 36, 0.5));
      background: rgba(251, 191, 36, 0.06);
      font-size: 12px;
      line-height: 1.45;
      color: var(--fg);
    }
    .secret-warning-title {
      font-weight: 600;
      color: var(--vscode-editorWarning-foreground, #fbbf24);
    }
    .secret-warning-body {
      margin-top: 4px;
      color: var(--vscode-descriptionForeground, var(--muted));
      overflow-wrap: anywhere;
    }
    .secret-warning-body code {
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 1px 4px;
      border-radius: 3px;
      background: rgba(var(--tint), 0.06);
    }
    .secret-warning-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }
    .secret-warning-btn {
      font: inherit;
      font-size: 11.5px;
      padding: 4px 10px;
      border-radius: 4px;
      cursor: pointer;
      border: 1px solid var(--vscode-button-border, transparent);
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    .secret-warning-btn:hover {
      background: var(--vscode-button-secondaryHoverBackground);
    }
    .secret-warning-btn.primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    .secret-warning-btn.primary:hover {
      background: var(--vscode-button-hoverBackground);
    }
    .secret-warning-btn:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 2px;
    }
    .next-step-actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      align-items: center;
      gap: 4px;
      margin-left: auto;
    }
    .next-step-btn {
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 500;
      line-height: 1.4;
      padding: 3px 10px;
      border-radius: 5px;
      border: 1px solid var(--border);
      background: var(--vscode-button-secondaryBackground, var(--surface-hover));
      color: var(--vscode-button-secondaryForeground, var(--fg));
      cursor: pointer;
      white-space: nowrap;
    }
    .next-step-btn:hover {
      background: var(--vscode-button-secondaryHoverBackground, var(--surface-active));
    }
    .next-step-btn.primary {
      background: var(--vscode-button-background, var(--accent));
      color: var(--vscode-button-foreground, #ffffff);
      border-color: transparent;
    }
    .next-step-btn.primary:hover {
      background: var(--vscode-button-hoverBackground, var(--accent));
    }
    .next-step-card .next-step-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .next-step-btn.ghost {
      background: transparent;
      border-color: transparent;
      color: var(--muted);
      padding: 3px 7px;
    }
    .next-step-btn.ghost:hover {
      background: var(--surface-hover);
      color: var(--fg);
    }
    .next-step-btn:focus-visible,
    .next-step-option:focus-visible,
    .next-step-more:focus-visible,
    .next-step-dismiss:focus-visible {
      outline: 1px solid var(--vscode-focusBorder, var(--accent));
      outline-offset: 1px;
    }
    .next-step-dismiss {
      background: transparent;
      border: none;
      color: var(--muted);
      font-size: 15px;
      line-height: 1;
      padding: 2px 5px;
      border-radius: 4px;
      cursor: pointer;
    }
    .next-step-dismiss:hover {
      color: var(--fg);
      background: var(--surface-hover);
    }

    /* Feature tip: one feature this user has not tried, under the reply */
    .checkin-card {
      position: relative;
      margin: 10px 0 4px;
      padding: 10px 34px 10px 12px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: rgba(var(--tint), 0.03);
      font-size: 12px;
      line-height: 1.45;
      color: var(--fg);
      animation: featureTipIn 0.35s ease both;
    }
    .checkin-close {
      position: absolute;
      top: 6px;
      right: 6px;
    }
    .checkin-title { font-weight: 600; }
    .checkin-text { margin-top: 2px; color: var(--vscode-descriptionForeground, var(--muted)); }
    .checkin-faces, .checkin-chips, .checkin-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }
    .checkin-actions { align-items: center; }
    .checkin-face, .checkin-chip {
      font: inherit;
      font-size: 12px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--fg);
      cursor: pointer;
    }
    .checkin-face:hover:not(:disabled), .checkin-chip:hover:not(:disabled) {
      background: var(--vscode-list-hoverBackground, rgba(var(--tint), 0.06));
    }
    .checkin-chip[aria-pressed="true"] {
      border-color: var(--vscode-focusBorder, var(--accent));
      background: color-mix(in srgb, var(--vscode-focusBorder, #0078d4) 18%, transparent);
    }
    .checkin-face:focus-visible, .checkin-chip:focus-visible, .checkin-link:focus-visible, .checkin-note:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 1px;
    }
    .checkin-face:disabled, .checkin-chip:disabled { opacity: 0.55; cursor: default; }
    .checkin-emoji { font-size: 15px; line-height: 1; }
    .checkin-note {
      display: block;
      width: 100%;
      box-sizing: border-box;
      margin-top: 8px;
      padding: 6px 8px;
      font: inherit;
      font-size: 12px;
      resize: vertical;
      border-radius: 5px;
      border: 1px solid var(--vscode-input-border, var(--border));
      background: var(--vscode-input-background, transparent);
      color: var(--vscode-input-foreground, var(--fg));
    }
    .checkin-contact { margin-top: 12px; }
    .checkin-foot {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 4px 10px;
      margin-top: 8px;
      font-size: 11px;
      color: var(--vscode-descriptionForeground, var(--muted));
    }
    .checkin-link {
      font: inherit;
      font-size: 11px;
      padding: 0;
      border: none;
      background: none;
      color: var(--vscode-textLink-foreground, var(--accent));
      cursor: pointer;
    }
    .checkin-link:hover { text-decoration: underline; }
    .checkin-error {
      margin-top: 6px;
      font-size: 11.5px;
      color: var(--vscode-errorForeground, #f85149);
    }
    .waitlist-question { margin-top: 10px; font-weight: 500; }
    .waitlist-offer:disabled { cursor: default; }
    .waitlist-offer:disabled svg { display: none; }
    .btn-error-secondary.waitlist-offer:disabled,
    .btn-error-secondary.waitlist-offer:disabled:hover {
      color: var(--vscode-testing-iconPassed, #3fb950);
      background: var(--vscode-button-secondaryBackground, rgba(var(--tint), 0.05));
      border-color: var(--vscode-button-secondaryBorder, var(--border, rgba(var(--tint), 0.1)));
    }
    .onboarding-waitlist-offer {
      align-self: center;
      padding: 2px 4px;
      border: none;
      background: none;
      font: inherit;
      font-size: 11.5px;
      color: var(--vscode-textLink-foreground, var(--accent));
      cursor: pointer;
    }
    .onboarding-waitlist-offer:hover:not(:disabled) { text-decoration: underline; }
    .onboarding-waitlist-offer:disabled { color: var(--vscode-testing-iconPassed, #3fb950); }
    .onboarding-waitlist-offer:focus-visible, .waitlist-offer:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 1px;
    }
    .feature-tip-card {
      --tip-color: var(--vscode-editorLightBulb-foreground, #e2c08d);
      position: relative;
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 8px 0 4px;
      padding: 8px 8px 8px 10px;
      border: 1px dashed color-mix(in srgb, var(--tip-color) 40%, transparent);
      border-radius: 8px;
      background: color-mix(in srgb, var(--tip-color) 6%, transparent);
      font-size: 12px;
      line-height: 1.45;
      color: var(--fg);
      animation: featureTipIn 0.35s ease both;
    }
    .feature-tip-bulb { color: var(--tip-color); flex-shrink: 0; }
    .feature-tip-text { flex: 1; min-width: 0; }
    .feature-tip-text strong { font-weight: 600; }
    .feature-tip-label {
      display: block;
      font-size: 10.5px;
      font-weight: 600;
      letter-spacing: 0.2px;
      color: var(--tip-color);
    }
    .feature-tip-text kbd {
      font: 10.5px var(--font-mono);
      padding: 0 5px;
      border: 1px solid var(--border);
      border-bottom-width: 2px;
      border-radius: 4px;
      background: rgba(var(--tint), 0.04);
    }
    .feature-tip-menu {
      position: absolute;
      right: 4px;
      top: calc(100% + 2px);
      z-index: 20;
      min-width: 160px;
      padding: 4px;
      background: var(--popover-bg);
      border: 1px solid var(--popover-border);
      border-radius: 7px;
      box-shadow: 0 8px 24px var(--popover-shadow);
    }
    .feature-tip-menu[hidden] { display: none; }
    .feature-tip-menu button {
      display: block;
      width: 100%;
      text-align: left;
      font: inherit;
      font-size: 12px;
      color: var(--fg);
      background: none;
      border: none;
      padding: 5px 8px;
      border-radius: 4px;
      cursor: pointer;
    }
    .feature-tip-menu button:hover,
    .feature-tip-menu button:focus-visible { background: var(--surface-hover); outline: none; }
    @keyframes featureTipIn { from { opacity: 0; transform: translateY(4px); } }
    @media (prefers-reduced-motion: reduce) { .feature-tip-card { animation: none; } }

    /* A suggestion running in its own session, shown in the session it came from */
    .bg-run-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 6px 0;
      padding: 6px 8px 6px 10px;
      border: 1px solid var(--border);
      border-radius: 7px;
      font-size: 12px;
      color: var(--fg);
    }
    .bg-run-text {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .bg-run-label { color: var(--muted); }
    .bg-run-row.status-running .bg-run-label { color: var(--vscode-charts-blue, #38bdf8); }
    .bg-run-row.status-waiting .bg-run-label { color: var(--vscode-charts-yellow, #d29922); }
    .bg-run-row.status-finished .bg-run-label { color: var(--vscode-charts-green, var(--green, #3fb950)); }
    .bg-run-row.status-error .bg-run-label { color: var(--vscode-charts-red, var(--red, #f85149)); }
    .bg-run-title { font-weight: 500; }
    .bg-run-summary { color: var(--muted); }
    .bg-run-summary::before { content: " · "; }
    .bg-run-open {
      font-family: inherit;
      font-size: 11.5px;
      padding: 1px 8px;
      border-radius: 5px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--vscode-textLink-foreground, var(--accent));
      cursor: pointer;
      flex-shrink: 0;
    }
    .bg-run-open:hover { background: var(--surface-hover); }
    .bg-origin-row {
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 4px 0 10px;
      font-size: 11.5px;
      color: var(--muted);
    }

    /* Waterfall First-Session Onboarding Popover */
    .waterfall-callout-popover {
      position: absolute;
      top: calc(100% + 8px);
      right: 28px;
      z-index: 1000;
      width: 220px;
      background: #18181b;
      border: 1px solid rgba(139, 92, 246, 0.45);
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5), 0 0 14px rgba(139, 92, 246, 0.25);
      border-radius: 8px;
      padding: 10px 12px;
      font-family: var(--font-ui);
      animation: popoverFadeSlide 0.25s cubic-bezier(0.16, 1, 0.3, 1);
    }

    @keyframes popoverFadeSlide {
      from { opacity: 0; transform: translateY(-4px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .waterfall-callout-popover .popover-arrow {
      position: absolute;
      top: -5px;
      right: 38px;
      width: 10px;
      height: 10px;
      background: #18181b;
      border-left: 1px solid rgba(139, 92, 246, 0.45);
      border-top: 1px solid rgba(139, 92, 246, 0.45);
      transform: rotate(45deg);
    }

    /* Session collaboration badge (inline with the session name) */
    .session-collab-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      max-width: 160px;
      padding: 2px 8px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--collab-violet) 10%, transparent);
      border: 1px solid color-mix(in srgb, var(--collab-violet) 28%, transparent);
      color: var(--collab-violet);
      font-size: 10.5px;
      font-weight: 500;
      letter-spacing: 0.1px;
      cursor: pointer;
      flex-shrink: 0;
      overflow: hidden;
      white-space: nowrap;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .session-collab-badge > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .session-collab-badge:hover {
      background: color-mix(in srgb, var(--collab-violet) 16%, transparent);
      border-color: color-mix(in srgb, var(--collab-violet) 45%, transparent);
    }
    .session-collab-badge.watching {
      color: var(--collab-blue);
      background: color-mix(in srgb, var(--collab-blue) 10%, transparent);
      border-color: color-mix(in srgb, var(--collab-blue) 28%, transparent);
    }
    .session-collab-badge.watching:hover {
      background: color-mix(in srgb, var(--collab-blue) 16%, transparent);
      border-color: color-mix(in srgb, var(--collab-blue) 45%, transparent);
    }
    .session-collab-badge.paused {
      color: var(--collab-amber);
      background: color-mix(in srgb, var(--collab-amber) 10%, transparent);
      border-color: color-mix(in srgb, var(--collab-amber) 32%, transparent);
      max-width: 240px;
    }
    .session-collab-badge .collab-badge-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: currentColor;
      flex-shrink: 0;
    }
    .session-collab-badge .collab-resume-btn {
      padding: 0 6px;
      margin-left: 2px;
      font-size: 10px;
      color: inherit;
      background: transparent;
      border-color: currentColor;
    }

    /* Floating Collaboration Inbox Drawer / Popover */
    .collab-inbox-badge-count {
      position: absolute;
      top: -1px;
      right: -1px;
      min-width: 14px;
      height: 14px;
      padding: 0 3px;
      border-radius: 999px;
      background: var(--collab-violet);
      color: var(--bg);
      font-size: 9px;
      font-weight: 600;
      font-family: var(--font-mono, monospace);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      line-height: 1;
      pointer-events: none;
    }
    .collab-inbox-popover {
      position: absolute;
      top: 46px;
      right: 8px;
      z-index: 125;
      width: 340px;
      max-width: calc(100vw - 16px);
      max-height: 440px;
      background: var(--popover-bg);
      border: 1px solid var(--popover-border);
      box-shadow: 0 14px 36px var(--popover-shadow);
      border-radius: 10px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      font-family: var(--font-ui, system-ui);
      animation: popoverFadeSlide 0.16s cubic-bezier(0.16, 1, 0.3, 1);
    }
    .collab-inbox-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border);
    }
    .collab-inbox-header-title {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.1px;
      color: var(--fg, #e4e4e7);
    }
    .collab-inbox-header-title svg {
      color: var(--collab-violet);
      flex-shrink: 0;
    }
    .collab-inbox-header-pill {
      font-size: 9.5px;
      font-weight: 500;
      padding: 1px 6px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--collab-violet) 12%, transparent);
      color: var(--collab-violet);
      border: 1px solid color-mix(in srgb, var(--collab-violet) 25%, transparent);
      font-family: var(--font-mono, monospace);
    }
    .collab-inbox-header-actions {
      display: flex;
      align-items: center;
      gap: 2px;
    }
    .collab-inbox-text-btn {
      background: transparent;
      border: none;
      color: var(--muted, #888);
      font-size: 10.5px;
      font-family: inherit;
      cursor: pointer;
      padding: 3px 6px;
      border-radius: 5px;
      transition: color 0.15s ease, background 0.15s ease;
    }
    .collab-inbox-text-btn:hover {
      color: var(--fg, #e4e4e7);
      background: var(--surface-hover);
    }
    .collab-inbox-close-btn {
      background: transparent;
      border: none;
      color: var(--muted, #888);
      font-size: 15px;
      cursor: pointer;
      line-height: 1;
      padding: 1px 5px;
      border-radius: 5px;
      transition: color 0.15s ease, background 0.15s ease;
    }
    .collab-inbox-close-btn:hover {
      color: var(--fg, #e4e4e7);
      background: var(--surface-hover);
    }
    .collab-inbox-tabs {
      display: flex;
      gap: 2px;
      padding: 6px 10px;
      border-bottom: 1px solid var(--border);
      overflow-x: auto;
      scrollbar-width: none;
    }
    .collab-inbox-tabs::-webkit-scrollbar {
      display: none;
    }
    .collab-inbox-tab {
      background: transparent;
      border: 1px solid transparent;
      border-radius: 5px;
      padding: 3px 8px;
      font-size: 10.5px;
      font-weight: 500;
      color: var(--muted, #888);
      cursor: pointer;
      transition: all 0.12s ease;
      white-space: nowrap;
      font-family: inherit;
    }
    .collab-inbox-tab:hover {
      color: var(--fg, #e4e4e7);
      background: var(--surface-hover);
    }
    .collab-inbox-tab.active {
      background: var(--surface-hover);
      color: var(--fg, #e4e4e7);
      border-color: var(--border);
      font-weight: 600;
    }
    .collab-inbox-list {
      flex: 1;
      overflow-y: auto;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-height: 0;
      max-height: 350px;
    }
    .collab-inbox-empty {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 2px;
      padding: 26px 16px;
      text-align: center;
      color: var(--muted, #888);
    }
    .collab-inbox-empty svg {
      width: 20px;
      height: 20px;
      opacity: 0.45;
    }
    .collab-inbox-empty .empty-title {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--fg, #e4e4e7);
      margin-top: 6px;
    }
    .collab-inbox-empty .empty-sub {
      font-size: 10.5px;
      color: var(--muted, #888);
      max-width: 210px;
      line-height: 1.45;
    }
    .collab-inbox-item {
      border-radius: 7px;
      padding: 8px 10px;
      background: transparent;
      border: 1px solid var(--border);
      font-size: 12px;
      transition: border-color 0.15s ease, background 0.15s ease;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .collab-inbox-item:hover {
      background: var(--surface-hover);
      border-color: var(--popover-border);
    }
    .collab-inbox-item.unread {
      border-left: 2px solid var(--collab-violet);
      background: color-mix(in srgb, var(--collab-violet) 6%, transparent);
    }
    .collab-inbox-item-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 11px;
      font-weight: 600;
    }
    .collab-inbox-item-title {
      display: flex;
      align-items: center;
      gap: 6px;
      color: var(--fg, #e4e4e7);
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .collab-inbox-item-time {
      font-size: 9.5px;
      color: var(--muted, #777);
      font-family: var(--font-mono, monospace);
      flex-shrink: 0;
      opacity: 0.8;
    }
    .collab-inbox-item-body {
      color: var(--fg, #d4d4d8);
      font-size: 11.5px;
      line-height: 1.5;
      word-break: break-word;
      max-height: 110px;
      overflow-y: auto;
    }
    .collab-inbox-item-footer {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 6px;
      margin-top: 2px;
      padding-top: 5px;
      border-top: 1px solid var(--border);
    }

    .waterfall-callout-popover .popover-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 6px;
    }

    .waterfall-callout-popover .popover-badge {
      font-size: 11px;
      font-weight: 600;
      color: #c084fc;
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .waterfall-callout-popover .popover-close-btn {
      background: transparent;
      border: none;
      color: var(--muted, #888);
      font-size: 15px;
      cursor: pointer;
      padding: 0 2px;
      line-height: 1;
    }

    .waterfall-callout-popover .popover-close-btn:hover {
      color: var(--fg, #e4e4e7);
    }

    .waterfall-callout-popover .popover-body {
      font-size: 11px;
      line-height: 1.45;
      color: var(--fg, #e4e4e7);
      opacity: 0.9;
      margin-bottom: 10px;
    }

    .waterfall-callout-popover .popover-footer {
      display: flex;
      justify-content: flex-end;
    }

    .waterfall-callout-popover .popover-action-btn {
      background: linear-gradient(135deg, #7c3aed, #6366f1);
      color: #fff;
      border: none;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 500;
      padding: 4px 10px;
      cursor: pointer;
      transition: opacity 0.15s ease;
    }

    .waterfall-callout-popover .popover-action-btn:hover {
      opacity: 0.9;
    }

    #btn-top-waterfall.waterfall-highlight {
      position: relative;
      color: #c084fc;
      box-shadow: 0 0 0 2px rgba(139, 92, 246, 0.4);
      animation: waterfallPulse 2s infinite ease-in-out;
    }

    /* ─── Resilient Error Recovery Card & Retry Actions ────────────────── */
    .andromity-error-card,
    .error-card {
      width: 100%;
      background: var(--vscode-editorWidget-background, rgba(var(--tint), 0.02));
      border: 1px solid var(--vscode-widget-border, var(--border, rgba(var(--tint), 0.08)));
      border-radius: var(--radius, 6px);
      padding: 10px 12px;
      margin: 8px 0;
      box-sizing: border-box;
      font-size: 12px;
      line-height: 1.5;
      color: var(--fg, #e4e4e7);
      animation: errorCardFadeIn 0.15s ease-out;
    }

    @keyframes errorCardFadeIn {
      from { opacity: 0; transform: translateY(2px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .error-card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 5px;
    }

    .error-header-left {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .error-header-icon {
      color: var(--muted, #888888);
      flex-shrink: 0;
      display: inline-flex;
      align-items: center;
    }

    .error-title {
      font-weight: 600;
      font-size: 12px;
      color: var(--fg, #e4e4e7);
      letter-spacing: -0.01em;
    }

    .error-badge {
      font-size: 9px;
      font-weight: 500;
      padding: 1.5px 5.5px;
      border-radius: 3px;
      letter-spacing: 0.3px;
      text-transform: uppercase;
      background: rgba(var(--tint), 0.04);
      color: var(--muted, #888888);
      border: 1px solid var(--border, rgba(var(--tint), 0.08));
    }

    .error-card-body {
      font-size: 11.5px;
      color: var(--muted, #9ca3af);
      margin-bottom: 8px;
      line-height: 1.5;
    }

    .error-card-body strong {
      color: var(--fg, #ffffff);
      font-weight: 600;
    }

    .error-details {
      margin: 5px 0 8px 0;
      background: rgba(0, 0, 0, 0.2);
      border: 1px solid var(--border, rgba(var(--tint), 0.06));
      border-radius: 4px;
      padding: 5px 8px;
      font-size: 11px;
    }

    .error-details summary {
      cursor: pointer;
      color: var(--muted, #888888);
      font-weight: 500;
      font-size: 10.5px;
      user-select: none;
      transition: color 0.12s ease;
      outline: none;
    }

    .error-details summary:hover {
      color: var(--fg, #e4e4e7);
    }

    .error-code {
      margin-top: 5px;
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--muted, #a1a1aa);
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 110px;
      overflow-y: auto;
      background: transparent;
      border: none;
      padding: 0;
      line-height: 1.4;
    }

    .error-card-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      margin-top: 6px;
    }

    .btn-error-retry {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      background: var(--vscode-button-background, #007fd4);
      color: var(--vscode-button-foreground, #ffffff);
      border: 1px solid var(--vscode-button-border, transparent);
      border-radius: var(--radius, 4px);
      font-size: 11px;
      font-weight: 500;
      padding: 4px 10px;
      cursor: pointer;
      transition: background 0.12s ease, opacity 0.12s ease;
      font-family: inherit;
    }

    .btn-error-retry:hover {
      background: var(--vscode-button-hoverBackground, #026ec1);
    }

    .btn-error-retry:active {
      opacity: 0.85;
    }

    .btn-error-secondary {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      background: var(--vscode-button-secondaryBackground, rgba(var(--tint), 0.05));
      color: var(--vscode-button-secondaryForeground, var(--fg, #e4e4e7));
      border: 1px solid var(--vscode-button-secondaryBorder, var(--border, rgba(var(--tint), 0.1)));
      border-radius: var(--radius, 4px);
      font-size: 11px;
      font-weight: 500;
      padding: 4px 10px;
      cursor: pointer;
      transition: all 0.12s ease;
      font-family: inherit;
    }

    .btn-error-secondary:hover {
      background: var(--vscode-button-secondaryHoverBackground, rgba(var(--tint), 0.09));
      border-color: rgba(var(--tint), 0.18);
      color: var(--fg, #ffffff);
    }

    .images-skipped-notice {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px 8px;
      margin: 2px 0 10px;
      padding: 6px 8px 6px 10px;
      font-size: 11.5px;
      line-height: 1.45;
      color: var(--muted);
      background: rgba(var(--tint), 0.03);
      border: 1px solid var(--border);
      border-radius: 6px;
    }
    .images-skipped-icon { display: inline-flex; flex-shrink: 0; }
    .images-skipped-text { flex: 1 1 220px; min-width: 0; }
    .images-skipped-action { flex-shrink: 0; }

    ${getPromptStyles()}
    ${getTurnRailStyles()}
    ${getActionRailStyles()}
`;
}
