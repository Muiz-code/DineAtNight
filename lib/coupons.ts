/**
 * Ticket coupon codes — the rules, as pure functions (safe on client and server).
 *
 * A campaign (e.g. "Naira card – 40 free tickets") has a percentage off and
 * either many unique single-use codes or one shared code with a use limit.
 * A code takes its percentage off ONE ticket in an order: 3 × ₦5,000 with a
 * 100% code is ₦10,000 and still issues 3 tickets. When the order comes to ₦0
 * Paystack is skipped and the ticket is issued straight away.
 *
 * Server side (lib/payments.ts) every check and redemption happens inside the
 * same Firestore transaction that reserves or issues the ticket:
 *  - checkout holds the code for the 15-minute ticket reservation (`holds`),
 *  - payment (or a free claim) redeems it (`redeemed` + `redemptions`),
 *  - a payment that arrives after the hold lapsed AND the code was used by
 *    someone else meanwhile goes to payment review instead of issuing.
 *
 * Firestore (server-only — Admin SDK; rules deny all client access):
 *   coupon_campaigns/{id}
 *   coupon_codes/{KEY}   KEY = the code in upper case, letters and digits only
 */

export type CouponKind = "unique" | "shared";

export interface CouponCampaign {
  id?: string;
  name: string;
  eventId: string;
  eventTitle: string;
  percentOff: number; // whole number 1–100; fixed once created
  kind: CouponKind;
  codeCount: number; // number of code documents (1 for "shared")
  maxUsesTotal: number; // unique: codeCount; shared: the use limit
  tiers: string[]; // ticket types it works for; empty = every type
  /**
   * Unique codes per ticket type, e.g. { "VIP": 10, "Night Market Pass": 10, "": 0 }
   * ("" = any type). Each code also records its own `tier`, which is what checkout
   * checks; this is the summary shown in the admin. Absent on older campaigns.
   */
  tierCounts?: Record<string, number>;
  expiresAt: number | null; // ms; null = never expires
  /**
   * Upgrades: a code can go towards a pricier ticket type than the ones it's
   * for, taking its percentage off ITS type's price (a free Night Market Pass
   * code on VIP = VIP minus the Night Market Pass price). Never towards a
   * cheaper type. Off when absent.
   */
  allowUpgrade?: boolean;
  active: boolean;
  redeemedCount: number;
  createdAt: number; // ms
  createdBy: string;
}

export interface CouponRedemption {
  reference: string;
  name: string;
  email: string;
  at: number; // ms
  free: boolean; // ₦0 order — no Paystack payment
}

export interface CouponCodeDoc {
  code: string; // as shown and handed out, e.g. "DAN-7KQ2X9"
  campaignId: string;
  number: number; // 1…codeCount — "code #17 of 40"
  maxUses: number; // 1 for unique codes
  /** Unique codes: the one ticket type this code is for. Absent/null = any type the campaign allows. */
  tier?: string | null;
  redeemed: number;
  holds: Record<string, number>; // ticket reference → hold expiry (ms)
  redemptions: CouponRedemption[];
}

/** What a ticket records about the code used on it (also when 100% off). */
export interface TicketCoupon {
  campaignId: string;
  campaignName: string;
  code: string;
  codeNumber: number;
  codeCount: number;
  percentOff: number;
  discountKobo: number;
  fullAmountKobo: number; // order total before the discount
  /** Used as an upgrade: the ticket type whose price the discount was worked out on */
  upgradeFrom?: string;
}

/** Lookup key for a typed code: case, spaces and dashes don't matter. */
export function couponKey(input: unknown): string {
  return typeof input === "string" ? input.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
}

export function isCouponKey(key: string): boolean {
  return /^[A-Z0-9]{4,32}$/.test(key);
}

/** Amount taken off: `percentOff` of ONE ticket, in kobo. */
export function couponDiscountKobo(unitPriceNaira: number, percentOff: number): number {
  const pct = Math.min(100, Math.max(0, percentOff));
  return Math.round((Math.round(unitPriceNaira * 100) * pct) / 100);
}

/**
 * What the order costs in kobo, with an optional code taking `percentOff` off one ticket.
 * `discountOnNaira`: the price the percentage is taken from (an upgrade: the code's own
 * ticket type); defaults to the ticket being bought.
 */
export function ticketOrderAmountKobo(unitPriceNaira: number, quantity: number, percentOff = 0, discountOnNaira = unitPriceNaira): number {
  const full = Math.round(unitPriceNaira * quantity * 100);
  return full - (percentOff > 0 ? couponDiscountKobo(Math.min(discountOnNaira, unitPriceNaira), percentOff) : 0);
}

/** "100% off 1 ticket", or for an upgrade "Night Market Pass price off 1 ticket". */
export function couponDiscountLabel(c: Pick<TicketCoupon, "percentOff" | "upgradeFrom">): string {
  if (!c.upgradeFrom) return `${c.percentOff}% off 1 ticket`;
  return c.percentOff >= 100 ? `${c.upgradeFrom} price off 1 ticket` : `${c.percentOff}% of the ${c.upgradeFrom} price off 1 ticket`;
}

/** Holds still within their reservation, optionally ignoring one ticket's own hold. */
export function liveHolds(holds: Record<string, number> | undefined, now: number, excludeReference?: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [ref, expires] of Object.entries(holds ?? {})) {
    if (ref !== excludeReference && expires > now) out[ref] = expires;
  }
  return out;
}

/** Uses left on a code right now (paid redemptions and live holds both count). */
export function usesLeft(code: Pick<CouponCodeDoc, "maxUses" | "redeemed" | "holds">, now: number, excludeReference?: string): number {
  return Math.max(0, code.maxUses - (code.redeemed ?? 0) - Object.keys(liveHolds(code.holds, now, excludeReference)).length);
}

/**
 * Why a code can't be used for this ticket right now, in plain language — or
 * null when it can. Checked at checkout; a payment that already went through
 * is only re-checked for uses left (see markTicketPaid).
 */
export function couponProblem(
  campaign: CouponCampaign | null | undefined,
  code: CouponCodeDoc | null | undefined,
  ctx: { eventId: string; ticketType?: string; now: number; excludeReference?: string },
): string | null {
  if (!campaign || !code) return "That code isn't valid. Check it and try again.";
  if (!campaign.active) return "This code is no longer active.";
  if (campaign.expiresAt != null && ctx.now > campaign.expiresAt) return "This code has expired.";
  if (campaign.eventId !== ctx.eventId) return "This code isn't valid for this event.";
  if (campaign.tiers.length && ctx.ticketType !== undefined && !campaign.tiers.includes(ctx.ticketType)) {
    return `This code only works for ${campaign.tiers.join(", ")} tickets.`;
  }
  if (code.tier && ctx.ticketType !== undefined && ctx.ticketType !== code.tier) {
    return `This code is for ${code.tier} tickets. Choose ${code.tier} to use it.`;
  }
  if (usesLeft(code, ctx.now, ctx.excludeReference) <= 0) {
    return code.maxUses > 1 ? "This code has reached its limit." : "This code has already been used.";
  }
  return null;
}

/**
 * When a code is refused only because of the ticket type picked: the types it
 * would work on (checkout offers "Switch to … and apply"). Empty when the
 * type isn't the problem, or the code would still fail (used, expired…).
 */
export function couponSwitchTiers(
  campaign: CouponCampaign | null | undefined,
  code: CouponCodeDoc | null | undefined,
  ctx: { eventId: string; ticketType?: string; now: number; excludeReference?: string },
): string[] {
  if (!campaign || !code || ctx.ticketType === undefined) return [];
  const tiers = code.tier ? [code.tier] : campaign.tiers;
  if (!tiers.length || tiers.includes(ctx.ticketType)) return [];
  return tiers.filter((t) => couponProblem(campaign, code, { ...ctx, ticketType: t }) === null);
}

/**
 * An upgrade (campaign.allowUpgrade): the code is for other ticket types, the one
 * picked costs more, and the code is otherwise fine. Returns the type whose price
 * the discount is taken from (the dearest one the code works on, below the one
 * picked) — or null. `priceOf` gives each type's price at this checkout.
 */
export function couponUpgradeFrom(
  campaign: CouponCampaign | null | undefined,
  code: CouponCodeDoc | null | undefined,
  ctx: { eventId: string; ticketType?: string; now: number; excludeReference?: string },
  priceOf: (ticketType: string) => number | undefined,
): { tier: string; price: number } | null {
  if (!campaign?.allowUpgrade || ctx.ticketType === undefined) return null;
  const picked = priceOf(ctx.ticketType);
  if (picked === undefined) return null;
  let best: { tier: string; price: number } | null = null;
  for (const tier of couponSwitchTiers(campaign, code, ctx)) {
    const price = priceOf(tier);
    if (price !== undefined && price > 0 && price < picked && (!best || price > best.price)) best = { tier, price };
  }
  return best;
}

/** Key for codes that work on any ticket type in tierCounts. */
export const ANY_TIER = "";

/** How many codes are set to each ticket type ("" = any type). */
export function countByTier(codes: Pick<CouponCodeDoc, "tier">[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of codes) {
    const k = c.tier ?? ANY_TIER;
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

/** "VIP ×10 · Night Market Pass ×10" — or the campaign's ticket types, or "Any ticket type". */
export function tierSummary(c: Pick<CouponCampaign, "tiers" | "tierCounts">): string {
  const counts = Object.entries(c.tierCounts ?? {}).filter(([, n]) => n > 0);
  if (counts.length && !(counts.length === 1 && counts[0][0] === ANY_TIER)) {
    return counts
      .sort(([a], [b]) => (a === ANY_TIER ? 1 : b === ANY_TIER ? -1 : 0))
      .map(([t, n]) => `${t === ANY_TIER ? "Any type" : t} ×${n}`)
      .join(" · ");
  }
  return c.tiers.length ? c.tiers.join(", ") : "Any ticket type";
}

/** End of a calendar day ("2026-12-16") in Lagos time, as ms — coupon "valid until" dates. */
export function endOfLagosDay(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const ms = Date.parse(`${date}T23:59:59.999+01:00`);
  return Number.isFinite(ms) ? ms : null;
}
