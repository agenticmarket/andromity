export interface PlanLike {
  title?: unknown;
  status?: unknown;
  steps?: unknown;
  body?: unknown;
  plan_md?: unknown;
  description?: unknown;
  questions?: unknown;
}

const LINE_BREAKS = /[\s\u0085]+/g;

function textOf(value: unknown): string {
  if (value && typeof value === "object") {
    const v = value as { title?: unknown; text?: unknown; question?: unknown };
    for (const candidate of [v.title, v.text, v.question]) {
      if (typeof candidate === "string" && candidate.trim()) return candidate;
    }
    return "";
  }
  return value === null || value === undefined ? "" : String(value);
}

export const planText = (value: unknown): string => textOf(value).replace(LINE_BREAKS, " ").trim();

function stepStatus(step: unknown): string {
  return step && typeof step === "object" ? String((step as { status?: unknown }).status ?? "pending").trim().toLowerCase() : "pending";
}

function heading(text: string): string {
  return text.endsWith("#") ? `${text} #` : text;
}

function closeFences(body: string): string {
  const fences = body.split("\n").filter((line) => /^ {0,3}(```|~~~)/.test(line)).length;
  return fences % 2 === 1 ? body + "\n```" : body;
}

export function hasPlan(plan: unknown): plan is PlanLike {
  return !!plan && typeof plan === "object" && planText((plan as PlanLike).title) !== "";
}

export function planToMarkdown(plan: PlanLike): string {
  const out: string[] = [`# ${heading(planText(plan.title))}`, "", `Status: ${planText(plan.status) || "pending"}`];
  const items: string[] = [];
  for (const step of Array.isArray(plan.steps) ? plan.steps : []) {
    const text = planText(step);
    if (!text) continue;
    const status = stepStatus(step);
    const note = status === "failed" ? " (failed)" : status === "skipped" ? " (skipped)" : status === "active" || status === "in_progress" ? " (in progress)" : "";
    items.push(`- [${status === "done" ? "x" : " "}] ${text}${note}`);
  }
  if (items.length) out.push("", "## Checklist", "", ...items);
  const body = [plan.body, plan.plan_md, plan.description].find((v) => typeof v === "string" && v.trim()) as string | undefined;
  if (body) out.push("", closeFences(body.replace(/\r\n?/g, "\n").trim()));
  const questions = Array.isArray(plan.questions) ? plan.questions.map(planText).filter(Boolean) : [];
  if (questions.length) out.push("", "## Open questions", "", ...questions.map((q) => `- ${q}`));
  return out.join("\n") + "\n";
}

export function planFileName(plan: PlanLike): string {
  const slug = planText(plan.title)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug ? `plan-${slug}.md` : "plan.md";
}
