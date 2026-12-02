/**
 * Queued newsletter campaigns: the data model and the plain-language summaries
 * the Email List page shows. Safe to import in the browser (no server code).
 * Sending lives in lib/newsletterSender.ts.
 *
 * A campaign is a doc in `newsletters` (the Sent tab's collection) with
 * `campaign: true`. Its recipients are stored in `newsletter_recipients`
 * docs of up to CHUNK_SIZE addresses ({campaignId}_{n}), each with a `state`
 * map (position → code below). A Firestore doc holds 1 MiB; 500 addresses and
 * their states are about 30 KB, so chunks stay small however big the list
 * gets, and each send only rewrites the chunk it touched instead of one huge
 * doc (Firestore also allows only about one write a second to a single doc).
 */

/** Recipients per newsletter_recipients doc */
export const CHUNK_SIZE = 500;
/** Tries per recipient before giving up (a provider refusing them each time) */
export const MAX_ATTEMPTS = 3;
/** Most recipients one campaign can hold */
export const MAX_CAMPAIGN_RECIPIENTS = 20_000;
/**
 * How long one request sends before it stops starting new emails. Vercel
 * Hobby functions are cut off at 300 s; this leaves time for the last
 * provider call and the Firestore writes.
 */
export const RUN_BUDGET_MS = 240_000;

/**
 * Recipient state codes (absent = waiting):
 *   m / r   sent via Mailjet / Resend
 *   x       skipped — unsubscribed or removed before their turn
 *   f1, f2  refused that many times; tried again on a later run
 *   F       refused MAX_ATTEMPTS times; given up
 *   c       being sent right now (claimed by the run holding the lease)
 *   u       a send was interrupted with no answer — it may have arrived, so
 *           it's never sent again (never send anyone twice)
 */
export type RecipientState = "m" | "r" | "x" | "F" | "c" | "u" | `f${number}`;

export type CampaignStatus = "sending" | "scheduled" | "paused" | "cancelled" | "done";

export interface CampaignProgress {
  /** List recipients (copies not included) */
  total: number;
  sent: number;
  copiesTotal: number;
  copiesSent: number;
  /** Emails each provider delivered, copies included */
  byProvider: { mailjet: number; resend: number };
  /** Unsubscribed or removed before their turn */
  skipped: number;
  /** Given up after MAX_ATTEMPTS */
  failed: number;
  /** Interrupted with no answer; not retried */
  uncertain: number;
  /** List recipients still to go (including retrying) */
  pending: number;
  /** Of pending: refused at least once, will be tried again */
  retrying: number;
  copiesPending: number;
}

export function attemptsOf(state: string | undefined): number {
  if (!state) return 0;
  if (state === "F") return MAX_ATTEMPTS;
  const m = /^f(\d+)$/.exec(state);
  return m ? Number(m[1]) : 0;
}

/** Waiting, or refused but still has tries left */
export function isPendingState(state: string | undefined): boolean {
  return !state || (/^f\d+$/.test(state) && attemptsOf(state) < MAX_ATTEMPTS);
}

type Tally = { sent: number; mailjet: number; resend: number; skipped: number; failed: number; uncertain: number; pending: number; retrying: number };

function tally(size: number, state: Record<string, string>): Tally {
  const t: Tally = { sent: 0, mailjet: 0, resend: 0, skipped: 0, failed: 0, uncertain: 0, pending: 0, retrying: 0 };
  for (let i = 0; i < size; i++) {
    const s = state[String(i)];
    if (s === "m" || s === "r") {
      t.sent++;
      t[s === "m" ? "mailjet" : "resend"]++;
    } else if (s === "x") t.skipped++;
    else if (s === "F") t.failed++;
    else if (s === "u" || s === "c") t.uncertain++;
    else {
      t.pending++;
      if (s) t.retrying++;
    }
  }
  return t;
}

/** Progress worked out from the recipient states, so it can never drift from them */
export function computeProgress(
  chunks: { size: number; state: Record<string, string> }[],
  copies: { size: number; state: Record<string, string> },
): CampaignProgress {
  const list = chunks.map((c) => tally(c.size, c.state));
  const sum = (k: keyof Tally) => list.reduce((n, t) => n + t[k], 0);
  const cp = tally(copies.size, copies.state);
  return {
    total: chunks.reduce((n, c) => n + c.size, 0),
    sent: sum("sent"),
    copiesTotal: copies.size,
    copiesSent: cp.sent,
    byProvider: { mailjet: sum("mailjet") + cp.mailjet, resend: sum("resend") + cp.resend },
    skipped: sum("skipped"),
    failed: sum("failed"),
    uncertain: sum("uncertain"),
    pending: sum("pending"),
    retrying: sum("retrying"),
    copiesPending: cp.pending,
  };
}

export const EMPTY_PROGRESS: CampaignProgress = {
  total: 0, sent: 0, copiesTotal: 0, copiesSent: 0, byProvider: { mailjet: 0, resend: 0 },
  skipped: 0, failed: 0, uncertain: 0, pending: 0, retrying: 0, copiesPending: 0,
};

/** A campaign doc's progress, tolerating missing fields */
export function readProgress(value: unknown): CampaignProgress {
  const v = (value ?? {}) as Partial<CampaignProgress>;
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  return {
    total: n(v.total), sent: n(v.sent), copiesTotal: n(v.copiesTotal), copiesSent: n(v.copiesSent),
    byProvider: { mailjet: n(v.byProvider?.mailjet), resend: n(v.byProvider?.resend) },
    skipped: n(v.skipped), failed: n(v.failed), uncertain: n(v.uncertain), pending: n(v.pending),
    retrying: n(v.retrying), copiesPending: n(v.copiesPending),
  };
}

export function isActiveStatus(status: CampaignStatus): boolean {
  return status === "sending" || status === "scheduled";
}

const fmt = (n: number) => n.toLocaleString("en-NG");
const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;

/**
 * For each waiting campaign (oldest first — the order the daily run takes
 * them): how many go in the next daily run, and about how many days until
 * it's done. `perDay` is all providers' newsletter allowance for a day.
 */
export function estimateQueue(
  campaigns: { id: string; createdAtMs: number; active: boolean; remaining: number }[],
  perDay: number,
): Record<string, { nextRun: number; daysLeft: number }> {
  const out: Record<string, { nextRun: number; daysLeft: number }> = {};
  let ahead = 0;
  for (const c of [...campaigns].filter((c) => c.active && c.remaining > 0).sort((a, b) => a.createdAtMs - b.createdAtMs)) {
    out[c.id] = perDay > 0
      ? { nextRun: Math.max(0, Math.min(c.remaining, perDay - ahead)), daysLeft: Math.ceil((ahead + c.remaining) / perDay) }
      : { nextRun: 0, daysLeft: 0 };
    ahead += c.remaining;
  }
  return out;
}

/**
 * The compose result line, e.g. "Sent 260 now · 280 scheduled for tomorrow".
 * `remaining` counts list recipients and copies still to go.
 */
export function composeSummary(o: {
  sentNow: number;
  copiesSentNow: number;
  remaining: number;
  status: CampaignStatus;
  perDay: number;
  skipped?: number;
  failed?: number;
}): string {
  const parts: string[] = [];
  if (o.remaining === 0) parts.push(o.sentNow > 0 ? `Sent to all ${fmt(o.sentNow)}` : "Nothing left to send");
  else parts.push(o.sentNow > 0 ? `Sent ${fmt(o.sentNow)} now` : "Nothing sent yet");
  if (o.copiesSentNow > 0) parts.push(`${plural(o.copiesSentNow, "copy", "copies")} sent`);
  if (o.remaining > 0) {
    if (o.status === "sending") parts.push(`${fmt(o.remaining)} still going out — check the Sent tab`);
    else if (o.status === "paused") parts.push(`${fmt(o.remaining)} waiting (paused)`);
    else if (o.perDay > 0 && o.remaining > o.perDay) {
      parts.push(`${fmt(o.remaining)} scheduled over the next ${Math.ceil(o.remaining / o.perDay)} days`);
    } else parts.push(`${fmt(o.remaining)} scheduled for tomorrow`);
  }
  if (o.skipped) parts.push(`${fmt(o.skipped)} skipped (unsubscribed)`);
  if (o.failed) parts.push(`${fmt(o.failed)} couldn't be delivered`);
  return `${parts.join(" · ")}.`;
}

export const STATUS_LABEL: Record<CampaignStatus, string> = {
  sending: "Sending",
  scheduled: "Scheduled",
  paused: "Paused",
  cancelled: "Cancelled",
  done: "Done",
};
