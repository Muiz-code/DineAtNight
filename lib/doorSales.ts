/**
 * Door sales (server-only): tickets bought at the venue through the printed
 * door QR (Events → QR in admin).
 *
 * The QR opens /event?buy=<eventId>&door=<code>. The code is an HMAC of the
 * event id, so it can't be guessed or made up for another event, and it's
 * never stored anywhere the public site can read.
 *
 * With a valid code AND the event's door sales switched on (`gateSalesOpen`,
 * set by an admin on the night), checkout sells each ticket type at its door
 * price (`gatePrice`, or the normal price when unset) and marks the ticket
 * `soldAtGate`. Without both, the QR is just a link to the normal checkout.
 * The public site never shows door prices.
 */
import crypto from "crypto";

function secret(): string {
  return process.env.SESSION_SECRET ?? "";
}

/** The door code for an event. Throws when SESSION_SECRET isn't set. */
export function doorCode(eventId: string): string {
  const key = secret();
  if (!key) throw new Error("SESSION_SECRET is not set");
  return crypto.createHmac("sha256", key).update(`door:${eventId}`).digest("base64url").slice(0, 16);
}

/** True when `code` is this event's door code. */
export function isDoorCode(eventId: string, code: unknown): boolean {
  if (typeof code !== "string" || code.length !== 16 || !secret()) return false;
  const expected = Buffer.from(doorCode(eventId));
  const given = Buffer.from(code);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** What a ticket type costs at the door: its door price, or its normal price. */
export function doorPrice(tier: { price: number; gatePrice?: number } | undefined, fallback: number): number {
  if (!tier) return fallback;
  return tier.gatePrice != null && tier.gatePrice > 0 ? tier.gatePrice : tier.price;
}
