/**
 * Text people typed, cleaned for display and saving.
 *
 * "�" (U+FFFD) is what's left when an emoji or other character was lost
 * before it reached us (a phone keyboard or a copy-paste that couldn't encode
 * it). The original can't be recovered, so we drop the placeholder rather
 * than show a broken diamond. Real emojis are kept.
 */
export function cleanText(input: string | null | undefined): string {
  return (input ?? "").replace(/�/g, "").replace(/[ \t]+$/gm, "").trim();
}

/** A link to an Instagram profile from "@handle", "handle" or a full URL; null if there's nothing usable. */
export function instagramUrl(handle: string | null | undefined): string | null {
  const h = (handle ?? "").trim();
  if (!h) return null;
  if (/^https?:\/\//i.test(h)) return h;
  const name = h.replace(/^@/, "").replace(/^(www\.)?instagram\.com\//i, "").replace(/\/+$/, "");
  return /^[A-Za-z0-9._]{1,30}$/.test(name) ? `https://www.instagram.com/${name}/` : null;
}
