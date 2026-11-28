/** When to ask whether the home card was useful. Pure state transitions so the rules are testable without VS Code;
 *  WeekCardController keeps the state in globalState and shows the question under the card. */

import { MAX_FEEDBACK_LENGTH } from "./feedbackSubmit.js";

export type WeekCardRating = "up" | "down";

export interface WeekCardFeedbackState {
  status: "active" | "never";
  /** Times the card was shown in a VS Code session, counted whether or not anything was asked. */
  views: number;
  /** Times the question was shown since the last answer. */
  asks: number;
  answers: number;
  lastAnswerAtView: number;
}

export const WEEK_CARD_FEEDBACK_KEY = "andromity.weekCardFeedback";
export const WEEK_CARD_FEEDBACK_RULES = {
  /** Stop asking someone who has seen the question this many times without answering, until their next answer cycle. */
  maxAsksPerAnswer: 5,
  maxAnswers: 3,
  /** Sessions that showed the card between an answer and the next time the question is shown. */
  reaskAfterViews: 10,
};
const COUNT_LIMIT = 1_000_000;

const RATING_MESSAGE: Record<WeekCardRating, string> = { up: "[week up]", down: "[week down]" };
const NOTE_PREFIX: Record<WeekCardRating, string> = { up: "[week note up] ", down: "[week note down] " };
/** The longest prefix a note carries, so the box can be limited to what will be accepted. */
export const WEEK_CARD_NOTE_PREFIX_MAX = NOTE_PREFIX.down.length;

export function initialWeekCardFeedbackState(): WeekCardFeedbackState {
  return { status: "active", views: 0, asks: 0, answers: 0, lastAnswerAtView: 0 };
}

/** Fills gaps in stored state so a partial, older or tampered shape never throws. */
export function normalizeWeekCardFeedbackState(raw: unknown): WeekCardFeedbackState {
  const base = initialWeekCardFeedbackState();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const value = raw as Partial<Record<keyof WeekCardFeedbackState, unknown>>;
  const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), COUNT_LIMIT) : 0);
  const views = count(value.views);
  return {
    status: value.status === "never" ? "never" : "active",
    views,
    asks: count(value.asks),
    answers: count(value.answers),
    lastAnswerAtView: Math.min(count(value.lastAnswerAtView), views),
  };
}

export function afterWeekCardViewed(state: WeekCardFeedbackState): WeekCardFeedbackState {
  return { ...state, views: Math.min(state.views + 1, COUNT_LIMIT) };
}

export function shouldAskWeekCardFeedback(state: WeekCardFeedbackState): boolean {
  if (state.status !== "active" || state.answers >= WEEK_CARD_FEEDBACK_RULES.maxAnswers) return false;
  if (state.asks >= WEEK_CARD_FEEDBACK_RULES.maxAsksPerAnswer) return false;
  return state.answers === 0 || state.views - state.lastAnswerAtView >= WEEK_CARD_FEEDBACK_RULES.reaskAfterViews;
}

export function afterWeekCardAsked(state: WeekCardFeedbackState): WeekCardFeedbackState {
  return { ...state, asks: Math.min(state.asks + 1, COUNT_LIMIT) };
}

export function afterWeekCardAnswered(state: WeekCardFeedbackState): WeekCardFeedbackState {
  return { ...state, answers: Math.min(state.answers + 1, COUNT_LIMIT), asks: 0, lastAnswerAtView: state.views };
}

export function afterWeekCardNever(state: WeekCardFeedbackState): WeekCardFeedbackState {
  return { ...state, status: "never" };
}

export function isWeekCardRating(value: unknown): value is WeekCardRating {
  return value === "up" || value === "down";
}

/** The anonymous answer itself, stored apart from the telemetry ID like the other in-product answers. */
export function weekCardRatingMessage(rating: WeekCardRating): string {
  return RATING_MESSAGE[rating];
}

export function weekCardNoteMessage(rating: WeekCardRating, text: string): string {
  return NOTE_PREFIX[rating] + text.trim();
}

/** Returns an error for the note box, or null when the note can be sent. */
export function validateWeekCardNote(rating: WeekCardRating, text: unknown): string | null {
  if (typeof text !== "string" || !text.trim()) return "Write a note first.";
  const length = weekCardNoteMessage(rating, text).length;
  if (length > MAX_FEEDBACK_LENGTH) return `Please keep it shorter (now ${length} of ${MAX_FEEDBACK_LENGTH} characters).`;
  return null;
}
