/**
 * People who started buying tickets and didn't finish (server-only), for
 * Email List → Didn't Finish Paying.
 *
 * A checkout that was never paid stays in `tickets` with status "pending"
 * (lib/payments.ts). One row per email address: their latest unfinished
 * checkout, with every pending reference they left for that event. Left out:
 *   - anyone who has a paid ticket for that event since (paid on another try)
 *   - checkouts still within their 15-minute hold, or held for payment review
 *   - events that are over or no longer on sale
 *   - addresses that unsubscribed or were removed from the email list
 *
 * Paystack says which of them failed (card declined) and which were
 * abandoned (closed the payment page without paying). If Paystack can't be
 * reached, `failed` is null and the page says so.
 */

import { adminDb } from "./firebase-admin";
import type { DanEvent, DanTicket } from "./firestore";
import { paystackPages } from "./paystackCheck";
import { formatOrdinalDate } from "./resend";

/** What the follow-up email needs about one person (stored with a queued send) */
export type CheckoutPerson = {
  refs: string[];
  name: string;
  eventId: string;
  eventTitle: string;
  eventDateLabel?: string;
  venue?: string;
  ticketType?: string;
  quantity: number;
  /** Paystack declined their payment (null: couldn't ask Paystack) */
  failed: boolean | null;
};

export type UnpaidCheckout = CheckoutPerson & {
  email: string;
  /** Kobo, of their latest checkout */
  amount: number;
  startedAt: number | null;
  /** When an admin last emailed them about it (Remind, or a send from here) */
  reminderSentAt: number | null;
};

export type UnpaidCheckoutList = {
  rows: UnpaidCheckout[];
  /** False when Paystack couldn't be asked which payments failed */
  paystackChecked: boolean;
};

/** How far back to ask Paystack for failed payments */
const FAILED_LOOKBACK_MS = 120 * 24 * 3_600_000;

type EventDoc = Omit<DanEvent, "date"> & { date?: { toDate?: () => Date } };

const millis = (v: unknown): number | null => {
  const t = v as { toMillis?: () => number } | null | undefined;
  return typeof t?.toMillis === "function" ? t.toMillis() : typeof v === "number" ? v : null;
};

/** References of payments Paystack lists as failed (declined), or null if it couldn't be asked. */
async function failedOnPaystack(now: number): Promise<Set<string> | null> {
  if (!process.env.PAYSTACK_SECRET_KEY) return null;
  try {
    const from = new Date(now - FAILED_LOOKBACK_MS).toISOString();
    const txs = await paystackPages(`/transaction?status=failed&from=${encodeURIComponent(from)}`, 10);
    return new Set(txs.map((t) => t.reference).filter((r): r is string => typeof r === "string"));
  } catch (err) {
    console.error("[unpaidCheckouts] couldn't ask Paystack which payments failed:", err);
    return null;
  }
}

export async function listUnpaidCheckouts(now = Date.now()): Promise<UnpaidCheckoutList> {
  const db = adminDb();
  const [pendingSnap, paidSnap, failed] = await Promise.all([
    db.collection("tickets").where("status", "==", "pending").get(),
    db.collection("tickets").where("status", "in", ["paid", "confirmed"]).get(),
    failedOnPaystack(now),
  ]);

  const bought = new Set<string>();
  for (const d of paidSnap.docs) {
    const t = d.data() as DanTicket;
    const email = String(t.email ?? "").trim().toLowerCase();
    if (email) bought.add(`${email}|${t.eventId}`);
  }

  // Unfinished checkouts, grouped by email + event
  type Group = { email: string; latest: DanTicket; latestAt: number; refs: string[]; reminded: number | null };
  const groups = new Map<string, Group>();
  for (const d of pendingSnap.docs) {
    const t = { ...(d.data() as DanTicket), reference: d.id };
    if (t.paymentReview || t.kind === "vendor_staff") continue;
    if ((t.reservationExpiresAt ?? 0) > now) continue; // still checking out
    const email = String(t.email ?? "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !t.eventId) continue;
    const key = `${email.toLowerCase()}|${t.eventId}`;
    if (bought.has(key)) continue;
    const at = millis(t.purchasedAt) ?? 0;
    const g = groups.get(key);
    const reminded = typeof t.reminderSentAt === "number" ? t.reminderSentAt : null;
    if (!g) {
      groups.set(key, { email, latest: t, latestAt: at, refs: [t.reference], reminded });
      continue;
    }
    g.refs.push(t.reference);
    if (reminded && (!g.reminded || reminded > g.reminded)) g.reminded = reminded;
    if (at > g.latestAt) {
      g.latest = t;
      g.latestAt = at;
      g.email = email;
    }
  }

  // Only events still on sale
  const eventIds = [...new Set([...groups.values()].map((g) => g.latest.eventId))];
  const eventSnaps = eventIds.length ? await db.getAll(...eventIds.map((id) => db.collection("events").doc(id))) : [];
  const events = new Map<string, EventDoc>();
  eventSnaps.forEach((s) => s.exists && events.set(s.id, s.data() as EventDoc));

  // Unsubscribed or removed from the list
  const emails = [...new Set([...groups.values()].map((g) => g.email.toLowerCase()))].filter((e) => !e.includes("/"));
  const suppressed = new Set<string>();
  for (let i = 0; i < emails.length; i += 300) {
    const snaps = await db.getAll(...emails.slice(i, i + 300).map((e) => db.collection("suppressed_emails").doc(e)));
    snaps.forEach((s) => s.exists && suppressed.add(s.id));
  }

  const byEmail = new Map<string, UnpaidCheckout>();
  for (const g of groups.values()) {
    const t = g.latest;
    const event = events.get(t.eventId);
    if (!event) continue;
    const date = event.date?.toDate?.();
    const over = event.status !== "active" || (date != null && !isNaN(date.getTime()) && date.getTime() < now - 12 * 3_600_000);
    if (over) continue;
    const lower = g.email.toLowerCase();
    if (suppressed.has(lower)) continue;
    const row: UnpaidCheckout = {
      email: g.email,
      refs: g.refs,
      name: String(t.name ?? "").trim() || "there",
      eventId: t.eventId,
      eventTitle: event.title || t.eventTitle,
      eventDateLabel: date && !isNaN(date.getTime()) ? formatOrdinalDate(date.toISOString()) : undefined,
      venue: event.venue || undefined,
      ticketType: t.ticketType || undefined,
      quantity: Number(t.orderQuantity ?? t.quantity) || 1,
      failed: failed ? g.refs.some((r) => failed.has(r)) : null,
      amount: Number(t.amount) || 0,
      startedAt: g.latestAt || null,
      reminderSentAt: g.reminded,
    };
    // One row per address: their most recent checkout
    const prev = byEmail.get(lower);
    if (!prev || (row.startedAt ?? 0) > (prev.startedAt ?? 0)) byEmail.set(lower, row);
  }

  const rows = [...byEmail.values()].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  return { rows, paystackChecked: failed !== null };
}

/** The people behind `references` who still haven't paid (checked again now), one per email. */
export async function unpaidFor(references: string[], now = Date.now()): Promise<UnpaidCheckout[]> {
  const wanted = new Set(references);
  const { rows } = await listUnpaidCheckouts(now);
  return rows.filter((r) => r.refs.some((ref) => wanted.has(ref)));
}

/** Notes on their checkouts that they were emailed (shown as "Reminded 9 Dec"). Best effort. */
export async function markReminded(refs: string[], by: string, at = Date.now()): Promise<void> {
  const db = adminDb();
  for (let i = 0; i < refs.length; i += 400) {
    const batch = db.batch();
    for (const ref of refs.slice(i, i + 400)) batch.update(db.collection("tickets").doc(ref), { reminderSentAt: at, reminderSentBy: by });
    await batch.commit();
  }
}

/** Which follow-up email a person gets with "Use a template" */
export type FollowUpChoice = "auto" | "ticket_checkout_reminder" | "ticket_payment_failed";
export const isFollowUpChoice = (v: unknown): v is FollowUpChoice =>
  v === "auto" || v === "ticket_checkout_reminder" || v === "ticket_payment_failed";
export const followUpKeyFor = (choice: FollowUpChoice, person: Pick<CheckoutPerson, "failed">) =>
  choice === "auto" ? (person.failed ? "ticket_payment_failed" : "ticket_checkout_reminder") : choice;

/**
 * Of these people, the (lower-cased) emails who paid since the send was
 * queued: one of their checkouts went through, or they bought a ticket for
 * the same event on another try. A queued send skips them.
 */
export async function paidSince(people: { email: string; eventId: string; refs: string[] }[]): Promise<Set<string>> {
  const db = adminDb();
  const out = new Set<string>();
  if (people.length === 0) return out;
  const refs = [...new Set(people.flatMap((p) => p.refs))].filter((r) => r && !r.includes("/"));
  const refSnaps = refs.length ? await db.getAll(...refs.map((r) => db.collection("tickets").doc(r))) : [];
  const paidRefs = new Set(refSnaps.filter((s) => s.exists && (s.data() as DanTicket).status !== "pending").map((s) => s.id));
  const variants = [...new Set(people.flatMap((p) => [p.email.trim(), p.email.trim().toLowerCase()]))];
  const paid = new Set<string>();
  for (let i = 0; i < variants.length; i += 30) {
    const snap = await db.collection("tickets").where("email", "in", variants.slice(i, i + 30)).get();
    for (const d of snap.docs) {
      const t = d.data() as DanTicket;
      if (t.status === "paid" || t.status === "confirmed") paid.add(`${String(t.email).trim().toLowerCase()}|${t.eventId}`);
    }
  }
  for (const p of people) {
    const email = p.email.trim().toLowerCase();
    if (p.refs.some((r) => paidRefs.has(r)) || paid.has(`${email}|${p.eventId}`)) out.add(email);
  }
  return out;
}
