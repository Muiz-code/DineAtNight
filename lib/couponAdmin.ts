/**
 * Admin management of coupon campaigns (server-only, Firebase Admin SDK).
 * Used by /api/admin/coupons*. Rules for using a code live in lib/coupons.ts;
 * redemption happens in lib/payments.ts.
 */

import crypto from "crypto";
import { adminDb } from "./firebase-admin";
import type { DanEvent } from "./firestore";
import {
  ANY_TIER,
  countByTier,
  couponKey,
  isCouponKey,
  liveHolds,
  type CouponCampaign,
  type CouponCodeDoc,
  type CouponKind,
} from "./coupons";

/** One transaction creates the campaign and all its codes (Firestore allows 500 writes). */
export const MAX_UNIQUE_CODES = 400;
export const MAX_SHARED_USES = 10_000;

// No 0/O, 1/I/L look-alikes: codes are read off a card or a message and typed in
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6; // 31^6 ≈ 887 million combinations per code

function randomCode(): string {
  let s = "";
  for (let i = 0; i < CODE_LENGTH; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return `DAN-${s}`;
}

export type NewCampaignInput = {
  name?: unknown;
  eventId?: unknown;
  percentOff?: unknown;
  kind?: unknown;
  codeCount?: unknown; // unique codes
  sharedCode?: unknown; // shared code, as typed by the admin
  maxUses?: unknown; // shared code use limit
  tiers?: unknown;
  /** Unique codes only: how many codes for each ticket type ("" = any type). Replaces codeCount. */
  tierCounts?: unknown;
  expiresAt?: unknown; // ms or null
};

/**
 * { "VIP": "10", "Night Market Pass": 10, "": 0 } → { VIP: 10, "Night Market Pass": 10 }.
 * Null when not given. Types must be on the event ("" = any type).
 */
function parseTierCounts(input: unknown, eventTiers: string[]): Record<string, number> | null {
  if (input == null) return null;
  if (typeof input !== "object" || Array.isArray(input)) fail("The number of codes for each ticket type is invalid.");
  const out: Record<string, number> = {};
  for (const [tier, raw] of Object.entries(input as Record<string, unknown>)) {
    const n = raw === "" || raw == null ? 0 : Number(raw);
    if (!Number.isInteger(n) || n < 0) fail("Enter a whole number of codes for each ticket type.");
    if (n === 0) continue;
    if (tier !== ANY_TIER && !eventTiers.includes(tier)) fail(`"${tier}" isn't a ticket type on this event any more.`);
    out[tier] = n;
  }
  return out;
}

const total = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0);

// A function declaration (not an arrow) so TypeScript narrows after `if (...) fail(...)`
function fail(message: string): never {
  throw new Error(message);
}

/** Validates and creates a campaign with its codes. Throws plain-language errors. */
export async function createCouponCampaign(input: NewCampaignInput, createdBy: string): Promise<CouponCampaign> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 2 || name.length > 80) fail("Give the campaign a name (2–80 characters).");
  if (typeof input.eventId !== "string" || !input.eventId || input.eventId.includes("/")) fail("Choose an event.");
  const eventId = input.eventId as string;
  const percentOff = Number(input.percentOff);
  if (!Number.isInteger(percentOff) || percentOff < 1 || percentOff > 100) fail("Percentage off must be a whole number from 1 to 100.");
  const kind = input.kind === "shared" ? "shared" : input.kind === "unique" ? "unique" : fail("Choose unique codes or one shared code.");

  const expiresAt = input.expiresAt == null ? null : Number(input.expiresAt);
  if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) fail("The expiry date must be in the future.");

  const db = adminDb();
  const eventSnap = await db.collection("events").doc(eventId).get();
  if (!eventSnap.exists) fail("That event no longer exists.");
  const event = eventSnap.data() as DanEvent;
  const eventTiers = (event.ticketTypes ?? []).map((t) => t.name);
  const tiers = Array.isArray(input.tiers) ? [...new Set(input.tiers.filter((t): t is string => typeof t === "string"))] : [];
  if (tiers.some((t) => !eventTiers.includes(t))) fail("One of the chosen ticket types isn't on this event any more.");

  // The codes to create: key (lookup id) → display code
  let codes: { key: string; code: string }[];
  let maxUsesTotal: number;
  let maxUsesPerCode: number;
  // Unique codes split by ticket type: each code's `tier` (null = any type), in order
  let tierCounts: Record<string, number> | null = null;
  let codeTiers: (string | null)[] = [];
  if (kind === "unique") {
    tierCounts = parseTierCounts(input.tierCounts, eventTiers);
    if (tierCounts && total(tierCounts) === 0) fail("Enter how many codes each ticket type gets.");
    if (tierCounts) {
      codeTiers = Object.entries(tierCounts).flatMap(([t, n]) => Array<string | null>(n).fill(t === ANY_TIER ? null : t));
    }
    const count = tierCounts ? total(tierCounts) : Number(input.codeCount);
    if (!Number.isInteger(count) || count < 1 || count > MAX_UNIQUE_CODES) fail(`Number of codes must be from 1 to ${MAX_UNIQUE_CODES}.`);
    const set = new Map<string, string>();
    while (set.size < count) {
      const code = randomCode();
      set.set(couponKey(code), code);
    }
    codes = [...set].map(([key, code]) => ({ key, code }));
    maxUsesTotal = count;
    maxUsesPerCode = 1;
  } else {
    const typed = typeof input.sharedCode === "string" ? input.sharedCode.trim().toUpperCase() : "";
    const key = couponKey(typed);
    if (!isCouponKey(key) || key.length > 20) fail("The code must be 4–20 letters or numbers.");
    const uses = Number(input.maxUses);
    if (!Number.isInteger(uses) || uses < 1 || uses > MAX_SHARED_USES) fail(`Total uses must be from 1 to ${MAX_SHARED_USES.toLocaleString()}.`);
    codes = [{ key, code: typed }];
    maxUsesTotal = uses;
    maxUsesPerCode = uses;
  }

  const campaignRef = db.collection("coupon_campaigns").doc();
  const campaign: CouponCampaign = {
    name,
    eventId,
    eventTitle: event.title,
    percentOff,
    kind: kind as CouponKind,
    codeCount: codes.length,
    maxUsesTotal,
    // Split by ticket type: the campaign accepts the types it has codes for (all, if
    // some codes are for any type); each code's own `tier` narrows it further
    tiers: tierCounts ? (tierCounts[ANY_TIER] ? [] : Object.keys(tierCounts)) : tiers,
    ...(tierCounts ? { tierCounts } : {}),
    expiresAt,
    active: true,
    redeemedCount: 0,
    createdAt: Date.now(),
    createdBy,
  };

  await db.runTransaction(async (tx) => {
    const existing = await Promise.all(codes.map((c) => tx.get(db.collection("coupon_codes").doc(c.key))));
    const taken = existing.filter((s) => s.exists).map((s) => s.id);
    if (taken.length) {
      // A random clash is ~1 in a million; a shared code may simply be in use already
      fail(kind === "shared" ? `The code ${codes[0].code} is already used by another campaign.` : "Some generated codes clashed with existing ones. Please try again.");
    }
    tx.set(campaignRef, campaign);
    codes.forEach((c, i) => {
      const doc: CouponCodeDoc = {
        code: c.code,
        campaignId: campaignRef.id,
        number: i + 1,
        maxUses: maxUsesPerCode,
        ...(tierCounts ? { tier: codeTiers[i] ?? null } : {}),
        redeemed: 0,
        holds: {},
        redemptions: [],
      };
      tx.create(db.collection("coupon_codes").doc(c.key), doc);
    });
  });
  return { ...campaign, id: campaignRef.id };
}

export async function listCouponCampaigns(): Promise<CouponCampaign[]> {
  const snap = await adminDb().collection("coupon_campaigns").get();
  return snap.docs
    .map((d) => ({ ...(d.data() as CouponCampaign), id: d.id }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function getCouponCampaign(id: string): Promise<{ campaign: CouponCampaign; codes: CouponCodeDoc[] } | null> {
  if (!id || id.includes("/")) return null;
  const db = adminDb();
  const snap = await db.collection("coupon_campaigns").doc(id).get();
  if (!snap.exists) return null;
  const codesSnap = await db.collection("coupon_codes").where("campaignId", "==", id).get();
  const codes = codesSnap.docs.map((d) => d.data() as CouponCodeDoc).sort((a, b) => a.number - b.number);
  return { campaign: { ...(snap.data() as CouponCampaign), id }, codes };
}

/**
 * Share out a campaign's UNUSED codes between ticket types, e.g. { VIP: 10, "Night
 * Market Pass": 10 }. Unused = never redeemed and not held at checkout right now.
 * Codes already on a wanted type keep it, so as few codes as possible change; unused
 * codes left over work for any type the campaign allows. Used codes never change.
 * Returns the new count per type ("" = any type).
 */
export async function assignCodeTiers(id: string, input: unknown): Promise<Record<string, number>> {
  if (!id || id.includes("/")) fail("That campaign no longer exists.");
  const db = adminDb();
  const campaignRef = db.collection("coupon_campaigns").doc(id);
  return db.runTransaction(async (tx) => {
    const campaignSnap = await tx.get(campaignRef);
    if (!campaignSnap.exists) fail("That campaign no longer exists.");
    const campaign = campaignSnap.data() as CouponCampaign;
    if (campaign.kind !== "unique") fail("A shared code can't be split between ticket types. Create a campaign with unique codes instead.");
    const eventSnap = await tx.get(db.collection("events").doc(campaign.eventId));
    const eventTiers = ((eventSnap.data() as DanEvent | undefined)?.ticketTypes ?? []).map((t) => t.name);
    const wanted = parseTierCounts(input, eventTiers) ?? {};
    delete wanted[ANY_TIER]; // whatever isn't given a type works for any type
    const allowed = campaign.tiers.length ? campaign.tiers : eventTiers;
    for (const t of Object.keys(wanted)) {
      if (!allowed.includes(t)) fail(`This campaign only works for ${allowed.join(", ")} tickets.`);
    }

    const codeSnaps = await tx.get(db.collection("coupon_codes").where("campaignId", "==", id));
    const now = Date.now();
    const codes = codeSnaps.docs.map((d) => ({ ref: d.ref, data: d.data() as CouponCodeDoc }));
    const free = codes
      .filter((c) => c.data.redeemed === 0 && Object.keys(liveHolds(c.data.holds ?? {}, now)).length === 0)
      .sort((a, b) => a.data.number - b.data.number);
    if (total(wanted) > free.length) {
      fail(`Only ${free.length} code${free.length === 1 ? " is" : "s are"} unused, so you can share out at most ${free.length}.`);
    }

    // Keep codes already on a wanted type, then fill each type from the rest in order
    const next = new Map<(typeof free)[number], string | null>();
    const left = { ...wanted };
    for (const c of free) {
      const t = c.data.tier ?? null;
      if (t && (left[t] ?? 0) > 0) {
        next.set(c, t);
        left[t]--;
      }
    }
    const rest = free.filter((c) => !next.has(c));
    for (const [t, n] of Object.entries(left)) {
      for (let i = 0; i < n; i++) next.set(rest.shift()!, t);
    }
    for (const c of rest) next.set(c, null);

    for (const [c, t] of next) {
      if ((c.data.tier ?? null) !== t) tx.update(c.ref, { tier: t });
    }
    // Used and held codes keep their type; unused ones take the new one
    const tierCounts = countByTier(codes.map((c) => ({ tier: next.has(c) ? next.get(c) : (c.data.tier ?? null) })));
    tx.update(campaignRef, { tierCounts });
    return tierCounts;
  });
}

/** True when no code of the campaign has been used or is in someone's checkout right now. */
function untouched(codes: CouponCodeDoc[], now: number): boolean {
  return codes.every((c) => c.redeemed === 0 && Object.keys(liveHolds(c.holds ?? {}, now)).length === 0);
}

/**
 * Edit a campaign: name, pause/resume, expiry, which ticket types it works for,
 * and the percentage off. The percentage can only change while no code has been
 * used or is at checkout, so every ticket's coupon record stays accurate.
 * Narrowing the ticket types puts unused codes set to a removed type back to
 * "any type the campaign allows"; used codes never change.
 */
export async function updateCouponCampaign(
  id: string,
  input: { name?: unknown; active?: unknown; expiresAt?: unknown; tiers?: unknown; percentOff?: unknown; allowUpgrade?: unknown },
): Promise<void> {
  if (!id || id.includes("/")) fail("That campaign no longer exists.");
  const update: Partial<CouponCampaign> = {};
  if (input.name !== undefined) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (name.length < 2 || name.length > 80) fail("Give the campaign a name (2–80 characters).");
    update.name = name;
  }
  if (input.active !== undefined) {
    if (typeof input.active !== "boolean") fail("Invalid request.");
    update.active = input.active as boolean;
  }
  if (input.allowUpgrade !== undefined) {
    if (typeof input.allowUpgrade !== "boolean") fail("Invalid request.");
    update.allowUpgrade = input.allowUpgrade as boolean;
  }
  if (input.expiresAt !== undefined) {
    const expiresAt = input.expiresAt === null ? null : Number(input.expiresAt);
    if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) fail("The expiry date must be in the future.");
    update.expiresAt = expiresAt;
  }
  const changesTiers = input.tiers !== undefined;
  const changesPercent = input.percentOff !== undefined;
  if (changesPercent) {
    const percentOff = Number(input.percentOff);
    if (!Number.isInteger(percentOff) || percentOff < 1 || percentOff > 100) fail("Percentage off must be a whole number from 1 to 100.");
    update.percentOff = percentOff;
  }
  if (!Object.keys(update).length && !changesTiers) fail("Nothing to change.");

  const db = adminDb();
  const ref = db.collection("coupon_campaigns").doc(id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) fail("That campaign no longer exists.");
    const campaign = snap.data() as CouponCampaign;
    const codeSnaps = changesTiers || changesPercent ? (await tx.get(db.collection("coupon_codes").where("campaignId", "==", id))).docs : [];
    const codes = codeSnaps.map((d) => ({ ref: d.ref, data: d.data() as CouponCodeDoc }));
    const now = Date.now();

    if (changesPercent && update.percentOff !== campaign.percentOff && !untouched(codes.map((c) => c.data), now)) {
      fail("The percentage can't be changed once a code has been used or is in someone's checkout. Create a new campaign instead.");
    }

    if (changesTiers) {
      const eventSnap = await tx.get(db.collection("events").doc(campaign.eventId));
      const eventTiers = ((eventSnap.data() as DanEvent | undefined)?.ticketTypes ?? []).map((t) => t.name);
      const tiers = Array.isArray(input.tiers) ? [...new Set(input.tiers.filter((t): t is string => typeof t === "string"))] : fail("Choose which ticket types the codes work for.");
      if (tiers.some((t) => !eventTiers.includes(t))) fail("One of the chosen ticket types isn't on this event any more.");
      if (campaign.kind === "shared") {
        update.tiers = tiers;
      } else {
        // Unused codes on a type that's no longer allowed go back to "any allowed type"
        const allowed = (t: string) => tiers.length === 0 || tiers.includes(t);
        const after = codes.map((c) => {
          const t = c.data.tier ?? null;
          const unused = c.data.redeemed === 0 && Object.keys(liveHolds(c.data.holds ?? {}, now)).length === 0;
          if (t && unused && !allowed(t)) {
            tx.update(c.ref, { tier: null });
            return { tier: null };
          }
          return { tier: t };
        });
        update.tiers = tiers;
        update.tierCounts = countByTier(after);
      }
    }
    tx.update(ref, update);
  });
}

/**
 * Delete a campaign and all its codes — only while no code has ever been used
 * (tickets keep a record of the code they used) and none is at checkout.
 */
export async function deleteCouponCampaign(id: string): Promise<void> {
  if (!id || id.includes("/")) fail("That campaign no longer exists.");
  const db = adminDb();
  const ref = db.collection("coupon_campaigns").doc(id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) fail("That campaign no longer exists.");
    const campaign = snap.data() as CouponCampaign;
    const codeSnaps = (await tx.get(db.collection("coupon_codes").where("campaignId", "==", id))).docs;
    if (campaign.redeemedCount > 0 || !untouched(codeSnaps.map((d) => d.data() as CouponCodeDoc), Date.now())) {
      fail("Some of these codes have been used or are in someone's checkout, so the campaign can't be deleted. Pause it instead.");
    }
    for (const d of codeSnaps) tx.delete(d.ref);
    tx.delete(ref);
  });
}
