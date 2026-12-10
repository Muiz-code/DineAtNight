# Plan: live test of the ticketing system with a hidden test event

Status: **partly built.** Agreed 4 December 2026. Hidden switch and scanner fix done; clean-up button not built yet.
The test must happen, and the test event must be cleaned up, **before 17 December 2026**
(Edition 2). While the test event exists it is the soonest event, so the gate screen shows it
instead of Edition 2.

Goal: rehearse the whole ticketing night with friends, using real (cheap) payments, then remove
every trace of the test from the live database.

---

## What already works (no building needed)

- Gate agents: invite by email; they log in with a code on `/scan`.
- Time override: an admin can give **one** agent override. That agent can "Admit anyway" when
  someone is too early or too late, and can extend a ticket type's entry time.
- Ticket types with their own price, cap and entry window.
- Real Paystack payments, split tickets to different emails, coupons (including 100% off,
  which issues tickets without Paystack), vendor staff passes, and the checkout reminder.

## What needs building first

1. ~~**"Hidden (test event)" switch on an event.**~~ **Done (10 Dec 2026).** "Hidden test event"
   in the event form, with a "Copy private ticket link" button; details in DEVELOPER_GUIDE.md
   ("Hidden test events"). It stays on sale, but doesn't appear on the home
   page, the events page, the vendors page or the vendor application form. Friends get a private
   link instead. It also:
   - shows a clear TEST label in admin;
   - is left out of dashboard revenue and charts;
   - doesn't fire the Meta Pixel (keeps ad data clean);
   - isn't sent to the check-in partner webhook.
2. ~~**Scanner safety fix.**~~ **Done (9 Dec 2026).** A ticket is only admitted on its own
   event's day (midnight on the event date until 6 AM the next morning); one whose event is
   over, on a later day, or deleted shows "Not valid today", so a leftover test QR code can't get
   in at Edition 2. An admin or the agent with override can still admit it anyway (recorded on the
   ticket). (`confirmTicketScan` in `lib/scanners.ts`.) Because each ticket is checked against its
   own event, the test event and Edition 2 don't interfere at the gate.
3. **"Clean up test event" button.** First shows what it will remove, then deletes:
   - the event itself (not archived to Deleted events);
   - all its tickets and unfinished checkouts;
   - its staff-pass offers and passes;
   - its coupons and the test agents' logins.

   Money already paid through Paystack stays (it is your own money, back in your bank minus
   fees). The admin activity log keeps its history.

## How the test runs

1. **Set-up.** Create "TEST – Gate rehearsal", hidden, dated on the test evening, with three
   ticket types (suggestions):
   - ₦100, entry 7–8pm, capped at 3 (to test "sold out");
   - ₦200, entry 7–9pm;
   - ₦500, no time limit.
2. **Agents.** Invite friends as gate agents; give one of them override.
3. **Real purchases (about 10 orders).** Friends buy with their own cards. Tests Paystack, the
   ticket emails, sending tickets to different emails, coupons and the "sold out" message.
4. **The 50 tickets.** A 100%-off coupon with 50 uses (no Paystack). Max 20 per order, so 3 orders.
5. **Scanning, several agents at once:**
   - normal admits;
   - the same ticket scanned twice;
   - an unpaid checkout;
   - someone too early: an agent without override is refused, the override agent admits them;
   - extending a ticket type's entry time.
6. **Vendor staff pass.** A fake vendor with your own email, approved but **not published** (so no
   real vendor is emailed). Issue a staff pass for the test event and scan it.
7. **Extras:**
   - start a checkout, abandon it, send yourself the checkout reminder;
   - refund one ticket in Paystack and check the site marks it refunded (first real refund
     through the webhook).
8. **Clean-up.** Press the button, then check that a test QR code is now refused.

## Cost

Paystack takes 1.5% and waives the ₦100 flat fee under ₦2,500, so a ₦100 ticket costs about
₦1.50. Ten real orders come to roughly ₦2,000–3,000, most of it back in your bank.

## Still to decide

- Test date (before 17 December 2026).
- Ticket types, prices and caps (the ones above are suggestions).
