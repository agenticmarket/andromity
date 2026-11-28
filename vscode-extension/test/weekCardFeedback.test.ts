import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MAX_FEEDBACK_LENGTH } from "../src/engagement/feedbackSubmit.js";
import {
  WEEK_CARD_FEEDBACK_RULES,
  WEEK_CARD_NOTE_PREFIX_MAX,
  afterWeekCardAnswered,
  afterWeekCardAsked,
  afterWeekCardNever,
  afterWeekCardViewed,
  initialWeekCardFeedbackState,
  isWeekCardRating,
  normalizeWeekCardFeedbackState,
  shouldAskWeekCardFeedback,
  validateWeekCardNote,
  weekCardNoteMessage,
  weekCardRatingMessage,
} from "../src/engagement/weekCardFeedback.js";

describe("week card feedback rules", () => {
  it("asks on the first view, and stops after five asks without an answer", () => {
    let state = initialWeekCardFeedbackState();
    assert.equal(shouldAskWeekCardFeedback(state), true);
    for (let i = 0; i < WEEK_CARD_FEEDBACK_RULES.maxAsksPerAnswer; i++) {
      assert.equal(shouldAskWeekCardFeedback(state), true);
      state = afterWeekCardAsked(afterWeekCardViewed(state));
    }
    assert.equal(shouldAskWeekCardFeedback(state), false);
  });

  it("asks again only after enough views since an answer, and never after the third answer", () => {
    let state = initialWeekCardFeedbackState();
    for (let answer = 1; answer <= WEEK_CARD_FEEDBACK_RULES.maxAnswers; answer++) {
      state = afterWeekCardAnswered(afterWeekCardAsked(afterWeekCardViewed(state)));
      assert.equal(state.answers, answer);
      assert.equal(state.asks, 0);
      assert.equal(shouldAskWeekCardFeedback(state), false);
      for (let i = 0; i < WEEK_CARD_FEEDBACK_RULES.reaskAfterViews - 1; i++) state = afterWeekCardViewed(state);
      assert.equal(shouldAskWeekCardFeedback(state), false);
      state = afterWeekCardViewed(state);
      assert.equal(shouldAskWeekCardFeedback(state), answer < WEEK_CARD_FEEDBACK_RULES.maxAnswers);
    }
  });

  it("Don't ask again is permanent", () => {
    const state = afterWeekCardNever(initialWeekCardFeedbackState());
    assert.equal(shouldAskWeekCardFeedback(state), false);
    assert.equal(shouldAskWeekCardFeedback(afterWeekCardViewed(state)), false);
  });

  it("repairs stored state that is partial, tampered or of the wrong type", () => {
    for (const raw of [undefined, null, 7, "x", [], { views: -4, asks: "many", answers: NaN, status: 5 }]) {
      assert.deepEqual(normalizeWeekCardFeedbackState(raw), initialWeekCardFeedbackState());
    }
    const clamped = normalizeWeekCardFeedbackState({ status: "never", views: 3, asks: 2.9, answers: 1, lastAnswerAtView: 99 });
    assert.deepEqual(clamped, { status: "never", views: 3, asks: 2, answers: 1, lastAnswerAtView: 3 });
    assert.ok(normalizeWeekCardFeedbackState({ views: 1e12 }).views <= 1_000_000);
  });

  it("sends the answers as [week up] and [week down], and notes behind their own prefix", () => {
    assert.equal(weekCardRatingMessage("up"), "[week up]");
    assert.equal(weekCardRatingMessage("down"), "[week down]");
    assert.equal(weekCardNoteMessage("up", "  nice  "), "[week note up] nice");
    assert.equal(weekCardNoteMessage("down", "meh"), "[week note down] meh");
    assert.ok(isWeekCardRating("up") && isWeekCardRating("down"));
    for (const value of ["UP", "", null, 1, {}]) assert.equal(isWeekCardRating(value), false);
  });

  it("accepts a note only when it is text that fits the shared limit", () => {
    assert.equal(validateWeekCardNote("up", "good"), null);
    assert.match(String(validateWeekCardNote("up", "   ")), /Write a note/);
    assert.match(String(validateWeekCardNote("up", 12)), /Write a note/);
    const longest = "x".repeat(MAX_FEEDBACK_LENGTH - WEEK_CARD_NOTE_PREFIX_MAX);
    assert.equal(validateWeekCardNote("down", longest), null);
    assert.match(String(validateWeekCardNote("down", longest + "x")), /shorter/);
  });
});
