import type { WeekActivityDay, WeekBiggestTask, WeekData, WeekTests } from "./types.js";

const MAX_COUNT = 10_000_000;
const MAX_TEXT = { title: 80, project: 40, example: 60 };
const MAX_LISTED = 6;
const MAX_SCANNED_ITEMS = 100;
const MAX_SCANNED_CHARS = 4000;
const MAX_DAYS = 400;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_DAYS = 126;
// Control, bidirectional, invisible, blank-looking and tag characters, which can disguise text.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.min(Math.floor(value), MAX_COUNT) : 0;
}

/** A YYYY-MM-DD string that names a real calendar day. */
function realDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Plain text of at most `limit` UTF-16 units, never ending in half a character. Rendered with textContent, so this
 *  only keeps odd characters out. */
function text(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const clean = value.slice(0, MAX_SCANNED_CHARS).replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  return clean.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
}

function strings(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (let index = 0; index < value.length && index < MAX_SCANNED_ITEMS && out.length < MAX_LISTED; index++) {
    const item = text(value[index], limit);
    if (item) out.push(item);
  }
  return out;
}

function biggest(value: unknown): WeekBiggestTask | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const files = count(raw.files);
  if (!files) return null;
  const tests: WeekTests = raw.tests === "green" || raw.tests === "failed" || raw.tests === "unknown" ? raw.tests : "none";
  const seconds = count(raw.seconds);
  return {
    title: text(raw.title, MAX_TEXT.title) || "Untitled task",
    files,
    tests,
    seconds: seconds || null,
    project: text(raw.project, MAX_TEXT.project),
  };
}

function activity(value: unknown): Record<string, WeekActivityDay> {
  const out: Record<string, WeekActivityDay> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [day, entry] of Object.entries(value as Record<string, unknown>).slice(0, MAX_DAYS)) {
    if (!realDay(day) || !entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    out[day] = { tokens: count(raw.tokens), count: count(raw.count) };
  }
  return out;
}

/** The engine's weekly summary, or null when it is not one. Numbers become safe integers, text is shortened and
 *  stripped of hidden characters, and lists are bounded, so the page never has to trust the engine's answer. */
export function readWeek(raw: unknown): WeekData | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const window = value.window as Record<string, unknown> | undefined;
  if (value.success !== true || !window || typeof window !== "object" || !realDay(window.start) || !realDay(window.end)) return null;
  return {
    window: { start: window.start, end: window.end, days: Math.min(count(window.days) || 7, MAX_DAYS) },
    sessions: count(value.sessions),
    tasks: count(value.tasks),
    files_changed: count(value.files_changed),
    projects: count(value.projects),
    project_names: strings(value.project_names, MAX_TEXT.project),
    lines_added: count(value.lines_added),
    lines_removed: count(value.lines_removed),
    check_runs: count(value.check_runs),
    test_runs: count(value.test_runs),
    tasks_with_tests: count(value.tasks_with_tests),
    tasks_tests_green: Math.min(count(value.tasks_tests_green), count(value.tasks_with_tests)),
    agent_seconds: count(value.agent_seconds),
    plans_approved: count(value.plans_approved),
    risky_stopped: count(value.risky_stopped),
    risky_examples: strings(value.risky_examples, MAX_TEXT.example).slice(0, 2),
    sensitive_kept: count(value.sensitive_kept),
    biggest: biggest(value.biggest),
    activity: activity(value.activity),
    activity_days: Math.min(count(value.activity_days) || DEFAULT_DAYS, MAX_DAYS),
    truncated: value.truncated === true,
  };
}
