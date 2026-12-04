/**
 * Refunds (server-only): when Paystack refunds a payment in full, the tickets
 * it paid for are cancelled automatically. They stop counting as sold, their
 * place goes back on sale, and the gate no longer admits them.
 *
 * Called by the Paystack webhook (`refund.processed`) and, as a backup, by the
 * Paystack check (lib/paystackCheck.ts) for payments Paystack shows as reversed.
 *
 * Cancelling = copying each ticket in full to `refunded_tickets/{reference}`
 * (with when and why) and deleting it from `tickets`. A staff-pass checkout is
 * marked "refunded" and its passes go back to the vendor's allowance.
 * A partial refund cancels nothing: it's recorded, and admins are told in the
 * admin log, because we can't know which ticket of the order it was for.
 * Shop orders are only logged — they're handled by hand.
 */

import { FieldValue, type DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin";
import type { DanTicket } from "./firestore";
import type { StaffPassOffer, StaffPassOrder } from "./staffPassRules";

export type RefundOutcome =
  | { outcome: "cancelled"; tickets: number; names: string[] }
  | { outcome: "partial"; refundedKobo: number; priceKobo: number }
  | { outcome: "already" }
  | { outcome: "shop_order" }
  | { outcome: "not_found" };

export type RefundSource = "Paystack refund" | "Paystack check";

const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

/**
 * Cancels what payment `reference` paid for once `refundKobo` (added to any
 * earlier partial refunds) covers its price. Safe to call twice.
 */
export async function cancelRefundedPayment(reference: string, refundKobo: number, source: RefundSource): Promise<RefundOutcome> {
  const db = adminDb();
  const refund = Math.max(0, Math.round(Number(refundKobo) || 0));

  return db.runTransaction(async (tx) => {
    const ticketRef = db.collection("tickets").doc(reference);
    const orderRef = db.collection("vendor_staff_orders").doc(reference);
    const [ticketSnap, orderSnap, archivedSnap, merchSnap] = await Promise.all([
      tx.get(ticketRef),
      tx.get(orderRef),
      tx.get(db.collection("refunded_tickets").doc(reference)),
      tx.get(db.collection("merch_orders").doc(reference)),
    ]);
    const log = (action: string, details: string, entityName: string) =>
      tx.set(db.collection("admin_logs").doc(), {
        adminEmail: "system",
        adminName: `${source} (automatic)`,
        action,
        details,
        entityType: "ticket",
        entityId: reference,
        entityName,
        timestamp: FieldValue.serverTimestamp(),
      });

    /** Copies each ticket to refunded_tickets and deletes it from tickets (writes only). */
    const archive = (snaps: DocumentSnapshot[], note: string) => {
      for (const s of snaps) {
        tx.set(db.collection("refunded_tickets").doc(s.id), {
          ...s.data(),
          refundedAt: FieldValue.serverTimestamp(),
          refundNote: note,
          cancelledBy: `${source} (automatic)`,
        });
        tx.delete(db.collection("tickets").doc(s.id));
      }
    };

    // ── A ticket order (the buyer's ticket carries the Paystack reference) ──
    const t = ticketSnap.data() as (DanTicket & { refundedKobo?: number }) | undefined;
    if (t && t.kind !== "vendor_staff" && !t.parentReference) {
      const guestSnaps = await Promise.all((t.guestReferences ?? []).map((g) => tx.get(db.collection("tickets").doc(g))));
      const price = Number(t.amount) || 0;
      const refunded = (t.refundedKobo ?? 0) + refund;
      const what = `${t.orderQuantity ?? t.quantity}× ${t.ticketType || "Ticket"} · ${t.eventTitle}`;
      if (refunded < price) {
        tx.update(ticketRef, { refundedKobo: refunded });
        log(
          "PARTIAL_REFUND",
          `Paystack refunded ${naira(refund)} of ${naira(price)} on ${reference} for "${t.name}" (${what}). Nothing was cancelled — cancel the right ticket by hand if needed.`,
          t.name,
        );
        return { outcome: "partial" as const, refundedKobo: refunded, priceKobo: price };
      }
      const snaps = [ticketSnap, ...guestSnaps.filter((g) => g.exists)];
      const admitted = snaps.some((s) => s.get("status") === "confirmed");
      archive(snaps, `Refunded on Paystack (${naira(refunded)}). Cancelled automatically.`);
      const names = snaps.map((s) => String(s.get("name") ?? ""));
      log(
        "CANCEL_REFUNDED_TICKET",
        `Cancelled ${snaps.length} ticket${snaps.length === 1 ? "" : "s"} for "${t.name}" (${what}) — Paystack refunded ${naira(refunded)}.` +
          (admitted ? " Some had already been checked in." : "") +
          " Kept in refunded_tickets.",
        t.name,
      );
      return { outcome: "cancelled" as const, tickets: snaps.length, names };
    }

    // ── A vendor staff-pass checkout ──
    const order = orderSnap.data() as (StaffPassOrder & { refundedKobo?: number }) | undefined;
    if (order?.status === "paid") {
      const refunded = (order.refundedKobo ?? 0) + refund;
      const what = `${order.staff.length} staff pass${order.staff.length === 1 ? "" : "es"} · ${order.brandName} · ${order.eventTitle}`;
      if (refunded < order.amountKobo) {
        tx.update(orderRef, { refundedKobo: refunded });
        log(
          "PARTIAL_REFUND",
          `Paystack refunded ${naira(refund)} of ${naira(order.amountKobo)} on ${reference} (${what}). Nothing was cancelled — cancel the right pass by hand if needed.`,
          order.payerName,
        );
        return { outcome: "partial" as const, refundedKobo: refunded, priceKobo: order.amountKobo };
      }
      const offerRef = db.collection("vendor_staff_passes").doc(order.offerId);
      const [offerSnap, ...passSnaps] = await Promise.all([
        tx.get(offerRef),
        ...(order.ticketReferences ?? []).map((r) => tx.get(db.collection("tickets").doc(r))),
      ]);
      const live = passSnaps.filter((s) => s.exists);
      archive(live, `Staff-pass payment refunded on Paystack (${naira(refunded)}). Cancelled automatically.`);
      const offer = offerSnap.data() as StaffPassOffer | undefined;
      if (offer) tx.update(offerRef, { issued: Math.max(0, (offer.issued ?? 0) - live.length) });
      tx.update(orderRef, { status: "refunded", refundedKobo: refunded, refundedAt: Date.now() });
      log(
        "CANCEL_REFUNDED_TICKET",
        `Cancelled ${live.length} staff pass${live.length === 1 ? "" : "es"} (${what}) — Paystack refunded ${naira(refunded)}. The vendor can buy them again.`,
        order.payerName,
      );
      return { outcome: "cancelled" as const, tickets: live.length, names: live.map((s) => String(s.get("name") ?? "")) };
    }

    if (archivedSnap.exists || order?.status === "refunded") return { outcome: "already" as const };

    if (merchSnap.exists) {
      log("SHOP_ORDER_REFUNDED", `Paystack refunded ${naira(refund)} on shop order ${reference} for "${merchSnap.get("name") ?? ""}". Update the order by hand.`, String(merchSnap.get("name") ?? ""));
      return { outcome: "shop_order" as const };
    }
    return { outcome: "not_found" as const };
  });
}
