/**
 * Search on the admin Email List (app/admin/subscribers/page.tsx).
 * Case-insensitive, ignores extra spaces, and every word has to match
 * somewhere: "ada gmail" finds Ada Obi <ada.obi@gmail.com>.
 * Only filters what's shown, copied and exported; never who a newsletter goes to.
 */

/** "  Ada   OBI " → "ada obi" */
export const normalizeSearch = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

/** True when every word of `query` appears in one of `fields` (an empty query matches everything). */
export function matchesSearch(query: string, fields: (string | undefined | null)[]): boolean {
  const words = normalizeSearch(query).split(" ").filter(Boolean);
  if (words.length === 0) return true;
  const haystack = normalizeSearch(fields.filter(Boolean).join(" \u0000 "));
  return words.every((w) => haystack.includes(w));
}
