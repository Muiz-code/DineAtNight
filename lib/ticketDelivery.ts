/**
 * Everything that happens once a ticket order is paid (server-only).
 *
 * Called by whichever of the Paystack webhook or /api/paystack/verify marks
 * the order paid first (markTicketPaid returns true exactly once), so the
 * emails go out once whichever path wins. Run it inside next/server `after()`.
 */

import { pushTicketToCheckin } from "./checkin";
import { adminDb } from "./firebase-admin";
import { entryLabel } from "./entryWindow";
import type { DanEvent, DanTicket } from "./firestore";
import { getTicket } from "./payments";
import { isStaffPass } from "./staffPassRules";
import { getStaffPassOrder } from "./staffPasses";
import { formatOrdinalDate, sendTicketConfirmationEmail } from "./resend";

type EventDetails = { entryTime?: string; ticketType?: string; venue?: string; eventDateLabel?: string };

/**
 * From the ticket's event: the tier's entry window for the Entry row ("8:00 PM
 * – 12:00 AM"), if it has one, plus the ticket type, venue and date for the
 * {ticketType}, {venue} and {eventDate} placeholders in the editable wording.
 */
async function eventDetailsFor(ticket: DanTicket): Promise<EventDetails> {
  const out: EventDetails = ticket.ticketType ? { ticketType: ticket.ticketType } : {};
  try {
    if (!ticket.eventId) return out;
    const snap = await adminDb().collection("events").doc(ticket.eventId).get();
    const event = snap.data() as (Omit<DanEvent, "date"> & { date?: { toDate?: () => Date } }) | undefined;
    if (event?.venue) out.venue = event.venue;
    const date = event?.date?.toDate?.();
    if (date && !isNaN(date.getTime())) out.eventDateLabel = formatOrdinalDate(date.toISOString());
    // Vendor staff passes have no entry time
    const tier = ticket.ticketType && !isStaffPass(ticket) ? event?.ticketTypes?.find((t) => t.name === ticket.ticketType) : undefined;
    const label = entryLabel(tier);
    if (label) out.entryTime = label;
    return out;
  } catch (err) {
    console.error("[ticketDelivery] couldn't read the event details:", err);
    return out; // the email still goes out, without the entry row
  }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Re-sends the email for an existing ticket — the same reference and QR code,
 * never a new ticket. A guest's ticket goes out as the guest copy ("Ada got you
 * a ticket"); a buyer's lists their guests. `to` overrides the address (e.g. the
 * buyer mistyped it) without changing the ticket.
 */
export async function resendTicketEmail(
  reference: string,
  to?: string,
): Promise<{ ok: true; sentTo: string } | { ok: false; error: string }> {
  const ticket = await getTicket(reference);
  if (!ticket) return { ok: false, error: "Ticket not found." };
  if (ticket.status !== "paid" && ticket.status !== "confirmed") {
    return { ok: false, error: "This ticket hasn't been paid for." };
  }
  const email = to || ticket.email;
  const entry = await eventDetailsFor(ticket);
  if (isStaffPass(ticket)) {
    const ok = await sendStaffPassEmail(ticket, entry, email);
    return ok ? { ok: true, sentTo: email } : { ok: false, error: "The email couldn't be sent. Try again." };
  }
  const sent = ticket.parentReference
    ? await sendTicketConfirmationEmail({
        name: ticket.name,
        email,
        eventTitle: ticket.eventTitle,
        quantity: 1,
        amount: 0,
        reference,
        sentBy: ticket.purchasedBy ?? (await getTicket(ticket.parentReference))?.name ?? "A friend",
        ...entry,
      })
    : await sendTicketConfirmationEmail({
        name: ticket.name,
        email,
        eventTitle: ticket.eventTitle,
        quantity: ticket.quantity,
        amount: ticket.amount,
        reference,
        ...(ticket.guests?.length ? { guests: ticket.guests } : {}),
        ...entry,
        ...(ticket.coupon && ticket.amount === 0 ? { free: true } : {}),
      });
  return sent ? { ok: true, sentTo: email } : { ok: false, error: "The email couldn't be sent. Try again." };
}

/** One staff member's pass email (the staff-pass wording, "Vendor staff · Brand" on the card). */
function sendStaffPassEmail(ticket: DanTicket, details: EventDetails, to = ticket.email): Promise<boolean> {
  return sendTicketConfirmationEmail({
    name: ticket.name,
    email: to,
    eventTitle: ticket.eventTitle,
    quantity: 1,
    amount: ticket.amount,
    reference: ticket.reference,
    ...(details.venue ? { venue: details.venue } : {}),
    ...(details.eventDateLabel ? { eventDateLabel: details.eventDateLabel } : {}),
    staffPass: { brandName: ticket.brandName ?? "", paidByVendor: ticket.paidByVendor === true },
  });
}

/**
 * Once a staff-pass payment is marked paid (markStaffPassOrderPaid returned
 * true): each staff member gets their own pass by email, and each pass goes
 * to the check-in system. Run it inside next/server `after()`.
 */
export async function deliverStaffPassOrder(orderReference: string): Promise<void> {
  const order = await getStaffPassOrder(orderReference);
  const refs = order?.status === "paid" ? (order.ticketReferences ?? []) : [];
  await Promise.all(refs.map((r) => pushTicketToCheckin(r).catch(() => {})));
  let details: EventDetails | null = null;
  for (const [i, ref] of refs.entries()) {
    const ticket = await getTicket(ref);
    if (!ticket || !isStaffPass(ticket)) continue;
    details ??= await eventDetailsFor(ticket);
    if (i > 0) await pause(600); // stay under Resend's per-second limit
    const ok = await sendStaffPassEmail(ticket, details);
    if (!ok) console.error(`[ticketDelivery] staff pass email to ${ticket.email} (${ref}) didn't send`);
  }
}

export async function deliverPaidTicket(reference: string): Promise<void> {
  const ticket = await getTicket(reference);
  if (!ticket || (ticket.status !== "paid" && ticket.status !== "confirmed")) return;
  if (isStaffPass(ticket)) {
    await pushTicketToCheckin(reference).catch(() => {});
    await sendStaffPassEmail(ticket, await eventDetailsFor(ticket));
    return;
  }
  const guestRefs = ticket.guestReferences ?? [];
  const guests = ticket.guests ?? [];
  const entry = await eventDetailsFor(ticket);

  // External check-in system: the buyer's ticket and each guest's
  await Promise.all([reference, ...guestRefs].map((r) => pushTicketToCheckin(r).catch(() => {})));

  // The buyer's email (lists any guests), then one per guest — spaced out to
  // stay under Resend's per-second limit
  await sendTicketConfirmationEmail({
    name: ticket.name,
    email: ticket.email,
    eventTitle: ticket.eventTitle,
    quantity: ticket.quantity,
    amount: ticket.amount,
    reference,
    ...(guests.length ? { guests } : {}),
    ...entry,
    ...(ticket.coupon && ticket.amount === 0 ? { free: true } : {}),
  });
  for (const [i, guestRef] of guestRefs.entries()) {
    const guest = guests[i];
    if (!guest) continue;
    await pause(600);
    await sendTicketConfirmationEmail({
      name: guest.name,
      email: guest.email,
      eventTitle: ticket.eventTitle,
      quantity: 1,
      amount: 0,
      reference: guestRef,
      sentBy: ticket.name,
      ...entry, // guests share the buyer's ticket type
    });
  }
}
