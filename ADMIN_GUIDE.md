# Dine At Night — Admin Guide

> Complete guide for managing the Dine At Night platform via the admin panel.
> **Admin URL:** `dineatnight.com/admin`

---

## Table of Contents

1. [Accessing the Admin Panel](#1-accessing-the-admin-panel)
2. [Dashboard Overview](#2-dashboard-overview)
3. [Managing Events](#3-managing-events)
4. [Managing Tickets](#4-managing-tickets)
4b. [Coupon Codes](#4b-coupon-codes)
5. [Gate Scanning (Ticket Confirmation)](#5-gate-scanning-ticket-confirmation)
6. [Managing Vendors](#6-managing-vendors)
6b. [Vendor Staff Passes](#6b-vendor-staff-passes)
7. [Managing the Gallery](#7-managing-the-gallery)
8. [Managing Testimonials](#8-managing-testimonials)
9. [Managing the Shop (Products)](#9-managing-the-shop-products)
10. [Managing Orders](#10-managing-orders)
11. [Managing the Email List](#11-managing-the-email-list)
11b. [Email Templates (the wording of the site's emails)](#11b-email-templates-the-wording-of-the-sites-emails)
12. [Admin Maintenance](#12-admin-maintenance)
13. [What to Avoid](#13-what-to-avoid)
14. [Security Practices](#14-security-practices)
15. [Adding / Removing Admins](#15-adding--removing-admins)
16. [Troubleshooting](#16-troubleshooting)

---

## 1. Accessing the Admin Panel

### Login
1. Go to `dineatnight.com/admin/login`
2. Enter your admin **email** and **password**
3. Click **Sign In**
4. You'll be redirected to the dashboard

> Your account must be registered in Firebase Auth **and** added to the `ADMIN_EMAILS` environment variable in Vercel. Both conditions must be true.

### Session Duration
Your login session lasts **24 hours**. After that, you'll be redirected to the login page automatically.

### Sign Out
Click **Sign Out** in the sidebar (desktop) or top header (mobile). Always sign out on shared devices.

### Navigation
**Desktop:** Left sidebar with 5 main sections — Dashboard, Events, Gallery, Store, Emails.

**Mobile:** Bottom tab bar with the same sections + top header with sign out.

Within **Events** and **Store**, a tab bar appears at the top of the content area:
- Events section: **Events / Tickets / Vendors / Confirm**
- Store section: **Products / Orders**

---

## 2. Dashboard Overview

The dashboard (`/admin`) shows a real-time snapshot of the platform:

### Stat Cards
| Card | What It Shows |
|---|---|
| Active Events | Number of events currently published (status = "active") |
| Tickets Sold | Total paid + confirmed tickets across all events |
| Confirmed (Scanned) | Tickets that have been gate-scanned |
| Ticket Revenue | Total Naira collected from ticket sales |
| Merch Orders | Total paid merch orders |
| Merch Revenue | Total Naira collected from the shop |

### Tables
- **Recent Events** — last 6 events with ticket progress bars (sold / total)
- **Recent Merch Orders** — last 5 orders with delivery status badges
- **Recent Tickets** — last 8 purchased tickets with status

All stats load on page arrival. Revenue figures exclude pending (incomplete) payments.

---

## 3. Managing Events

**Navigate to:** Events → Events tab

### Creating an Event

1. Click **+ Add Event** (top right)
2. Fill in the form:

| Field | Notes |
|---|---|
| **Title** | Event name (e.g. "Dine At Night Vol. 3") |
| **Edition** | Short edition tag (e.g. "Vol. 3") |
| **Date & Time** | Event date — use the datetime picker |
| **Venue** | Full venue address or name |
| **Description** | Shown on the public event card |
| **Status** | Draft (hidden) / Active (public) / Ended |
| **Image URL** | A wide banner image URL. Test the link works before saving |
| **Highlights** | One highlight per line (e.g. "Live DJ Set", "50+ Food Vendors"). These appear as tags |
| **Base Ticket Price** | Legacy field — leave at 0 if using ticket types |
| **Ticket Types** | Add VIP/VVIP/General tiers with name, price (₦), and optional limit |
| **Total Tickets** | Maximum capacity across all ticket types |
| **Sponsors** | Add each sponsor's name and logo URL |
| **Mark as Past** | Tick this when the event has finished — moves it to the Past Events section |

3. Click **Save Event**

### Editing an Event

Click the **pencil/edit** button on any event card. All fields are editable. Changes go live immediately.

> **Important:** Changing ticket prices after sales have started will not affect already-purchased tickets. New purchases will use the new price.

### Publishing / Unpublishing

Change the **Status** field:
- `draft` — hidden from public, useful for setup
- `active` — visible on the public Events page with a buy button
- `ended` — event is over; shown in past events without a buy button

### Marking an Event as Past

Tick **"Mark as Past"** in the edit form when the event date has passed. This:
- Moves it from the active listing to the "Past Events" section
- Removes the countdown timer and buy button
- Keeps it in the gallery and testimonial dropdowns

### Deleting an Event

Click the **trash icon** → confirm in the dialog. The event is removed from the site and **archived** (with its tickets sold and revenue at the time). Tickets linked to it are kept — payment records are never deleted with an event.

### Ticket Types (Multi-Tier)

Add multiple ticket types to a single event:
- Click **"+ Add Ticket Type"**
- Set: Name (e.g. "VIP"), Price (₦), optional Limit
- The "Limit" field caps how many of that specific tier can be sold. Leave blank for no per-tier cap.
- The **Total Tickets** field is the overall venue capacity

### Entry Times per Ticket Type (Time Slots)

Each ticket type can have an optional entry window, e.g. After Dark **8:00 PM until 12:00 AM**:
- Set **Entry from** and **until** under the ticket type (Lagos time, on the event date). Set both or neither.
- An end time earlier than the start time means the slot runs past midnight (8 PM – 12 AM ends at midnight).
- Under each ticket type you'll see the exact window the gate will use, so you can check it before saving.
- Buyers see the entry time at checkout, on their ticket page and in their ticket email.

Once a ticket type has entry times, a **Gate entry times** box appears:
- **Let early arrivals in up to N minutes before their entry time:** optional grace period for early arrivals.
- **Allow gate staff to Admit anyway:** when ticked, staff can admit someone outside their entry time. Each override is recorded on the ticket with who did it. When unticked, the gate is strict.

Late entry is always blocked: from the end time on, the ticket is refused.

### Sold Tickets Count

The admin panel shows actual sold tickets from the `tickets` Firestore collection (cross-referenced with real payment data). This is more accurate than the `soldTickets` field on the event document, which is a denormalised counter.

---

## 4. Managing Tickets

**Navigate to:** Events → Tickets tab

### Viewing Tickets for an Event

1. Select an event from the **event dropdown** at the top
2. Tickets for that event appear below in two tabs:
   - **Unscanned** — paid tickets that haven't been scanned at the gate yet
   - **Scanned** — confirmed tickets (gate-scanned)

### What You See Per Ticket
- Buyer name + email
- Ticket type and quantity
- Amount paid (in Naira)
- Payment reference
- Purchase timestamp

### Statistics
Above the ticket list:
- **Sold** — total paid+confirmed tickets
- **Scanned** — confirmed tickets
- **Revenue** — total collection for this event

### Export
You can export ticket data to Excel using the export button (📊) for offline use or printing.

> Tickets cannot be manually deleted from this view. Deleting a ticket requires direct Firestore access.

---

## 4b. Coupon Codes

**Navigate to:** Tickets → Coupons tab

Use coupon codes for sponsor promos (e.g. "Naira card holders get a free ticket") or discounts.

### Creating a campaign

1. Click **New campaign** and give it a name (e.g. "Naira card — 40 free tickets")
2. Choose the **event**
3. Set the **percentage off**. It comes off **one ticket per order**:
   - 1 ticket with a 100% code: **free**, issued instantly without Paystack
   - 3 tickets at ₦5,000 with a 100% code: the buyer pays **₦10,000** and gets 3 tickets
   - 3 tickets at ₦5,000 with a 50% code: the buyer pays **₦12,500**
   The percentage can't be changed after the codes are created.
4. **Ticket types:**
   - **Unique codes:** enter **how many codes each ticket type gets**, e.g. VIP 10 and Night Market Pass 30. Each code then only works for its own type (choosing another type at checkout shows *"This code is for VIP tickets"*). Use the **Any ticket type** row for codes that work on every type.
   - **One shared code:** pick which types it works for, or none for every type.
5. **Codes:**
   - **Unique codes** (best for sponsors): e.g. 40 different codes like `DAN-7KQ2X9`, each works once
   - **One shared code**: one code for everyone (e.g. `NAIRACARD`) with a total number of uses
6. **Expiry:** tick **No expiry**, or choose the last day the codes work (they stop at the end of that day, Lagos time)

### Sending codes to a sponsor

Open the campaign, then **Copy codes** or **Export** (Excel with code number, code, **ticket type** and status). Send the list to the sponsor, who gives one code to each person.

### Editing or deleting a campaign

Open the campaign:

- **Edit**: change the name, the **percentage off** (only while no code has been used or is in someone's checkout), and **which ticket types it works for** (none = every type). Removing a ticket type puts its unused codes back to "any type the campaign allows"; used codes never change.
- **Delete**: removes the campaign and all its codes. Only possible while **no code has been used**, because tickets keep a record of their code. Otherwise, **Pause** it to stop the rest of the codes working.

### Changing which ticket types the codes are for

Open the campaign and click **Assign to ticket types**. Enter how many of the **unused** codes each type should get; the rest work for any type. Codes already used never change, and codes already on a type keep it where possible, so as few codes as possible change. If the sponsor already has the list, send them the new Export so they know which codes are for which type.

### Tracking

The campaign page shows every code with its number, whether it's unused, at checkout right now, or used, and who used it (name, email, ticket reference, time). **Export** includes all of this.

Each ticket bought with a code records the code, its number (e.g. #17 of 40), the campaign, the percentage off and the amount taken off, including free tickets. The Tickets page and its Excel export show these.

### Pausing and expiry

- **Pause codes** stops all the campaign's codes working straight away; **Resume codes** turns them back on.
- **Valid until** changes the expiry date; **No expiry** removes it.

### How the limit is kept exact

A code is held for 15 minutes while someone is paying, the same as the tickets. If two people try the last use at the same moment, only one gets it. If a payment arrives after the 15 minutes and the code was used by someone else meanwhile, the payment goes to **Payments awaiting review / refund** on the Tickets page, the same as a late payment for sold-out tickets.

---

## 5. Gate Scanning (Ticket Confirmation)

**Navigate to:** Events → Confirm tab

This is the gate-scanning interface used on event day to verify and admit ticket holders.

### Two Input Methods

**Manual Entry:**
1. Ask the attendee for their **reference code** (on their e-ticket page or email)
2. Type it into the search field
3. Click **Confirm**

**QR Camera Scan:**
1. Click **"Open Camera Scanner"**
2. Allow camera access when prompted
3. Point the camera at the attendee's **QR code** on their phone
4. The system reads the code automatically and confirms the ticket

### Result States

| Result | Colour | Meaning |
|---|---|---|
| ✓ Confirmed | Green | Valid ticket, now marked as scanned. Let them in |
| Already Scanned | Yellow | This ticket was already used. Do not re-admit unless you're certain |
| Payment Pending | Orange | Ticket exists but payment was not completed. Do not admit |
| Not Found | Red | Reference doesn't exist in the system. Do not admit |
| Too Early | Orange | The ticket's entry time hasn't started (it shows when entry opens). Do not admit yet. The ticket is still valid; scan it again later |
| Entry Closed | Red | The ticket's entry time has ended. Do not admit |

**Vendor staff passes** show a blue box saying **Vendor staff · *brand*** with the staff member's name in large letters. Check their photo ID matches that name before letting them in. Staff passes have no entry time, so they are never Too Early or Entry Closed.

If the event allows overrides, **Too Early** and **Entry Closed** show an **Admit anyway** button. It asks for confirmation and records your name on the ticket.

### On Event Day — Best Practices

- Open this page on a **tablet or phone** with a reliable internet connection
- Have at least one staff member on manual lookup for when QR scans fail
- For VIP/VVIP tickets, cross-check the ticket type visible on-screen
- If "Already Scanned" appears and the attendee insists they haven't been admitted, check with the team — someone may have scanned it twice

### Pre-populating via URL

The QR code on each e-ticket encodes the full confirm URL: `dineatnight.com/admin/confirm?ref={reference}`. Scanning this automatically fills the reference field.

---

## 6. Managing Vendors

**Navigate to:** Events → Vendors tab

### Reviewing Applications

All vendor applications appear in a list, sorted newest first. Each card shows:
- Brand name, owner, email, phone, Instagram
- Food categories
- Status badge (Pending / Approved / Declined)
- Description
- Logo (if uploaded)
- Menu (expandable)

### Approving a Vendor

1. Click **"Approve"** on the vendor card
2. The status changes to **Approved** immediately
3. The vendor is automatically **emailed** with their approval and next steps
4. They appear in the **public vendor directory**

### Declining a Vendor

1. Click **"Decline"**
2. A text area appears — enter a reason (optional but strongly recommended)
3. Click **"Confirm Decline"**
4. The status changes to **Declined**
5. The vendor is automatically **emailed** with the outcome (and reason, if entered)
6. They do **not** appear in the public vendor directory

### Revoking Approval

If an approved vendor needs to be removed:
1. Click **"Revoke"** on an approved vendor
2. Enter a reason (optional)
3. Click **"Confirm Revoke"**
4. Status changes to **Declined**
5. Vendor is emailed about the revocation
6. They are **removed from the public directory**

> **Always enter a reason when declining or revoking.** The reason is sent directly to the vendor in the automated email. Blank reasons leave vendors without context.

### Creating a Vendor Directly

Admins can add vendors who bypass the normal application form (e.g. returning partners):
1. Click **"+ Add Vendor"**
2. Fill in the vendor details and pictures (see below)
3. Set the initial status as needed

### Editing a Vendor

Click the vendor card to open the detail drawer, then click **Edit**. Fields include:
- All contact and brand details (business email and phone are shown publicly so customers can reach the vendor)
- **Main Picture** — the image on the vendor's card. If left empty, the logo is used.
- **Menu Pictures** — up to 6 photos or screenshots of their menu, shown on the site exactly as designed
- **Product Pictures** — up to 6 optional photos of dishes or drinks, added to the card slideshow
- **Brand Logo** — square logo
- Menu categories and items (optional typed price list)

New pictures are added at the front. Cropping is free-form (logos stay square).

### Pinning a Vendor

On the **Approved** tab, click **📌 Pin** on a vendor to keep them **first** on the Vendors page and always included on the home page. Click **Unpin** to return them to normal ordering (newest first). You can pin more than one vendor.

### Deleting a Vendor

Click the **trash icon** → confirm. This permanently removes the vendor from the system. Use with caution — it cannot be undone.

### Filtering Vendors

Use the status tabs at the top (**All / Pending / Approved / Declined**) to narrow down the list.

**By event:** pick an event in the **Event** box. The tabs and list then show only vendors who applied for that event, and a summary appears:

- **Approved**: how many are approved for this event, split into *first-time* and *returning* vendors.
- **Pending**: how many are waiting, and how many of those are re-applications.
- **Declined**.

Click a number to jump to that tab. Use **First-time / Returning** to see just one group. *Returning* means the vendor applied before: another, older vendor record has the same brand name or the same email (each application is saved as its own record), or they also applied for another event. When a vendor re-applies, they go back to **Pending** until you approve them again, so the Approved number only counts vendors approved since they applied for this event.

If the Event box lists names that “don’t match an event”, use **Fix event names** first so every vendor is counted under the right event.

### Downloading Vendor Contacts

Click **Export** at the top of the Vendors page. Use the filter buttons along the top of the window (you can pick more than one option in each):

1. **Status**: Approved, Pending or Declined.
2. **Category**: e.g. Drinks only. A vendor with several categories is included if any of them matches.
3. **Event**: one or more events. Turn on **One sheet per event** to get a separate sheet for each event in the same file.
4. **Registered / Approved**: switch between *Registered* (when they applied or last re-applied) and *Approved* (when they were approved), then pick **This week**, **Last week** or an earlier week. Each week shows how many vendors registered or were approved in it. Weeks run Monday to Sunday.
5. **Columns**: tick the columns you want. Brand, Owner, Email, Phone, Instagram, Categories, Event, Status and Package are ticked by default; On Site, Registered, Approved On and Description are optional.
6. Check the preview (newest first), then click **Download**. Columns in the file are sized to fit, with filter arrows on the header row.

### Fixing Event Names

If an orange **Fix event names** button shows at the top of the Vendors page, some vendors’ event names look wrong: the name doesn’t match any of your events (it was typed by hand, or the event was later renamed), or it matches an event that had already happened when they applied (e.g. someone applying in October 2026 who typed “Dine at Night”, the name of the December 2025 event). Vendors you added yourself with **Add Vendor** are never flagged. Click it, check the suggested event for each name (or choose **Match each by registration date**, which gives each vendor the first event after they registered), then click **Save**. Only the vendors’ event names change; their status, approval and visibility stay the same.

To avoid this in future, don’t rename an event once vendors have applied for it. When no event is open, the apply form now says “Our next event” instead of asking vendors to type one.

Exporting changes nothing: no one is approved, published or emailed. Approving a vendor does not put them on the site either; only **Publish to site** does.


Before sharing the file with a sponsor, remember it holds vendors’ personal contact details. Only share it with people who need it.

---

## 6b. Vendor Staff Passes

Approved vendors can buy event passes for their staff on a private link you create for them. Each pass has one staff member's name on it, admits one person, and is linked to the vendor.

### Setting up staff passes for a vendor

1. Go to **Vendors → Approved** and click **Staff passes** on the vendor (also in the vendor's **View** window).
2. Choose the **event**.
3. Set the **price per pass** (₦10,000 to start with; change it if you need to).
4. Set **how many passes** this vendor can have.
5. Choose **who pays**:
   - **Vendor pays for all staff**: the vendor enters a name and email for each staff member, pays once for all of them, and each person gets their own pass by email.
   - **Each staff member pays**: the vendor shares the link with their staff; each person enters their own name and email and pays for one pass.
6. Click **Create link**. The vendor's private link appears (it looks like `dineatnight.com/staff-pass/…`).
7. Click **Copy** to send it yourself, or **Email link** to send it to the email on the vendor's application. The email's wording is under **Email Templates → Vendors → Staff pass link**.

A vendor can have staff passes for more than one event: click **Staff passes for another event**.

### Changing things later

- **Edit**: change the price, how many passes, or who pays. A new price only applies to passes bought after you save. You can't set the limit below the passes already bought (plus any being paid for right now).
- **Pause**: the link says "not available right now" until you click **Resume**. Passes already bought stay valid.
- **New link**: makes a new private link; the old one stops working straight away. Use this if the link was shared with the wrong people. Send the vendor the new link. Passes already bought stay valid.
- **Passes bought**: each staff member's name, email, what was paid (and whether the vendor or the staff member paid), and whether they've been scanned at the gate. Any payment that couldn't be turned into passes is listed in red, to refund in Paystack (this only happens if someone paid more than 15 minutes after starting, and the vendor's passes had run out meanwhile).

### Good to know

- **Staff passes don't use up the event's tickets.** They don't count towards the event's capacity or any ticket type's limit, and they don't appear in the ticket types on the event page. The only limit is the number you set for the vendor.
- The limit is exact: while someone is paying, their passes are held for 15 minutes, so two people paying at once can't go over it.
- **Coupons don't apply** to staff passes; the price is always the one you set.
- **No entry time**: staff passes work at the gate at any time on the night.
- If you revoke the vendor's approval, their link stops working (passes already bought stay valid).
- On **Tickets**, staff passes show as **Vendor staff · *brand*** and have their own **Vendor staff** filter. They're included in **Total Revenue** but not in **Tickets Sold** or the capacity numbers. You can **Resend** a staff pass like any ticket.

---

## 7. Managing the Gallery

**Navigate to:** Gallery (sidebar/nav)

### Adding Photos or Videos

1. Click **"+ Add Media"**
2. In the modal:
   - Select the **event** this media belongs to
   - Add one or more rows — each row has:
     - **Type** — Photo or Video
     - **URL** — direct link to the image or video
     - **Caption** — brief description
3. Click **"+ Add Row"** to add more items in one batch
4. Click **"Save All"** — all items are saved together

### Supported URLs
- **Photos:** Direct image URLs ending in `.jpg`, `.jpeg`, `.png`, `.webp`, or CDN links
- **Videos:** Direct video URLs (`.mp4`, `.webm`) or CDN video links

> Test your URL in a new browser tab before adding it. Broken links result in empty/broken media in the gallery.

### Tabs
Gallery items are organised by event. Use the event tabs at the top to browse items per event.

### Deleting Media

Click the **trash icon** on any gallery item → confirm. The item is removed from the public gallery immediately.

### Best Practices
- Upload photos and videos to a CDN (Cloudinary, Firebase Storage) first, then paste the URL here
- Use consistent captions — they appear on hover in the gallery
- Add media shortly after each event while it's still fresh

---

## 8. Managing Testimonials

**Navigate to:** Gallery → Testimonials tab

### What Admin-Created Testimonials Are

Testimonials can come from:
1. **User-submitted** — directly from the public site form
2. **Admin-created** — added by you (for curated quotes from attendees, press, etc.)

Only admin-created testimonials can be **edited or deleted** from this panel. User-submitted ones can only be deleted (not edited).

### Creating a Testimonial

1. Click **"+ Add Testimonial"**
2. Fill in:
   - **Name** — person's name or brand name
   - **Type** — Vendor (red badge) / Attendee (green badge) / Team (yellow badge)
   - **Role** — their role (e.g. "Food Vendor", "Event Attendee", "DJ")
   - **Quote** — the testimonial text
   - **Event** — which event they attended (optional)
3. Click **Save**

### Editing a Testimonial

Click the **pencil icon** on the testimonial card. Edit inline and save.

### Deleting a Testimonial

Click the **trash icon** → confirm. Works for both user-submitted and admin-created testimonials.

### Where Testimonials Appear

In the rotating carousel on the **Home, Events, Vendors, and About** pages under "What People Say".

---

## 9. Managing the Shop (Products)

**Navigate to:** Store → Products tab

### Adding a Product

1. Click **"+ Add Product"**
2. Fill in:

| Field | Notes |
|---|---|
| **Name** | Product name (e.g. "DAN Oversized Tee") |
| **Price** | In Naira |
| **Category** | T-Shirts / Hoodies / Caps / Tote Bags / Stickers / Limited |
| **Description** | Brief product description |
| **Image URL** | Direct product image URL. Test it first |
| **Accent Colour** | Yellow / Green / Red — card highlight colour |
| **Limited Edition** | Tick to add the "Limited" badge |
| **Stock** | Number of units available. `-1` = unlimited |
| **Active** | Checked = visible in public shop |

3. Click **Save Product**

### Editing a Product

Click the **pencil icon** on the product card. All fields are editable.

### Hiding / Showing a Product

Click the **eye icon** (👁) on any product card:
- **Eye open** → product is visible to the public
- **Eye closed** → product is hidden from the public shop (but not deleted)

Use this to temporarily hide out-of-stock or seasonal items without deleting them.

### Deleting a Product

Click the **trash icon** → confirm. The product is removed from the shop and **archived**. Orders that include it are kept.

### The "Hot Pick" Badge

The product with the **highest number of units sold** (from live order data) automatically shows a 🔥 Hot Pick badge on the public shop. No manual action needed.

### Stock Management

- Set `stock` to the total number of units you have
- The system **automatically tracks sales** using a `soldCount` field
- Available units = `stock − soldCount`. When this reaches 0, the item shows "Sold Out"
- `-1` = unlimited stock (never shows "Sold Out")
- Do **not manually edit `soldCount`** — it is managed by the purchase and return flows automatically

---

## 10. Managing Orders

**Navigate to:** Store → Orders tab

### Order Status Tabs

| Tab | Description |
|---|---|
| **All Orders** | Every order in the system |
| **Pending** | Paid but not yet dispatched |
| **Dispatched** | Shipped/on the way |
| **Delivered** | Successfully delivered |
| **Returned** | Package sent back |

### Viewing Order Details

Click any order row to expand it. You'll see:
- Customer name, email, phone
- Delivery address
- Full item list with quantities and prices
- Total amount
- Paystack payment reference
- **Status trail** — full audit log of every status change with timestamps and notes

### Updating Delivery Status

Expand an order, then use the action buttons:

| Button | Use When |
|---|---|
| **Mark Dispatched** | You've handed the package to a courier |
| **Mark Delivered** | Customer has received the package |
| **Mark Returned** | Package came back (requires a note explaining why) |
| **Undo to Pending** | Reverse an action (requires a note explaining why) |

### Stock Impact of Status Changes

| Action | Stock Effect |
|---|---|
| Mark Dispatched | No change |
| Mark Delivered | No change |
| Mark Returned | Stock availability **restored** |
| Undo to Pending (from Returned) | Stock availability **reduced again** |

### Deleting an Order

Click the **trash icon** on the order row → confirm. Only delete orders that were duplicate entries, test transactions, or fully refunded and resolved.

---

## 11. Managing the Email List

**Navigate to:** Emails (sidebar/nav) → `dineatnight.com/admin/subscribers`

This section manages all contacts — newsletter subscribers and ticket buyers — and lets you send newsletters directly from the admin panel.

### Tabs

| Tab | What It Shows |
|---|---|
| **All Emails** | Combined list of newsletter subscribers + ticket buyers |
| **Newsletter** | Only newsletter sign-ups |
| **Ticket Buyers** | Only emails from paid ticket purchases |
| **Approved Vendors** | Emails of every vendor with status *Approved* (separate from All Emails) |
| **Sent** | History of newsletters and vendor emails you've sent |

### Emailing Approved Vendors

1. Open the **Approved Vendors** tab
2. Click **Email Vendors** (top right) and write a subject and message — same form as a newsletter, so you can format it, add pictures and attach files (e.g. a vendor pack PDF)
3. Click **Send to X vendors →**

Vendor emails go only to approved vendors — never to newsletter subscribers or ticket buyers, and vendors aren't included when you send from the other tabs. The footer says the email was sent because they're an approved vendor, and has an **Unsubscribe** link next to Terms, like every email the site sends. A vendor who unsubscribes is left out of later vendor messages (they disappear from this tab), but still gets their approval, decline and other application emails. In **Sent** they show a **Vendors** badge, and **Resend** sends them only to vendors approved since the original send. To add or remove vendors from this list, approve or decline them on the **Vendors** page. **Export** on this tab downloads email, brand, owner and phone.

### Email Counts

The header shows two counts:
- `X newsletter` — active newsletter subscribers
- `X ticket buyers` — unique emails from paid tickets (deduplicated)

Suppressed emails (manually removed ticket buyers) are filtered out from all views.

### Copying and Exporting

- **Copy** — copies all visible emails as a comma-separated list to clipboard
- **Export** — downloads the current tab as an Excel (.xlsx) file with email, source, name, and event columns

### Deleting Individual Emails

Each row has a **trash icon** (always visible on mobile, hover-only on desktop):
- **Newsletter row** — deletes the subscriber document from Firestore. The user can re-subscribe after deletion.
- **Ticket row** — adds the email to a `suppressed_emails` list. The ticket record is not deleted (payment history preserved). The email is excluded from all future email lists and newsletters.

### Clear All Newsletter Subscribers

Click **Clear All** (appears when on the Newsletter or All tab) → confirm in the modal. This permanently deletes all newsletter subscriber documents at once. Cannot be undone.

### Sending a Newsletter

1. Click **Send Newsletter** (top right, always visible regardless of tab)
2. Fill in the compose form:
   - **Subject** — email subject line (also shown as the big heading in the email)
   - **Message** — write it in the editor. The toolbar has **bold**, *italic*, a heading and a small heading, bulleted and numbered lists, a quote, links, pictures, and undo/redo
   - **Attachments (optional)** — documents to attach to the email (see below)
   - **Send a copy to (optional)** — like CC: up to 20 extra people (e.g. a sponsor or the team), separated by commas. Each gets **one** copy of their own, so nobody sees anyone else’s address and nobody gets it twice. Copies always go out **first**, before anyone on the list. Their copy has their own unsubscribe link like everyone else's, they aren’t added to the list, and **Resend** on the Sent tab never sends them another copy. The Sent tab shows who got a copy.
   - **Page Link (optional)** — choose a site page to add a button (Events, Vendors, Gallery, Shop, About, Contact, or a custom URL)
3. Click **Preview** to see the email exactly as it will arrive (switch between desktop and phone width)
4. Optional but recommended: type your address next to **Send test** and click it. You get one copy marked **[TEST]**, with the pictures and attachments, to check in Gmail, Outlook or Apple Mail
5. Click **Send to X recipients →** and keep the page open while it says *Sending today's emails…* (a few minutes at most)
6. The message underneath says what happened, e.g. **Sent 260 now · 280 scheduled for tomorrow.** The email is on the **Sent** tab straight away, with a counter showing how it's going

#### How many go out a day (queued sending)

The free email plans only allow so many emails a day, so a big list goes out over several days, automatically:

- **About 260 a day:** up to **190 through Mailjet** first, then up to **70 through Resend**. Resend's free plan allows 100 a day *in total*, and ticket confirmations, vendor emails and tests use it too — so newsletters stop at 70 to leave about 30 a day for tickets. On a very busy ticket day newsletters get fewer.
- **Order:** "Send a copy to" people first, then the list in order. If two newsletters are waiting, the older one finishes first.
- **The rest is queued.** Every morning at about **8 AM Lagos time** (somewhere between 8 and 9) the site sends the next day's worth, until everyone has it. You don't need to do anything or keep the page open.
- **Nobody gets it twice**, even if you click *Send more now* while the morning run is going.
- **Unsubscribes are respected.** If someone unsubscribes, or you remove them from the list, before their turn, they're skipped.
- Each day's allowance resets at 1 AM Lagos time.

If Mailjet isn't set up (the technical team adds its keys), everything goes through Resend: about 70 a day.

Every email uses the same Dine At Night layout: logo at the top, your subject as the heading, your message, the button, a "Stay hungry. Stay out late." strip and the footer. You don't need to add any of that yourself.

Each recipient gets a **personalised unsubscribe link** at the bottom of the email. The email also includes a `List-Unsubscribe` header so Gmail shows a one-click unsubscribe button.

#### Unsubscribe links in every email

Every email the site sends to a customer or vendor has an **Unsubscribe** link at the bottom: newsletters, vendor messages, copies, ticket emails, shop order updates, vendor application emails and the contact form receipt. On ticket, order and vendor emails it reads *"Don't want our newsletters or updates? Unsubscribe"*, with *"You'll still get emails about your tickets, orders and applications."* underneath.

Unsubscribing only stops **newsletters and vendor messages** from the Email List. The person drops off the Email List (and Approved Vendors) tabs, and queued emails skip them. Tickets, order updates and vendor approval or decline emails still go to them. Emails that only go to the team (new contact message, new vendor application, new testimonial) have no unsubscribe link. If you click Unsubscribe in a test email, *your own* address comes off the list too.

#### Links

Select some text and click the **link** button, then type a web address (`dineatnight.com/event` works — `https://` is added for you) or an email address. Click the link again to change it, or use the **remove link** button. Only web and email links are allowed.

#### Pictures in the message

- Click the **picture** button, or paste or drag a picture straight into the message. It's uploaded and placed where your cursor is.
- JPG, PNG and GIF work best. Phone photos are shrunk automatically (to 1200 pixels on the longest side) so the email loads quickly. HEIC/WebP pictures are converted when the browser can; if not you'll be asked to save the picture as a JPG or PNG.
- **Click a picture to give it a description.** It's shown when the reader's email app blocks pictures (Outlook does this by default) and read out by screen readers — e.g. "Crowd at the food stalls on opening night".
- Pictures fill the width of the email (they're never wider than that) and shrink to fit on phones.
- Pictures are stored on the site and loaded by every recipient's email app, so don't delete them later if the email might still be read.

#### Attachments

- Click **Attach files** and pick up to **5 files, 10 MB in total** (each file up to 10 MB).
- Allowed: PDF, Word (.doc, .docx), Excel (.xls, .xlsx, .csv), PowerPoint (.ppt, .pptx), text (.txt, .rtf, .odt, .ods) and pictures (.jpg, .png, .gif, .webp). Zip files and programs aren't allowed — email providers block them.
- Files upload straight away; wait for each to finish (the send button says *Waiting for uploads…* until they have). Click **×** to remove one.
- Why 10 MB: attachments grow by about a third inside an email, so 10 MB arrives as about 13.5 MB — inside Gmail's 25 MB and most work email limits. For anything bigger, upload it somewhere (e.g. Google Drive) and put a link in the message instead.
- **Emails with attachments take longer to send.** Today's portion can take a few minutes; whatever doesn't fit in that time or in today's allowance carries on automatically, like any queued email.
- Attachments are private: only admins can open them on the site. Recipients get their own copy in the email.

### Sent History

The **Sent** tab shows all newsletters you've sent:
- Subject, date, how many it's been sent to (e.g. *260/540 sent*)
- "+X new" badge if new contacts have joined since it was sent
- A paperclip and number if it had attachments
- **Expand** a sent item to see the message text, link, attachments (click one to open it), recipient list, and **Preview email** to see it as it was sent
- **Resend to New Users** — sends the same newsletter, with the same pictures and attachments, only to contacts who weren't in the original send or an earlier resend of it. It's queued like a new email (same daily limits) and appears on the Sent tab as its own item, marked *resend to new*. Newsletters sent before the editor existed still resend as they were, in the current layout
- **Delete** — removes the sent record (does not unsend the email). Deleting a queued email also stops the rest of it; if it's sending right now, pause it and wait a minute first

#### The counter on queued emails

Every email sent since queued sending started shows a counter under its title:

| It shows | Meaning |
|---|---|
| **Sending / Sending now** | Going out right now, or more can still go today |
| **Scheduled** | Today's allowance is used up; the rest goes with the next morning's run |
| **Paused / Cancelled / Done** | Waiting for you / stopped for good / everyone has it |
| **Sent 260 / 540** and the bar | List recipients sent so far, out of everyone it's for |
| **2 of 2 copies sent** | The "Send a copy to" people |
| **280 remaining** | Still to go (copies included) |
| **Next run tomorrow around 8 AM: 190 · about 2 days left** | How many the next morning's run will send, and roughly when it'll be finished. If an older email is still going out, this one waits its turn |
| **Sent through Mailjet 190 · Resend 70** | Which service sent them |
| **skipped (unsubscribed or removed)** | They unsubscribed or were removed before their turn |
| **being tried again / couldn't be delivered** | The email service refused them; they're tried again on later runs, up to 3 times, then given up |
| **may not have arrived** | A send was interrupted with no answer. To be safe, they're never sent it again |
| Orange text | The last problem, in plain words (e.g. an attachment was deleted, so the email is paused) |

Buttons:
- **Pause** — nothing more goes out until you click **Resume** (Resume also sends what today's allowance allows, straight away)
- **Send more now (N)** — shown when today's allowance still has room (e.g. a quiet ticket day, or after a send was cut short). Sends up to N now instead of waiting for the morning
- **Cancel remaining** — asks first, then stops for good. People who already got it keep it

Older items (sent before queued sending) have no counter and work as before.

---

## 11b. Email Templates (the wording of the site's emails)

**Navigate to:** Events → Email Templates

Every email the site sends to vendors and customers is listed at the top, grouped: **Vendors**, **Tickets**, **Newsletter**, **Shop** and **Contact**. A green dot means the wording has been edited; a yellow warning sign means a vendor approval email still has `[gaps]` to fill in. Emails to the team (new contact message, new vendor application, new testimonial) aren't here.

### Editing an email

1. Click the email. Under its name it says when it's sent.
2. Change the boxes: **Subject**, **Inbox preview line** (the grey text after the subject in the inbox; leave it blank and the inbox picks something), **Heading**, and the text around the fixed parts (e.g. *Text above the ticket*, *Text below the ticket*). The preview on the right updates as you type, with sample details.
3. Click **Save**. New emails use the wording straight away (within a minute on a busy site).
4. **Send a test** opens Test Emails with that email ticked. Tests use the *saved* wording, so save first.
5. **Undo changes** throws away what you haven't saved. **Reset to original** puts back the built-in wording (it asks first).

How to format: a blank line starts a new paragraph, `## ` at the start of a line makes a small section heading, `**double stars**` make text bold. Leave an optional box empty to leave that part out.

### Placeholders

The box above the fields lists what each email can fill in. Click one to add it where your cursor is. If you type one the email doesn't know (e.g. `{orderRef}` in a ticket email, or a misspelling like `{evntTitle}`), it's shown in red and **Save** stays off until you fix it. A placeholder with no value (e.g. `{entryTime}` for a ticket type with no entry time) is left blank.

| Email | Placeholders |
|---|---|
| Vendors: Selected (Standard stall / Mini Market) | `{ownerName}` `{brandName}` `{eventTitle}` `{eventDate}` `{venue}` |
| Vendors: Application received | `{ownerName}` `{brandName}` `{instagram}` |
| Vendors: Not selected | `{ownerName}` `{brandName}` |
| Vendors: Approval revoked | `{ownerName}` `{brandName}` `{reason}` |
| Tickets: Ticket confirmation | `{name}` `{eventTitle}` `{eventDate}` `{venue}` `{ticketType}` `{quantity}` `{reference}` `{entryTime}` |
| Tickets: Guest ticket | the same, plus `{sentBy}` (the buyer's name) |
| Newsletter: Welcome | `{email}` `{instagram}` |
| Shop: Order dispatched / delivered / returned | `{name}` `{orderRef}` `{status}` `{note}` |
| Contact: Message received | `{name}` `{topic}` `{instagram}` |

`{instagram}` becomes the @dineatnight link.

### What you can't change

The site adds these itself, so a typo can't break them (each email lists its own under **Added by the site**):

- The Dine At Night header and footer, and the **unsubscribe line** at the bottom of every email
- **Tickets:** the tick icon, the event name under the heading, the ticket card (name, date, number of tickets, entry time, amount paid, reference), the list of guests, and the **View My Ticket** button that opens the QR code
- **Shop:** the icon, the order box (reference, status, note) and the button
- **Vendors:** the numbered step boxes in *Application received* (their wording is editable: one step per line, the name, a colon, then the description), the reason box in *Approval revoked*, and the buttons
- **Newsletter welcome:** the layout of the perk rows (one perk per line; start a line with an emoji to use it as the icon) and the button
- **Contact:** the box around the note and the button

### Good to know

- **Revoking** a vendor on the Vendors page sends the **Not selected** email. *Approval revoked* is an older email you can still test from Test Emails.
- The **Not selected** email doesn't include the reason you type when declining (the reason is kept on the vendor's record).
- The vendor approval emails work as before: pick the package when approving on the Vendors page, and an email with `[gaps]` won't send.
- If the saved wording ever can't be read, emails still go out with the original wording, so tickets are never held up.

---

## 12. Admin Maintenance

### Regular Tasks

**Before an event:**
- [ ] Create the event (Status: Draft first, then publish when ready)
- [ ] Set accurate ticket types, prices, and total capacity
- [ ] Add event image (wide banner, high quality)
- [ ] Review all pending vendor applications and approve/decline
- [ ] Send a newsletter announcing the event to your email list

**On event day:**
- [ ] Open the Confirm tab on a tablet/phone
- [ ] Ensure you have internet connectivity at the venue
- [ ] Assign at least 2 staff members to gate scanning
- [ ] Keep the admin login credentials accessible but secure

**After an event:**
- [ ] Mark the event as "Past" (tick "Mark as Past" in the edit form)
- [ ] Upload gallery photos and videos
- [ ] Process any pending/disputed orders
- [ ] Review and moderate new testimonials
- [ ] Send a post-event newsletter with gallery highlights

**Ongoing:**
- [ ] Check Orders tab regularly and update delivery statuses
- [ ] Respond to vendor applications within 3–5 business days
- [ ] Moderate user-submitted testimonials (delete inappropriate ones)
- [ ] Keep product stock levels accurate

### Keeping Data Clean

- **Do not leave events in "Active" status after they've ended**
- **Do not leave vendors in "Pending" for weeks**
- **Do not add placeholder/test data in production**

---

## 13. What to Avoid

### Events
| Action | Why to Avoid |
|---|---|
| Deleting events with ticket sales | Tickets reference the event; deleting breaks ticket records |
| Changing total ticket capacity below current sold count | Progress bar goes > 100% |
| Publishing an event without an image | Event card appears broken on public site |

### Vendors
| Action | Why to Avoid |
|---|---|
| Approving then immediately revoking | Triggers two automated emails in quick succession |
| Declining without a reason | Vendor has no feedback to improve their application |
| Creating duplicate vendor entries | System deduplicates by email — conflicts arise |

### Email List
| Action | Why to Avoid |
|---|---|
| Sending newsletters without a subject or body | Will be rejected by the API |
| Big attachments to the whole list | Slow to send and to download; use a link to the file instead when it's large |
| Pictures without a description | Outlook hides pictures until the reader allows them — the description is all they see |
| Using "Clear All" carelessly | Permanently deletes all subscribers — irreversible |
| Sending to suppressed emails | The system filters these out automatically; no action needed |
| Several big newsletters on the same day | They share the same ~260 a day, oldest first — the later ones wait |
| A newsletter on a big ticket-sales day | Tickets and newsletters share Resend's 100 a day; the newsletter gets fewer that day, so it finishes later |

### Shop
| Action | Why to Avoid |
|---|---|
| Deleting a product with existing orders | Orders remain but product card is gone |
| Setting stock to 0 during active sales | Doesn't cancel in-flight orders |

### Orders
| Action | Why to Avoid |
|---|---|
| Deleting legitimate paid orders | Permanent loss of delivery and revenue records |
| Skipping status updates | Customers have no delivery visibility |

### General
| Action | Why to Avoid |
|---|---|
| Sharing admin credentials | Each admin should have their own account |
| Staying logged in on shared devices | Session lasts 24 hours — anyone on the device has access |

---

## 14. Security Practices

### Credentials
- Use a **strong, unique password** for your admin Firebase account
- Never share your password via WhatsApp, email, or any messaging app

### Session Management
- Always **Sign Out** when done, especially on shared or borrowed devices
- If you suspect your account was compromised, contact the technical team to revoke your session

### Environment Variables
- Never share `.env.local` or Vercel environment variables with unauthorised people
- `PAYSTACK_SECRET_KEY`, `SESSION_SECRET`, `RESEND_API_KEY`, and `ADMIN_EMAILS` are especially sensitive
- If any key is exposed, rotate it immediately

### Email Notifications
The system automatically emails vendors when you approve, decline, or revoke their application. **Be professional — these emails are on record.**

---

## 15. Adding / Removing Admins

Only the technical team can add or remove admins.

`ADMIN_EMAILS` in Vercel is the **only** admin list. Each entry is an email, optionally with the person's name:

```
Admin <admin@dineatnight.com>, Tami Bolu <tami@dineatnight.com>
```

The name is what appears in the admin greeting and activity log.

### To Add an Admin
1. Create a Firebase Auth account for them (Firebase Console → Authentication → Add User)
2. Add them to `ADMIN_EMAILS` in Vercel
3. Redeploy. They get admin access the first time they sign in.

### To Remove an Admin
1. Remove them from `ADMIN_EMAILS` in Vercel → redeploy. The admin panel rejects them immediately.
2. **Disable their Firebase Auth account** (Firebase Console → Authentication) to cut their database access straight away too.

---

## 16. Troubleshooting

### "Firebase Not Configured" error on admin pages
The Firebase environment variables are missing from Vercel. Add all `NEXT_PUBLIC_FIREBASE_*` keys and redeploy.

### Login fails with "Invalid email or password"
- Check the email is registered in Firebase Auth
- Check the email is in the `ADMIN_EMAILS` Vercel variable
- Reset the Firebase Auth password from the Firebase Console

### Newsletter send returns "Unauthorised"
The `SESSION_SECRET` env var may be missing in Vercel. Add it and redeploy.

### "Today's email allowance is used up"
Nothing is wrong — the day's free emails have gone. The rest goes out automatically with the next morning's run (around 8 AM Lagos). The counter on the Sent tab shows how many are left.

### A queued email isn't moving
- Check its counter for orange text: it says why (for example, a deleted attachment pauses the email until you send it again with the file attached).
- If it stays "Scheduled" for more than a day, the morning run may not be set up — contact the site developer (they'll check `CRON_SECRET` and the cron job in Vercel).

### Newsletter emails going to spam
- Ensure the sending domain is verified in the Resend dashboard **and** in Mailjet (both send newsletters)
- The `List-Unsubscribe` header is added automatically — this helps over time
- New domains take 2–4 weeks to build inbox reputation

### A picture or attachment "couldn't be uploaded"
- Try again; check your internet connection
- If it keeps happening, the storage rules for the `newsletters` folder may not be deployed yet — contact the site developer

### "… is no longer available. Remove it and attach it again."
The attached file was deleted from storage after it was added (or after the original send, for **Resend**). Remove it, attach it again, and send.

### Vendor email not received after status change
- Vendor should check spam/junk folder
- Check `RESEND_API_KEY` and `RESEND_FROM_EMAIL` are set in Vercel

### Gallery images not loading
Image URLs may be broken or hotlink-protected. Test the URL in a private browsing tab, then re-upload to Firebase Storage and use the new URL.

### Ticket confirm shows "Not Found" for a valid ticket
- Reference must be exact (case-sensitive)
- If payment was made but ticket is missing, check Paystack webhook logs

### The Paystack webhook stopped firing
Verify the webhook URL in Paystack dashboard is `https://dineatnight.com/api/paystack/webhook` and the secret matches `PAYSTACK_SECRET_KEY` in Vercel.

---

*For technical issues beyond this guide, contact the development team.*

*Last updated: October 2026 | Dine At Night Admin System*
