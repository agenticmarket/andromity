import * as vscode from "vscode";
import * as os from "node:os";
import * as path from "node:path";
import { recordFeatureUse } from "../telemetry/featureUsage.js";

export const DECLINED_KEY = "andromity.repositoryPromptDeclined";
export const CREATE = "Create repository";
export const NEVER = "Don't ask again";
const MAX_DECLINED = 100;
const INIT_TIMEOUT_MS = 120_000;
const FAILED = "Git couldn't create the repository. Run git init in this folder yourself.";
const STILL_WORKING = "Creating the repository is taking a while, so Andromity stopped waiting. Git may still be committing " +
  "the folder's files; check the folder in a few minutes before trying again.";

interface InitClient {
  call<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
}

interface InitResult {
  success?: unknown;
  error?: unknown;
}

const asked = new Set<string>();

function folderKey(folder: string): string | null {
  if (!folder.trim() || folder.includes("\0")) return null;
  const windows = process.platform === "win32";
  let value = folder;
  if (windows) {
    value = value.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
    if (!/^([a-zA-Z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(value)) return null;
  }
  if (!path.isAbsolute(value)) return null;
  const normal = path.normalize(value);
  const root = path.parse(normal).root;
  const trimmed = normal.length > root.length ? normal.replace(/[\\/]+$/, "") : normal;
  if (trimmed.length <= root.length || path.dirname(trimmed) === trimmed) return null;
  let home = "";
  try {
    home = path.normalize(os.homedir()).replace(/[\\/]+$/, "");
  } catch {
    home = "";
  }
  const key = windows ? trimmed.toLowerCase() : trimmed;
  if (home && key === (windows ? home.toLowerCase() : home)) return null;
  return key;
}

function usable(state: unknown): state is vscode.Memento {
  return !!state && typeof state === "object" && typeof (state as vscode.Memento).get === "function";
}

function declined(state: vscode.Memento): string[] {
  try {
    const stored = state.get<unknown>(DECLINED_KEY);
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

async function remember(state: vscode.Memento, key: string): Promise<void> {
  try {
    if (typeof state.update !== "function") return;
    await state.update(DECLINED_KEY, [...declined(state).filter((item) => item !== key), key].slice(-MAX_DECLINED));
  } catch {
    return;
  }
}

function shown(text: unknown): string {
  return typeof text === "string" && text.trim() ? text.trim().slice(0, 400) : FAILED;
}

/** Offers, once per folder and window, to create a Git repository so undo can restore files.
 *  Creates nothing unless the person picks Create repository. */
export async function offerRepository(client: InitClient | null | undefined, projectPath: unknown, state: vscode.Memento | undefined): Promise<void> {
  if (!client || !usable(state) || typeof projectPath !== "string") return;
  const key = folderKey(projectPath);
  if (!key || asked.has(key) || declined(state).includes(key)) return;
  asked.add(key);
  recordFeatureUse("repo_prompt_shown");
  let choice: string | undefined;
  try {
    choice = await vscode.window.showInformationMessage(
      `${path.basename(projectPath) || projectPath} has no Git repository, so undo can't restore files Andromity changes. ` +
        "Create one? Andromity will run git init and commit the folder's current files as a starting point.",
      CREATE,
      NEVER,
    );
  } catch {
    return;
  }
  if (choice === NEVER) {
    recordFeatureUse("repo_prompt_declined");
    await remember(state, key);
    return;
  }
  if (choice !== CREATE) return;
  let result: InitResult | null = null;
  let timedOut = false;
  try {
    result = await client.call<InitResult>("git.init_repository", { project_path: projectPath }, INIT_TIMEOUT_MS);
  } catch (err) {
    timedOut = /\btimeout\b/i.test(err instanceof Error ? err.message : String(err));
    result = null;
  }
  try {
    if (result && result.success === true) {
      recordFeatureUse("repo_prompt_created");
      await vscode.window.showInformationMessage("Created a Git repository and committed the current files. Undo restores files from your next prompt on.");
      return;
    }
    await vscode.window.showWarningMessage(timedOut ? STILL_WORKING : shown(result?.error));
  } catch {
    return;
  }
}
