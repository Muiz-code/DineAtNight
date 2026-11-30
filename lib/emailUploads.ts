/**
 * Browser only: uploads for the email compose modal on /admin/subscribers.
 * Both go straight from the browser to Firebase Storage (never through an API
 * route — Vercel caps request bodies at 4.5 MB). See lib/emailAttachments.ts
 * for the limits and storage.rules → /newsletters for who can read them.
 *
 *   uploadEmailImage      — a picture in the email body (public, referenced by URL)
 *   uploadEmailAttachment — a document attached to the email (admin-only; Resend
 *                           fetches it with its tokened download URL)
 */

import { deleteObject, getDownloadURL, ref, uploadBytes, uploadBytesResumable } from "firebase/storage";
import { storage } from "./firebase";
import { shrinkImage } from "./shrinkImage";
import {
  ATTACHMENT_FOLDER,
  BODY_IMAGE_FOLDER,
  BODY_IMAGE_MAX_SIDE,
  MAX_BODY_IMAGE_BYTES,
  formatBytes,
  safeFileName,
  type EmailAttachment,
} from "./emailAttachments";

const uniqueId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

/** Thrown with a message that can go straight on screen */
export class UploadProblem extends Error {}

/** Width in pixels of a picture, or undefined if the browser can't read it */
async function pixelWidth(blob: Blob): Promise<number | undefined> {
  try {
    const bitmap = await createImageBitmap(blob);
    const width = bitmap.width;
    bitmap.close();
    return width;
  } catch {
    return undefined;
  }
}

/**
 * Shrinks the picture (longest side 1200px, JPEG/PNG so every mail app can
 * show it) and uploads it. Returns its public URL and width — the email uses
 * the width so Outlook shows it at the right size.
 */
export async function uploadEmailImage(file: File): Promise<{ src: string; width?: number }> {
  if (!/^image\/(jpeg|png|gif|webp|heic|heif|avif)$/.test(file.type)) {
    throw new UploadProblem("Use a JPG, PNG or GIF picture.");
  }
  const shrunk = await shrinkImage(file, { maxSide: BODY_IMAGE_MAX_SIDE, forEmail: true });
  // Not shrunk: only JPEG, PNG and GIF can go in an email as they are
  if (!shrunk && !/^image\/(jpeg|png|gif)$/.test(file.type)) {
    throw new UploadProblem("This picture's format can't be shown in every email app. Save it as a JPG or PNG and try again.");
  }
  const blob: Blob = shrunk?.blob ?? file;
  if (blob.size > MAX_BODY_IMAGE_BYTES) {
    throw new UploadProblem(`This picture is ${formatBytes(blob.size)}. Pictures in an email can be up to ${formatBytes(MAX_BODY_IMAGE_BYTES)}.`);
  }
  const ext = shrunk?.ext ?? (file.type === "image/png" ? "png" : file.type === "image/gif" ? "gif" : "jpg");
  const snap = await uploadBytes(ref(storage, `${BODY_IMAGE_FOLDER}/${uniqueId()}.${ext}`), blob, {
    contentType: shrunk?.type ?? file.type,
    cacheControl: "public, max-age=31536000",
  });
  return { src: await getDownloadURL(snap.ref), width: await pixelWidth(blob) };
}

/** Uploads a file to attach to the email. Checks (type, size) are done by the caller with attachmentProblem. */
export function uploadEmailAttachment(file: File, onProgress?: (fraction: number) => void): Promise<EmailAttachment> {
  const filename = safeFileName(file.name);
  const path = `${ATTACHMENT_FOLDER}/${uniqueId()}/${filename}`;
  const contentType = file.type || "application/octet-stream";
  return new Promise((resolve, reject) => {
    const task = uploadBytesResumable(ref(storage, path), file, { contentType });
    task.on(
      "state_changed",
      (s) => onProgress?.(s.totalBytes ? s.bytesTransferred / s.totalBytes : 0),
      reject,
      () => resolve({ path, filename, size: file.size, contentType }),
    );
  });
}

/** Opens an attachment in a new tab (admins can read the folder). */
export async function attachmentDownloadUrl(path: string): Promise<string> {
  return getDownloadURL(ref(storage, path));
}

/** Removes an attachment that was taken off the email before it was sent. Best effort. */
export async function deleteEmailAttachment(path: string): Promise<void> {
  try {
    await deleteObject(ref(storage, path));
  } catch (err) {
    console.error("[emailUploads] couldn't delete removed attachment", path, err);
  }
}
