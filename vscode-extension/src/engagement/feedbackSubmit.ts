/** Sends a note the user typed into the feedback box. Only the note, the email address they chose to add, the client,
 *  OS family and extension version are sent: no telemetry ID, session or workspace data. */

export const FEEDBACK_ENDPOINT = "https://telemetry.agenticmarket.dev/feedback";
export const MAX_FEEDBACK_LENGTH = 2000;
export const MAX_EMAIL_LENGTH = 254;
const EMAIL = /^[^\s\p{C}@<>()[\]\\,;:"]{1,64}@(?:[^\s\p{C}@<>()[\]\\,;:".]{1,63}\.){1,8}[^\s\p{C}@<>()[\]\\,;:".]{2,63}$/u;
const TIMEOUT_MS = 10_000;

export interface FeedbackPayload {
  message: string;
  client: "vscode";
  os: "windows" | "darwin" | "linux" | "unknown";
  version: string;
  /** Set by the in-chat check-in; a plain note leaves these out. */
  sentiment?: "love" | "ok" | "bad";
  annoyances?: string[];
}

export function osFamily(platform: string): FeedbackPayload["os"] {
  if (platform === "win32") return "windows";
  if (platform === "darwin" || platform === "linux") return platform;
  return "unknown";
}

/** Returns the typed address, empty when none was typed, or an error to show. */
export function cleanEmail(input: unknown): { email: string } | { error: string } {
  const email = typeof input === "string" ? input.trim() : "";
  if (!email) return { email };
  if (email.length > MAX_EMAIL_LENGTH || !EMAIL.test(email)) {
    return { error: "That doesn't look like an email address. Check it, or leave it empty." };
  }
  return { email };
}

/** The server keeps one text per note, so the address is its last line. */
function withEmail(message: string, email: string): string {
  const note = message.trim();
  if (!email) return note;
  return note ? `${note}\n\nEmail: ${email}` : `Email: ${email}`;
}

/** Returns an error for the input box, or null when the note can be sent. */
export function validateFeedback(message: string, email = ""): string | null {
  const length = message.trim().length;
  const max = MAX_FEEDBACK_LENGTH - (withEmail(message, email).length - length);
  if (length > max) return `Please keep it under ${max} characters (now ${length}).`;
  return null;
}

export function feedbackPayload(message: string, version: string, platform: string, email = ""): FeedbackPayload {
  return { message: withEmail(message, email), client: "vscode", os: osFamily(platform), version };
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean }>;

export async function submitFeedback(payload: FeedbackPayload, fetchImpl: FetchLike = fetch): Promise<boolean> {
  try {
    const response = await fetchImpl(FEEDBACK_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}
