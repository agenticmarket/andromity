export function getWeekCardStyles(): string {
  return `
    /* ─── Home card: Your week with Andromity / Activity map ─── */
    .week-card {
      --week-ok: var(--vscode-testing-iconPassed, #3fb950);
      --week-bad: var(--vscode-testing-iconFailed, #f14c4c);
      --week-warn: var(--vscode-editorWarning-foreground, #d29922);
      --week-link: var(--vscode-textLink-foreground, #3794ff);
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 10px 12px 8px;
      margin-top: 6px;
      background: var(--vscode-editorWidget-background, transparent);
      border: 1px solid var(--popover-border);
      border-radius: 7px;
      box-sizing: border-box;
      color: var(--fg);
    }
    .week-card[hidden], .week-card-body[hidden], .week-card-note[hidden], .week-feedback[hidden] { display: none; }
    .week-card-body { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
    .week-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
    .week-card-titles { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
    .week-card-title {
      font-size: 11px; font-weight: 600; letter-spacing: 0.8px; text-transform: uppercase; opacity: 0.8;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .week-card-sub { font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; }
    .week-card-hide, .week-link {
      background: none; border: 0; padding: 2px 4px; font: inherit; font-size: 11px; cursor: pointer;
      color: var(--muted); border-radius: 3px; text-decoration: underline; flex-shrink: 0;
    }
    .week-link { color: var(--week-link); font-size: 11.5px; }
    .week-card-hide:hover, .week-link:hover { color: var(--fg); }
    .week-card button:focus-visible, .week-share-dialog button:focus-visible, .week-share-dialog select:focus-visible,
    .week-share-dialog input:focus-visible, .week-feedback input:focus-visible {
      outline: 2px solid var(--vscode-focusBorder, #007fd4); outline-offset: 2px;
    }
    .week-slides { display: grid; min-width: 0; overflow: hidden; padding: 3px; margin: -3px; }
    .week-slide {
      grid-area: 1 / 1; min-width: 0; display: flex; flex-direction: column; gap: 9px;
      opacity: 0; visibility: hidden; transform: translateX(14px); pointer-events: none;
    }
    .week-slide.is-active { opacity: 1; visibility: visible; transform: none; pointer-events: auto; }
    .week-card.is-single #week-slide-activity, .week-card.is-single .week-card-nav { display: none; }
    @media (prefers-reduced-motion: no-preference) {
      .week-slide { transition: opacity 0.28s ease, transform 0.28s ease, visibility 0s linear 0.28s; }
      .week-slide.is-active { transition: opacity 0.28s ease, transform 0.28s ease, visibility 0s; }
    }
    .week-headline { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
    .week-big { font-size: 22px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; }
    .week-what { font-weight: 600; font-size: 12.5px; }
    .week-lines { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
    .week-add { color: var(--week-ok); font-weight: 600; }
    .week-del { color: var(--week-bad); font-weight: 600; }
    .week-facts { display: flex; flex-direction: column; gap: 5px; font-size: 12px; }
    .week-fact { display: flex; align-items: flex-start; gap: 7px; min-width: 0; }
    .week-fact svg { flex: none; width: 14px; height: 14px; margin-top: 2px; }
    .week-fact span { min-width: 0; overflow-wrap: anywhere; }
    .week-fact.ok svg { color: var(--week-ok); }
    .week-fact.time svg { color: var(--week-link); }
    .week-fact.guard svg { color: var(--week-warn); }
    .week-fact code {
      font-family: var(--font-mono); font-size: 11px; padding: 0 4px; border-radius: 3px;
      background: rgba(var(--tint), 0.08); overflow-wrap: anywhere;
    }
    .week-biggest { border-top: 1px solid var(--popover-border); padding-top: 8px; font-size: 12px; min-width: 0; }
    .week-biggest-k { font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; color: var(--muted); }
    .week-biggest-task { font-weight: 600; margin: 1px 0; overflow-wrap: anywhere; }
    .week-biggest-m { color: var(--muted); font-size: 11px; }
    .week-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .week-btn {
      font: inherit; font-size: 12px; border-radius: 5px; padding: 5px 10px; cursor: pointer; display: inline-flex;
      align-items: center; gap: 6px; color: var(--vscode-button-secondaryForeground, var(--fg));
      background: var(--vscode-button-secondaryBackground, var(--surface-hover));
      border: 1px solid var(--popover-border);
    }
    .week-btn:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground, var(--surface-active)); }
    .week-btn.primary {
      color: var(--vscode-button-foreground, #fff); background: var(--vscode-button-background, #0e639c);
      border-color: var(--vscode-button-background, #0e639c);
    }
    .week-btn.primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground, #1177bb); }
    .week-btn:disabled { opacity: 0.55; cursor: default; }
    .week-fine { font-size: 10.5px; color: var(--muted); }
    .week-empty-title { font-size: 13px; font-weight: 600; }
    .week-empty-text { font-size: 12px; color: var(--muted); line-height: 1.45; }
    .week-map { min-width: 0; }
    .week-map svg { display: block; width: 100%; max-width: 460px; height: auto; }
    .week-map-foot { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--muted); font-size: 11px; }
    .week-map-foot strong { color: var(--fg); font-weight: 600; }
    .week-card-nav { display: flex; align-items: center; justify-content: center; gap: 10px; }
    .week-nav-btn {
      display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0;
      border-radius: 50%; border: 1px solid transparent; background: none; color: var(--muted); cursor: pointer;
    }
    .week-nav-btn:hover { color: var(--fg); background: var(--surface-hover); }
    .week-dots { display: inline-flex; gap: 4px; }
    .week-dot {
      width: 22px; height: 22px; padding: 0; border: 0; background: none; cursor: pointer; position: relative; border-radius: 50%;
    }
    .week-dot::before {
      content: ""; position: absolute; left: 50%; top: 50%; width: 7px; height: 7px; margin: -3.5px 0 0 -3.5px;
      border-radius: 50%; background: var(--muted); opacity: 0.55;
    }
    .week-dot.is-active::before { background: var(--week-link); opacity: 1; }
    .week-feedback {
      display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; font-size: 11.5px; color: var(--muted);
      border-top: 1px solid var(--popover-border); padding-top: 7px;
    }
    .week-feedback input[type="text"] {
      flex: 1 1 140px; min-width: 0; font: inherit; font-size: 11.5px; padding: 3px 6px; color: var(--vscode-input-foreground, var(--fg));
      background: var(--vscode-input-background, transparent); border: 1px solid var(--vscode-input-border, var(--popover-border)); border-radius: 4px;
    }
    .week-feedback-error { color: var(--week-bad); flex-basis: 100%; }
    .week-thumb {
      display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 24px; padding: 0; cursor: pointer;
      color: var(--fg); background: none; border: 1px solid var(--popover-border); border-radius: 5px;
    }
    .week-thumb:hover { background: var(--surface-hover); }
    .week-card-note { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; font-size: 12px; }
    .week-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; margin: 0; }

    .week-share-dialog {
      background: var(--vscode-editor-background, var(--bg)); color: var(--fg); border: 1px solid var(--popover-border);
      border-radius: 10px; padding: 14px; width: min(720px, calc(100vw - 24px)); max-height: 92vh; overflow-y: auto;
    }
    .week-share-dialog::backdrop { background: rgba(0, 0, 0, 0.6); }
    .week-share-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .week-share-head h2 { font-size: 14px; font-weight: 600; }
    .week-share-hint { font-size: 11.5px; color: var(--muted); margin: 6px 0; }
    .week-share-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin: 8px 0; font-size: 12px; }
    .week-share-controls label { display: inline-flex; align-items: center; gap: 6px; }
    .week-share-controls select {
      font: inherit; color: var(--vscode-dropdown-foreground, var(--fg)); background: var(--vscode-dropdown-background, transparent);
      border: 1px solid var(--vscode-dropdown-border, var(--popover-border)); border-radius: 4px; padding: 3px 6px; max-width: 100%;
    }
    .week-share-preview { padding: 10px; background: rgba(0, 0, 0, 0.15); border-radius: 8px; text-align: center; }
    .week-share-preview img { max-width: 100%; max-height: 46vh; object-fit: contain; border-radius: 6px; }
    .week-share-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 10px; }
    .week-share-status { font-size: 12px; min-height: 1.2em; margin-top: 6px; color: var(--muted); }

    body.vscode-high-contrast .week-card,
    body.vscode-high-contrast-light .week-card { background: transparent; border-color: var(--vscode-contrastBorder, currentColor); }
    body.vscode-high-contrast .week-btn, body.vscode-high-contrast .week-thumb, body.vscode-high-contrast .week-nav-btn,
    body.vscode-high-contrast-light .week-btn, body.vscode-high-contrast-light .week-thumb, body.vscode-high-contrast-light .week-nav-btn {
      border-color: var(--vscode-contrastBorder, currentColor);
    }
    body.vscode-high-contrast .week-card-sub, body.vscode-high-contrast .week-lines, body.vscode-high-contrast .week-map-foot,
    body.vscode-high-contrast .week-fine, body.vscode-high-contrast .week-feedback { color: var(--fg); }
  `;
}
