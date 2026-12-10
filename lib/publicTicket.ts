/**
 * What the public ticket page (/tickets/[reference]) may show: anyone holding
 * the reference can open it, so no phone, no full email, no other tickets'
 * references. Served by GET /api/tickets/view; the browser can't read tickets
 * from Firestore directly (firestore.rules).
 */

import type { DanTicket } from "./firestore";
import type { TicketCoupon } from "./coupons";

export type PublicTicket = {
  reference: string;
  status: DanTicket["status"];
  /** Payment received but no admission issued (only on pending tickets) */
  paymentReview?: boolean;
  eventId: string;
  eventTitle: string;
  name: string;
  /** "ad•••@gmail.com", so the owner can tell which inbox to check */
  emailHint: string;
  quantity: number;
  /** Tickets from this order sent to guests' own emails (buyer's ticket only) */
  guestCount: number;
  ticketType?: string;
  amount: number;
  coupon?: Pick<TicketCoupon, "code" | "percentOff" | "upgradeFrom">;
  /** A guest's ticket: paid for by the buyer, named here */
  sentBy?: string;
  kind?: DanTicket["kind"];
  brandName?: string;
  paidByVendor?: boolean;
};

/** "ada.okafor@gmail.com" → "ad•••@gmail.com" */
export function maskEmail(email: string | null | undefined): string {
  const [local, domain] = String(email ?? "").trim().split("@");
  if (!local || !domain) return "";
  return `${local.slice(0, local.length > 2 ? 2 : 1)}•••@${domain}`;
}

export function toPublicTicket(t: DanTicket): PublicTicket {
  if (t.status === "pending") {
    // Not a ticket yet: only enough to say why
    return {
      reference: t.reference, status: t.status, ...(t.paymentReview ? { paymentReview: true } : {}),
      eventId: t.eventId, eventTitle: t.eventTitle, name: "", emailHint: "", quantity: 0, guestCount: 0, amount: 0,
    };
  }
  return {
    reference: t.reference,
    status: t.status,
    eventId: t.eventId,
    eventTitle: t.eventTitle,
    name: t.name,
    emailHint: maskEmail(t.email),
    quantity: t.quantity,
    guestCount: t.guestReferences?.length ?? 0,
    ...(t.ticketType ? { ticketType: t.ticketType } : {}),
    amount: t.amount,
    ...(t.coupon && !t.parentReference
      ? { coupon: { code: t.coupon.code, percentOff: t.coupon.percentOff, ...(t.coupon.upgradeFrom ? { upgradeFrom: t.coupon.upgradeFrom } : {}) } }
      : {}),
    ...(t.parentReference ? { sentBy: t.purchasedBy ?? "" } : {}),
    ...(t.kind ? { kind: t.kind } : {}),
    ...(t.brandName ? { brandName: t.brandName } : {}),
    ...(t.paidByVendor ? { paidByVendor: true } : {}),
  };
}
