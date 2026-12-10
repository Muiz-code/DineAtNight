# Dine At Night — Developer Guide

The single technical reference for this codebase. For day-to-day admin tasks see
[ADMIN_GUIDE.md](ADMIN_GUIDE.md); for the public site see [USER_GUIDE.md](USER_GUIDE.md).

*Last updated: October 2026*

## Contents

1. [Overview](#1-overview)
2. [Local setup](#2-local-setup)
3. [Environment variables](#3-environment-variables)
4. [Architecture and trust model](#4-architecture-and-trust-model)
5. [Directory structure](#5-directory-structure)
6. [Admin access](#6-admin-access)
7. [Payments (Paystack)](#7-payments-paystack)
8. [Vendors](#8-vendors)
9. [Email (Resend)](#9-email-resend)
10. [Check-in integration](#10-check-in-integration)
11. [API routes](#11-api-routes)
12. [Firestore collections](#12-firestore-collections)
13. [Security rules](#13-security-rules)
14. [Caching and performance](#14-caching-and-performance)
15. [Security headers](#15-security-headers)
16. [Deployment](#16-deployment)
17. [Gotchas](#17-gotchas)
18. [Errors and debugging](#18-errors-and-debugging)

---

## 1. Overview

Website and admin panel for Dine At Night, a night food market in Lagos: events and
ticket sales, a vendor directory and applications, a merch shop, gallery,
testimonials and newsletter.

| Layer | Technology |
|---|---|
| Framework | Next.js 16 (App Router, Turbopack, React Compiler), React 19, TypeScript (strict) |
| Styling | Tailwind CSS 4, Framer Motion, lucide-react |
| Database / files / login | Firebase: Firestore, Storage, Auth (client SDK in the browser, **Admin SDK on the server**) |
| Payments | Paystack (hosted checkout + webhook) |
| Email | Resend |
| Hosting | Vercel (Node.js version: 22.x) |

---

## 2. Local setup

Requirements: **Node.js 22+** (required by firebase-admin 14; `engines` in package.json) and npm.

```bash
npm install
# create .env.local with the variables in section 3
npm run dev                  # http://localhost:3000
```

| Script | Does |
|---|---|
| `npm run dev` | Dev server |
| `npm run build` | Production build (also type-checks) |
| `npm run start` | Serve the production build |
| `npm run lint` | ESLint (must have 0 errors — CI fails otherwise) |
| `npm run typecheck` | Type-check only |
| `npm test` | Unit tests (Vitest, `tests/`) |

**CI** (`.github/workflows/ci.yml`) runs typecheck, lint, tests and a build on
every push and pull request to `master`.

**Tests** cover the money and access paths: payment pricing/limits/idempotency
(`tests/payments.test.ts`, against an in-memory fake Firestore), the admin
session cookie and `ADMIN_EMAILS` parsing (`tests/session.test.ts`), the Paystack
webhook and admin login routes (`tests/routes.test.ts`). They never touch real
Firebase, Paystack or Resend. Add a test when you change any of these.

`npm run build` needs at least `RESEND_API_KEY` set (any non-empty value works
locally) because `lib/resend.ts` constructs its client at import time.

---

## 3. Environment variables

Set in `.env.local` locally and in **Vercel → Settings → Environment Variables**.
Changes in Vercel only apply after a **redeploy**.

### Public (bundled into the browser — not secret)

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_FIREBASE_API_KEY` … `_APP_ID`, `_AUTH_DOMAIN`, `_PROJECT_ID`, `_STORAGE_BUCKET`, `_MESSAGING_SENDER_ID`, `_MEASUREMENT_ID` | Firebase web config (project `dine-at-night`) |
| `NEXT_PUBLIC_APP_URL` | Canonical site URL, e.g. `https://www.dineatnight.com` (used for Paystack callbacks, email links, sitemap) |
| `NEXT_PUBLIC_META_PIXEL_ID` | Optional. Meta (Facebook/Instagram) Pixel ID from Events Manager. When set, the site sends `PageView`, `InitiateCheckout` (ticket form opened), `AddPaymentInfo` (sent to Paystack) and `Purchase` (payment verified, value in NGN, payment reference as event ID). Never runs on `/admin` or `/scan`. Unset = pixel off. See `lib/metaPixel.ts`. |

### Server-only (never prefix with `NEXT_PUBLIC_`)

| Variable | Required | Purpose |
|---|---|---|
| `FIREBASE_SERVICE_ACCOUNT` | **Yes** | Service-account JSON (Firebase → Project settings → Service accounts). All server-side database access. Without it checkout, subscribe, vendors list and admin login fail — on purpose, there is no insecure fallback. |
| `ADMIN_EMAILS` | **Yes** | **The only admin list.** Comma-separated; each entry is `email` or `Full Name <email>`. See [section 6](#6-admin-access). |
| `SESSION_SECRET` | **Yes** | 32+ random characters. Signs the admin session cookie and unsubscribe links. |
| `PAYSTACK_SECRET_KEY` | **Yes** | Paystack live secret key. Also verifies webhook signatures. |
| `RESEND_API_KEY` | **Yes** | Resend API key. |
| `RESEND_FROM_EMAIL` | No | Sender, default `hello@dineatnight.com` (domain must be verified in Resend). |
| `RESEND_ADMIN_EMAIL` | No | Inbox for admin notifications, default `hello@dineatnight.com`. |
| `MAILJET_API_KEY`, `MAILJET_SECRET_KEY` | No (recommended) | Mailjet → Account settings → API keys. Newsletters go through Mailjet first, then Resend ([section 9](#9-email-resend)). Unset = newsletters use Resend only (about 70 a day). |
| `MAILJET_FROM_EMAIL` | No | Newsletter sender on Mailjet; defaults to `RESEND_FROM_EMAIL`, then `hello@dineatnight.com`. The domain must be validated in Mailjet (SPF + DKIM). |
| `MAILJET_DAILY_LIMIT` | No | Newsletter emails a day through Mailjet, default `190` (free plan: 200/day). |
| `RESEND_NEWSLETTER_DAILY_LIMIT` | No | Newsletter emails a day through Resend, default `70` — leaves ~30 of Resend's free 100/day for ticket, vendor and contact emails. |
| `RESEND_DAILY_LIMIT`, `RESEND_MONTHLY_LIMIT`, `MAILJET_MONTHLY_LIMIT` | No | Plan totals the counters respect: defaults `100`, `3000`, `6000` (free plans). Raise them after upgrading a plan. |
| `CRON_SECRET` | **Yes** for queued newsletters | 16+ random characters. Vercel sends it as `Authorization: Bearer …` to `/api/cron/newsletters`; without it queued newsletters never continue on the next day. |
| `CHECKIN_WEBHOOK_URL`, `CHECKIN_WEBHOOK_SECRET` | No | Enable the check-in push feed ([section 10](#10-check-in-integration)). |
| `CHECKIN_API_KEY` | No | Enables the check-in pull API ([section 10](#10-check-in-integration)). |
| `WEB_ANALYTICS_TOKEN` | No | Vercel access token (Account Settings → Tokens; give it an expiry date). Lets Admin → Analytics read Vercel Web Analytics: visitors, page views, top pages/referrers/countries/devices and the `track()` events. Unset = the page shows how to connect it. See `lib/webAnalyticsServer.ts`. |
| `WEB_ANALYTICS_TEAM` | With a project-scoped token | Team slug or id: `muizs-projects-f348161a` (the team part of a deployment address). A token scoped to the dine-at-night project can't list teams, so this must be set; a wider token finds the team when unset. |
| `WEB_ANALYTICS_PROJECT` | No | Vercel project name or id, default `dine-at-night`. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | No (recommended) | Report alerts on gate agents' phones while they're locked ([Gate reports](#gate-reports)). Make a pair with `npx web-push generate-vapid-keys`. Unset = agents only see answers while the scanner is open. Changing the pair stops every phone's alerts until the agent switches them on again. |
| `VAPID_SUBJECT` | No | Contact for the push services, default `https://www.dineatnight.com`. |

---

## 4. Architecture and trust model

```
Browser ──(client SDK, public reads + admin writes)──► Firestore / Storage ◄── security rules
   │                                                         ▲
   └──► Next.js API routes (app/api/*) ──(Admin SDK)─────────┘   bypasses rules
            │
            ├──► Paystack  (initialize / verify; webhook comes back in)
            └──► Resend    (all email)
```

The rules that matter:

1. **Every server-side database write uses the Firebase Admin SDK** (`lib/firebase-admin.ts` → `adminDb()`).
   Never import `lib/firebase.ts` (the client SDK) into an API route — on the
   server it has no login, so it would need world-writable rules to work.
2. **Nothing the browser sends is trusted for money.** Ticket and merch prices,
   names and stock are read from Firestore on the server (`lib/payments.ts`), and
   paid-marking checks the amount Paystack actually charged.
3. **Security rules are the boundary for the browser.** The public can only read
   public content, submit a vendor application / testimonial, and fetch one
   ticket by its reference. Everything else requires the `admin` claim.
4. **`lib/firestore.ts` is client-side** (public reads and admin-panel writes).
   **`lib/payments.ts`, `lib/checkin.ts`, `lib/rateLimit.ts` and `lib/firebase-admin.ts` are server-only.**

---

## 5. Directory structure

```
app/
  (home)/home/        Home page (rendered at /)
  event/ vendors/ shop/ gallery/ aboutUs/ contact/ careers/ cart/
  tickets/[reference] Public ticket page (QR code)
  tickets/verify      Paystack callback for tickets
  shop/verify         Paystack callback for merch
  unsubscribe/        Unsubscribe result page
  admin/              Admin panel (guarded by proxy.ts)
  api/                API routes (section 11)
  _components/        Shared UI (VendorModal, TicketModal, ImageUpload, MultiImageUpload, …)
  layout.tsx          Root layout, SEO metadata, JSON-LD
  globals.css
lib/
  firebase.ts         Client SDK init (browser)
  firebase-admin.ts   Admin SDK: adminDb(), ID-token verify, admin claim sync   [server]
  firestore.ts        Types + client-side data helpers
  payments.ts         Pricing, pending tickets/orders, paid-marking            [server]
  checkin.ts          Check-in push/pull helpers                                [server]
  session.ts          Admin session cookie + ADMIN_EMAILS parsing
  rateLimit.ts        Firestore rate limiter                                    [server]
  resend.ts           All email templates + sending                             [server]
  siteEmailTemplates.ts  Editable email wording: registry, defaults, renderer (pure)
  emailTemplates.ts   Saved wording in `email_templates` (cache + fallback)       [server]
  broadcastEmail.ts   Layout of admin-written emails (newsletter / vendors)       [server]
  emailHtml.ts        Sanitize rich text, inline email styles, plain-text part    [server]
  emailAttachments.ts Attachment limits + checks (shared by page and route)
  broadcastAttachments.ts  Storage path → Resend attachment (download URL)        [server]
  emailUploads.ts     Upload email pictures/attachments to Storage                [browser]
  adminLog.ts         Admin activity log + admin display names
  cache.ts            localStorage display cache
  constants.ts        Rate limits, TTLs, quantity bounds
proxy.ts              Guards /admin/* pages (Next 16's middleware)
firestore.rules       Firestore security rules   (committed — deploy with Firebase CLI)
storage.rules         Storage security rules     (committed)
firestore.indexes.json
docs/CHECKIN_INTEGRATION.md   Spec for the client's check-in system
vendor/xlsx-0.20.3.tgz        SheetJS (installed from this file; npm no longer hosts current versions)
assets/               Static images imported by pages (keep them under ~300 KB each)
```

---

## 6. Admin access

**`ADMIN_EMAILS` in Vercel is the single source of truth.** There is no admin list
anywhere in the code or rules.

```
ADMIN_EMAILS=Admin <admin@dineatnight.com>, Tami Bolu <tami@dineatnight.com>, ajibola@dineatnight.com
```

How it works:

1. Admin signs in with Firebase Auth (email + password) on `/admin/login`.
2. The browser sends the ID token to `POST /api/admin/session`, which:
   - verifies the token with the Admin SDK and checks the email is in `ADMIN_EMAILS`;
   - sets the **`admin` custom claim** on the Firebase user (and the display name, if given);
   - sets the `dan_admin` httpOnly cookie, `email:expiry:HMAC-SHA256`, 24 h.
3. The browser refreshes its ID token so Firestore/Storage rules see `admin: true`.

Three layers check this:

| Layer | Check |
|---|---|
| `proxy.ts` | `/admin/*` pages need a valid, unexpired cookie for an email still in `ADMIN_EMAILS` |
| Admin API routes | Same cookie check (`getAdminEmail()` in `lib/session.ts`) |
| `firestore.rules`, `storage.rules` | `request.auth.token.admin == true` |

**Adding an admin:** create their user in Firebase Console → Authentication, add
them to `ADMIN_EMAILS`, redeploy. The claim is set on their first login.

**Removing an admin:** remove them from `ADMIN_EMAILS` and redeploy — the panel
and admin APIs reject them immediately. Their `admin` claim is revoked the next
time they sign in; to cut database access immediately, also **disable their
account** in Firebase Console → Authentication.

Public sign-up must be **off** (Firebase → Authentication → Settings → User actions).

---

## 7. Payments (Paystack)

### Tickets

```
TicketModal ─► POST /api/paystack/initialize
                 quoteTicket(): event must be active; price from the event/tier; capacity checked
                 Paystack /transaction/initialize (amount computed server-side)
                 createPendingTicket()  → tickets/{reference}  status "pending"
             ─► Paystack hosted checkout
Paystack ─► POST /api/paystack/webhook   (HMAC-SHA512 signed)  ┐
Browser  ─► /tickets/verify → GET /api/paystack/verify         ┘ both call markTicketPaid()
```

`markTicketPaid(reference, paidAmountKobo)` is an idempotent transaction: it only
flips `pending → paid` if the charged amount ≥ the stored amount, increments
`events.soldTickets` by the stored quantity, and returns `true` only for the call
that did the flip (which then sends the confirmation email once and forwards the
ticket to the check-in system).

The QR code on `/tickets/[reference]` encodes
`{APP_URL}/admin/confirm?ref={reference}`. Gate check-in (`confirmTicketScan` in `lib/scanners.ts`, via `POST /api/scan/confirm`) is a
transaction (`paid → confirmed`), so a ticket can't be admitted twice.

The ticket page reads `GET /api/tickets/view?reference=` (`lib/publicTicket.ts`),
which returns only what the page shows: no phone, the email masked
(`ad•••@gmail.com`) and no guest references. Browsers can no longer read
`tickets/{reference}` directly (see section 13).

### Hidden test events

An event with `hidden: true` (Admin → Events → edit → Status → "Hidden test event") is for
rehearsing the ticketing night on the live site. When it is Active it is on sale like any
other event, but only through its private link `/event?buy=<eventId>` (copy it from the same
form) and its door QR. The rest of the system treats it like this:

- **Public pages:** never listed. `isListedEvent` in `lib/firestore.ts` filters the client
  subscriptions and `getActiveEvents`/`getPastEvents`; `getPublicEvents` in
  `lib/publicData.ts` does the same on the server. That covers home, events, the vendors form,
  pop-ups and test emails. `EventClient` looks a `?buy=` id up directly when it isn't in the
  public list, and opens checkout only if the event is hidden, active and not past.
- **Dashboard:** its tickets are left out of revenue, counts and the sales charts. The events
  list shows a "Test · hidden" chip.
- **Meta Pixel:** `TicketModal` skips InitiateCheckout and AddPaymentInfo, and
  `/api/paystack/verify` returns `test: true` so `/tickets/verify` skips Purchase.
- **Check-in partner:** `pushTicketToCheckin` skips its tickets and
  `/api/checkin/tickets` filters them out (`isHiddenEvent` / `hiddenEventIds` in
  `lib/checkin.ts`).
- **Gate:** no special case. Each ticket is checked against its own event's day, so the test
  event and a real event don't interfere. While it is the soonest active event, the gate
  screen's progress and entry-time controls show it.

Hidden is not secret: event docs are publicly readable, so anyone who knows the id can see it.
The rehearsal plan is in [docs/TEST_EVENT_PLAN.md](docs/TEST_EVENT_PLAN.md).

### Payment disputes (chargebacks)

The webhook handles `charge.dispute.create`, `.remind` and `.resolve`
(`lib/disputes.ts`). The reference is read from `data.transaction.reference`,
then `data.transaction_reference`, then `data.reference`. Paystack's docs for this
payload couldn't be checked when it was written, so check the first real one in
the Vercel logs. `recordPaymentDispute` writes `dispute: { status, at, paystackStatus?, resolution? }`
on the buyer's ticket and its guest tickets, or on every pass in a staff-pass
order. Status is `open` on create and remind, `won` when the resolution is
`declined`, and `lost` for any other resolution. A late reminder never reopens a
settled dispute. Merch orders are only logged.

At the gate, `open` and `lost` are refused with the "Payment Disputed" result.
Only someone with override can "Admit anyway", which records
`disputeOverride: { by, at, status }`. That is a separate step from the
entry-time override, and the wrong-day check still applies. Admin → Tickets shows
a "Payment disputes" list, a Disputed tab and a column in the export.

### Vendor staff passes

Admin → Vendors → **Staff passes** (`app/admin/_components/StaffPassModal.tsx`) creates
one offer per vendor per event in `vendor_staff_passes/{vendorId}__{eventId}`: price,
limit, who pays (`vendor` | `staff`), `active`, a random 32-char link `token`, and
`issued` + `holds` (Paystack reference → { count, expiresAt }). Rules/shapes:
`lib/staffPassRules.ts` (pure); server: `lib/staffPasses.ts`.

```
/staff-pass/<token> ─► GET  /api/staff-pass/<token>   public view (rate-limited, no contact details)
                    ─► POST /api/staff-pass/<token>   quoteStaffPassOrder() → Paystack initialize
                          (metadata.kind "vendor_staff_pass", callback back to the link page)
                          → createPendingStaffPassOrder(): one transaction re-checks token,
                            limit (issued + live holds) and price, holds 15 min,
                            writes vendor_staff_orders/{reference}
Paystack ─► webhook (metadata.kind) ┐ both call markStaffPassOrderPaid(): one 1× ticket per
Browser  ─► GET /api/staff-pass/verify ┘ staff member (refs: reference, reference-2, …),
                                         issued += n; late + no room → order status "review"
            then deliverStaffPassOrder() (ticketDelivery.ts): one "ticket_staff_pass" email each
```

Staff passes are `tickets` docs with `kind: "vendor_staff"`, `vendorId`, `brandName`,
`staffPassId`, `staffOrderReference`, `paidByVendor`, `ticketType: "Vendor Staff Pass"`,
quantity 1 and `amount` = that pass's price (so revenue sums). They are skipped by
`summarizeTickets` / `publicAdmissionsSold` (`lib/ticketInventory.ts`), so they never
touch `soldTickets`, capacity or tier limits, and `confirmTicketScan` skips the entry
window for them and returns `ticket.staffPass.brandName` for the gate. Coupons don't apply.
Admin API: `/api/admin/staff-passes` (GET ?vendorId / POST), `/:id` (GET details /
PATCH settings, `active`, `{ newLink: true }`), `/:id/email` (POST, "Staff pass link"
template).

### Merch

Same shape: `POST /api/paystack/merch/initialize` prices the cart from `products`
(`priceCart()` — whole quantities 1–50, stock, active flag) and stores the order
with server-side names/prices; the webhook and `GET /api/paystack/merch/verify`
call `markMerchOrderPaid()` (amount-checked, increments `soldCount` once).

**The webhook is the authoritative channel.** Configure it in Paystack →
Settings → API Keys & Webhooks → Live Webhook URL:
`https://www.dineatnight.com/api/paystack/webhook`. Leave the Callback URL empty.

---

## 8. Vendors

- **Applications** (`VendorModal`) write directly to Firestore with `status: "pending"`;
  `firestore.rules` restricts the allowed fields.
- **Vendor documents are admin-only.** The public site loads approved vendors from
  `GET /api/vendors`, which returns a whitelist of public fields: business
  contact (email/phone/Instagram), description, categories, events, pictures,
  menu. Owner name, decline reasons and review history never leave the server.
- **Pictures:**
  | Field | Set by | Shown as |
  |---|---|---|
  | `imageUrl` / `imageUrls` | Application "Brand Logo" upload; admin "Main Picture" | Card image / slideshow |
  | `logoUrl` | Admin "Brand Logo"; the application's logo upload | Small logo |
  | `menuImages` (≤6) | Menu step / admin | Popup "Menu", shown as designed |
  | `productImages` (≤6) | Application step 1 / admin | Added to the card slideshow |

  `vendorDisplayImages()` picks card images and falls back to the logo, then a
  menu picture, so no card renders empty. Uploads go to Storage under
  `vendors/{photos,logos,menus,products}/` with random names (create-only for the public).
- **Ordering:** `pinned` vendors first, then newest `submittedAt`. Admins pin from
  the vendor list. The home page shows pinned vendors plus random others (3 total).
- Deleting an event or product **archives** it (`deleted_events` /
  `deleted_products`); tickets and orders are never deleted with it.

---

## 9. Email (Resend)

All email is sent server-side from `lib/resend.ts`. Every user-supplied value is
HTML-escaped (`escapeFields()`) before it goes into a template — keep it that way
when adding templates.

**Editable wording (Admin → Email Templates).** Every customer/vendor email
(not the `notifyAdmin*` ones) is in `SITE_EMAILS` (`lib/siteEmailTemplates.ts`,
pure, also used by the page): its text fields (subject, preview, heading,
intro/outro…), allowed placeholders, the list of fixed parts and the default
wording (= the wording before it was editable). Each email has a pure
`render*Email(data, fields, unsubscribe)` in `lib/resend.ts` that builds the
fixed parts (ticket card, order box, buttons, footer, `List-Unsubscribe`) around
the rendered fields; `send*Email` loads the fields with `getSiteEmailFields(key)`
(`lib/emailTemplates.ts`: Firestore `email_templates/{key}` via the Admin SDK,
cached 60 s per instance, cleared on save/reset and by Test Emails; **never
throws**: a read error is logged and the defaults are used). Rendering escapes the
wording, applies `**bold**` before filling, and fills placeholders in one pass,
so values can't add markup or placeholders; only the email's own placeholders
are filled (`pickVars`), and saving refuses unknown ones (`parseSiteEmailFields`).
While the wording equals the default, the plain-text part is the old hand-written
one; once edited it's built from the fields. `renderSiteEmailPreview(key, fields)`
renders any email with sample data for `/api/admin/email-templates/preview`.
Adding an email: add a def + defaults, a render/send pair, a preview case, a
Test Emails sample, and a case in `tests/emailCases.ts`
(`tests/fixtures/emailsToday.json` records what the defaults must reproduce;
see `tests/siteEmailTemplates.test.ts`).

| Trigger | Email |
|---|---|
| Contact form | Admin notification + confirmation to sender |
| Vendor application | Confirmation to vendor + admin notification |
| Vendor approve / decline / revoke (admin) | Status email to vendor |
| Ticket paid | Ticket confirmation with link to the QR page (sent once) |
| Merch delivery status change (admin) | Order status email (`/api/emails/order-status`) |
| Newsletter subscribe | Welcome email with one-click unsubscribe |
| Admin newsletter / vendor email | Queued on the server; Mailjet then Resend within daily caps (below) |

**Admin-written emails** (Email List page → `/api/admin/newsletter/campaigns`; `/api/admin/newsletter` now only does "Send test" for the page):

- The body is HTML from a Tiptap editor (`app/admin/_components/RichTextEditor.tsx`).
  The server sanitizes it with `sanitize-html` (`lib/emailHtml.ts`: allowlisted
  tags, links only http(s)/mailto, images only https — no base64), inlines the
  styles, and builds the plain-text part from it. The campaign doc in
  `newsletters` stores the sanitized `bodyHtml`, `body` (= plain text) and
  `attachments`. Old docs (saved by the page before queued sending) have only a
  plain-text `body`; the routes still accept `body` alone, so "Resend to new"
  works for them.
- Pictures and attachments are uploaded from the browser to Storage
  (`newsletters/images/`, public; `newsletters/attachments/`, admin-only) —
  never through the route (Vercel's 4.5 MB body limit). The route gets storage
  paths, checks each file's real size with the Admin SDK (`getStorageFileInfo`
  in `lib/firebase-admin.ts`, bucket from `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`)
  and hands Resend the tokened download URL (`attachments: [{ filename, path }]`);
  Resend fetches it. **Needs the `/newsletters` rules in `storage.rules` deployed.**
- Limits (`lib/emailAttachments.ts`): 5 files, 10 MB per file and in total
  (≈13.5 MB once encoded, under Gmail's 25 MB / Resend's 40 MB). Pictures are
  shrunk to 1200px JPEG/PNG (`shrinkImage(…, { forEmail: true })`; Outlook can't
  show WebP).
- `/api/admin/newsletter/preview` renders without sending; `test: true` on
  `/api/admin/newsletter` sends one "[TEST]" copy (counted on Resend, never
  capped). Test Emails has a "Newsletter — message to the email list" sample.
  List/copy sends through `/api/admin/newsletter` still work for API callers
  but take Resend's newsletter allowance and are refused (429) when it's gone.

### Queued newsletters (Mailjet + Resend, daily caps)

Free plans: **Mailjet** 200/day, 6,000/month; **Resend** 100/day, 3,000/month,
shared with ticket emails. So sending lives on the server and spreads over days:

- `POST /api/admin/newsletter/campaigns` validates (as before), stores a
  campaign (`createCampaign`, `lib/newsletterSender.ts`) and sends today's
  portion in the same request (`runCampaign`, `maxDuration` 300 s — the Hobby
  maximum; runs stop starting sends after `RUN_BUDGET_MS` = 240 s). Reply:
  `{ sentNow, copiesSentNow, status, progress, message }`, e.g. *"Sent 260 now ·
  280 scheduled for tomorrow."*
- **Order:** "Send a copy to" addresses (`copies`) first, then the list in
  order, then retries. Each group goes through **Mailjet** while it has today's
  allowance (`MAILJET_DAILY_LIMIT`, 190), then **Resend**
  (`RESEND_NEWSLETTER_DAILY_LIMIT`, 70). Mailjet not configured → Resend only.
- **Quota** (`lib/emailQuota.ts`): `email_quota/{provider}-{YYYY-MM-DD}` and
  `…-{YYYY-MM}` (UTC — both providers reset at UTC midnight), fields `sent` (all
  emails) and `newsletter`. Newsletters **reserve** in a transaction before each
  provider call and **release** what was refused or not tried. Every Resend email
  from `lib/resend.ts` (tickets, vendors, contact, tests) is **recorded** after
  it's sent (never blocks the email). Resend newsletter allowance = min(70 −
  newsletters today, 100 − all today, 3,000 − all this month − today's unused
  ticket room).
- **Cron:** `vercel.json` runs `GET /api/cron/newsletters` at `0 7 * * *`
  (07:00 UTC = 08:00 Lagos; Hobby allows once a day and fires anywhere in that
  hour). It checks `Authorization: Bearer $CRON_SECRET` (timing-safe; 500 if
  unset) and runs `processQueue`: every `active` campaign, oldest
  (`createdAtMs`) first. If a run gets near its time limit with allowance left,
  `continueQueueSoon` (`lib/newsletterContinue.ts`) calls the cron route again
  from `after()` (`?hop=n`, at most 8 hops); otherwise the rest waits for the
  next day or "Send more now".
- **Never twice:** a run takes a **lease** on the campaign (`leaseId`,
  `leaseUntil` = now + 6 min, in a transaction); overlapping runs skip it
  ("busy"). Recipients are marked `c` before the provider call and `m`/`r`
  after; a run that died mid-call leaves `c`, which the next run turns into `u`
  ("may have arrived") and never resends. Resend calls also send an
  `Idempotency-Key` (campaign + position). No-answer errors (network/timeout)
  are `u`; provider-wide refusals (401/403/429/5xx, Mailjet with no per-message
  results) put the group back untried and switch provider for the run;
  per-message refusals count as a try (`f1`, `f2`, then `F` after
  `MAX_ATTEMPTS` = 3, on later runs).
- **Unsubscribes:** before each group, list recipients in `suppressed_emails`
  are skipped (`x`); for the subscriber audience, anyone who was in
  `subscribers` when the campaign was created (`subscribed` positions in the
  chunk) and isn't any more (the unsubscribe link deletes the doc) is skipped too.
  Ticket buyers who were never subscribers can only be skipped via
  `suppressed_emails`.
- **Attachments:** Resend gets `{ filename, path: downloadUrl }` one email at a
  time (600 ms apart, groups of 5). Mailjet needs the bytes: the run downloads
  each file once (`downloadStorageFile`) and sends Base64 `Attachments`; per
  call it packs as many messages as fit in 14 MB (`mailjetMessagesPerCall`;
  Mailjet allows 50 messages a call and 15 MB a message), so 10 MB of files means
  one message per call. Without attachments: Mailjet 50 per call, Resend batches
  of 50 (`batchValidation: "permissive"`, per-message errors).
- **Mailjet sender** (`lib/mailjet.ts`): plain `fetch` to
  `https://api.mailjet.com/v3.1/send`, Basic auth, same HTML/text, `Headers`
  with `List-Unsubscribe` + `List-Unsubscribe-Post` for subscriber sends (none
  for vendor sends and copies), `CustomID` = `{campaign}-{chunk}-{pos}`.
- Actions: `POST /api/admin/newsletter/campaigns/:id` `{ action: pause | resume |
  cancel | send-now }` (resume and send-now also send now), `DELETE` removes the
  campaign and its chunks (refused while leased). `GET
  /api/admin/newsletter/campaigns` returns today's allowance for the counter.
- "Resend to new" posts a new campaign with `resendOf` = the original's id; the
  server leaves out everyone the original and its earlier resends were for
  (`familyRecipients`).
- **Testing:** `tests/newsletterQueue.test.ts` (fake Firestore, mocked Resend,
  Mailjet via a `fetch` stub). Never point a local run at the live project —
  `.env.local` is the live Firebase.

Unsubscribe links carry `HMAC(email)`; `/api/unsubscribe` supports GET (link
click) and POST (RFC 8058 one-click, required by Gmail/Yahoo bulk-sender rules).

---

## 10. Check-in integration

For an external check-in system. Both are off until their env vars are set.

- **Push:** each newly paid ticket is POSTed to `CHECKIN_WEBHOOK_URL`, signed with
  `X-DAN-Signature: sha256=HMAC(body, CHECKIN_WEBHOOK_SECRET)`. Runs after the
  response via `after()`; one retry; outcome stored on the ticket
  (`checkinPushedAt` / `checkinPushError`).
- **Pull:** `GET /api/checkin/tickets?eventId=&cursor=&limit=` with
  `Authorization: Bearer CHECKIN_API_KEY`.

Full spec for the client's developers: [docs/CHECKIN_INTEGRATION.md](docs/CHECKIN_INTEGRATION.md).

### Gate rules

After each login, a gate agent sees the gate rules (`lib/gateRules.ts`) and must
tick "I have read the gate rules" before the scanner opens. `POST /api/scan/rules`
stores `rulesAcceptedSessionId` on the scanner doc. Because each login gets a new
`sessionId`, the rules come back at every login. `POST /api/scan/confirm` returns
403 `{ needsRules: true }` until they're accepted. Admins scanning with their own
login skip the rules.

### Gate reports

The scanner's **Report** button (`app/_components/GateReports.tsx`) sends a
report: a lost or stolen phone, an admin needed, a safety problem, a ticket
problem, a difficult guest, the scanner down, or something else. Lost phone,
admin needed and safety are urgent. Admins answer in a chat at Admin → Tickets →
Reports (`app/admin/reports`), with one-tap quick replies.

Each report is still its own record, with its own ticket, status and Resolve, but
the admin page shows **one chat per agent**. Every report the agent sent appears
in their chat as a card, with the customer's name (looked up from the ticket by
`listAdminReports`, never stored), a Ticket link, Resolve or Reopen, and, for a
lost phone, a "Cut off login" button that revokes that agent's scanner login and
tells the reporter. Replies go to one chosen report ("Replying to", defaulting to
the latest open one), so an answer like "Let them in" is never ambiguous. Links
use `?agent=<scannerId>`; the bell's `?id=<reportId>` opens that agent's chat
with that report chosen. The agent's scanner still lists their reports one by one.

**Agent alerts.** On the scanner, an admin's answer or "resolved" chimes (once the
agent has tapped the page; phones need that), buzzes (Android) and shows a banner.
With **alerts on** it also reaches the phone while it's locked or the scanner is
in the background (Web Push):

- The agent taps **Turn on** at the top of the Report sheet (`PhoneAlerts` in
  `GateReports.tsx`, `lib/agentPush.ts`). That registers `public/sw.js` (scope
  `/scan`, no fetch handler), asks for permission and saves the subscription
  through `/api/scan/push` on the agent's `scanners/{id}.pushSubs` (newest 3
  phones; endpoints must be a real push service).
- The admin route sends the alert after replying or resolving (`notifyAgent` in
  `lib/scanPush.ts`, via `after()`). Tapping it opens `/scan?report=<id>`.
- Logging out, being cut off and the 6 AM end of the night clear `pushSubs`, so a
  lost or handed-on phone stops getting someone's alerts.
- **iPhone:** Apple only allows this for a Home Screen app. The scanner has its
  own manifest (`public/scan.webmanifest`, set in `app/scan/layout.tsx`), and
  the card explains Share → Add to Home Screen. The Home Screen app has its own
  cookies, so the agent logs in there with a new code.

The bell in the admin sidebar and mobile header (`ReportBell.tsx`) keeps one store
up to date (`gateReportsStore.ts`). It polls `/api/admin/gate-reports?v=` every 4 s
while the tab is open and every 20 s while it's in the background. New activity
plays a chime, shows a toast, and raises a desktop notification if the admin
turned those on. The agent's phone polls `/api/scan/reports?v=` every 5 s while a
report is open.

Polling stays cheap because every change writes a new version token to
`gate_reports_meta/summary.version` and to the reporting agent's
`scanners/{id}.reportsVersion`. While the token matches, the server answers
`{ unchanged: true }`. That costs one document read for admins and no extra
read for agents, since the session check already reads their scanner doc.

---

## 11. API routes

| Route | Method | Auth | Purpose |
|---|---|---|---|
| `/api/admin/session` | POST / DELETE | Firebase ID token | Admin login (claim + cookie) / logout |
| `/api/admin/newsletter` | POST | Admin cookie | "Send test" (and direct Resend sends for API callers, capped) |
| `/api/admin/newsletter/campaigns` | GET / POST | Admin cookie | Today's allowance / queue a newsletter or vendor email and send today's portion |
| `/api/admin/newsletter/campaigns/:id` | POST / DELETE | Admin cookie | Pause, resume, cancel, send more now / delete a queued campaign |
| `/api/cron/newsletters` | GET | Bearer `CRON_SECRET` (Vercel Cron) | Daily run of queued newsletters |
| `/api/admin/newsletter/preview` | POST | Admin cookie | Render that email without sending |
| `/api/admin/email-templates` | GET / POST | Admin cookie | Every editable email's wording / save `{ key, fields }` or reset `{ key, reset: true }` |
| `/api/admin/email-templates/preview` | POST | Admin cookie | Render an email with sample details, without sending |
| `/api/emails/vendor-status` | POST | Admin cookie | Vendor status email |
| `/api/emails/order-status` | POST | Admin cookie | Merch delivery email (recipient read from the order) |
| `/api/emails/vendor-applied` | POST | Rate-limited | Application emails |
| `/api/emails/testimonial-notify` | POST | Rate-limited | Notify admin of a testimonial |
| `/api/contact` | POST | Rate-limited | Contact form emails |
| `/api/subscribe` | POST | Rate-limited | Newsletter signup |
| `/api/unsubscribe` | GET / POST | HMAC token | Unsubscribe |
| `/api/vendors` | GET | Public (edge-cached 60 s) | Approved vendors, public fields only |
| `/api/paystack/initialize` | POST | Rate-limited | Start ticket checkout |
| `/api/paystack/verify` | GET | Paystack reference | Confirm ticket payment |
| `/api/paystack/merch/initialize` | POST | Rate-limited | Start merch checkout |
| `/api/paystack/merch/verify` | GET | Paystack reference | Confirm merch payment |
| `/api/paystack/webhook` | POST | HMAC-SHA512 signature | Paystack events: `charge.success`, `refund.processed`, `charge.dispute.*` |
| `/api/tickets/view` | GET | Ticket reference | The ticket page's data, without phone, full email or guest references |
| `/api/scan/rules` | POST | Scanner cookie | Accept the gate rules for this login |
| `/api/scan/reports` | GET / POST | Scanner cookie (or admin) | This agent's gate reports (`?v=` gives "unchanged"; `?agents=1` lists agents for a lost-phone report) / send a report (30 an hour) |
| `/api/scan/reports/:id` | POST | Scanner cookie | Reply in, or mark seen, the agent's own report |
| `/api/admin/gate-reports` | GET / POST | Admin cookie | Every recent gate report (`?v=` gives "unchanged") / `{ id, action: seen \| reply \| resolve \| reopen, text? }` |
| `/api/checkin/tickets` | GET | Bearer `CHECKIN_API_KEY` | Check-in pull API |
| `/api/admin/analytics` | GET | Admin cookie | Admin → Analytics: Vercel Web Analytics for `?range=24h\|7d\|30d\|90d` (kept 5 min; `&refresh=1` reloads if over a minute old). `&list=countries` (any list, or `events`) returns that list in full (up to 100) for "View all" |
| `/api/admin/staff-passes` (+ `/:id`, `/:id/email`) | GET / POST / PATCH | Admin cookie | Vendor staff-pass offers: create, edit, pause, new link, email link, passes bought |
| `/api/staff-pass/:token` | GET / POST | Link token, rate-limited | Staff-pass link page data / start staff-pass checkout |
| `/api/staff-pass/verify` | GET | Paystack reference | Confirm a staff-pass payment and list the passes |

Rate limits live in `lib/constants.ts` and use the `rate_limits` collection
(Admin SDK, fail-open).

---

## 12. Firestore collections

| Collection | Doc ID | Written by | Read by |
|---|---|---|---|
| `events` | auto | Admin (client); `soldTickets` by server | Public |
| `tickets` | Paystack reference | Server; admin (check-in) | Admin. Public ticket page via `/api/tickets/view` |
| `gate_reports` | auto | Server (`lib/gateReports.ts`) | Agents and admins, via API only |
| `gate_reports_meta` | `summary` | Server (version token for polling) | Server only |
| `merch_orders` | Paystack reference | Server; admin (delivery status) | Admin |
| `products` | auto | Admin; `soldCount` by server | Public |
| `vendors` | auto | Public create (pending); admin | Admin (public via `/api/vendors`) |
| `gallery` | auto | Admin | Public |
| `testimonials` | auto | Public create (pending); admin | Public |
| `subscribers` | email | Server | Admin |
| `newsletters` | auto | Server for queued campaigns (`campaign: true`); admin for older sends | Admin |
| `newsletter_recipients` | `{campaignId}_{n}` | Server | Admin (Sent tab) |
| `email_quota` | `{provider}-{YYYY-MM-DD}` / `{provider}-{YYYY-MM}` | Server | Server |
| `email_templates` | email key (`ticket_confirmation`, `vendor_standard`…) | Server (`/api/admin/email-templates`) | Server only (no client rules) |
| `suppressed_emails`, `admin_logs`, `deleted_events`, `deleted_products` | — | Admin | Admin |
| `rate_limits` | key:window | Server | Server |
| `coupon_campaigns` | auto | Server (`/api/admin/coupons`) | Admin, via API only |
| `coupon_codes` | code, upper case, letters/digits only | Server (create, hold, redeem) | Admin, via API only |
| `vendor_staff_passes` | `{vendorId}__{eventId}` | Server (`/api/admin/staff-passes`, link checkout) | Admin, via API only; public view via `/api/staff-pass/:token` |
| `vendor_staff_orders` | Paystack reference | Server (staff-pass checkout / payment) | Server only |

Coupon codes: rules in `lib/coupons.ts`, redemption inside the ticket transactions in
`lib/payments.ts` (`createPendingTicket` holds a code for the 15-minute reservation,
`markTicketPaid` / `issueFreeTicket` redeem it). A code takes its % off ONE ticket; a ₦0
order skips Paystack (`issueFreeTicket`, reference `FREE-…`). The buyer's ticket stores
`coupon` (code, number, campaign, % off, discount, full price).

Tier entry windows: `ticketTypes[].entryStart/entryEnd` ("HH:MM", Lagos), event
`entryGraceMinutes` and `allowEntryOverride`. Checked at the gate in
`confirmTicketScan` (`lib/scanners.ts`) with `lib/entryWindow.ts`; overrides are
recorded as `tickets.entryOverride`. The external check-in API/webhook doesn't enforce them.

Queued newsletter campaigns (`lib/newsletterQueue.ts`): the `newsletters` doc holds
the content, `status` (sending / scheduled / paused / cancelled / done), `active`
(true while sending or scheduled — the cron's query), `progress` (total, sent,
copies, per-provider, skipped, failed, uncertain, pending, retrying), `copies` +
`copyState` + `copiedTo`, `lastError` (plain words), `nextRunAt`, `createdAtMs`,
`chunkCount`, the lease (`leaseId`, `leaseUntil`) and `resendOf`. `recipientCount`
mirrors `progress.sent` for the Sent tab. Recipients live in `newsletter_recipients`
chunks of 500 (`emails`, `subscribed` positions, `state` map position → code):
a Firestore doc is capped at 1 MiB and about one write a second, so one doc per
500 (~30 KB) keeps any list size fine and each send rewrites only its chunk.

Amounts: `tickets.amount` is **kobo**; `products.price`, `merch_orders.total` and
event ticket prices are **naira**.

---

## 13. Security rules

`firestore.rules` and `storage.rules` are committed. Deploy with:

```bash
npx firebase-tools login
npx firebase-tools deploy --only firestore:rules,storage --project dine-at-night
```

(`firebase.json` is gitignored; it only needs to point at the two rules files and
`firestore.indexes.json`.)

**Deploy order:** ship the code first, then the rules. Rules that expect new
fields or the `admin` claim will reject the old code's requests.

Remember that **rules are not filters**: a client query must be constrained so
that every possible result is readable, or the whole query is denied.

Vendor staff passes added explicit deny-all rules for `vendor_staff_passes` and
`vendor_staff_orders` (already denied by the catch-all, so deploying is optional).

Ticket privacy closed public reads of `tickets` (`allow get, list: if isAdmin()`)
and added deny-all rules for `gate_reports` and `gate_reports_meta`. **Deploy the
code first.** The old ticket page reads `tickets/{reference}` from the browser, so
deploying the rules before the code breaks every buyer's ticket page.

Queued newsletters added rules: `newsletters` docs with `campaign: true` can't be
created, changed or deleted from the browser (the server owns their progress and
lease); `newsletter_recipients` is admin-read-only; `email_quota` is server-only.
Deploy them with this change: until they are, the Sent tab can't read queued
campaigns' recipients (the old rules deny unknown collections), so "Resend to
new" is held back for those items. Sending itself uses the Admin SDK and is
unaffected.

---

## 14. Caching and performance

| Layer | Where | What |
|---|---|---|
| Server rendering (ISR) | `/home`, `/event`, `/vendors`, `/gallery` | `page.tsx` reads data on the server (`lib/publicData.ts`, Admin SDK) with `revalidate = 60`; Vercel caches the HTML. The `*Client.tsx` component starts from that data; `/home` and `/event` keep live event subscriptions for ticket counts. If a server read fails, that section falls back to loading in the browser. Random picks use `seededShuffle()` with a seed chosen on the server (`lib/random.ts`) so the server HTML matches hydration. |
| Browser display cache | `lib/cache.ts` | localStorage, 10 min TTL. Bump `CACHE_VERSION` in `lib/constants.ts` when a cached shape changes. Never use cached data for prices or auth. |
| Edge cache | `/api/vendors` | `s-maxage=60, stale-while-revalidate=300` |
| Images | `next/image` + `lib/imageLoader.ts` | **No Vercel Image Optimization** (Hobby allows 5,000 transformations a month; once used up, new images fail to load). A custom loader serves every image as its own file, so files must already be small: keep `assets/` images ≤1600 px and logos as WebP |
| Gallery photos | `lib/galleryImages.ts` | Pre-made WebP copies (480/960/1920 px) in `gallery/optimized/`, listed on the doc as `optimized`. `galleryLoader(item)` points `next/image` straight at them; a photo without copies falls back to the optimizer. New admin uploads make the copies in the browser; existing photos: `node scripts/optimize-gallery-images.mjs` (dry run) then `--write` |

The shop is still client-rendered (no products yet); it can follow the same
pattern when it's used. When converting, keep render output free
of `Date.now()` / `Math.random()` / `window` (do those in effects) to avoid
hydration mismatches — see `useCountdown` in `CardCountdown.tsx`.

Keep `assets/` images small (resize to ≤1600 px wide before committing). Large
video goes on Cloudinary, not in git.

---

## 15. Security headers

Set in `next.config.ts` for every route: `frame-ancestors 'none'` +
`X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`
(camera allowed for the gate scanner), HSTS. The full Content-Security-Policy is
shipped as **Report-Only**; once the live console shows no violations, rename the
header to `Content-Security-Policy`. Add any new external script/image/API host
to the CSP when you introduce it.

---

## 16. Deployment

Vercel deploys `master` automatically.

Checklist for a new environment or after big changes:

- [ ] All server-only env vars set (section 3); redeploy after changes
- [ ] Vercel → Settings → Node.js Version: **22.x**
- [ ] Rules deployed (section 13) — after the code
- [ ] Paystack Live Webhook URL set (section 7)
- [ ] Firebase Auth public sign-up disabled
- [ ] Resend sending domain verified; Mailjet sender domain validated (SPF + DKIM) if Mailjet keys are set
- [ ] `CRON_SECRET` set, and the cron job shows under Vercel → Settings → Cron Jobs after deploying
- [ ] `npm run build` passes locally

---

## 17. Gotchas

- **Firestore rejects `undefined` field values.** Omit the key instead
  (`...(x ? { x } : {})`), or use `deleteField()` to clear it on update.
- **`updateDoc` only changes the keys you pass.** To clear a field, send
  `deleteField()` — see `updateEvent()` for the external ticket link.
- **Admin claim changes need a token refresh** (`user.getIdToken(true)`) before
  Firestore sees them. The admin layout does this automatically.
- **`NEXT_PUBLIC_*` values are baked in at build time** — redeploy after changing them.
- **Timestamps:** client SDK `Timestamp` and Admin SDK `Timestamp` are different
  classes. Server routes return ISO strings, never raw timestamps.
- **SheetJS** is installed from `vendor/xlsx-0.20.3.tgz`; npm's `xlsx` package is
  abandoned. To upgrade, download the new tarball from cdn.sheetjs.com into `vendor/`.
- **CRLF:** the repo uses Windows line endings in most files; keep your editor's
  setting so diffs stay small.

---

## 18. Errors and debugging

**Rule:** error messages people see (buyers, vendors, gate staff, admins) are
plain language that says what happened and what to do. Technical detail — env
var names, Firestore, status codes — goes to `console.error("[route-name] …")`
only, never on screen. Live logs are in **Vercel → Logs**; locally, the
`npm run dev` terminal.

See **[docs/DEBUGGING.md](docs/DEBUGGING.md)** for the full guide: which
on-screen message maps to which cause, env setup pitfalls
(`FIREBASE_SERVICE_ACCOUNT` format, `RESEND_API_KEY`, Node version), and
payment/email issues we have already hit.


## Ticket inventory and late payments

Checkout now re-reads existing ticket records inside a Firestore transaction,
locking the event document on every reservation and successful payment. Tier sales
are the sum of issued quantities, including split guest tickets; the parent's
original orderQuantity is not added again. Existing paid tickets remain valid.
No production migration is needed to enforce tier allocations on existing sales.
The legacy soldTickets aggregate is retained as a conservative overall-capacity
floor and reconciled upward when payments complete.

Pending checkouts reserve admissions for 15 minutes (reservationExpiresAt in
milliseconds). Expired reservations stop consuming inventory without a scheduled
job. A late successful payment is accepted only if capacity is still available;
otherwise paymentReview is set while status remains pending. Such records issue
no guest tickets, email, check-in push or usable entry QR. The admin Ticket
Analytics review list contains the buyer, amount and Paystack reference. Staff
must investigate and refund through Paystack; this change does not initiate
refunds or automatically approve review payments.

The availability API returns aggregate counts only. Admin analytics distinguishes
paid orders, QR codes and admissions; check-in of a shared group QR still admits
the whole group together. Existing guest purchase times are displayed from their
parent order. Public checkout polls availability every 15 seconds; server-side
transactions remain authoritative. Inventory queries currently read all records
for one event; introduce audited counters if event volumes outgrow this approach.

Deployment: deploy the application after checks pass. No new Firestore indexes or
rule changes are required. Do not rename tiers with existing sales without first
migrating those tickets to the intended allocation. Never reset tier allocations
or delete existing paid tickets to correct historical overselling.
