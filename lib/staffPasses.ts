/**
 * Vendor staff passes (server-only, Firebase Admin SDK). Rules and shapes:
 * lib/staffPassRules.ts.
 *
 * Firestore (no client rules, so only this code reaches them):
 *   vendor_staff_passes/{vendorId}__{eventId}   the offer: price, limit, who pays,
 *                                               the private link's token, and the
 *                                               running count of passes bought + held
 *   vendor_staff_orders/{paystackReference}     one checkout on the link (pending →
 *                                               paid, or review when it can't be issued)
 * Each pass bought is a ticket in `tickets` (kind "vendor_staff", quantity 1).
 *
 * The limit is kept exact the same way coupon codes are: the offer doc holds the
 * count of passes bought plus a 15-minute hold per open checkout, and both are
 * read and written in the same transaction, so two people paying at once can't
 * go over it. Prices come from the offer, never from the browser.
 */

import crypto from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin";
import type { DanEvent, DanVendor } from "./firestore";
import { RESERVATION_MS } from "./ticketInventory";
import { timestampMillis } from "./entryWindow";
import { guestReference } from "./payments";
import {
  DEFAULT_STAFF_PASS_PRICE,
  MAX_STAFF_PER_ORDER,
  STAFF_PASS_KIND,
  STAFF_PASS_TICKET_TYPE,
  heldCount,
  isStaffPassToken,
  liveStaffHolds,
  offerSettingsProblem,
  passesLeft,
  staffPassPath,
  type StaffMember,
  type StaffPassOffer,
  type StaffPassOrder,
  type StaffPassPayer,
  type StaffPassPublicView,
} from "./staffPassRules";

const offers = () => adminDb().collection("vendor_staff_passes");
const orders = () => adminDb().collection("vendor_staff_orders");

// A function declaration (not an arrow) so TypeScript narrows after `if (...) fail(...)`
function fail(message: string): never {
  throw new Error(message);
}

/** A new private-link token: 24 random bytes, URL-safe (32 characters). */
export const newToken = () => crypto.randomBytes(24).toString("base64url");

const isDocId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(v);

/** The offer's id: one offer per vendor per event. */
export const offerId = (vendorId: string, eventId: string) => `${vendorId}__${eventId}`;

/** Why staff passes for this event can't be bought now, or null. */
function eventClosed(event: DanEvent | undefined): boolean {
  return !event || event.isPast === true || event.status === "ended";
}

/* ── Admin ───────────────────────────────────────────────────────────────── */

/** What the admin page gets for an offer: everything but the raw holds. */
export type StaffPassSummary = Omit<StaffPassOffer, "holds"> & { id: string; held: number; left: number };

/** The summary plus the full private link, for the admin page. */
export const withLink = (o: StaffPassSummary, siteUrl: string) => ({ ...o, url: siteUrl + staffPassPath(o.token) });
export type StaffPassAdminView = ReturnType<typeof withLink>;

function summarize(id: string, o: StaffPassOffer, now = Date.now()): StaffPassSummary {
  const { holds, ...rest } = o;
  return { ...rest, id, held: heldCount(holds, now), left: passesLeft(o, now) };
}

export type NewOfferInput = { vendorId?: unknown; eventId?: unknown; priceNaira?: unknown; limit?: unknown; payer?: unknown };

/** Creates a vendor's staff-pass offer for an event, with a fresh private link. Plain-language errors. */
export async function createStaffPassOffer(input: NewOfferInput, admin: string): Promise<StaffPassSummary> {
  if (!isDocId(input.vendorId)) fail("Choose a vendor.");
  if (!isDocId(input.eventId)) fail("Choose an event.");
  const vendorId = input.vendorId as string;
  const eventId = input.eventId as string;
  const priceNaira = input.priceNaira === undefined || input.priceNaira === "" ? DEFAULT_STAFF_PASS_PRICE : Number(input.priceNaira);
  const problem = offerSettingsProblem({ priceNaira, limit: input.limit ?? "", payer: input.payer ?? "" });
  if (problem) fail(problem);

  const db = adminDb();
  const id = offerId(vendorId, eventId);
  const now = Date.now();
  let created!: StaffPassOffer;
  await db.runTransaction(async (tx) => {
    const [vendorSnap, eventSnap, existing] = [
      await tx.get(db.collection("vendors").doc(vendorId)),
      await tx.get(db.collection("events").doc(eventId)),
      await tx.get(offers().doc(id)),
    ];
    const vendor = vendorSnap.data() as DanVendor | undefined;
    if (!vendor) fail("That vendor no longer exists.");
    if (vendor.status !== "approved") fail("Only approved vendors can have staff passes.");
    const event = eventSnap.data() as DanEvent | undefined;
    if (!event) fail("That event no longer exists.");
    if (eventClosed(event)) fail("That event has ended. Choose an upcoming event.");
    if (existing.exists) fail(`${vendor.brandName} already has staff passes for ${event.title}. Edit those instead.`);
    created = {
      vendorId,
      brandName: vendor.brandName,
      ownerName: vendor.ownerName ?? "",
      vendorEmail: vendor.email ?? "",
      logoUrl: vendor.logoUrl || null,
      eventId,
      eventTitle: event.title,
      priceNaira,
      limit: Number(input.limit),
      payer: input.payer as StaffPassPayer,
      active: true,
      token: newToken(),
      issued: 0,
      holds: {},
      createdAt: now,
      createdBy: admin,
      updatedAt: now,
      updatedBy: admin,
      linkCreatedAt: now,
      lastEmailedAt: null,
      lastEmailedTo: null,
    };
    tx.create(offers().doc(id), created);
  });
  return summarize(id, created, now);
}

/** The most vendors one bulk create takes (one transaction; Firestore allows 500 writes). */
export const MAX_BULK_VENDORS = 300;

export type BulkOfferInput = { eventId?: unknown; vendorIds?: unknown; priceNaira?: unknown; limit?: unknown; payer?: unknown };

/** One vendor in a bulk create: a new offer, one they already had, or why they were left out. */
export type BulkOfferResult =
  | { vendorId: string; brandName: string; outcome: "created" | "existing"; offer: StaffPassSummary; email: string; ownerName: string }
  | { vendorId: string; brandName: string; outcome: "skipped"; reason: string };

/**
 * Creates staff passes for an event for many approved vendors at once, each
 * with its own private link and the same price, number of passes and payer.
 * A vendor who already has passes for the event keeps theirs unchanged
 * ("existing"). One transaction, so a retry never makes duplicates.
 */
export async function bulkCreateStaffPassOffers(
  input: BulkOfferInput,
  admin: string,
): Promise<{ eventTitle: string; eventDateMs: number | null; venue: string; results: BulkOfferResult[] }> {
  if (!isDocId(input.eventId)) fail("Choose an event.");
  const eventId = input.eventId as string;
  const ids = Array.isArray(input.vendorIds) ? [...new Set(input.vendorIds)] : [];
  if (ids.length === 0) fail("Choose at least one vendor.");
  if (ids.length > MAX_BULK_VENDORS) fail(`Choose up to ${MAX_BULK_VENDORS} vendors at a time.`);
  if (!ids.every(isDocId)) fail("Choose vendors from the list.");
  const vendorIds = ids as string[];
  const priceNaira = input.priceNaira === undefined || input.priceNaira === "" ? DEFAULT_STAFF_PASS_PRICE : Number(input.priceNaira);
  const problem = offerSettingsProblem({ priceNaira, limit: input.limit ?? "", payer: input.payer ?? "" });
  if (problem) fail(problem);

  const db = adminDb();
  const now = Date.now();
  let event!: DanEvent;
  const results: BulkOfferResult[] = [];
  await db.runTransaction(async (tx) => {
    results.length = 0; // a retried transaction starts over
    const eventSnap = await tx.get(db.collection("events").doc(eventId));
    event = eventSnap.data() as DanEvent;
    if (!event) fail("That event no longer exists.");
    if (eventClosed(event)) fail("That event has ended. Choose an upcoming event.");
    const vendorSnaps = await tx.getAll(...vendorIds.map((v) => db.collection("vendors").doc(v)));
    const offerSnaps = await tx.getAll(...vendorIds.map((v) => offers().doc(offerId(v, eventId))));
    vendorIds.forEach((vendorId, i) => {
      const vendor = vendorSnaps[i].data() as DanVendor | undefined;
      const existing = offerSnaps[i];
      if (!vendor) return results.push({ vendorId, brandName: "Unknown vendor", outcome: "skipped", reason: "No longer exists" });
      if (vendor.status !== "approved") {
        return results.push({ vendorId, brandName: vendor.brandName, outcome: "skipped", reason: "Not approved" });
      }
      const contact = { email: (vendor.email ?? "").trim(), ownerName: vendor.ownerName || "there" };
      if (existing.exists) {
        return results.push({
          vendorId,
          brandName: vendor.brandName,
          outcome: "existing",
          offer: summarize(existing.id, existing.data() as StaffPassOffer, now),
          ...contact,
        });
      }
      const created: StaffPassOffer = {
        vendorId,
        brandName: vendor.brandName,
        ownerName: vendor.ownerName ?? "",
        vendorEmail: vendor.email ?? "",
        logoUrl: vendor.logoUrl || null,
        eventId,
        eventTitle: event.title,
        priceNaira,
        limit: Number(input.limit),
        payer: input.payer as StaffPassPayer,
        active: true,
        token: newToken(),
        issued: 0,
        holds: {},
        createdAt: now,
        createdBy: admin,
        updatedAt: now,
        updatedBy: admin,
        linkCreatedAt: now,
        lastEmailedAt: null,
        lastEmailedTo: null,
      };
      tx.create(offers().doc(offerId(vendorId, eventId)), created);
      results.push({ vendorId, brandName: vendor.brandName, outcome: "created", offer: summarize(offerId(vendorId, eventId), created, now), ...contact });
    });
  });
  return { eventTitle: event.title, eventDateMs: timestampMillis(event.date), venue: event.venue ?? "", results };
}

/** One vendor's and event's details for the bulk email preview (nothing is created). */
export async function staffPassPreviewDetails(vendorId: unknown, eventId: unknown) {
  if (!isDocId(vendorId) || !isDocId(eventId)) return null;
  const db = adminDb();
  const [vendorSnap, eventSnap] = await Promise.all([
    db.collection("vendors").doc(vendorId).get(),
    db.collection("events").doc(eventId).get(),
  ]);
  const vendor = vendorSnap.data() as DanVendor | undefined;
  const event = eventSnap.data() as DanEvent | undefined;
  if (!vendor || !event) return null;
  return {
    ownerName: vendor.ownerName || "there",
    brandName: vendor.brandName,
    email: (vendor.email ?? "").trim(),
    eventTitle: event.title,
    eventDateMs: timestampMillis(event.date),
    venue: event.venue ?? "",
  };
}

/** Marks several offers' links as emailed (offer id → the address it went to). */
export async function recordLinksEmailed(sentTo: Record<string, string>): Promise<void> {
  const entries = Object.entries(sentTo);
  const now = Date.now();
  for (let i = 0; i < entries.length; i += 400) {
    const batch = adminDb().batch();
    for (const [id, to] of entries.slice(i, i + 400)) batch.update(offers().doc(id), { lastEmailedAt: now, lastEmailedTo: to });
    await batch.commit();
  }
}

/** A vendor's offers (or every offer), newest first. */
export async function listStaffPassOffers(vendorId?: string): Promise<StaffPassSummary[]> {
  const snap = vendorId ? await offers().where("vendorId", "==", vendorId).get() : await offers().get();
  const now = Date.now();
  return snap.docs
    .map((d) => summarize(d.id, d.data() as StaffPassOffer, now))
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** One pass bought, as the admin sees it. Times are epoch ms. */
export type StaffPassRow = {
  reference: string;
  name: string;
  email: string;
  amountKobo: number;
  paidByVendor: boolean;
  status: "paid" | "confirmed";
  purchasedAt: number | null;
  scannedAt: number | null;
  scannedBy: string | null;
};

/** A payment that came in but couldn't be issued (the limit was reached after its hold ran out). */
export type StaffPassReview = { reference: string; payerName: string; payerEmail: string; amountKobo: number; count: number; reason: string };

export async function getStaffPassDetails(
  id: string,
): Promise<{ offer: StaffPassSummary; passes: StaffPassRow[]; review: StaffPassReview[] } | null> {
  if (!isDocId(id)) return null;
  const snap = await offers().doc(id).get();
  if (!snap.exists) return null;
  const db = adminDb();
  const [tickets, orderSnap] = await Promise.all([
    db.collection("tickets").where("staffPassId", "==", id).get(),
    orders().where("offerId", "==", id).get(),
  ]);
  const passes: StaffPassRow[] = tickets.docs
    .map((d) => d.data() as Record<string, unknown>)
    .filter((t) => t.status === "paid" || t.status === "confirmed")
    .map((t) => ({
      reference: String(t.reference),
      name: String(t.name ?? ""),
      email: String(t.email ?? ""),
      amountKobo: Number(t.amount ?? 0),
      paidByVendor: t.paidByVendor === true,
      status: t.status as "paid" | "confirmed",
      purchasedAt: timestampMillis(t.purchasedAt),
      scannedAt: timestampMillis(t.confirmedAt),
      scannedBy: (t.confirmedBy as { name?: string } | undefined)?.name ?? null,
    }))
    .sort((a, b) => (b.purchasedAt ?? 0) - (a.purchasedAt ?? 0));
  const review = orderSnap.docs
    .map((d) => d.data() as StaffPassOrder)
    .filter((o) => o.status === "review")
    .map((o) => ({
      reference: o.reference,
      payerName: o.payerName,
      payerEmail: o.payerEmail,
      amountKobo: o.amountKobo,
      count: o.staff.length,
      reason: o.reviewReason ?? "",
    }));
  return { offer: summarize(id, snap.data() as StaffPassOffer), passes, review };
}

/**
 * Changes price / limit / who pays, or pauses / resumes the link. A new price
 * only applies to checkouts started after it. The limit can't go below the
 * passes already bought plus those being paid for right now.
 */
export async function updateStaffPassOffer(
  id: string,
  patch: { priceNaira?: unknown; limit?: unknown; payer?: unknown; active?: unknown },
  admin: string,
): Promise<StaffPassSummary> {
  if (!isDocId(id)) fail("Those staff passes no longer exist.");
  const clean: Partial<Pick<StaffPassOffer, "priceNaira" | "limit" | "payer" | "active">> = {};
  const problem = offerSettingsProblem(patch);
  if (problem) fail(problem);
  if (patch.priceNaira !== undefined) clean.priceNaira = Number(patch.priceNaira);
  if (patch.limit !== undefined) clean.limit = Number(patch.limit);
  if (patch.payer !== undefined) clean.payer = patch.payer as StaffPassPayer;
  if (patch.active !== undefined) {
    if (typeof patch.active !== "boolean") fail("Invalid request.");
    clean.active = patch.active;
  }
  if (!Object.keys(clean).length) fail("Nothing to change.");
  const now = Date.now();
  let updated!: StaffPassOffer;
  await adminDb().runTransaction(async (tx) => {
    const ref = offers().doc(id);
    const snap = await tx.get(ref);
    const offer = snap.data() as StaffPassOffer | undefined;
    if (!offer) fail("Those staff passes no longer exist.");
    if (clean.limit !== undefined) {
      const held = heldCount(offer.holds, now);
      const used = (offer.issued ?? 0) + held;
      if (clean.limit < used) {
        fail(
          `${offer.issued ?? 0} pass${offer.issued === 1 ? " is" : "es are"} already bought` +
            (held ? ` and ${held} ${held === 1 ? "is" : "are"} being paid for right now` : "") +
            `, so the limit can't go below ${used}.`,
        );
      }
    }
    const changes = { ...clean, updatedAt: now, updatedBy: admin };
    tx.update(ref, changes);
    updated = { ...offer, ...changes };
  });
  return summarize(id, updated, now);
}

/** Replaces the private link: the old one stops working at once. Returns the offer with its new token. */
export async function newStaffPassLink(id: string, admin: string): Promise<StaffPassSummary> {
  if (!isDocId(id)) fail("Those staff passes no longer exist.");
  const now = Date.now();
  const token = newToken();
  let updated!: StaffPassOffer;
  await adminDb().runTransaction(async (tx) => {
    const ref = offers().doc(id);
    const offer = (await tx.get(ref)).data() as StaffPassOffer | undefined;
    if (!offer) fail("Those staff passes no longer exist.");
    const changes = { token, linkCreatedAt: now, updatedAt: now, updatedBy: admin };
    tx.update(ref, changes);
    updated = { ...offer, ...changes };
  });
  return summarize(id, updated, now);
}

/**
 * What the "email the link" step needs: the offer plus the vendor's current
 * contact details and the event's date and venue.
 */
export async function staffPassEmailDetails(id: string) {
  if (!isDocId(id)) return null;
  const db = adminDb();
  const snap = await offers().doc(id).get();
  const offer = snap.data() as StaffPassOffer | undefined;
  if (!offer) return null;
  const [vendorSnap, eventSnap] = await Promise.all([
    db.collection("vendors").doc(offer.vendorId).get(),
    db.collection("events").doc(offer.eventId).get(),
  ]);
  const vendor = vendorSnap.data() as DanVendor | undefined;
  const event = eventSnap.data() as DanEvent | undefined;
  return {
    offer: { ...offer, id },
    email: (vendor?.email || offer.vendorEmail || "").trim(),
    ownerName: vendor?.ownerName || offer.ownerName || "there",
    brandName: vendor?.brandName || offer.brandName,
    eventTitle: event?.title || offer.eventTitle,
    eventDateMs: timestampMillis(event?.date),
    venue: event?.venue ?? "",
  };
}

export async function recordLinkEmailed(id: string, to: string): Promise<void> {
  await offers().doc(id).update({ lastEmailedAt: Date.now(), lastEmailedTo: to });
}

/* ── The private link ────────────────────────────────────────────────────── */

/** The offer behind a link token, or null (unknown or replaced link). */
async function offerIdForToken(token: unknown): Promise<string | null> {
  if (!isStaffPassToken(token)) return null;
  const snap = await offers().where("token", "==", token).get();
  return snap.docs[0]?.id ?? null;
}

type Loaded = { offer: StaffPassOffer; vendor: DanVendor | undefined; event: DanEvent | undefined };

function publicState(l: Loaded, now: number): StaffPassPublicView["state"] {
  if (!l.offer.active || l.vendor?.status !== "approved") return "paused";
  if (eventClosed(l.event)) return "closed";
  if (passesLeft(l.offer, now) <= 0) return "sold_out";
  return "open";
}

/** What the link page shows. Null when the link is unknown or has been replaced. */
export async function getStaffPassPublicView(token: unknown): Promise<StaffPassPublicView | null> {
  const id = await offerIdForToken(token);
  if (!id) return null;
  const db = adminDb();
  const snap = await offers().doc(id).get();
  const offer = snap.data() as StaffPassOffer | undefined;
  if (!offer || offer.token !== token) return null;
  const [vendorSnap, eventSnap] = await Promise.all([
    db.collection("vendors").doc(offer.vendorId).get(),
    db.collection("events").doc(offer.eventId).get(),
  ]);
  const vendor = vendorSnap.data() as DanVendor | undefined;
  const event = eventSnap.data() as DanEvent | undefined;
  const now = Date.now();
  const state = publicState({ offer, vendor, event }, now);
  const left = passesLeft(offer, now);
  return {
    state,
    brandName: vendor?.brandName || offer.brandName,
    logoUrl: vendor?.logoUrl || offer.logoUrl || null,
    eventTitle: event?.title || offer.eventTitle,
    eventDateMs: timestampMillis(event?.date),
    venue: event?.venue ?? "",
    priceNaira: offer.priceNaira,
    left,
    payer: offer.payer,
    maxPerOrder: offer.payer === "staff" ? 1 : Math.min(MAX_STAFF_PER_ORDER, left),
  };
}

const STATE_MESSAGES: Record<Exclude<StaffPassPublicView["state"], "open">, string> = {
  paused: "This link isn't available right now. Please contact Dine At Night.",
  closed: "Staff passes for this event are closed.",
  sold_out: "All of this vendor's staff passes have been bought.",
};

/** Throws the plain reason `count` passes can't be bought on this offer now. */
function assertCanBuy(l: Loaded, count: number, now: number, excludeReference?: string) {
  const state = publicState(l, now);
  if (state !== "open") fail(STATE_MESSAGES[state]);
  if (l.offer.payer === "staff" && count !== 1) fail("Each staff member buys their own pass, one at a time.");
  if (count > MAX_STAFF_PER_ORDER) fail(`You can pay for up to ${MAX_STAFF_PER_ORDER} passes at a time.`);
  const left = passesLeft(l.offer, now, excludeReference);
  if (count > left) fail(left <= 0 ? STATE_MESSAGES.sold_out : `Only ${left} pass${left === 1 ? "" : "es"} left.`);
}

export type StaffPassQuote = {
  offerId: string;
  payer: StaffPassPayer;
  brandName: string;
  vendorId: string;
  eventId: string;
  eventTitle: string;
  unitPriceKobo: number;
  amountKobo: number;
};

/** Prices `count` passes from the offer (server-side) before going to Paystack. Throws plain-language errors. */
export async function quoteStaffPassOrder(token: unknown, count: number): Promise<StaffPassQuote> {
  const id = await offerIdForToken(token);
  if (!id) fail("This link isn't valid any more. Ask the vendor or Dine At Night for the current link.");
  const db = adminDb();
  const offer = (await offers().doc(id).get()).data() as StaffPassOffer | undefined;
  if (!offer || offer.token !== token) fail("This link isn't valid any more. Ask the vendor or Dine At Night for the current link.");
  const [vendorSnap, eventSnap] = await Promise.all([
    db.collection("vendors").doc(offer.vendorId).get(),
    db.collection("events").doc(offer.eventId).get(),
  ]);
  const loaded: Loaded = { offer, vendor: vendorSnap.data() as DanVendor | undefined, event: eventSnap.data() as DanEvent | undefined };
  assertCanBuy(loaded, count, Date.now());
  const unitPriceKobo = Math.round(offer.priceNaira * 100);
  return {
    offerId: id,
    payer: offer.payer,
    brandName: loaded.vendor?.brandName || offer.brandName,
    vendorId: offer.vendorId,
    eventId: offer.eventId,
    eventTitle: loaded.event?.title || offer.eventTitle,
    unitPriceKobo,
    amountKobo: unitPriceKobo * count,
  };
}

/**
 * Holds the passes for 15 minutes and saves the pending order, in one
 * transaction with the offer: re-checks the link, the limit and the price.
 * `amountKobo` is what Paystack was asked to charge; it must still equal the
 * offer's price × the number of staff.
 */
export async function createPendingStaffPassOrder(data: {
  token: string;
  offerId: string;
  reference: string;
  payerName: string;
  payerEmail: string;
  staff: StaffMember[];
  amountKobo: number;
}): Promise<StaffPassOrder> {
  const db = adminDb();
  let order!: StaffPassOrder;
  await db.runTransaction(async (tx) => {
    const offerRef = offers().doc(data.offerId);
    const offer = (await tx.get(offerRef)).data() as StaffPassOffer | undefined;
    if (!offer || offer.token !== data.token) fail("This link isn't valid any more. Ask the vendor or Dine At Night for the current link.");
    const vendor = (await tx.get(db.collection("vendors").doc(offer.vendorId))).data() as DanVendor | undefined;
    const event = (await tx.get(db.collection("events").doc(offer.eventId))).data() as DanEvent | undefined;
    // ── reads done ──
    const now = Date.now();
    assertCanBuy({ offer, vendor, event }, data.staff.length, now);
    const unitPriceKobo = Math.round(offer.priceNaira * 100);
    if (unitPriceKobo * data.staff.length !== data.amountKobo) fail("The price has changed. Please refresh the page and try again.");
    const reservationExpiresAt = now + RESERVATION_MS;
    order = {
      reference: data.reference,
      offerId: data.offerId,
      vendorId: offer.vendorId,
      brandName: vendor?.brandName || offer.brandName,
      eventId: offer.eventId,
      eventTitle: event?.title || offer.eventTitle,
      payer: offer.payer,
      payerName: data.payerName,
      payerEmail: data.payerEmail,
      staff: data.staff,
      unitPriceKobo,
      amountKobo: data.amountKobo,
      status: "pending",
      reservationExpiresAt,
      createdAt: now,
    };
    tx.create(orders().doc(data.reference), order);
    tx.update(offerRef, {
      holds: { ...liveStaffHolds(offer.holds, now), [data.reference]: { count: data.staff.length, expiresAt: reservationExpiresAt } },
    });
  });
  return order;
}

/** Ticket reference for staff member i (0-based) of an order: the payment reference, then -2, -3… */
export const staffTicketReference = (orderReference: string, i: number) =>
  i === 0 ? orderReference : guestReference(orderReference, i + 1);

/**
 * Idempotently turns a paid order into one 1× ticket per staff member and
 * counts them against the vendor's limit. Returns true only for the call that
 * issued them (the webhook and the redirect both call this).
 *
 * If the 15-minute hold ran out before the payment arrived and the limit has
 * been reached meanwhile, no tickets are issued: the order goes to review
 * (refund in Paystack), like late ticket payments.
 */
export async function markStaffPassOrderPaid(reference: string, paidAmountKobo: number): Promise<boolean> {
  const db = adminDb();
  return db.runTransaction(async (tx) => {
    const orderRef = orders().doc(reference);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new Error(`Staff pass order not found: ${reference}`);
    const order = orderSnap.data() as StaffPassOrder;
    if (order.status !== "pending") return false;
    if (paidAmountKobo < order.amountKobo) {
      throw new Error(`Amount mismatch for ${reference}: paid ${paidAmountKobo}, expected ${order.amountKobo}`);
    }
    const offerRef = offers().doc(order.offerId);
    const offer = (await tx.get(offerRef)).data() as StaffPassOffer | undefined;
    if (!offer) throw new Error(`Staff pass offer not found: ${order.offerId}`);
    // ── reads done ──
    const now = Date.now();
    const count = order.staff.length;
    const reserved = (offer.holds?.[reference]?.expiresAt ?? 0) > now;
    if (!reserved && passesLeft(offer, now, reference) < count) {
      tx.update(orderRef, {
        status: "review",
        reviewReason: "Payment arrived after the 15-minute hold ran out, and the vendor's staff passes had been used up meanwhile. No passes were issued. Refund in Paystack.",
        paidAt: now,
      });
      tx.update(offerRef, { holds: liveStaffHolds(offer.holds, now, reference) });
      return false;
    }
    const refs = order.staff.map((_, i) => staffTicketReference(reference, i));
    const paidByVendor = order.payer === "vendor";
    order.staff.forEach((s, i) => {
      tx.create(db.collection("tickets").doc(refs[i]), {
        kind: STAFF_PASS_KIND,
        eventId: order.eventId,
        eventTitle: order.eventTitle,
        name: s.name,
        email: s.email,
        phone: "",
        quantity: 1,
        ticketType: STAFF_PASS_TICKET_TYPE,
        amount: order.unitPriceKobo, // each pass carries its own price, so revenue adds up
        reference: refs[i],
        status: "paid",
        vendorId: order.vendorId,
        brandName: order.brandName,
        staffPassId: order.offerId,
        staffOrderReference: reference,
        paidByVendor,
        purchasedBy: order.payerName,
        termsAccepted: true,
        reservationExpiresAt: 0,
        purchasedAt: FieldValue.serverTimestamp(),
        paidAt: FieldValue.serverTimestamp(),
        confirmedAt: null,
      });
    });
    tx.update(offerRef, { issued: (offer.issued ?? 0) + count, holds: liveStaffHolds(offer.holds, now, reference) });
    tx.update(orderRef, { status: "paid", paidAt: now, ticketReferences: refs });
    return true;
  });
}

export async function getStaffPassOrder(reference: string): Promise<StaffPassOrder | null> {
  const snap = await orders().doc(reference).get();
  return snap.exists ? (snap.data() as StaffPassOrder) : null;
}
