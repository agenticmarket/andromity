/** The seven days of work the engine's `usage.week` answers with, after the extension has checked every field. */
export interface WeekWindow {
  /** Local calendar dates, YYYY-MM-DD, both included. */
  start: string;
  end: string;
  days: number;
}

export type WeekTests = "green" | "failed" | "unknown" | "none";

export interface WeekBiggestTask {
  title: string;
  files: number;
  tests: WeekTests;
  seconds: number | null;
  project: string;
}

export interface WeekActivityDay {
  tokens: number;
  count: number;
}

export interface WeekData {
  window: WeekWindow;
  sessions: number;
  tasks: number;
  files_changed: number;
  projects: number;
  project_names: string[];
  lines_added: number;
  lines_removed: number;
  check_runs: number;
  test_runs: number;
  tasks_with_tests: number;
  tasks_tests_green: number;
  agent_seconds: number;
  plans_approved: number;
  risky_stopped: number;
  risky_examples: string[];
  sensitive_kept: number;
  biggest: WeekBiggestTask | null;
  /** Tokens and sessions per UTC day, keyed YYYY-MM-DD, as the Usage tab groups them. */
  activity: Record<string, WeekActivityDay>;
  activity_days: number;
  truncated: boolean;
}

export type WeekCardFeedbackStep = "unknown" | "ask" | "note-up" | "note-down" | "none";

export interface WeekCardConfigMessage {
  type: "week_card_config";
  enabled: boolean;
}

export interface WeekCardDataMessage {
  type: "week_card_data";
  ok: boolean;
  week?: WeekData;
  error?: string;
  feedback: WeekCardFeedbackStep;
  /** Which tab the card opens on: This week on the first view of a day with new results, otherwise Recent. */
  open?: "week" | "recent";
}

export interface WeekCardFeedbackMessage {
  type: "week_card_feedback_state";
  step: WeekCardFeedbackStep;
  busy: boolean;
  error?: string;
  notice?: string;
}

export interface WeekCardImageResultMessage {
  type: "week_card_image_result";
  success: boolean;
  cancelled?: boolean;
}

export interface WeekCardCaptionResultMessage {
  type: "week_card_caption_result";
  success: boolean;
}

export type WeekCardPageMessage =
  | WeekCardConfigMessage
  | WeekCardDataMessage
  | WeekCardFeedbackMessage
  | WeekCardImageResultMessage
  | WeekCardCaptionResultMessage;

/** The part of the engine connection the card uses. */
export interface WeekRpc {
  call<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T>;
}
