/**
 * Files attached to admin-written emails (newsletters / approved-vendor sends)
 * and the images placed in their body. Shared by the compose modal (checks
 * before upload) and POST /api/admin/newsletter (checks again before sending).
 *
 * Files never pass through the API route — Vercel caps a request body at
 * 4.5 MB. The browser uploads them to Firebase Storage and sends only their
 * storage paths; the route looks each one up (lib/broadcastAttachments.ts) and
 * Resend fetches it by URL when it builds the email.
 *
 * Limits: up to 5 files, 10 MB in total. Attachments grow by about a third
 * when encoded into an email, so 10 MB arrives as about 13.5 MB — inside
 * Gmail's 25 MB, Outlook.com's 20 MB and most company mail servers, and well
 * under Resend's 40 MB per email.
 */

export interface EmailAttachment {
  /** Firebase Storage path, under ATTACHMENT_FOLDER */
  path: string;
  /** Name the recipient sees */
  filename: string;
  /** Bytes */
  size: number;
  contentType: string;
}

/** Storage folders (see storage.rules → /newsletters) */
export const ATTACHMENT_FOLDER = "newsletters/attachments";
export const BODY_IMAGE_FOLDER = "newsletters/images";

const MB = 1024 * 1024;
export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 10 * MB;
export const MAX_TOTAL_ATTACHMENT_BYTES = 10 * MB;
/** Body images: shrunk in the browser first, so this only stops odd cases (e.g. a huge GIF) */
export const MAX_BODY_IMAGE_BYTES = 5 * MB;
/** Longest side of a body image. Emails are 600px wide, so 1200px stays sharp on retina screens. */
export const BODY_IMAGE_MAX_SIDE = 1200;

/**
 * Resend can't attach files to batch sends, so emails with attachments go one
 * by one (spaced for Resend's rate limit). The page sends this many recipients
 * per request, which keeps each request well inside Vercel's time limit.
 */
export const MAX_RECIPIENTS_WITH_ATTACHMENTS = 25;

/** Documents, spreadsheets, slides and pictures. No archives or programs (spam filters block them). */
export const ATTACHMENT_EXTENSIONS = [
  "pdf", "doc", "docx", "xls", "xlsx", "csv", "ppt", "pptx", "txt", "rtf",
  "odt", "ods", "jpg", "jpeg", "png", "gif", "webp",
] as const;

/** For the file picker's `accept` attribute */
export const ATTACHMENT_ACCEPT = ATTACHMENT_EXTENSIONS.map((e) => `.${e}`).join(",");

export function fileExtension(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name.trim());
  return m ? m[1].toLowerCase() : "";
}

/** "1.2 MB" / "340 KB" */
export function formatBytes(bytes: number): string {
  if (bytes >= MB) return `${(bytes / MB).toFixed(1).replace(/\.0$/, "")} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * A file name that's safe in a storage path and an email: no folders, no
 * control or path characters, at most 120 characters, extension kept.
 */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f"*:<>?|#%[\]{}^~`]/g, "").replace(/\s+/g, " ").trim();
  const ext = fileExtension(cleaned);
  const stem = (ext ? cleaned.slice(0, -(ext.length + 1)) : cleaned).replace(/^\.+/, "").trim() || "attachment";
  const maxStem = 120 - (ext ? ext.length + 1 : 0);
  return ext ? `${stem.slice(0, maxStem)}.${ext}` : stem.slice(0, 120);
}

/** Plain-language reason a picked file can't be attached, or null if it's fine. */
export function attachmentProblem(file: { name: string; size: number }): string | null {
  const ext = fileExtension(file.name);
  if (!(ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext)) {
    return `"${file.name}" can't be attached. Use a PDF, Word, Excel, PowerPoint, text or image file.`;
  }
  if (file.size <= 0) return `"${file.name}" is empty.`;
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return `"${file.name}" is ${formatBytes(file.size)}. Each file can be up to ${formatBytes(MAX_ATTACHMENT_BYTES)}.`;
  }
  return null;
}

/** Problem with adding `adding` to the files already attached, or null. */
export function attachmentListProblem(current: { size: number }[], adding: { size: number }[]): string | null {
  if (current.length + adding.length > MAX_ATTACHMENTS) {
    return `You can attach up to ${MAX_ATTACHMENTS} files.`;
  }
  const total = [...current, ...adding].reduce((n, f) => n + f.size, 0);
  if (total > MAX_TOTAL_ATTACHMENT_BYTES) {
    return `Attachments can be up to ${formatBytes(MAX_TOTAL_ATTACHMENT_BYTES)} in total (these would be ${formatBytes(total)}).`;
  }
  return null;
}

/** True when `path` is a file in the attachments folder (no "..", no nested tricks). */
export function isAttachmentPath(path: string): boolean {
  if (!path.startsWith(`${ATTACHMENT_FOLDER}/`)) return false;
  const rest = path.slice(ATTACHMENT_FOLDER.length + 1);
  return rest.length > 0 && rest.length <= 300 && rest.split("/").every((part) => part && part !== "." && part !== "..");
}

/**
 * Validates attachments sent to the API (untrusted JSON). Returns the cleaned
 * list, or a plain-language error. Sizes here are what the browser reported —
 * the route checks the stored file's real size again before sending.
 */
export function parseAttachments(
  value: unknown,
): { ok: true; attachments: EmailAttachment[] } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, attachments: [] };
  if (!Array.isArray(value)) return { ok: false, error: "The attachments couldn't be read. Please attach them again." };

  const attachments: EmailAttachment[] = [];
  for (const raw of value) {
    const a = raw as Partial<Record<keyof EmailAttachment, unknown>> | null;
    if (
      !a ||
      typeof a.path !== "string" ||
      typeof a.filename !== "string" ||
      typeof a.size !== "number" ||
      !Number.isFinite(a.size) ||
      !isAttachmentPath(a.path)
    ) {
      return { ok: false, error: "The attachments couldn't be read. Please attach them again." };
    }
    const filename = safeFileName(a.filename);
    const problem = attachmentProblem({ name: filename, size: a.size });
    if (problem) return { ok: false, error: problem };
    attachments.push({
      path: a.path,
      filename,
      size: a.size,
      contentType: typeof a.contentType === "string" ? a.contentType.slice(0, 100) : "",
    });
  }
  const listProblem = attachmentListProblem([], attachments);
  if (listProblem) return { ok: false, error: listProblem };
  return { ok: true, attachments };
}
