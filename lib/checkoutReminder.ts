/**
 * Reminders for unfinished checkouts (server-only).
 *
 * A checkout that was started and never paid stays in `tickets` with status
 * "pending" (see lib/payments.ts). From Tickets → Pending an admin can email
 * that person to come back and buy: the email ("ticket_checkout_reminder",
 * wording editable on /admin/email-templates) links to the ticket page, where
 * they start a fresh checkout — the old hold has long expired.
 *
 * Refused when there's nothing to remind about: the checkout was paid or is
 * held for payment review, they're still checking out, the same email has a
 * paid ticket for the event since, or the event is over.
 */

import { adminDb } from "./firebase-admin";
import type { DanEvent, DanTicket } from "./firestore";
import { readSiteEmail } from "./emailTemplates";
import {
  formatOrdinalDate,
  previewCheckoutReminderEmail,
  sendCheckoutReminderEmail,
  type CheckoutReminderData,
} from "./resend";

type PendingTicket = DanTicket;

export type ReminderTarget =
  | { ok: true; data: CheckoutReminderData; reminderSentAt: number | null }
  | { ok: false; error: string };

/** Who the reminder for checkout `reference` would go to, and with what — or why it can't be sent. */
export async function reminderTarget(reference: string, now = Date.now()): Promise<ReminderTarget> {
  const db = adminDb();
  const t = (await db.collection("tickets").doc(reference).get()).data() as PendingTicket | undefined;
  if (!t) return { ok: false, error: "This checkout wasn't found." };
  if (t.status !== "pending" || t.paymentReview) return { ok: false, error: "This checkout was paid, so there's nothing to remind them about." };
  if ((t.reservationExpiresAt ?? 0) > now) return { ok: false, error: "They're still checking out right now." };
  const email = String(t.email ?? "").trim();
  if (!email) return { ok: false, error: "This checkout has no email address." };

  // Bought since? Any paid ticket for this event under the same email
  const variants = [...new Set([email, email.toLowerCase()])];
  const same = await db.collection("tickets").where("email", "in", variants).get();
  const bought = same.docs.some((d) => {
    const x = d.data() as DanTicket;
    return x.eventId === t.eventId && (x.status === "paid" || x.status === "confirmed");
  });
  if (bought) return { ok: false, error: "They've already bought a ticket for this event." };

  const event = (await db.collection("events").doc(t.eventId).get()).data() as
    | (Omit<DanEvent, "date"> & { date?: { toDate?: () => Date } })
    | undefined;
  if (!event) return { ok: false, error: "This event was deleted." };
  const date = event.date?.toDate?.();
  const over = event.status !== "active" || (date != null && !isNaN(date.getTime()) && date.getTime() < now - 12 * 3_600_000);
  if (over) return { ok: false, error: "Tickets for this event aren't on sale any more." };

  return {
    ok: true,
    reminderSentAt: typeof t.reminderSentAt === "number" ? t.reminderSentAt : null,
    data: {
      name: t.name || "there",
      email,
      eventTitle: event.title || t.eventTitle,
      eventDateLabel: date && !isNaN(date.getTime()) ? formatOrdinalDate(date.toISOString()) : undefined,
      venue: event.venue || undefined,
      ticketType: t.ticketType || undefined,
      quantity: Number(t.orderQuantity ?? t.quantity) || 1,
    },
  };
}

/** The reminder as it would be sent now (saved wording), for the admin to look at first. */
export async function previewCheckoutReminder(reference: string) {
  const target = await reminderTarget(reference);
  if (!target.ok) return target;
  const { fields } = await readSiteEmail("ticket_checkout_reminder");
  const { subject, html } = previewCheckoutReminderEmail(target.data, fields);
  return { ok: true as const, to: target.data.email, subject, html, reminderSentAt: target.reminderSentAt };
}

/** Sends the reminder and notes on the checkout when, and by whom. */
export async function sendCheckoutReminder(
  reference: string,
  by: string,
): Promise<{ ok: true; sentTo: string; sentAt: number } | { ok: false; error: string }> {
  const target = await reminderTarget(reference);
  if (!target.ok) return target;
  const sent = await sendCheckoutReminderEmail(target.data);
  if (!sent) return { ok: false, error: "The email couldn't be sent. Try again." };
  const sentAt = Date.now();
  await adminDb().collection("tickets").doc(reference).update({ reminderSentAt: sentAt, reminderSentBy: by });
  return { ok: true, sentTo: target.data.email, sentAt };
}
