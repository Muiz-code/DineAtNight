/**
 * Server only: turns the attachments the compose modal uploaded (storage paths)
 * into Resend attachments ({ filename, path: <download URL> }). Resend fetches
 * each file by URL when it builds the email, so the files never pass through
 * our API route (Vercel's 4.5 MB request limit) or sit in memory here.
 *
 * Each file is looked up in Storage first: it must still exist, and the real
 * stored sizes (not what the browser said) must fit the limits.
 */

import { getStorageFileInfo } from "./firebase-admin";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  formatBytes,
  type EmailAttachment,
} from "./emailAttachments";

export type ResendAttachment = { filename: string; path: string };

export async function resolveAttachments(
  attachments: EmailAttachment[],
): Promise<{ ok: true; attachments: ResendAttachment[] } | { ok: false; error: string; status: number }> {
  const resolved: ResendAttachment[] = [];
  let total = 0;
  for (const a of attachments) {
    let info: Awaited<ReturnType<typeof getStorageFileInfo>>;
    try {
      info = await getStorageFileInfo(a.path);
    } catch (err) {
      console.error(`[newsletter] couldn't look up attachment ${a.path}:`, err);
      return { ok: false, status: 500, error: "The attachments couldn't be checked right now. Please try again, or contact the site developer if it keeps happening." };
    }
    if (!info) {
      return { ok: false, status: 400, error: `"${a.filename}" is no longer available. Remove it and attach it again.` };
    }
    if (info.size > MAX_ATTACHMENT_BYTES) {
      return { ok: false, status: 400, error: `"${a.filename}" is ${formatBytes(info.size)}. Each file can be up to ${formatBytes(MAX_ATTACHMENT_BYTES)}.` };
    }
    total += info.size;
    resolved.push({ filename: a.filename, path: info.downloadUrl });
  }
  if (total > MAX_TOTAL_ATTACHMENT_BYTES) {
    return { ok: false, status: 400, error: `Attachments can be up to ${formatBytes(MAX_TOTAL_ATTACHMENT_BYTES)} in total.` };
  }
  return { ok: true, attachments: resolved };
}
