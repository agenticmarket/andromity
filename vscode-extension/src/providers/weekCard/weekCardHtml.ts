import { escapeHtml } from "../webviewSecurity.js";

const CHEVRON_LEFT = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"></polyline></svg>';
const CHEVRON_RIGHT = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>';

/** The home card, between Recent Sessions and the gateway card. Hidden until the page has the numbers; the page fills
 *  both slides with textContent. */
export function getWeekCardHtml(): string {
  return `<section class="week-card" id="week-card" aria-roledescription="carousel" aria-label="Your week with Andromity" hidden>
          <div class="week-card-body" id="week-card-body">
            <div class="week-card-head">
              <div class="week-card-titles">
                <span class="week-card-title" id="week-card-title">Your week with Andromity</span>
                <span class="week-card-sub" id="week-card-sub"></span>
              </div>
              <button type="button" class="week-card-hide" id="week-card-hide" title="Hide this card. You can turn it back on under Personalisation.">Hide</button>
            </div>
            <div class="week-slides">
              <div class="week-slide is-active" id="week-slide-week" role="group" aria-roledescription="slide" aria-label="1 of 2: Your week"></div>
              <div class="week-slide" id="week-slide-activity" role="group" aria-roledescription="slide" aria-label="2 of 2: Activity map" aria-hidden="true" inert></div>
            </div>
            <div class="week-card-nav" id="week-card-nav">
              <button type="button" class="week-nav-btn" id="week-prev" aria-label="Previous slide">${CHEVRON_LEFT}</button>
              <div class="week-dots" role="tablist" aria-label="Choose a slide">
                <button type="button" class="week-dot is-active" role="tab" id="week-dot-0" aria-controls="week-slide-week" aria-selected="true" aria-label="Your week" tabindex="0"></button>
                <button type="button" class="week-dot" role="tab" id="week-dot-1" aria-controls="week-slide-activity" aria-selected="false" aria-label="Activity map" tabindex="-1"></button>
              </div>
              <button type="button" class="week-nav-btn" id="week-next" aria-label="Next slide">${CHEVRON_RIGHT}</button>
            </div>
            <div class="week-feedback" id="week-card-feedback" hidden></div>
            <p class="week-sr" id="week-card-live" role="status" aria-live="polite"></p>
          </div>
          <div class="week-card-note" id="week-card-note" hidden>
            <p id="week-card-note-text" role="status">The weekly card is hidden. Turn it back on under Personalisation.</p>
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
