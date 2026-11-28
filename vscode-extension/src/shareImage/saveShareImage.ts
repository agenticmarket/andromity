import * as vscode from "vscode";
import { homedir } from "os";
import { join } from "path";
import { decodeUsagePng, shareImageName } from "../panels/usage/usageImage.js";
import type { ShareImageMessage } from "./types.js";

/** Saves a share image a webview drew. The webview's bytes are checked first (a bounded PNG and nothing else), and
 *  the person picks the place. Throws when the image is not valid or cannot be written. */
export async function saveShareImage(message: ShareImageMessage, saveLabel: string): Promise<"saved" | "cancelled"> {
  const bytes = decodeUsagePng(message.image);
  const target = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(join(homedir(), shareImageName(message.kind, message.format))),
    filters: { "PNG image": ["png"] },
    saveLabel,
  });
  if (!target) return "cancelled";
  await vscode.workspace.fs.writeFile(target, bytes);
  return "saved";
}
