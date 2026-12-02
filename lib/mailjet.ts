/**
 * Server only: sends newsletter emails through Mailjet's Send API v3.1
 * (POST https://api.mailjet.com/v3.1/send) with plain fetch — one JSON call,
 * so the SDK isn't worth the extra dependency.
 *
 * Environment variables (server-only):
 *   MAILJET_API_KEY, MAILJET_SECRET_KEY — Mailjet → Account settings → API keys
 *   MAILJET_FROM_EMAIL (optional)       — defaults to RESEND_FROM_EMAIL, then
 *                                         hello@dineatnight.com. The domain must
 *                                         be validated in Mailjet (SPF + DKIM).
 *
 * Limits (Mailjet docs): up to 50 messages a call; a message may be 15 MB at
 * most, attachments included. Attachments travel inside the call as Base64
 * (about a third bigger than the file), so with attachments each call carries
 * only as many messages as fit in MAILJET_MAX_CALL_BYTES.
 *
 * Mailjet answers per message, in the order sent ("success" or "error" with
 * Errors[]), and still sends the good ones when some fail.
 */

const MAILJET_URL = "https://api.mailjet.com/v3.1/send";
const MB = 1024 * 1024;

export const MAILJET_MAX_MESSAGES_PER_CALL = 50;
/** Mailjet refuses a message over 15 MB, attachments included */
export const MAILJET_MAX_MESSAGE_BYTES = 15 * MB;
/** Kept under this per call, so one big request never has to carry several copies of a large file */
export const MAILJET_MAX_CALL_BYTES = 14 * MB;

export function isMailjetConfigured(): boolean {
  return !!process.env.MAILJET_API_KEY?.trim() && !!process.env.MAILJET_SECRET_KEY?.trim();
}

export type MailjetAttachment = { ContentType: string; Filename: string; Base64Content: string };

export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  /** Shows in Mailjet's logs, to find a message (campaign id + position) */
  customId?: string;
}

/**
 * Per email: sent; failed (the provider said no — safe to try again later);
 * uncertain (no answer — it may have gone, so it's never retried); or unsent
 * (not tried, e.g. the run ran out of time — goes back in the queue).
 */
export type SendResult =
  | { status: "sent" }
  | { status: "failed"; error: string }
  | { status: "uncertain"; error: string }
  | { status: "unsent" };

export interface ProviderBatchResult {
  results: SendResult[];
  /** The provider itself isn't working (bad keys, rate limit, outage): stop using it for this run */
  providerDown?: boolean;
}

/** How many messages one call can carry, given the Base64 size of the attachments and one rendered email */
export function mailjetMessagesPerCall(attachmentBase64Bytes: number, emailBytes: number): number {
  const perMessage = attachmentBase64Bytes + emailBytes + 2048; // + JSON and headers
  return Math.max(1, Math.min(MAILJET_MAX_MESSAGES_PER_CALL, Math.floor(MAILJET_MAX_CALL_BYTES / perMessage)));
}

type MailjetMessageResult = {
  Status?: string;
  Errors?: { ErrorCode?: string; ErrorMessage?: string; StatusCode?: number }[];
};

function fromAddress() {
  return process.env.MAILJET_FROM_EMAIL?.trim() || process.env.RESEND_FROM_EMAIL || "hello@dineatnight.com";
}

/**
 * Sends up to 50 emails in ONE Mailjet call. Callers split bigger groups
 * (see mailjetMessagesPerCall). Never throws.
 */
export async function sendMailjet(
  emails: OutgoingEmail[],
  attachments: MailjetAttachment[] = [],
  { timeoutMs = 60_000 }: { timeoutMs?: number } = {},
): Promise<ProviderBatchResult> {
  if (emails.length === 0) return { results: [] };
  const key = process.env.MAILJET_API_KEY?.trim();
  const secret = process.env.MAILJET_SECRET_KEY?.trim();
  if (!key || !secret) {
    console.error("[mailjet] MAILJET_API_KEY / MAILJET_SECRET_KEY are not set");
    return { results: emails.map(() => ({ status: "unsent" as const })), providerDown: true };
  }
  if (emails.length > MAILJET_MAX_MESSAGES_PER_CALL) {
    throw new Error(`sendMailjet: ${emails.length} messages in one call (max ${MAILJET_MAX_MESSAGES_PER_CALL})`);
  }

  const from = { Email: fromAddress(), Name: "Dine At Night" };
  const body = JSON.stringify({
    Messages: emails.map((e) => ({
      From: from,
      To: [{ Email: e.to }],
      Subject: e.subject,
      TextPart: e.text,
      HTMLPart: e.html,
      ...(e.headers ? { Headers: e.headers } : {}),
      ...(attachments.length ? { Attachments: attachments } : {}),
      ...(e.customId ? { CustomID: e.customId.slice(0, 255) } : {}),
    })),
  });

  let res: Response;
  try {
    res = await fetch(MAILJET_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`,
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // No answer: Mailjet may or may not have taken them, so they're never sent again
    console.error("[mailjet] no response from the Send API:", err);
    return { results: emails.map(() => ({ status: "uncertain" as const, error: "no response" })), providerDown: true };
  }

  const data = (await res.json().catch(() => null)) as { Messages?: MailjetMessageResult[]; ErrorMessage?: string } | null;
  const messages = Array.isArray(data?.Messages) && data.Messages.length === emails.length ? data.Messages : null;

  if (!messages) {
    // The whole call was refused: wrong keys (401), blocked account (403), too many
    // requests or over the plan's limit (429), or Mailjet is down (5xx). That's
    // Mailjet's problem, not the recipients': they go back in the queue untouched.
    console.error(`[mailjet] call refused, status ${res.status}:`, data?.ErrorMessage ?? data);
    return { results: emails.map(() => ({ status: "unsent" as const })), providerDown: true };
  }

  // Every message refused for the same account-level reason (e.g. sender not validated)
  const allAuth = messages.every((m) => m.Status !== "success" && m.Errors?.some((e) => e.StatusCode === 401 || e.StatusCode === 403));
  if (allAuth) {
    console.error("[mailjet] every message refused for an account reason:", messages[0]?.Errors);
    return { results: emails.map(() => ({ status: "unsent" as const })), providerDown: true };
  }

  const results: SendResult[] = messages.map((m, i) => {
    if (m.Status === "success") return { status: "sent" };
    const e = m.Errors?.[0];
    const error = [e?.ErrorCode, e?.ErrorMessage].filter(Boolean).join(" ") || `status ${m.Status ?? "unknown"}`;
    console.error(`[mailjet] message ${i} (${emails[i].customId ?? "?"}) failed:`, m.Errors ?? m);
    return { status: "failed", error };
  });
  return { results };
}
