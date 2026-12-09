/**
 * Named constants for rate limits, TTLs, retention periods, and
 * quantity bounds — centralised so changes are made in one place.
 *
 * IMPORTANT: this file is imported by both server (API routes) and
 * client (cache.ts) code. Keep it free of any runtime dependencies.
 */

// ── Cache ────────────────────────────────────────────────────────────────────
/** localStorage cache TTL: 10 minutes. */
export const CACHE_TTL_MS = 10 * 60 * 1_000;

/**
 * Bump this whenever the shape of a cached Firestore type changes.
 * Stale entries without a matching version are treated as expired.
 */
export const CACHE_VERSION = 3; // v3: vendor cache now holds the /api/vendors public shape — evicts old entries

// ── Rate limiting ─────────────────────────────────────────────────────────────
/** Standard sliding-window duration for all public-facing API routes. */
export const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1_000; // 1 hour

/** Max newsletter subscription attempts per IP per window. */
export const SUBSCRIBE_RATE_LIMIT = 10;

/** Max contact-form submissions per IP per window. */
export const CONTACT_RATE_LIMIT = 5;

/** Max vendor-application submissions per IP per window. */
export const VENDOR_APPLY_RATE_LIMIT = 5;

/** Max testimonial-notification calls per IP per window. */
export const TESTIMONIAL_RATE_LIMIT = 5;

/** Max ticket/merch checkout initialisations per IP per window. */
export const CHECKOUT_RATE_LIMIT = 30;

/**
 * Max coupon-code checks per IP per window (the checkout "Apply" button).
 * Low enough that guessing codes is hopeless (~887 million combinations),
 * high enough for a venue or office sharing one network.
 */
export const COUPON_CHECK_RATE_LIMIT = 30;

/** Pop-up view/click counts per IP per window (each visit sends about 1–3) */
export const POPUP_TRACK_RATE_LIMIT = 120;

/**
 * Max ticket-scanner code attempts per IP per window. Generous because gate
 * staff often share one venue network; codes have ~850 billion combinations.
 */
export const SCANNER_LOGIN_RATE_LIMIT = 30;

/** Max "request a new code" taps per IP per window. */
export const SCANNER_CODE_REQUEST_RATE_LIMIT = 10;

/**
 * Max staff-pass link page loads per IP per window (lib/staffPasses.ts). Links
 * have 192-bit random tokens, so this is about load, not guessing; generous
 * because a vendor's whole team may open it on one network.
 */
export const STAFF_PASS_VIEW_RATE_LIMIT = 120;

// ── Tickets ───────────────────────────────────────────────────────────────────
/** Minimum number of tickets a customer can purchase in one order. */
export const MIN_TICKET_QUANTITY = 1;

/** Maximum number of tickets a customer can purchase in one order. */
export const MAX_TICKET_QUANTITY = 20;

/** Age ranges buyers pick from at checkout (required). Saved on the ticket as-is. */
export const TICKET_AGE_RANGES = ["Under 16", "16–17", "18–24", "25–34", "35–44", "45–54", "55+"] as const;
export type TicketAgeRange = (typeof TICKET_AGE_RANGES)[number];

// ── Ticket checkout consent ───────────────────────────────────────────────────
/**
 * Linked from the "Before you check out" boxes at ticket checkout and the
 * footer. An empty URL shows the wording without a link. The Privacy Notice
 * points at the T&Cs' data-protection section until a separate notice exists.
 */
export const TICKET_TERMS_URL = "/terms";
export const PRIVACY_NOTICE_URL = "/terms#data-protection";

// ── Yousend (payment partner) ─────────────────────────────────────────────────
/**
 * Where the Yousend buttons go (the event-page popup and "Pay with Yousend" at
 * checkout). Yousend buyers fund their wallet abroad, then pay on our normal
 * Paystack checkout (bank transfer from the app, or their Yousend Naira card), so tickets are
 * still issued automatically. Free-ticket codes for Yousend card holders are a
 * coupon campaign made in Admin → Coupons.
 */
export const YOUSEND_URL = "https://af.yousend.co/zoq9/0z4i3twz";
/** Sign-up code printed on Yousend's flyer (Yousend's own code, not one of our coupons). */
export const YOUSEND_SIGNUP_CODE = "DINE26";

// ── Vendor approval email ─────────────────────────────────────────────────────
/**
 * Fills {eventTitle}, {eventDate} and {venue} in vendor approval emails before
 * the vendor's event exists in admin — once it does, its real details are used.
 * Fees and deadlines are part of each email's wording, edited in admin
 * (Admin → Events → Email Templates, see lib/vendorEmailTemplates.ts).
 */
export const VENDOR_APPROVAL_DEFAULTS = {
  eventTitle: "Dine At Night 2026",
  eventDate: "2026-12-17", // YYYY-MM-DD
  venue: "Federal Palace, Victoria Island, Lagos",
};

// ── Admin logs ────────────────────────────────────────────────────────────────
/** Admin-log entries older than this are eligible for manual deletion. */
export const ADMIN_LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000; // 30 days
