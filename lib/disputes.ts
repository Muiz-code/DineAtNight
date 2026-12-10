/**
 * Card disputes (chargebacks), server-only. When a buyer asks their bank to
 * reverse a payment, Paystack sends a `charge.dispute.*` webhook. Every ticket
 * that payment bought is flagged, and the gate refuses it (lib/scanners.ts,
 * result "disputed") unless an admin or the gate agent with override lets it in.
 *
 *  - create / remind (or any other dispute event) → "open": refused at the gate
 *  - resolve, resolution "declined" (we won)      → "won": admitted as normal
 *  - resolve, anything else (we lost, or unknown) → "lost": refused at the gate
 *
 * Unknown shapes err towards refusing: a wrongly refused guest can be let in
 * by override, money lost to a chargeback can't be got back at the gate.
 * Each change is written to the admin log. Shop orders are only logged.
 */

import { FieldValue, type DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin";
import type { DanTicket } from "./firestore";
import type { StaffPassOrder } from "./staffPassRules";

export type DisputeStatus = "open" | "won" | "lost";

/** Stored on each ticket the disputed payment bought (at = last change, epoch ms; Paystack's own words kept for admins). */
export type TicketDispute = NonNullable<DanTicket["dispute"]>;

/** Refused at the gate while open, and when we lost it. */
export const blocksEntry = (d: TicketDispute | null | undefined): d is TicketDispute & { status: "open" | "lost" } =>
  !!d && (d.status === "open" || d.status === "lost");

export const isDisputeEvent = (event: unknown): event is string =>
  typeof event === "string" && event.startsWith("charge.dispute.");

/** The disputed payment's reference, wherever Paystack put it. */
export function disputeReference(data: Record<string, unknown> | undefined): unknown {
  const tx = data?.transaction as Record<string, unknown> | undefined;
  return tx?.reference ?? data?.transaction_reference ?? data?.reference;
}

/** What a dispute webhook means for the tickets. */
export function disputeStatusFor(event: string, data: Record<string, unknown> | undefined): DisputeStatus {
  if (event !== "charge.dispute.resolve") return "open";
  return String(data?.resolution ?? "").toLowerCase() === "declined" ? "won" : "lost";
}

export type DisputeOutcome =
  | { outcome: "flagged"; status: DisputeStatus; tickets: number; admitted: number }
  | { outcome: "shop_order" }
  | { outcome: "not_found" };

const LABEL: Record<DisputeStatus, string> = {
  open: "opened a card dispute (chargeback) on",
  won: "lost their card dispute on",
  lost: "won their card dispute on",
};

/**
 * Flags every ticket payment `reference` bought with the dispute's status.
 * A resolved dispute is never reopened by a late reminder. Safe to call twice.
 */
export async function recordPaymentDispute(
  reference: string,
  event: string,
  data: Record<string, unknown> | undefined,
  now = Date.now(),
): Promise<DisputeOutcome> {
  const status = disputeStatusFor(event, data);
  const db = adminDb();
  return db.runTransaction(async (tx) => {
    const ticketRef = db.collection("tickets").doc(reference);
    const orderRef = db.collection("vendor_staff_orders").doc(reference);
    const [ticketSnap, orderSnap, merchSnap] = await Promise.all([
      tx.get(ticketRef),
      tx.get(orderRef),
      tx.get(db.collection("merch_orders").doc(reference)),
    ]);
    const log = (details: string, entityName: string) =>
      tx.set(db.collection("admin_logs").doc(), {
        adminEmail: "system",
        adminName: "Paystack dispute (automatic)",
        action: "PAYMENT_DISPUTE",
        details,
        entityType: "ticket",
        entityId: reference,
        entityName,
        timestamp: FieldValue.serverTimestamp(),
      });

    // Every ticket the payment bought: a ticket order (buyer + guests) or a vendor's staff passes
    let snaps: DocumentSnapshot[] = [];
    let who = "";
    let what = "";
    const t = ticketSnap.data() as DanTicket | undefined;
    const order = orderSnap.data() as StaffPassOrder | undefined;
    if (t && t.kind !== "vendor_staff" && !t.parentReference) {
      const guests = await Promise.all((t.guestReferences ?? []).map((g) => tx.get(db.collection("tickets").doc(g))));
      snaps = [ticketSnap, ...guests.filter((g) => g.exists)];
      who = t.name;
      what = `${t.orderQuantity ?? t.quantity}× ${t.ticketType || "Ticket"} · ${t.eventTitle}`;
    } else if (order) {
      const passes = await Promise.all((order.ticketReferences ?? []).map((r) => tx.get(db.collection("tickets").doc(r))));
      snaps = passes.filter((s) => s.exists);
      who = order.payerName;
      what = `${order.staff.length} staff pass${order.staff.length === 1 ? "" : "es"} · ${order.brandName} · ${order.eventTitle}`;
    } else if (merchSnap.exists) {
      const name = String(merchSnap.get("name") ?? "");
      log(`"${name}" ${LABEL[status]} shop order ${reference} (Paystack: ${event}). Handle the order by hand.`, name);
      return { outcome: "shop_order" as const };
    } else {
      return { outcome: "not_found" as const };
    }

    // A late reminder never reopens a resolved dispute
    const current = (snaps[0]?.get("dispute") as TicketDispute | undefined)?.status;
    if (status === "open" && (current === "won" || current === "lost")) {
      return { outcome: "flagged" as const, status: current, tickets: snaps.length, admitted: 0 };
    }

    const dispute: TicketDispute = {
      status,
      at: now,
      ...(typeof data?.status === "string" ? { paystackStatus: data.status } : {}),
      ...(typeof data?.resolution === "string" ? { resolution: data.resolution } : {}),
    };
    for (const s of snaps) tx.update(db.collection("tickets").doc(s.id), { dispute });
    const admitted = snaps.filter((s) => s.get("status") === "confirmed").length;

    // Only log a change, so Paystack's reminders don't fill the log
    if (current !== status) {
      const n = snaps.length;
      const gate =
        status === "won"
          ? `The ${n === 1 ? "ticket works" : `${n} tickets work`} at the gate again.`
          : `The gate now refuses ${n === 1 ? "the ticket" : `all ${n} tickets`} (an admin or the override agent can still let them in).`;
      log(
        `"${who}" ${LABEL[status]} ${reference} (${what}). ${gate}` +
          (admitted ? ` ${admitted} had already been checked in.` : ""),
        who,
      );
    }
    return { outcome: "flagged" as const, status, tickets: snaps.length, admitted };
  });
}
