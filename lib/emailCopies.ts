/**
 * "Send a copy to" on the Email List compose window (app/admin/subscribers).
 *
 * Campaigns go out as one email per recipient, so a real CC would land in the
 * CC'd person's inbox once per recipient and show their address to everyone.
 * Instead, each address here gets ONE copy of the campaign, on its own (with
 * their own unsubscribe link, like every email). Copies aren't added to the
 * campaign's recipients, so "Resend to new" never sends them again.
 */

export const MAX_COPY_RECIPIENTS = 20;

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

export type CopyList = { emails: string[]; invalid: string[]; tooMany: boolean };

/**
 * Addresses typed into the field: separated by commas, semicolons, spaces or
 * new lines; "Name <a@b.com>" is accepted. Lower-cased and de-duplicated;
 * addresses already among the campaign's recipients are dropped (they get it
 * anyway).
 */
export function parseCopyList(text: string, alreadySending: Iterable<string> = []): CopyList {
  const skip = new Set([...alreadySending].map((e) => e.trim().toLowerCase()));
  const emails: string[] = [];
  const invalid: string[] = [];
  const parts = text
    .replace(/[^<>]*<([^>]+)>/g, " $1 ") // "Name <a@b.com>" → a@b.com
    .split(/[\s,;]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (const part of parts) {
    const email = part.toLowerCase();
    if (!EMAIL.test(email)) {
      invalid.push(part);
      continue;
    }
    if (skip.has(email) || emails.includes(email)) continue;
    emails.push(email);
  }
  return { emails, invalid, tooMany: emails.length > MAX_COPY_RECIPIENTS };
}

/** A plain-language problem with the list, or "" when it can be sent. */
export function copyListProblem(list: CopyList): string {
  if (list.invalid.length) {
    const shown = list.invalid.slice(0, 3).join(", ");
    return `${list.invalid.length === 1 ? "This isn't" : "These aren't"} a valid email address: ${shown}${list.invalid.length > 3 ? "…" : ""}`;
  }
  if (list.tooMany) return `You can send copies to up to ${MAX_COPY_RECIPIENTS} people at a time.`;
  return "";
}
