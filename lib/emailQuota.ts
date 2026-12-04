/**
 * Server only: how many emails each provider has sent today (and this month),
 * so queued newsletters (lib/newsletterSender.ts) never go over the free plans.
 *
 *   Mailjet free: 200 a day, 6,000 a month — only newsletters use it.
 *   Resend free:  100 a day, 3,000 a month — shared with ticket, vendor,
 *                 contact and test emails (lib/resend.ts).
 *
 * Newsletters may use MAILJET_DAILY_LIMIT (default 190) a day on Mailjet and
 * RESEND_NEWSLETTER_DAILY_LIMIT (default 70) on Resend, which keeps about 30 a
 * day of Resend free for ticket emails. Every Resend email is counted (see
 * recordEmailSent), so a busy ticket day leaves newsletters less.
 *
 * Counters: email_quota/{provider}-{YYYY-MM-DD} and email_quota/{provider}-{YYYY-MM}
 * (UTC — both providers reset their daily allowance at midnight UTC, 1 AM in
 * Lagos). Fields: `sent` (every email) and `newsletter` (newsletter emails).
 * Newsletters reserve inside a transaction before sending and give back what
 * didn't go, so two sends at once can never both take the last of the day.
 */

import { adminDb } from "./firebase-admin";
import { isMailjetConfigured } from "./mailjet";

export type EmailProvider = "mailjet" | "resend";
export const PROVIDERS: EmailProvider[] = ["mailjet", "resend"];

const COLLECTION = "email_quota";

type Counts = { sent: number; newsletter: number };
export type QuotaCounts = { day: Counts; month: Counts };

export type ProviderLimits = {
  /** Every email the provider may send in a day */
  daily: number;
  /** Of those, the most newsletters may use */
  newsletterDaily: number;
  monthly: number;
};

function envInt(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export function quotaLimits(): Record<EmailProvider, ProviderLimits> {
  const mailjetDaily = envInt("MAILJET_DAILY_LIMIT", 190);
  return {
    mailjet: { daily: mailjetDaily, newsletterDaily: mailjetDaily, monthly: envInt("MAILJET_MONTHLY_LIMIT", 6000) },
    resend: {
      daily: envInt("RESEND_DAILY_LIMIT", 100),
      newsletterDaily: envInt("RESEND_NEWSLETTER_DAILY_LIMIT", 70),
      monthly: envInt("RESEND_MONTHLY_LIMIT", 3000),
    },
  };
}

/** Whether a provider has its keys set (newsletters skip one that hasn't) */
export function providerConfigured(provider: EmailProvider): boolean {
  return provider === "mailjet" ? isMailjetConfigured() : !!process.env.RESEND_API_KEY;
}

export const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);
export const utcMonth = (now: number) => new Date(now).toISOString().slice(0, 7);

/** Start of the next UTC day — when the daily allowances reset */
export function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/**
 * How many more newsletter emails `provider` may send today. On Resend this
 * also leaves today's unused ticket allowance (daily − newsletterDaily) free
 * within the month's total.
 */
export function newsletterAllowance(provider: EmailProvider, counts: QuotaCounts, limits: ProviderLimits): number {
  const other = Math.max(0, counts.day.sent - counts.day.newsletter);
  const ticketRoomToday = provider === "resend" ? Math.max(0, limits.daily - limits.newsletterDaily - other) : 0;
  return Math.max(
    0,
    Math.min(
      limits.newsletterDaily - counts.day.newsletter,
      limits.daily - counts.day.sent,
      limits.monthly - counts.month.sent - ticketRoomToday,
    ),
  );
}

const refs = (provider: EmailProvider, now: number) => {
  const col = adminDb().collection(COLLECTION);
  return { day: col.doc(`${provider}-${utcDay(now)}`), month: col.doc(`${provider}-${utcMonth(now)}`) };
};

type Snap = { exists: boolean; data: () => Record<string, unknown> | undefined };
function readCounts(snap: Snap): Counts {
  const d = snap.exists ? (snap.data() ?? {}) : {};
  return {
    sent: typeof d.sent === "number" ? d.sent : 0,
    newsletter: typeof d.newsletter === "number" ? d.newsletter : 0,
  };
}

type Tx = {
  get: (ref: unknown) => Promise<Snap>;
  set: (ref: unknown, data: Record<string, unknown>, opts?: { merge?: boolean }) => void;
};

/** Adds (or with negative numbers, takes back) emails on the day and month counters, in one transaction. */
async function adjust(
  provider: EmailProvider,
  now: number,
  change: (counts: QuotaCounts) => { sent: number; newsletter: number },
): Promise<{ counts: QuotaCounts; applied: { sent: number; newsletter: number } }> {
  const { day, month } = refs(provider, now);
  return adminDb().runTransaction(async (t) => {
    const tx = t as unknown as Tx;
    const [d, m] = await Promise.all([tx.get(day), tx.get(month)]);
    const counts = { day: readCounts(d), month: readCounts(m) };
    const applied = change(counts);
    if (applied.sent !== 0 || applied.newsletter !== 0) {
      const write = (c: Counts, key: string) => ({
        provider,
        period: key,
        sent: Math.max(0, c.sent + applied.sent),
        newsletter: Math.max(0, c.newsletter + applied.newsletter),
        updatedAt: Date.now(),
      });
      tx.set(day, write(counts.day, utcDay(now)), { merge: true });
      tx.set(month, write(counts.month, utcMonth(now)), { merge: true });
    }
    return { counts, applied };
  });
}

/** What a reservation took, so it can be given back on the same day's counter */
export type QuotaReservation = { provider: EmailProvider; granted: number; at: number };

/**
 * Takes up to `wanted` emails from today's newsletter allowance. Returns how
 * many were granted (0 when today's is used up). Throws if Firestore can't be
 * reached — callers then send nothing.
 */
export async function reserveNewsletterQuota(
  provider: EmailProvider,
  wanted: number,
  now = Date.now(),
): Promise<QuotaReservation> {
  if (wanted <= 0) return { provider, granted: 0, at: now };
  const limits = quotaLimits()[provider];
  const { applied } = await adjust(provider, now, (counts) => {
    const granted = Math.min(wanted, newsletterAllowance(provider, counts, limits));
    return { sent: granted, newsletter: granted };
  });
  return { provider, granted: applied.newsletter, at: now };
}

/** Gives back `count` emails of a reservation that weren't sent (rejected, or never tried). */
export async function releaseNewsletterQuota(reservation: QuotaReservation, count: number): Promise<void> {
  const n = Math.min(count, reservation.granted);
  if (n <= 0) return;
  try {
    await adjust(reservation.provider, reservation.at, () => ({ sent: -n, newsletter: -n }));
  } catch (err) {
    // Only costs a little of today's allowance; the send itself is unaffected
    console.error(`[emailQuota] couldn't give back ${n} ${reservation.provider} emails:`, err);
  }
}

/**
 * Counts emails sent outside newsletters (tickets, vendor and contact emails,
 * tests). Never throws and never blocks the email — it's already gone.
 */
export async function recordEmailSent(provider: EmailProvider, count = 1, now = Date.now()): Promise<void> {
  if (count <= 0) return;
  try {
    await adjust(provider, now, () => ({ sent: count, newsletter: 0 }));
  } catch (err) {
    console.error(`[emailQuota] couldn't count ${count} ${provider} email(s):`, err);
  }
}

export type ProviderQuotaStatus = {
  configured: boolean;
  /** Newsletter emails a day on this provider */
  newsletterLimit: number;
  sentToday: number;
  newslettersToday: number;
  /** Newsletter emails it can still send today */
  leftToday: number;
};

export type QuotaStatus = {
  providers: Record<EmailProvider, ProviderQuotaStatus>;
  /** Newsletter emails that can still go today, all providers together */
  leftToday: number;
  /** Newsletter emails a normal day allows (for "about N days left") */
  perDay: number;
};

/** Today's allowance for the Sent tab counter. */
export async function quotaStatus(now = Date.now()): Promise<QuotaStatus> {
  const limits = quotaLimits();
  const providers = {} as Record<EmailProvider, ProviderQuotaStatus>;
  for (const p of PROVIDERS) {
    const configured = providerConfigured(p);
    const { day, month } = refs(p, now);
    const [d, m] = await Promise.all([day.get(), month.get()]);
    const counts = { day: readCounts(d), month: readCounts(m) };
    providers[p] = {
      configured,
      newsletterLimit: limits[p].newsletterDaily,
      sentToday: counts.day.sent,
      newslettersToday: counts.day.newsletter,
      leftToday: configured ? newsletterAllowance(p, counts, limits[p]) : 0,
    };
  }
  return {
    providers,
    leftToday: PROVIDERS.reduce((n, p) => n + providers[p].leftToday, 0),
    perDay: PROVIDERS.reduce((n, p) => n + (providers[p].configured ? limits[p].newsletterDaily : 0), 0),
  };
}

/**
 * Resend emails of any kind still allowed today (tickets, vendor emails and
 * newsletters all share Resend's daily limit). 0 when Resend isn't set up.
 */
export async function resendLeftToday(now = Date.now()): Promise<number> {
  if (!providerConfigured("resend")) return 0;
  const sent = readCounts(await refs("resend", now).day.get()).sent;
  return Math.max(0, quotaLimits().resend.daily - sent);
}
