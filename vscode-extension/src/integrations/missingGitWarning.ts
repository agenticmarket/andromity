import * as vscode from "vscode";

export const GIT_DOWNLOAD_URL = "https://git-scm.com/downloads";
export const MISSING_GIT_MESSAGE =
  "Git was not found. Andromity still edits files, but undo snapshots, Changes Review, receipt diffs and pull requests need Git. Install Git, then reload the window.";
const DOWNLOAD = "Download Git";

interface SystemInfoClient {
  call<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
}

let warned = false;

/** Warns once per window when the engine reports that no git program is on its PATH. */
export async function warnIfGitMissing(client: SystemInfoClient | null | undefined): Promise<void> {
  if (warned || !client) return;
  let info: unknown;
  try {
    info = await client.call<unknown>("system.info", {}, 8000);
  } catch {
    return;
  }
  if (warned || !info || typeof info !== "object" || (info as { git_available?: unknown }).git_available !== false) return;
  warned = true;
  try {
    const choice = await vscode.window.showWarningMessage(MISSING_GIT_MESSAGE, DOWNLOAD);
    if (choice === DOWNLOAD) await vscode.env.openExternal(vscode.Uri.parse(GIT_DOWNLOAD_URL));
  } catch {
    return;
  }
}
