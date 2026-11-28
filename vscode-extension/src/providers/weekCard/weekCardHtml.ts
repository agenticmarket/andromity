import { escapeHtml } from "../webviewSecurity.js";

const CHEVRON_RIGHT = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>';

/** The home card under the starters: Recent sessions, This week and Activity as tabs. Hidden until the page has the
 *  week's numbers; until then, and whenever the weekly card is off, Recent Sessions stands on its own above it. The page
 *  moves the Recent Sessions section into the first panel and fills the others with textContent. */
export function getWeekCardHtml(): string {
  return `<section class="week-card" id="week-card" aria-label="Your work" hidden>
          <div class="week-card-body" id="week-card-body">
            <div class="week-card-head">
              <div class="week-tabs" role="tablist" aria-label="Home" id="week-tabs">
                <button type="button" class="week-tab" role="tab" id="week-tab-recent" aria-controls="week-pane-recent" aria-selected="false" tabindex="-1">Recent</button>
                <button type="button" class="week-tab" role="tab" id="week-tab-week" aria-controls="week-slide-week" aria-selected="false" tabindex="-1">This week</button>
                <button type="button" class="week-tab" role="tab" id="week-tab-activity" aria-controls="week-slide-activity" aria-selected="false" tabindex="-1">Activity</button>
              </div>
              <span class="week-card-title" id="week-card-title" hidden>Your week with Andromity</span>
              <div class="week-card-actions">
                <button type="button" class="week-card-all" id="week-card-all" data-action="view-all-sessions" title="View all sessions in drawer" hidden><span>All</span>${CHEVRON_RIGHT}</button>
                <button type="button" class="week-card-hide" id="week-card-hide" title="Hide your weekly stats. You can turn them back on under Personalisation.">Hide stats</button>
              </div>
            </div>
            <span class="week-card-sub" id="week-card-sub"></span>
            <div class="week-panes">
              <div class="week-pane" id="week-pane-recent" role="tabpanel" aria-labelledby="week-tab-recent" hidden></div>
              <div class="week-pane" id="week-slide-week" role="tabpanel" aria-labelledby="week-tab-week" hidden></div>
              <div class="week-pane" id="week-slide-activity" role="tabpanel" aria-labelledby="week-tab-activity" hidden></div>
            </div>
            <div class="week-feedback" id="week-card-feedback" hidden></div>
            <p class="week-sr" id="week-card-live" role="status" aria-live="polite"></p>
          </div>
          <div class="week-card-note" id="week-card-note" hidden>
            <p id="week-card-note-text" role="status">Your weekly stats are hidden. Turn them back on under Personalisation.</p>
            <button type="button" class="week-btn" id="week-card-open-settings">Open Personalisation</button>
          </div>
        </section>`;
}

/** The share dialog. The logo is a data URI so the canvas stays untainted and can be exported. */
export function getWeekShareDialogHtml(logoDataUri: string): string {
  const logo = logoDataUri.startsWith("data:image/png;base64,") ? logoDataUri : "";
  return `<dialog class="week-share-dialog" id="week-share-dialog" aria-labelledby="week-share-title">
    <img id="week-brand-logo" src="${escapeHtml(logo)}" alt="" hidden>
    <div class="week-share-head">
      <h2 id="week-share-title">Share your week</h2>
      <button type="button" class="week-btn" id="week-share-close" aria-label="Close share preview">Close</button>
    </div>
    <p class="week-share-hint">Only numbers appear. No code, prompts, file names or commands. Project names appear only if you tick the box.</p>
    <div class="week-share-controls">
      <label>Format <select id="week-share-format"><option value="square">Square · 1080 × 1080</option><option value="landscape">X · 1200 × 675</option><option value="story">Story · 1080 × 1920</option></select></label>
      <label><input type="checkbox" id="week-share-projects"> Show project names</label>
    </div>
    <div class="week-share-preview"><img id="week-share-preview" alt="Preview of your weekly share image"></div>
    <div class="week-share-actions">
      <button type="button" class="week-btn" id="week-share-copy-image">Copy image</button>
      <button type="button" class="week-btn" id="week-share-caption">Copy caption</button>
      <button type="button" class="week-btn primary" id="week-share-save">Save PNG</button>
    </div>
    <p class="week-share-status" id="week-share-status" role="status" aria-live="polite"></p>
  </dialog>`;
}
