/**
 * Vendor staff passes: the rules and shapes shared by the admin page, the
 * public link page and the server (lib/staffPasses.ts). Pure — no server
 * imports, safe in the browser.
 *
 * An admin creates one offer per vendor per event (Admin → Vendors → Staff
 * passes). The offer has a private link (/staff-pass/<token>), a price per
 * pass, a limit, and who pays ("vendor" pays for all staff at once, or each
 * "staff" member pays for their own). Every pass is a 1× ticket in `tickets`
 * with kind "vendor_staff", the staff member's name, and the vendor's brand.
 *
 * Staff passes never count towards the event's public capacity or ticket-type
 * limits (lib/ticketInventory.ts skips them); the vendor's limit is the only cap.
 */

import type { DanTicket } from "./firestore";

export const STAFF_PASS_KIND = "vendor_staff" as const;
/** Paystack metadata `kind` on a staff-pass payment: the webhook routes it here, not to tickets. */
export const STAFF_PASS_METADATA_KIND = "vendor_staff_pass";
/** The ticket type label stored on every staff pass. */
export const STAFF_PASS_TICKET_TYPE = "Vendor Staff Pass";
export const DEFAULT_STAFF_PASS_PRICE = 10_000; // Naira
export const MAX_STAFF_PASS_PRICE = 10_000_000; // Naira
export const MAX_STAFF_PASS_LIMIT = 500;
/** Most passes one payment can cover (one email each, sent one after another). */
export const MAX_STAFF_PER_ORDER = 20;

export type StaffPassPayer = "vendor" | "staff";

export const PAYER_LABELS: Record<StaffPassPayer, string> = {
  vendor: "Vendor pays for all staff",
  staff: "Each staff member pays",
};

/** A pending checkout's hold on some of the vendor's passes. */
export type StaffPassHold = { count: number; expiresAt: number };

/** Firestore `vendor_staff_passes/{id}` (server-only). Times are epoch ms. */
export type StaffPassOffer = {
  id?: string;
  vendorId: string;
  brandName: string;
  ownerName: string;
  vendorEmail: string;
  logoUrl?: string | null;
  eventId: string;
  eventTitle: string;
  priceNaira: number;
  limit: number;
  payer: StaffPassPayer;
  /** false = paused: the link shows "not available right now" */
  active: boolean;
  /** The private link's secret. A new link replaces it, so the old one stops working. */
  token: string;
  /** Passes paid for */
  issued: number;
  /** Paystack reference → hold, while that checkout is open (15 minutes) */
  holds: Record<string, StaffPassHold>;
  createdAt: number;
  createdBy: string;
  updatedAt: number;
  updatedBy: string;
  linkCreatedAt: number;
  lastEmailedAt?: number | null;
  lastEmailedTo?: string | null;
};

export type StaffMember = { name: string; email: string };

/** Firestore `vendor_staff_orders/{paystackReference}` (server-only): one checkout. */
export type StaffPassOrder = {
  reference: string;
  offerId: string;
  vendorId: string;
  brandName: string;
  eventId: string;
  eventTitle: string;
  payer: StaffPassPayer;
  payerName: string;
  payerEmail: string;
  staff: StaffMember[];
  unitPriceKobo: number;
  amountKobo: number;
  status: "pending" | "paid" | "review" | "refunded"; // refunded: Paystack refunded it in full (lib/refunds.ts)
  reviewReason?: string;
  reservationExpiresAt: number;
  ticketReferences?: string[];
  createdAt: number;
  paidAt?: number;
};

export const isStaffPass = (t: Pick<DanTicket, "kind"> | null | undefined): boolean => t?.kind === STAFF_PASS_KIND;

/** "Vendor staff · Suya Spot" — how a staff pass is labelled everywhere. */
export const staffPassLabel = (brandName: string | null | undefined) => `Vendor staff · ${brandName || "Vendor"}`;

/** Holds that haven't expired, minus `dropReference` if given. */
export function liveStaffHolds(
  holds: Record<string, StaffPassHold> | undefined,
  now: number,
  dropReference?: string,
): Record<string, StaffPassHold> {
  const out: Record<string, StaffPassHold> = {};
  for (const [ref, h] of Object.entries(holds ?? {})) {
    if (ref !== dropReference && h && h.expiresAt > now && h.count > 0) out[ref] = h;
  }
  return out;
}

export const heldCount = (holds: Record<string, StaffPassHold> | undefined, now: number, excludeReference?: string) =>
  Object.values(liveStaffHolds(holds, now, excludeReference)).reduce((n, h) => n + h.count, 0);

/** Passes the vendor can still get: limit − bought − held by open checkouts. */
export function passesLeft(
  offer: Pick<StaffPassOffer, "limit" | "issued" | "holds">,
  now: number,
  excludeReference?: string,
): number {
  return Math.max(0, offer.limit - (offer.issued ?? 0) - heldCount(offer.holds, now, excludeReference));
}

/** Link tokens: 32 URL-safe characters (24 random bytes). */
export const isStaffPassToken = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{32}$/.test(v);

export const staffPassPath = (token: string) => `/staff-pass/${token}`;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Cleans the staff list from the link page: 1..max people, each with a name
 * (2–100 characters) and a valid email. Returns the clean list or a plain
 * error message.
 */
export function parseStaffList(input: unknown, max: number): StaffMember[] | string {
  if (!Array.isArray(input) || input.length === 0) return "Add at least one staff member.";
  if (input.length > max) {
    return max <= 0 ? "There are no passes left." : `You can add up to ${max} staff member${max === 1 ? "" : "s"} here.`;
  }
  const out: StaffMember[] = [];
  for (const [i, s] of input.entries()) {
    const name = typeof s?.name === "string" ? s.name.trim().replace(/\s+/g, " ").slice(0, 100) : "";
    const email = typeof s?.email === "string" ? s.email.trim().toLowerCase() : "";
    const who = input.length === 1 ? "" : ` for staff member ${i + 1}`;
    if (name.length < 2) return `Add a full name${who}.`;
    if (!EMAIL_RE.test(email) || email.length > 200) return `Add a valid email${who}.`;
    out.push({ name, email });
  }
  return out;
}

/** Checks the admin's price / limit / payer. Returns a plain error message, or null. */
export function offerSettingsProblem(s: { priceNaira?: unknown; limit?: unknown; payer?: unknown }): string | null {
  if (s.priceNaira !== undefined) {
    const p = Number(s.priceNaira);
    if (!Number.isInteger(p) || p < 100 || p > MAX_STAFF_PASS_PRICE) return "Enter a price per pass in whole Naira (at least ₦100).";
  }
  if (s.limit !== undefined) {
    const l = Number(s.limit);
    if (!Number.isInteger(l) || l < 1 || l > MAX_STAFF_PASS_LIMIT) return `Enter how many passes the vendor can have (1 to ${MAX_STAFF_PASS_LIMIT}).`;
  }
  if (s.payer !== undefined && s.payer !== "vendor" && s.payer !== "staff") return "Choose who pays.";
  return null;
}

/** "₦10,000" */
export const naira = (n: number) => "₦" + Math.round(n).toLocaleString("en-NG");

/** Where a vendor asks for more staff passes (sold out, or more staff coming). */
export const STAFF_PASS_HELP_EMAIL = "contact@dineatnight.com";

/** A mailto link to ask for more passes, with the brand and event in the subject. */
export const moreStaffPassesMailto = (brandName: string, eventTitle: string) =>
  `mailto:${STAFF_PASS_HELP_EMAIL}?subject=${encodeURIComponent(`More staff passes: ${brandName} (${eventTitle})`)}`;

/** What the public link page gets. No vendor contact details, no token. */
export type StaffPassPublicView = {
  state: "open" | "paused" | "sold_out" | "closed";
  brandName: string;
  logoUrl: string | null;
  eventTitle: string;
  eventDateMs: number | null;
  venue: string;
  priceNaira: number;
  left: number;
  payer: StaffPassPayer;
  maxPerOrder: number;
};
