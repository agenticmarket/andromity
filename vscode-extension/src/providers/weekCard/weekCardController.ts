import * as vscode from "vscode";
import { airGapOffMessage } from "../../airgap.js";
import { currentAirGap } from "../../airgapState.js";
import { recordFeatureUse } from "../../telemetry/featureUsage.js";
import { feedbackPayload, submitFeedback } from "../../engagement/feedbackSubmit.js";
import { saveShareImage } from "../../shareImage/saveShareImage.js";
import {
  WEEK_CARD_FEEDBACK_KEY,
  afterWeekCardAnswered,
  afterWeekCardAsked,
  afterWeekCardNever,
  afterWeekCardViewed,
  isWeekCardRating,
  normalizeWeekCardFeedbackState,
  shouldAskWeekCardFeedback,
  validateWeekCardNote,
  weekCardNoteMessage,
  weekCardRatingMessage,
  type WeekCardFeedbackState,
} from "../../engagement/weekCardFeedback.js";
import { readWeek } from "./weekData.js";
import type { WeekCardConfigMessage, WeekCardFeedbackStep, WeekCardPageMessage, WeekData, WeekRpc } from "./types.js";

/** Chat page messages the home card handles. */
export const WEEK_CARD_MESSAGES: ReadonlySet<unknown> = new Set([
  "week_card_load", "week_card_hide", "week_card_event", "week_card_rate", "week_card_note", "week_card_note_skip",
  "week_card_feedback_never", "week_card_feedback_sync", "week_card_save_image", "week_card_copy_caption",
]);

export const WEEK_CARD_SETTING = "home.weekCard";
/** What the page may report, each mapped to one fixed usage-telemetry name. */
const PAGE_EVENTS: Record<string, string> = {
  slide_activity: "week_card_slide_activity",
  share_opened: "week_card_share_opened",
  share_copied: "week_card_share_copied",
};
const LOAD_TIMEOUT_MS = 20_000;
const MAX_CAPTION = 2000;
const LOAD_FAILED = "Your week could not be loaded. Try again in a moment.";
const ENGINE_OFF = "Andromity's engine is not running yet. Your week appears when it starts.";
const RATING_FAILED = "Your answer couldn't be sent right now. Try again in a moment.";
const NOTE_FAILED = "Your note couldn't be sent right now. Try again in a moment.";
const NOTE_THANKS = "Thanks, your note was sent.";

type Post = (message: WeekCardPageMessage) => void;

/** Whether a card has anything on it to have an opinion about. */
function weekHasNumbers(week: WeekData): boolean {
  return week.tasks > 0 && week.files_changed + week.lines_added + week.lines_removed + week.check_runs + week.agent_seconds +
    week.plans_approved + week.risky_stopped + week.sensitive_kept > 0;
}

/** The home card's side that needs VS Code: the on/off setting, the engine call that builds the card, the anonymous
 *  "do you like this card" answers and saving the share image. Nothing is read from the engine while the card is off. */
export class WeekCardController {
  private _step: WeekCardFeedbackStep = "unknown";
  private _busy = false;
  private _storageFailed = false;
  private _shown = false;
  private _loading: Promise<WeekData | null> | null = null;

  constructor(
    private readonly _context: vscode.ExtensionContext,
    private readonly _rpc: () => WeekRpc | null,
  ) {}

  enabled(): boolean {
    return vscode.workspace.getConfiguration("andromity").get<boolean>(WEEK_CARD_SETTING, true) !== false;
  }

  configMessage(): WeekCardConfigMessage {
    return { type: "week_card_config", enabled: this.enabled() };
  }

  /** Handles the home card's messages from a chat page. Returns false for any other message. */
  async handleMessage(message: { type?: unknown; [key: string]: unknown }, post: Post): Promise<boolean> {
    switch (message.type) {
      case "week_card_load":
        await this._load(post);
        return true;
      case "week_card_hide":
        await this._hide(post);
        return true;
      case "week_card_event": {
        const feature = typeof message.event === "string" && Object.prototype.hasOwnProperty.call(PAGE_EVENTS, message.event)
          ? PAGE_EVENTS[message.event] : undefined;
        if (feature && this.enabled()) recordFeatureUse(feature);
        return true;
      }
      case "week_card_rate":
        await this._rate(message.rating, post);
        return true;
      case "week_card_note":
        await this._sendNote(message.message, post);
        return true;
      case "week_card_note_skip":
        if (this._step === "note-up" || this._step === "note-down") this._step = "none";
        this._postFeedback(post);
        return true;
      case "week_card_feedback_never":
        if (this._step === "ask") {
          this._step = "none";
          await this._update(afterWeekCardNever);
          recordFeatureUse("week_card_rating_off");
        }
        this._postFeedback(post);
        return true;
      case "week_card_feedback_sync":
        this._postFeedback(post);
        return true;
      case "week_card_save_image":
        await this._saveImage(message, post);
        return true;
      case "week_card_copy_caption":
        await this._copyCaption(message.caption, post);
        return true;
      default:
        return false;
    }
  }

  private async _load(post: Post): Promise<void> {
    if (!this.enabled()) {
      post(this.configMessage());
      return;
    }
    const rpc = this._rpc();
    if (!rpc) {
      post({ type: "week_card_data", ok: false, error: ENGINE_OFF, feedback: "none" });
      return;
    }
    const week = await this._fetch(rpc);
    if (!this.enabled()) {
      post(this.configMessage());
      return;
    }
    if (!week) {
      post({ type: "week_card_data", ok: false, error: LOAD_FAILED, feedback: "none" });
      return;
    }
    if (!this._shown) {
      this._shown = true;
      recordFeatureUse("week_card_shown");
    }
    await this._decideFeedback(week);
    post({ type: "week_card_data", ok: true, week, feedback: weekHasNumbers(week) ? this._step : "none" });
  }

  /** Pages loading together share one engine call. */
  private _fetch(rpc: WeekRpc): Promise<WeekData | null> {
    if (!this._loading) {
      this._loading = rpc.call<unknown>("usage.week", {}, LOAD_TIMEOUT_MS)
        .then(readWeek, () => null)
        .finally(() => { this._loading = null; });
    }
    return this._loading;
  }

  private async _hide(post: Post): Promise<void> {
    try {
      await vscode.workspace.getConfiguration("andromity").update(WEEK_CARD_SETTING, false, vscode.ConfigurationTarget.Global);
    } catch {
      void vscode.window.showWarningMessage("The weekly card could not be hidden. Turn it off under Personalisation.");
      return;
    }
    if (this.enabled()) {
      void vscode.window.showWarningMessage("The weekly card is turned on in this workspace's settings, so it stays on here. Turn it off under Personalisation.");
      post(this.configMessage());
      return;
    }
    recordFeatureUse("week_card_hidden");
    post(this.configMessage());
  }

  private _state(): WeekCardFeedbackState {
    try {
      return normalizeWeekCardFeedbackState(this._context.globalState.get(WEEK_CARD_FEEDBACK_KEY));
    } catch {
      this._storageFailed = true;
      return normalizeWeekCardFeedbackState(undefined);
    }
  }

  /** Saves the next question state and says whether it was saved. Storage trouble never stops the card from showing,
   *  and once a write fails the question is not asked again this session, because its limits could not be kept. */
  private async _update(change: (state: WeekCardFeedbackState) => WeekCardFeedbackState): Promise<WeekCardFeedbackState> {
    const next = change(this._state());
    try {
      await this._context.globalState.update(WEEK_CARD_FEEDBACK_KEY, next);
    } catch {
      this._storageFailed = true;
    }
    return next;
  }

  /** Decided once per VS Code session, when a card with real numbers first shows. The question is shown only after
   *  the counts that limit it have been saved. */
  private async _decideFeedback(week: WeekData): Promise<void> {
    if (this._step !== "unknown" || !weekHasNumbers(week)) return;
    this._step = "none";
    const state = await this._update(afterWeekCardViewed);
    if (this._storageFailed || currentAirGap().enabled || !shouldAskWeekCardFeedback(state)) return;
    await this._update(afterWeekCardAsked);
    if (this._storageFailed) return;
    this._step = "ask";
    recordFeatureUse("week_card_rating_shown");
  }

  private _postFeedback(post: Post, error?: string, notice?: string): void {
    post({ type: "week_card_feedback_state", step: this._step, busy: this._busy, error, notice });
  }

  /** The answer counts only once it has been sent, so a failed send leaves the question to be answered again. */
  private async _rate(rating: unknown, post: Post): Promise<void> {
    if (this._step !== "ask" || !isWeekCardRating(rating) || this._busy) {
      this._postFeedback(post);
      return;
    }
    if (currentAirGap().enabled) {
      this._step = "none";
      this._postFeedback(post, airGapOffMessage("sending feedback"));
      return;
    }
    this._busy = true;
    let sent = false;
    try {
      sent = await submitFeedback(feedbackPayload(weekCardRatingMessage(rating), this._version(), process.platform));
    } finally {
      this._busy = false;
    }
    if (!sent) {
      this._postFeedback(post, RATING_FAILED);
      return;
    }
    await this._update(afterWeekCardAnswered);
    if (this._step === "ask") this._step = rating === "up" ? "note-up" : "note-down";
    this._postFeedback(post);
  }

  private async _sendNote(text: unknown, post: Post): Promise<void> {
    const rating = this._step === "note-up" ? "up" : this._step === "note-down" ? "down" : null;
    if (!rating || this._busy) {
      this._postFeedback(post);
      return;
    }
    if (currentAirGap().enabled) {
      this._step = "none";
      this._postFeedback(post, airGapOffMessage("sending feedback"));
      return;
    }
    const invalid = validateWeekCardNote(rating, text);
    if (invalid) {
      this._postFeedback(post, invalid);
      return;
    }
    this._busy = true;
    let sent = false;
    try {
      sent = await submitFeedback(feedbackPayload(weekCardNoteMessage(rating, text as string), this._version(), process.platform));
    } finally {
      this._busy = false;
    }
    if (!sent) {
      this._postFeedback(post, NOTE_FAILED);
      return;
    }
    this._step = "none";
    this._postFeedback(post, undefined, NOTE_THANKS);
  }

  private async _saveImage(message: Record<string, unknown>, post: Post): Promise<void> {
    try {
      const result = await saveShareImage({ image: message.image, format: message.format, kind: "week" }, "Save weekly card");
      if (result === "saved") {
        recordFeatureUse("week_card_share_saved");
        void vscode.window.showInformationMessage("Weekly card saved.");
      }
      post({ type: "week_card_image_result", success: result === "saved", cancelled: result === "cancelled" });
    } catch {
      post({ type: "week_card_image_result", success: false });
      void vscode.window.showErrorMessage("Could not save the weekly card. Try again and choose a writable folder.");
    }
  }

  private async _copyCaption(caption: unknown, post: Post): Promise<void> {
    if (typeof caption !== "string" || !caption || caption.length > MAX_CAPTION) {
      post({ type: "week_card_caption_result", success: false });
      return;
    }
    try {
      await vscode.env.clipboard.writeText(caption);
    } catch {
      post({ type: "week_card_caption_result", success: false });
      return;
    }
    recordFeatureUse("week_card_share_copied");
    post({ type: "week_card_caption_result", success: true });
  }

  private _version(): string {
    return String(this._context.extension?.packageJSON?.version || "");
  }
}
