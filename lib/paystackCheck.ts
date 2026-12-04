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
 */

import { adminDb } from "./firebase-admin";

/** What we keep of a Paystack transaction. Amounts in kobo. */
export type PaystackTx = { reference: string; amount: number; fees: number; paidAt: string | null; email: string | null };

/** One payment as the site recorded it. Amount in kobo. */
export type SitePayment = {
  reference: string;
  amount: number;
  status: "paid" | "pending";
  what: string; // "2× After Dark Pass", "Shop order", "3 staff passes · Suya Spot"
  name: string;
};

export type CheckIssue =
  | { kind: "not_marked_paid"; reference: string; paystackAmount: number; paidAt: string | null; email: string | null; what: string; name: string }
  | { kind: "not_on_paystack"; reference: string; siteAmount: number; what: string; name: string }
  | { kind: "amount_differs"; reference: string; paystackAmount: number; siteAmount: number; what: string; name: string };

export type PaystackCheck = {
  checkedAt: number;
  paystack: { count: number; amount: number; fees: number }; // site payments only
  site: { count: number; amount: number };
  matched: number;
  issues: CheckIssue[];
  /** Successful payments on the Paystack account that didn't come from a site checkout */
  other: { count: number; amount: number };
  /** Paystack had more pages than we read; totals cover the newest only */
  truncated: boolean;
};

/** Compares the two sides. Pure, so it can be tested without Paystack. */
export function comparePayments(txs: PaystackTx[], site: SitePayment[], truncated = false): PaystackCheck {
  const byRef = new Map(site.map((s) => [s.reference, s]));
  const seen = new Set<string>();
  const issues: CheckIssue[] = [];
  const paystack = { count: 0, amount: 0, fees: 0 };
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
    if (s.status !== "paid") {
      issues.push({ kind: "not_marked_paid", reference: tx.reference, paystackAmount: tx.amount, paidAt: tx.paidAt, email: tx.email, what: s.what, name: s.name });
    } else if (s.amount !== tx.amount) {
      issues.push({ kind: "amount_differs", reference: tx.reference, paystackAmount: tx.amount, siteAmount: s.amount, what: s.what, name: s.name });
    } else {
      matched += 1;
    }
  }

  const paidOnSite = site.filter((s) => s.status === "paid");
  for (const s of paidOnSite) {
    // When only the newest Paystack pages were read, older site payments can't be judged
    if (!seen.has(s.reference) && !truncated) {
      issues.push({ kind: "not_on_paystack", reference: s.reference, siteAmount: s.amount, what: s.what, name: s.name });
    }
  }

  return {
    checkedAt: Date.now(),
    paystack,
    site: { count: paidOnSite.length, amount: paidOnSite.reduce((n, s) => n + s.amount, 0) },
    matched,
    issues,
    other,
    truncated,
  };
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
        paidAt: typeof t.paid_at === "string" ? t.paid_at : typeof t.paidAt === "string" ? t.paidAt : null,
        email: (t.customer as { email?: string } | undefined)?.email ?? null,
      });
    }
    const pageCount = Number(body.meta?.pageCount) || 0;
    if (body.data.length < PER_PAGE || page >= pageCount) return { txs, truncated: false };
  }
  return { txs, truncated: true };
}

/** One entry per Paystack payment the site knows about (paid or still pending). */
export async function loadSitePayments(): Promise<SitePayment[]> {
  const db = adminDb();
  const [tickets, staffOrders, merch] = await Promise.all([
    db.collection("tickets").get(),
    db.collection("vendor_staff_orders").get(),
    db.collection("merch_orders").get(),
  ]);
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

export async function runPaystackCheck(): Promise<PaystackCheck> {
  const [{ txs, truncated }, site] = await Promise.all([fetchPaystackSuccesses(), loadSitePayments()]);
  return comparePayments(txs, site, truncated);
}
