/**
 * Paystack check (server-only): does what Paystack says it collected match
 * what the site recorded as paid? Matched one payment at a time by Paystack
 * reference, across all time.
 *
 * Site side, one entry per Paystack payment:
 *   tickets            the buyer's ticket carries the order's amount (guests on a
 *                      split order carry 0 and point at it with parentReference)
 *   vendor_staff_orders one per staff-pass checkout (its tickets are REF, REF-2…)
 *   merch_orders       shop orders (total in Naira)
 * Free (100% coupon) tickets never went through Paystack and are left out.
 *
 * Paystack's charges are passed to buyers, so Paystack's `amount` is the price
 * plus its fee (₦50,000 → ₦50,862.95). A payment matches when Paystack's
 * requested amount, or its amount minus fees, equals the site's price.
 *
 * Payouts: Paystack pays money out to the bank in settlements. Each site
 * payment is looked up in them, so the card shows what's been paid out and
 * what's still waiting — informational, never a mismatch.
 *
 * Site payments from deleted events that Paystack never had are old test
 * sales: counted apart, not as problems. For the rest that Paystack doesn't
 * list as successful, Paystack is asked what happened (refunded, failed…).
 */

import { adminDb } from "./firebase-admin";
import { fetchPaystackTransaction } from "./payments";
import { cancelRefundedPayment } from "./refunds";

/** What we keep of a Paystack transaction. Amounts in kobo. */
export type PaystackTx = {
  reference: string;
  amount: number; // what the buyer paid, Paystack's charge included
  fees: number; // Paystack's fee
  requested: number | null; // the price before Paystack's charge, when Paystack gives it
  paidAt: string | null;
  email: string | null;
};

/** One payment as the site recorded it. Amount in kobo. */
export type SitePayment = {
  reference: string;
  amount: number;
  status: "paid" | "pending";
  what: string; // "2× After Dark Pass", "Shop order", "3 staff passes · Suya Spot"
  name: string;
  /** The ticket's event has since been deleted */
  eventDeleted?: boolean;
};

export type CheckIssue =
  | { kind: "not_marked_paid"; reference: string; paystackAmount: number; paidAt: string | null; email: string | null; what: string; name: string }
  | {
      kind: "not_on_paystack";
      reference: string;
      siteAmount: number;
      what: string;
      name: string;
      /** What Paystack says when asked about this payment: "reversed" (refunded), "failed", "abandoned", "not found"… */
      paystackStatus?: string;
    }
  | { kind: "amount_differs"; reference: string; paystackAmount: number; siteAmount: number; what: string; name: string };

export type FeeFromPrice = { reference: string; name: string; what: string; price: number; fee: number; paidAt: string | null; paidOutOn: string | null };

/** One payout (settlement) from Paystack to the bank. Amounts in kobo. */
export type PayoutItem = { id: string; date: string | null; status: string; amount: number; fees: number; payments: number };

/** Where a payment's money is: in a settlement that's been paid out, or one still on its way. */
export type Settled = { settlementId: string; date: string | null; paidOut: boolean };

export type PaystackCheck = {
  checkedAt: number;
  /** Site payments only. amount = what buyers paid (charges included); charges = Paystack's charge buyers paid on top of the price */
  paystack: { count: number; amount: number; fees: number; charges: number };
  /** Payments where the buyer didn't pay Paystack's charge, so the fee came out of the ticket price */
  feesFromPrice: { count: number; amount: number; items: FeeFromPrice[] };
  /** Paystack payouts to the bank for site payments (null when Paystack's settlements couldn't be read) */
  payouts: {
    paidOut: { count: number; amount: number; lastDate: string | null };
    waiting: { count: number; amount: number };
    items: PayoutItem[];
  } | null;
  /** Refunded on Paystack and cancelled on the site by this check (the webhook normally does it first) */
  cancelled: { reference: string; name: string; what: string; amount: number }[];
  site: { count: number; amount: number };
  /** Paid on the site for events since deleted, never on Paystack: old test sales */
  deletedTests: { count: number; amount: number };
  matched: number;
  issues: CheckIssue[];
  /** Successful payments on the Paystack account that didn't come from a site checkout */
  other: { count: number; amount: number };
  /** Paystack had more pages than we read; totals cover the newest only */
  truncated: boolean;
};

/** Compares the two sides. Pure, so it can be tested without Paystack. */
export function comparePayments(
  txs: PaystackTx[],
  site: SitePayment[],
  truncated = false,
  settlements?: { byReference: Map<string, Settled>; list: PayoutItem[] },
): PaystackCheck {
  const byRef = new Map(site.map((s) => [s.reference, s]));
  const seen = new Set<string>();
  const issues: CheckIssue[] = [];
  const paystack = { count: 0, amount: 0, fees: 0, charges: 0 };
  const deletedTests = { count: 0, amount: 0 };
  const feesFromPrice = { count: 0, amount: 0, items: [] as FeeFromPrice[] };
  const paidOut = { count: 0, amount: 0, lastDate: null as string | null };
  const waiting = { count: 0, amount: 0 };
  const other = { count: 0, amount: 0 };
  let matched = 0;

  for (const tx of txs) {
    if (seen.has(tx.reference)) continue; // a reference is charged once
    seen.add(tx.reference);
    const s = byRef.get(tx.reference);
    if (!s) {
      other.count += 1;
      other.amount += tx.amount;
      continue;
    }
    paystack.count += 1;
    paystack.amount += tx.amount;
    paystack.fees += tx.fees;
    // Payout: what reached (or will reach) the bank for this payment
    const settled = settlements?.byReference.get(tx.reference);
    const net = tx.amount - tx.fees;
    if (settled?.paidOut) {
      paidOut.count += 1;
      paidOut.amount += net;
      if (settled.date && (!paidOut.lastDate || settled.date > paidOut.lastDate)) paidOut.lastDate = settled.date;
    } else {
      waiting.count += 1;
      waiting.amount += net;
    }
    if (s.status !== "paid") {
      issues.push({ kind: "not_marked_paid", reference: tx.reference, paystackAmount: tx.amount, paidAt: tx.paidAt, email: tx.email, what: s.what, name: s.name });
    } else if (!samePrice(tx, s.amount)) {
      issues.push({ kind: "amount_differs", reference: tx.reference, paystackAmount: tx.requested ?? tx.amount, siteAmount: s.amount, what: s.what, name: s.name });
    } else {
      matched += 1;
      const charge = Math.max(0, tx.amount - s.amount);
      paystack.charges += charge;
      const fromPrice = tx.fees - charge;
      if (fromPrice > 100) {
        // more than ₦1: rounding aside, the buyer didn't cover the fee
        feesFromPrice.count += 1;
        feesFromPrice.amount += fromPrice;
        feesFromPrice.items.push({
          reference: tx.reference,
          name: s.name,
          what: s.what,
          price: s.amount,
          fee: fromPrice,
          paidAt: tx.paidAt,
          paidOutOn: settled?.paidOut ? settled.date : null,
        });
      }
    }
  }

  const counted: SitePayment[] = [];
  for (const s of site) {
    if (s.status !== "paid") continue;
    if (!seen.has(s.reference) && s.eventDeleted) {
      deletedTests.count += 1;
      deletedTests.amount += s.amount;
      continue;
    }
    counted.push(s);
    // When only the newest Paystack pages were read, older site payments can't be judged
    if (!seen.has(s.reference) && !truncated) {
      issues.push({ kind: "not_on_paystack", reference: s.reference, siteAmount: s.amount, what: s.what, name: s.name });
    }
  }

  return {
    checkedAt: Date.now(),
    paystack,
    feesFromPrice: { ...feesFromPrice, items: feesFromPrice.items.sort((a, b) => (b.paidAt ?? "").localeCompare(a.paidAt ?? "")) },
    payouts: settlements ? { paidOut, waiting, items: settlements.list } : null,
    cancelled: [],
    site: { count: counted.length, amount: counted.reduce((n, s) => n + s.amount, 0) },
    deletedTests,
    matched,
    issues,
    other,
    truncated,
  };
}

/** Paystack charged the site's price: exactly, or plus its charge passed to the buyer (to within ₦1). */
function samePrice(tx: PaystackTx, priceKobo: number): boolean {
  if (tx.requested !== null) return tx.requested === priceKobo;
  return tx.amount === priceKobo || Math.abs(tx.amount - tx.fees - priceKobo) <= 100;
}

/* ── Reading both sides ───────────────────────────────────────────────────── */

const PER_PAGE = 100;
const MAX_PAGES = 50; // 5,000 payments

/** Every successful transaction on the Paystack account, newest first. */
export async function fetchPaystackSuccesses(): Promise<{ txs: PaystackTx[]; truncated: boolean }> {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) throw new Error("PAYSTACK_SECRET_KEY is not set");
  const txs: PaystackTx[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetch(`https://api.paystack.co/transaction?status=success&perPage=${PER_PAGE}&page=${page}`, {
      headers: { Authorization: `Bearer ${secret}` },
      cache: "no-store",
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.status || !Array.isArray(body.data)) {
      throw new Error(`Paystack transaction list failed (HTTP ${res.status}): ${body?.message ?? "no message"}`);
    }
    for (const t of body.data as Record<string, unknown>[]) {
      if (t.status !== "success" || typeof t.reference !== "string") continue;
      txs.push({
        reference: t.reference,
        amount: Number(t.amount) || 0,
        fees: Number(t.fees) || 0,
        requested: Number.isFinite(Number(t.requested_amount)) && Number(t.requested_amount) > 0 ? Number(t.requested_amount) : null,
        paidAt: typeof t.paid_at === "string" ? t.paid_at : typeof t.paidAt === "string" ? t.paidAt : null,
        email: (t.customer as { email?: string } | undefined)?.email ?? null,
      });
    }
    const pageCount = Number(body.meta?.pageCount) || 0;
    if (body.data.length < PER_PAGE || page >= pageCount) return { txs, truncated: false };
  }
  return { txs, truncated: true };
}

/** GETs every page of a Paystack list endpoint (`path` already has its query). */
async function paystackPages(path: string, maxPages: number): Promise<Record<string, unknown>[]> {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) throw new Error("PAYSTACK_SECRET_KEY is not set");
  const out: Record<string, unknown>[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const res = await fetch(`https://api.paystack.co${path}${path.includes("?") ? "&" : "?"}perPage=${PER_PAGE}&page=${page}`, {
      headers: { Authorization: `Bearer ${secret}` },
      cache: "no-store",
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.status || !Array.isArray(body.data)) {
      throw new Error(`Paystack ${path} failed (HTTP ${res.status}): ${body?.message ?? "no message"}`);
    }
    out.push(...body.data);
    if (body.data.length < PER_PAGE || page >= (Number(body.meta?.pageCount) || 0)) break;
  }
  return out;
}

/**
 * Paystack's payouts to the bank (settlements), and which payment went out in
 * which. "success" means the money was sent to the bank.
 */
export async function fetchSettlements(): Promise<{ byReference: Map<string, Settled>; list: PayoutItem[] }> {
  const raw = await paystackPages("/settlement", 20);
  const list: PayoutItem[] = raw.map((st) => ({
    id: String(st.id),
    date: typeof st.settlement_date === "string" ? st.settlement_date : typeof st.settledAt === "string" ? st.settledAt : null,
    status: String(st.status ?? "unknown"),
    amount: Number(st.total_amount ?? st.effective_amount) || 0,
    fees: Number(st.total_fees) || 0,
    payments: 0,
  }));
  const byReference = new Map<string, Settled>();
  for (let i = 0; i < list.length; i += 5) {
    await Promise.all(
      list.slice(i, i + 5).map(async (st) => {
        const txs = await paystackPages(`/settlement/${encodeURIComponent(st.id)}/transactions`, 20);
        st.payments = txs.length;
        for (const t of txs) {
          if (typeof t.reference === "string") byReference.set(t.reference, { settlementId: st.id, date: st.date, paidOut: st.status === "success" });
        }
      }),
    );
  }
  list.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  return { byReference, list };
}

/** One entry per Paystack payment the site knows about (paid or still pending). */
export async function loadSitePayments(): Promise<SitePayment[]> {
  const db = adminDb();
  const [tickets, staffOrders, merch, events] = await Promise.all([
    db.collection("tickets").get(),
    db.collection("vendor_staff_orders").get(),
    db.collection("merch_orders").get(),
    db.collection("events").get(),
  ]);
  const liveEvents = new Set(events.docs.map((d) => d.id));
  const deleted = (eventId: unknown) => typeof eventId === "string" && !!eventId && !liveEvents.has(eventId);
  const out: SitePayment[] = [];

  for (const d of tickets.docs) {
    const t = d.data();
    // Staff-pass tickets are counted through their checkout; guests' tickets through the buyer's
    if (t.kind === "vendor_staff" || t.parentReference) continue;
    const amount = Number(t.amount) || 0;
    if (amount <= 0 && t.status !== "pending") continue; // free ticket: never went through Paystack
    const qty = Number(t.orderQuantity ?? t.quantity) || 1;
    out.push({
      reference: String(t.reference ?? d.id),
      amount,
      status: t.status === "paid" || t.status === "confirmed" ? "paid" : "pending",
      what: `${qty}× ${t.ticketType || "Ticket"}${t.eventTitle ? ` · ${t.eventTitle}` : ""}`,
      name: String(t.name ?? ""),
      eventDeleted: deleted(t.eventId),
    });
  }

  for (const d of staffOrders.docs) {
    const o = d.data();
    const count = Array.isArray(o.staff) ? o.staff.length : 0;
    out.push({
      reference: String(o.reference ?? d.id),
      amount: Number(o.amountKobo) || 0,
      status: o.status === "paid" ? "paid" : "pending",
      what: `${count} staff pass${count === 1 ? "" : "es"}${o.brandName ? ` · ${o.brandName}` : ""}`,
      name: String(o.payerName ?? o.brandName ?? ""),
      eventDeleted: deleted(o.eventId),
    });
  }

  for (const d of merch.docs) {
    const o = d.data();
    out.push({
      reference: String(o.reference ?? d.id),
      amount: Math.round((Number(o.total) || 0) * 100),
      status: o.status === "paid" ? "paid" : "pending",
      what: "Shop order",
      name: String(o.name ?? ""),
    });
  }
  return out;
}

const MAX_LOOKUPS = 40;

/**
 * Asks Paystack about each payment the site has as paid but Paystack doesn't
 * list as successful, so the card can say "Refunded" or "Failed".
 */
async function explainMissing(check: PaystackCheck): Promise<void> {
  const missing = check.issues.filter((i): i is Extract<CheckIssue, { kind: "not_on_paystack" }> => i.kind === "not_on_paystack").slice(0, MAX_LOOKUPS);
  for (let i = 0; i < missing.length; i += 5) {
    await Promise.all(
      missing.slice(i, i + 5).map(async (issue) => {
        try {
          const tx = await fetchPaystackTransaction(issue.reference);
          issue.paystackStatus = tx?.status ?? "not found";
        } catch (err) {
          console.error("[paystackCheck] lookup failed for", issue.reference, err);
        }
      }),
    );
  }
}

/**
 * Runs the check. Site payments Paystack shows as reversed (refunded in full)
 * are cancelled on the site — normally the webhook has already done it — and
 * the check is run again without them.
 */
export async function runPaystackCheck(): Promise<PaystackCheck> {
  const [{ txs, truncated }, site, settlements] = await Promise.all([
    fetchPaystackSuccesses(),
    loadSitePayments(),
    // Payouts are extra information: the check still runs without them
    fetchSettlements().catch((err) => {
      console.error("[paystackCheck] couldn't read Paystack settlements:", err);
      return undefined;
    }),
  ]);
  const first = comparePayments(txs, site, truncated, settlements);
  await explainMissing(first);

  const cancelled: PaystackCheck["cancelled"] = [];
  for (const issue of first.issues) {
    if (issue.kind !== "not_on_paystack" || issue.paystackStatus !== "reversed") continue;
    try {
      const r = await cancelRefundedPayment(issue.reference, issue.siteAmount, "Paystack check");
      if (r.outcome === "cancelled" || r.outcome === "already") {
        cancelled.push({ reference: issue.reference, name: issue.name, what: issue.what, amount: issue.siteAmount });
      }
    } catch (err) {
      console.error("[paystackCheck] couldn't cancel refunded payment", issue.reference, err);
    }
  }
  if (!cancelled.length) return first;

  const gone = new Set(cancelled.map((c) => c.reference));
  const check = comparePayments(txs, site.filter((p) => !gone.has(p.reference)), truncated, settlements);
  // Keep what Paystack said about the rest
  const said = new Map(first.issues.flatMap((i) => (i.kind === "not_on_paystack" && i.paystackStatus ? [[i.reference, i.paystackStatus] as const] : [])));
  for (const i of check.issues) if (i.kind === "not_on_paystack") i.paystackStatus = said.get(i.reference);
  return { ...check, cancelled };
}
