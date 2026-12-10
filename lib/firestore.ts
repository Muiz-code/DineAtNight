import {
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  runTransaction,
  Timestamp,
  serverTimestamp,
  arrayUnion,
  deleteField,
  writeBatch,
  type DocumentSnapshot,
  type QueryDocumentSnapshot,
  type QueryConstraint,
} from "firebase/firestore";
import { db } from "./firebase";
import type { VenueLocation } from "./venueMap";
import { clearCache } from "./cache";
import { refreshPublicPages } from "./publicPages";
import { ADMIN_LOG_RETENTION_MS } from "./constants";
import type { SerializedEvent, SerializedGalleryItem } from "./publicData";
import { StaticImport } from "next/dist/shared/lib/get-img-props";
import type { VendorPackage } from "./vendorEmailTemplates";
import type { TicketCoupon } from "./coupons";
import type { GalleryVariants } from "./galleryImages";
import type { GateExtension } from "./entryWindow";

/**
 * Cast a Firestore document snapshot to a typed model, injecting `id`.
 * All reads in this file go through this helper so a Zod schema can be
 * plugged in here in one place when runtime validation is needed.
 * TODO: replace the `as T` cast with Zod `.parse()` once schemas exist.
 */
function toDoc<T>(snap: DocumentSnapshot | QueryDocumentSnapshot): T {
  return { id: snap.id, ...snap.data() } as T;
}

/**
 * Returns a subscribe function that attaches an onSnapshot listener.
 * The optional `transform` sorts / filters results before handing them to the caller.
 */
function createSubscription<T>(
  col: string,
  constraints: QueryConstraint[],
  transform?: (items: T[]) => T[],
) {
  return (cb: (items: T[]) => void): (() => void) => {
    const q = query(collection(db, col), ...constraints);
    return onSnapshot(
      q,
      (snap) => {
        const items = snap.docs.map((d) => toDoc<T>(d));
        cb(transform ? transform(items) : items);
      },
      () => cb([]),
    );
  };
}

/* ═══════════════════════════════════════════════
   Types
═══════════════════════════════════════════════ */
export interface DanSponsor {
  name: string;
  logoUrl: string;
  /** "light": shown on a light tile (dark logos, or logos on a white box). Unset = dark tile. */
  logoBg?: "light";
  /** Logo size on its tile, in percent (50–150). Unset = 100. */
  logoScale?: number;
}

export interface DanTicketType {
  name: string; // e.g. "VIP", "VVIP", "General Admission"
  price: number; // in Naira
  limit?: number; // max tickets available for this tier (undefined = no separate cap)
  description?: string; // what the tier includes, one item per line (shown at checkout)
  // Optional entry window, "HH:MM" Lagos time on the event date — the gate refuses
  // this tier before entryStart (minus the event's grace) and from entryEnd on.
  // See lib/entryWindow.ts.
  entryStart?: string;
  entryEnd?: string;
  // Price at the venue door, in Naira — only through the door QR, once the event's
  // door sales are on (lib/doorSales.ts). Unset = the door sells at `price`.
  gatePrice?: number;
}

export interface DanEvent {
  id?: string;
  title: string;
  edition: string;
  date: Timestamp;
  venue: string;
  description: string;
  isPast: boolean;
  ticketPrice: number; // base / lowest price in Naira (kept for backward compat)
  ticketTypes?: DanTicketType[]; // optional multiple tiers — when present, overrides ticketPrice
  totalTickets: number;
  soldTickets: number;
  status: "draft" | "active" | "ended";
  imageUrl: string;
  highlights: string[];
  sponsors?: DanSponsor[];
  externalTicketUrl?: string;
  minAge?: number | null; // optional age limit — see lib/ageLimits.ts
  maxAge?: number | null;
  entryGraceMinutes?: number | null; // early arrivals admitted this many minutes before a tier's entry time
  /** Extra entry time given at the gate on the night, per tier name (lib/entryWindow.ts). Set only via /api/scan/gate. */
  gateExtensions?: Record<string, GateExtension>;
  /** Door sales switched on by an admin: the door QR sells at each tier's gatePrice (lib/doorSales.ts). */
  gateSalesOpen?: boolean;
  /**
   * Hidden test event: on sale only through its private link (/event?buy=<id>) and door QR.
   * Never listed on the public pages, and left out of dashboard revenue, the Meta Pixel and
   * the check-in partner (see isListedEvent).
   */
  hidden?: boolean;
  /** Full street address, shown under the venue map (optional; the venue name is used if empty). */
  venueAddress?: string;
  /** The venue's position and its map picture (lib/venueMap.ts); null = no map. */
  venueLocation?: VenueLocation | null;
  createdAt?: Timestamp;
}

export interface DanTicket {
  id?: string;
  eventId: string;
  eventTitle: string;
  name: string;
  email: string;
  phone: string;
  ageRange?: string; // buyer's age range from checkout (TICKET_AGE_RANGES); missing on older tickets
  ageConfirmed?: boolean; // buyer confirmed the event's age limit (only when the event has one)
  termsAccepted?: boolean; // agreed to the Ticketing T&Cs + Privacy Notice at checkout (required)
  marketingConsent?: boolean; // opted in to sharing email/phone with sponsors & partners (optional)
  quantity: number;
  ticketType?: string; // e.g. "VIP", "VVIP", "General Admission" — undefined = legacy single-price
  amount: number; // in kobo (Paystack)
  reference: string; // Paystack reference = Firestore document ID
  status: "pending" | "paid" | "confirmed";
  purchasedAt?: Timestamp;
  confirmedAt?: Timestamp | null;
  // "Send tickets to different emails" — see markTicketPaid in lib/payments.ts.
  // On the buyer's ticket: the guests chosen at checkout, then (once paid) their
  // ticket references and the original order size (the buyer's ticket becomes 1×).
  guests?: { name: string; email: string }[];
  guestReferences?: string[];
  orderQuantity?: number;
  reservationExpiresAt?: number;
  coupon?: TicketCoupon; // code used on this order (buyer's ticket) — see lib/coupons.ts
  // Who admitted it at the gate (set by confirmTicketScan, lib/scanners.ts)
  confirmedBy?: { id: string; name: string; kind: "staff" | "admin" };
  // Set when gate staff admitted it anyway: outside its tier's entry window, or not on
  // its event's day ("wrong_event"; issue = over / upcoming / missing, lib/entryWindow.ts)
  entryOverride?: { reason: "early" | "late" | "wrong_event"; by: string; at: number; issue?: "over" | "upcoming" | "missing" };
  // The buyer disputed the payment with their bank (lib/disputes.ts). Open or lost = refused at the gate.
  dispute?: { status: "open" | "won" | "lost"; at: number; paystackStatus?: string; resolution?: string };
  // Set when an admin or the override agent let a disputed ticket in anyway
  disputeOverride?: { by: string; at: number; status: "open" | "lost" };
  paymentReview?: boolean; // payment received, but no admission issued
  paymentReviewReason?: string;
  // Unfinished checkout: when an admin last emailed them to come back (lib/checkoutReminder.ts)
  reminderSentAt?: number;
  reminderSentBy?: string;
  // On a guest's ticket: the buyer's ticket it was split from.
  parentReference?: string;
  purchasedBy?: string;
  // Vendor staff pass (lib/staffPassRules.ts): always 1×, never counts towards
  // the event's capacity, no entry time. `name` is the staff member's name.
  kind?: "vendor_staff";
  vendorId?: string;
  brandName?: string;
  staffPassId?: string; // the offer in vendor_staff_passes
  staffOrderReference?: string; // the Paystack payment it came from
  paidByVendor?: boolean; // true = the vendor paid for all their staff
  soldAtGate?: boolean; // bought through the door QR while door sales were on (door price)
  payVia?: "yousend"; // the buyer picked "Pay with Yousend" at checkout (still paid on Paystack)
}

/* ═══════════════════════════════════════════════
   Events
═══════════════════════════════════════════════ */
export async function getAllEvents(): Promise<DanEvent[]> {
  const snap = await getDocs(collection(db, "events"));
  const evs = snap.docs.map((d) => toDoc<DanEvent>(d));
  return evs.sort((a, b) => (b.date?.seconds ?? 0) - (a.date?.seconds ?? 0));
}

/** False for a hidden test event: it never appears in public event lists. */
export const isListedEvent = (e: { hidden?: boolean }) => e.hidden !== true;

export async function getActiveEvents(): Promise<DanEvent[]> {
  const snap = await getDocs(
    query(collection(db, "events"), where("status", "==", "active")),
  );
  const evs = snap.docs.map((d) => toDoc<DanEvent>(d)).filter(isListedEvent);
  return evs.sort((a, b) => (a.date?.seconds ?? 0) - (b.date?.seconds ?? 0));
}

export async function getPastEvents(): Promise<DanEvent[]> {
  const snap = await getDocs(
    query(collection(db, "events"), where("isPast", "==", true)),
  );
  const evs = snap.docs.map((d) => toDoc<DanEvent>(d)).filter(isListedEvent);
  return evs.sort((a, b) => (b.date?.seconds ?? 0) - (a.date?.seconds ?? 0));
}

/** Real-time: active events (public home + event pages). Hidden test events are left out. */
export const subscribeActiveEvents = createSubscription<DanEvent>(
  "events",
  [where("status", "==", "active")],
  (evs) => evs.filter(isListedEvent).sort((a, b) => (a.date?.seconds ?? 0) - (b.date?.seconds ?? 0)),
);

/** Real-time: past events (public event page). Hidden test events are left out. */
export const subscribePastEvents = createSubscription<DanEvent>(
  "events",
  [where("isPast", "==", true)],
  (evs) => evs.filter(isListedEvent).sort((a, b) => (b.date?.seconds ?? 0) - (a.date?.seconds ?? 0)),
);

/** Rebuilds server-rendered events (plain timestamps) into DanEvent with real Timestamps. */
export function hydrateEvents(events: SerializedEvent[]): DanEvent[] {
  const ts = (t: { seconds: number; nanoseconds: number } | null | undefined) =>
    t ? new Timestamp(t.seconds, t.nanoseconds) : undefined;
  return events.map((e) => ({ ...e, date: ts(e.date)!, createdAt: ts(e.createdAt) }));
}

/** Rebuilds server-rendered gallery items (plain timestamps) into DanGalleryItem. */
export function hydrateGallery(items: SerializedGalleryItem[]): DanGalleryItem[] {
  return items.map((g) => ({
    ...g,
    createdAt: g.createdAt ? new Timestamp(g.createdAt.seconds, g.createdAt.nanoseconds) : undefined,
  }));
}

export async function getEventById(id: string): Promise<DanEvent | null> {
  const snap = await getDoc(doc(db, "events", id));
  if (!snap.exists()) return null;
  return toDoc<DanEvent>(snap);
}

export async function createEvent(
  data: Omit<DanEvent, "id" | "createdAt" | "soldTickets">,
): Promise<string> {
  const ref = await addDoc(collection(db, "events"), {
    ...data,
    soldTickets: 0,
    createdAt: serverTimestamp(),
  });
  refreshPublicPages("events");
  return ref.id;
}

export async function updateEvent(
  id: string,
  data: Partial<DanEvent>,
): Promise<void> {
  // updateDoc only touches the keys it's given, so an empty externalTicketUrl
  // must be turned into deleteField() — otherwise a cleared link stays stored.
  const { externalTicketUrl, ...rest } = data;
  await updateDoc(doc(db, "events", id), {
    ...rest,
    ...(externalTicketUrl !== undefined && {
      externalTicketUrl: externalTicketUrl || deleteField(),
    }),
  });
  clearCache("dan_active_events");
  clearCache("dan_past_events");
  refreshPublicPages("events");
}

/* ═══════════════════════════════════════════════
   Tickets
   Document ID = Paystack reference. Tickets are created and marked
   paid server-side only (lib/payments.ts, Admin SDK).
═══════════════════════════════════════════════ */
export async function getTicketsByEvent(eventId: string): Promise<DanTicket[]> {
  const snap = await getDocs(
    query(collection(db, "tickets"), where("eventId", "==", eventId)),
  );
  const txs = snap.docs.map((d) => toDoc<DanTicket>(d));
  return txs
    .filter((t) => t.status === "paid" || t.status === "confirmed")
    .sort(
      (a, b) => (b.purchasedAt?.seconds ?? 0) - (a.purchasedAt?.seconds ?? 0),
    );
}

/**
 * Every ticket, newest first. Used for the Dashboard and Events page totals and
 * "Export All Data", so it must NOT be capped: a limit here silently drops older
 * sales from the counts and revenue (it once showed 67 sold where the event had 124).
 */
export async function getAllTickets(): Promise<DanTicket[]> {
  const snap = await getDocs(query(collection(db, "tickets"), orderBy("purchasedAt", "desc")));
  return snap.docs.map((d) => toDoc<DanTicket>(d));
}

/* ═══════════════════════════════════════════════
   Vendors
═══════════════════════════════════════════════ */
export interface VendorMenuItem {
  name: string;
  price: string;
}

export interface VendorMenuCategory {
  name: string;
  items: VendorMenuItem[];
}

export interface DanVendor {
  id?: string;
  brandName: string;
  brandNameLower?: string; // lowercase copy of brandName — used for case-insensitive dedup
  ownerName: string;
  email: string;
  phone: string;
  instagram?: string;
  /** @deprecated Use categories[] instead. Will be removed after a one-time Firestore migration. */
  category?: string;
  categories?: string[]; // up to 3 food categories
  events?: string[]; // event titles vendor has applied for / served at
  description: string;
  products?: string;
  logoUrl?: string; // brand logo (square/circular, separate from food photos)
  imageUrl: string;
  imageUrls?: string[]; // all images accumulated from re-applications (slideshow)
  status: "pending" | "approved" | "declined";
  published?: boolean; // shown on the public site — only when approved AND published
  package?: VendorPackage; // which approval email / pricing: "standard" (default) or "mini_market"
  declineReason?: string;
  menu?: VendorMenuCategory[]; // structured menu (optional)
  menuImages?: string[]; // menu photos/screenshots, shown as-is (any menu style)
  productImages?: string[]; // optional product photos (added to the card slideshow)
  pinned?: boolean; // admin-pinned: always listed first on the public site
  reapplyCount?: number; // how many times this vendor has re-applied
  previousSnapshot?: {
    // state captured right before the last merge
    description: string;
    products?: string;
    imageUrl?: string;
    categories?: string[];
    status?: string;
  };
  submittedAt?: Timestamp;
  reviewedAt?: Timestamp | null;
}

export async function createVendorApplication(
  data: Omit<DanVendor, "id" | "status" | "submittedAt" | "reviewedAt">,
): Promise<string> {
  const ref = await addDoc(collection(db, "vendors"), {
    ...data,
    brandNameLower: data.brandName.trim().toLowerCase(),
    status: "pending",
    submittedAt: serverTimestamp(),
    reviewedAt: null,
  });
  return ref.id;
}

export async function getVendorByName(
  brandName: string,
): Promise<DanVendor | null> {
  const snap = await getDocs(
    query(collection(db, "vendors"), where("brandName", "==", brandName)),
  );
  if (snap.empty) return null;
  const d = snap.docs[0];
  return toDoc<DanVendor>(d);
}

export async function upsertVendorApplication(
  data: Omit<DanVendor, "id" | "status" | "submittedAt" | "reviewedAt">,
): Promise<{ id: string; isUpdate: boolean }> {
  const brandNameLower = data.brandName.trim().toLowerCase();

  // Case-insensitive dedup: query by brandNameLower, fall back to exact-match.
  // These queries may be denied by Firestore rules (only approved vendors are
  // publicly readable — unapproved docs block the query). If denied, fall
  // through to create a new doc rather than surfacing a permission error.
  let existing: DanVendor | null = null;
  try {
    const lowerSnap = await getDocs(
      query(
        collection(db, "vendors"),
        where("brandNameLower", "==", brandNameLower),
      ),
    );
    existing = lowerSnap.empty
      ? await getVendorByName(data.brandName)
      : toDoc<DanVendor>(lowerSnap.docs[0]);
  } catch {
    // Permission denied — vendor collection not queryable without auth.
    // Skip dedup and fall through to addDoc below.
  }

  if (existing?.id) {
    // Existing vendor — update atomically to prevent partial writes
    const existingRef = doc(db, "vendors", existing.id);
    await runTransaction(db, async (tx) => {
      // Re-read inside transaction to get the latest state
      const snap = await tx.get(existingRef);
      if (!snap.exists()) return; // was deleted between query and transaction — skip
      const current = toDoc<DanVendor>(snap);

      const mergedEvents = Array.from(
        new Set([...(current.events ?? []), ...(data.events ?? [])]),
      );
      const existingCats =
        current.categories ?? (current.category ? [current.category] : []);
      const mergedCats = Array.from(
        new Set([...existingCats, ...(data.categories ?? [])]),
      ).slice(0, 3);

      const existingImages = current.imageUrls?.length
        ? current.imageUrls
        : current.imageUrl
          ? [current.imageUrl]
          : [];
      // Newest photo first, so a re-application's new photo leads the slideshow
      const mergedImages =
        data.imageUrl && !existingImages.includes(data.imageUrl)
          ? [data.imageUrl, ...existingImages]
          : existingImages.length
            ? existingImages
            : [data.imageUrl];

      const previousSnapshot = {
        description: current.description,
        products: current.products,
        imageUrl: current.imageUrl,
        categories: existingCats,
        status: current.status,
      };

      tx.update(existingRef, {
        brandName: data.brandName,
        brandNameLower,
        ownerName: data.ownerName,
        email: data.email,
        phone: data.phone,
        instagram: data.instagram ?? "",
        description: data.description,
        products: data.products,
        imageUrl: data.imageUrl,
        imageUrls: mergedImages,
        logoUrl: data.logoUrl ?? current.logoUrl ?? null,
        categories: mergedCats,
        events: mergedEvents,
        menu: data.menu ?? null,
        // A re-application with new menu pictures replaces the old ones
        menuImages: data.menuImages?.length ? data.menuImages : (current.menuImages ?? []),
        productImages: data.productImages?.length ? data.productImages : (current.productImages ?? []),
        status: "pending",
        declineReason: null,
        reapplyCount: (current.reapplyCount ?? 0) + 1,
        previousSnapshot,
        submittedAt: serverTimestamp(),
      });
    });
    return { id: existing.id, isUpdate: true };
  }

  // New vendor — create fresh doc
  // Firestore v12+ throws on `undefined` field values — omit logoUrl/menu when absent.
  const { logoUrl: _logoUrl, menu: _menu, ...restData } = data;
  const ref = await addDoc(collection(db, "vendors"), {
    ...restData,
    brandNameLower,
    categories: data.categories ?? [],
    events: data.events ?? [],
    imageUrls: data.imageUrl ? [data.imageUrl] : [],
    ...(data.logoUrl ? { logoUrl: data.logoUrl } : {}),
    menu: data.menu ?? null,
    status: "pending",
    submittedAt: serverTimestamp(),
    reviewedAt: null,
  });
  return { id: ref.id, isUpdate: false };
}

export async function getAllVendors(): Promise<DanVendor[]> {
  const snap = await getDocs(collection(db, "vendors"));
  const vendors = snap.docs.map((d) => toDoc<DanVendor>(d));
  return vendors.sort(
    (a, b) => (b.submittedAt?.seconds ?? 0) - (a.submittedAt?.seconds ?? 0),
  );
}

export async function updateVendorStatus(
  id: string,
  status: DanVendor["status"],
  declineReason?: string,
): Promise<void> {
  await updateDoc(doc(db, "vendors", id), {
    status,
    // Any status change takes the vendor off the public site — newly approved
    // vendors stay hidden until an admin publishes them.
    published: false,
    declineReason: declineReason ?? null,
    reviewedAt: serverTimestamp(),
  });
  // Bust the public home page cache so changes show immediately
  clearCache("dan_approved_vendors");
  refreshPublicPages("vendors");
}

/** Show or hide approved vendors on the public site (home + vendors page). */
export async function setVendorsPublished(
  ids: string[],
  published: boolean,
): Promise<void> {
  // Firestore batches are capped at 500 writes
  for (let i = 0; i < ids.length; i += 500) {
    const batch = writeBatch(db);
    ids
      .slice(i, i + 500)
      .forEach((id) => batch.update(doc(db, "vendors", id), { published }));
    await batch.commit();
  }
  clearCache("dan_approved_vendors");
  refreshPublicPages("vendors");
}

/** Save corrected event lists (Admin → Vendors → Fix event names). */
export async function setVendorEvents(
  changes: { id: string; events: string[] }[],
): Promise<void> {
  for (let i = 0; i < changes.length; i += 500) {
    const batch = writeBatch(db);
    changes
      .slice(i, i + 500)
      .forEach((c) => batch.update(doc(db, "vendors", c.id), { events: c.events }));
    await batch.commit();
  }
  clearCache("dan_approved_vendors");
  refreshPublicPages("vendors");
}

export async function createVendorDirect(
  data: Omit<DanVendor, "id" | "submittedAt" | "reviewedAt">,
): Promise<string> {
  const ref = await addDoc(collection(db, "vendors"), {
    ...data,
    brandNameLower: data.brandName.trim().toLowerCase(),
    imageUrls: data.imageUrls?.length
      ? data.imageUrls
      : data.imageUrl
        ? [data.imageUrl]
        : [],
    published: false, // hidden from the public site until an admin publishes it
    submittedAt: serverTimestamp(),
    reviewedAt: null, // not yet reviewed — admin created directly but still needs review
  });
  return ref.id;
}

export async function deleteVendor(id: string): Promise<void> {
  await deleteDoc(doc(db, "vendors", id));
  refreshPublicPages("vendors");
}

export async function updateVendor(
  id: string,
  data: Partial<Omit<DanVendor, "id" | "submittedAt">>,
): Promise<void> {
  await updateDoc(doc(db, "vendors", id), {
    ...data,
    ...(data.brandName
      ? { brandNameLower: data.brandName.trim().toLowerCase() }
      : {}),
  });
  refreshPublicPages("vendors");
}

/**
 * Normalises the legacy `category: string` field to the current `categories: string[]` format.
 * Run a one-time Firestore migration to eliminate this shim:
 *   for each vendor doc: update({ categories: getVendorCategories(data), category: deleteField() })
 */
export function getVendorCategories(v: Pick<DanVendor, "categories" | "category">): string[] {
  return v.categories?.length ? v.categories : v.category ? [v.category] : [];
}

/**
 * The public view of a vendor: business contact (email/phone/Instagram) and
 * menu are public; owner name and review data are not. Vendor docs are
 * admin-only in security rules; the public site gets this shape from
 * GET /api/vendors (Admin SDK + field whitelist).
 */
export type PublicVendor = Pick<DanVendor, "id" | "brandName" | "description" | "imageUrl"> &
  Partial<Pick<DanVendor, "imageUrls" | "logoUrl" | "categories" | "category" | "events" | "products" | "instagram" | "menu" | "menuImages" | "productImages" | "email" | "phone" | "pinned">>;

/**
 * Pictures for a vendor's card/slideshow: food photos, then product photos.
 * Falls back to the logo, then the first menu picture, so a vendor who only
 * uploaded a logo still gets a proper card instead of an empty box.
 */
export function vendorDisplayImages(
  v: Pick<DanVendor, "imageUrl" | "imageUrls" | "productImages" | "logoUrl" | "menuImages">,
): string[] {
  const food = v.imageUrls?.length ? v.imageUrls : v.imageUrl ? [v.imageUrl] : [];
  const all = Array.from(new Set([...food, ...(v.productImages ?? [])].filter(Boolean)));
  if (all.length) return all;
  if (v.logoUrl) return [v.logoUrl];
  return v.menuImages?.length ? [v.menuImages[0]] : [];
}

/** Approved vendors for the public home + vendors pages. */
export async function fetchApprovedVendors(): Promise<PublicVendor[]> {
  const res = await fetch("/api/vendors");
  if (!res.ok) throw new Error(`Failed to load vendors (${res.status})`);
  const { vendors } = (await res.json()) as { vendors: PublicVendor[] };
  return vendors;
}

/* ═══════════════════════════════════════════════
   Testimonials
═══════════════════════════════════════════════ */
export interface DanTestimonial {
  id?: string;
  name: string; // Display name or brand name
  type: "vendor" | "user" | "admin"; // Badge label
  role: string; // "Vendor", "Event Attendee", or custom admin role
  quote: string; // Testimonial text
  eventTitle?: string; // Which event (optional)
  createdBy: "user" | "admin"; // Only admin-created ones can be edited
  approved?: boolean; // false = pending review; true = visible publicly. Older docs without the field are treated as approved.
  submittedAt?: Timestamp;
}

export async function createTestimonial(
  data: Omit<DanTestimonial, "id" | "submittedAt" | "approved">,
): Promise<string> {
  const ref = await addDoc(collection(db, "testimonials"), {
    ...data,
    // Admin-created posts go live immediately; user submissions need approval
    approved: data.createdBy === "admin",
    submittedAt: serverTimestamp(),
  });
  return ref.id;
}

export async function approveTestimonial(id: string): Promise<void> {
  await updateDoc(doc(db, "testimonials", id), { approved: true });
}

export async function updateTestimonial(
  id: string,
  data: Partial<
    Pick<DanTestimonial, "name" | "role" | "quote" | "eventTitle" | "type">
  >,
): Promise<void> {
  await updateDoc(doc(db, "testimonials", id), data);
}

export async function deleteTestimonial(id: string): Promise<void> {
  await deleteDoc(doc(db, "testimonials", id));
}

export async function getAllTestimonials(): Promise<DanTestimonial[]> {
  const snap = await getDocs(
    query(collection(db, "testimonials"), orderBy("submittedAt", "desc")),
  );
  return snap.docs.map((d) => toDoc<DanTestimonial>(d));
}

/** Real-time listener — returns an unsubscribe function. */
export const subscribeToTestimonials = createSubscription<DanTestimonial>(
  "testimonials",
  [orderBy("submittedAt", "desc")],
);

/* ═══════════════════════════════════════════════
   Gallery Items
═══════════════════════════════════════════════ */
export interface DanGalleryItem {
  src: string | StaticImport;
  url: string;
  id?: string;
  eventId: string;
  eventTitle: string;
  type: "photo" | "video";
  caption: string;
  createdAt?: Timestamp;
  /** Pre-made WebP sizes (lib/galleryImages.ts) — shown instead of Vercel-optimized images */
  optimized?: GalleryVariants;
}

export async function getAllGalleryItems(): Promise<DanGalleryItem[]> {
  const snap = await getDocs(
    query(collection(db, "gallery"), orderBy("createdAt", "desc")),
  );
  return snap.docs.map((d) => toDoc<DanGalleryItem>(d));
}

export async function getGalleryItemsByEvent(
  eventId: string,
): Promise<DanGalleryItem[]> {
  const snap = await getDocs(
    query(
      collection(db, "gallery"),
      where("eventId", "==", eventId),
      orderBy("createdAt", "desc"),
    ),
  );
  return snap.docs.map((d) => toDoc<DanGalleryItem>(d));
}

export async function createGalleryItem(
  data: Omit<DanGalleryItem, "id" | "createdAt">,
): Promise<string> {
  const ref = await addDoc(collection(db, "gallery"), {
    ...data,
    createdAt: serverTimestamp(),
  });
  clearCache("dan_gallery");
  refreshPublicPages("gallery");
  return ref.id;
}

export async function deleteGalleryItem(id: string): Promise<void> {
  await deleteDoc(doc(db, "gallery", id));
  clearCache("dan_gallery");
  refreshPublicPages("gallery");
}

/** Real-time: all gallery items (public gallery + home page). */
export const subscribeGalleryItems = createSubscription<DanGalleryItem>(
  "gallery",
  [orderBy("createdAt", "desc")],
);

/* ═══════════════════════════════════════════════
   Products (Merch Shop)
═══════════════════════════════════════════════ */
export interface DanProduct {
  id?: string;
  name: string;
  price: number; // Naira
  category: string; // tshirts | hoodies | caps | bags | stickers | limited
  description: string;
  imageUrl: string;
  accent: string; // hex color e.g. "#FFFF00"
  limited: boolean;
  soldCount: number; // Hot Pick = highest soldCount > 0
  stock: number; // -1 = unlimited
  active?: boolean; // undefined/true = on shelf; false = hidden from public shop
  createdAt?: Timestamp;
}

export async function getAllProducts(): Promise<DanProduct[]> {
  const snap = await getDocs(
    query(collection(db, "products"), orderBy("createdAt", "desc")),
  );
  return snap.docs.map((d) => toDoc<DanProduct>(d));
}

export async function createProduct(
  data: Omit<DanProduct, "id" | "createdAt">,
): Promise<string> {
  const ref = await addDoc(collection(db, "products"), {
    ...data,
    soldCount: 0,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export async function updateProduct(
  id: string,
  data: Partial<DanProduct>,
): Promise<void> {
  await updateDoc(doc(db, "products", id), data);
}

/** Restores availability by decrementing soldCount for each item in a returned order.
 *  `stock` (total capacity) is intentionally left unchanged — only soldCount changes. */
export async function restockReturnedOrder(
  items: { productId: string; qty: number }[],
): Promise<void> {
  await Promise.all(
    items.map(({ productId, qty }) =>
      runTransaction(db, async (tx) => {
        const ref = doc(db, "products", productId);
        const snap = await tx.get(ref);
        if (!snap.exists()) return;
        const data = snap.data();
        tx.update(ref, {
          soldCount: Math.max(0, (data.soldCount ?? 0) - qty),
        });
      }),
    ),
  );
  clearCache("dan_products");
}

/** Re-applies soldCount when a returned order is undone (i.e. status reverts from "returned").
 *  Increments soldCount by qty — the mirror of restockReturnedOrder. */
export async function reapplyOrderSoldCount(
  items: { productId: string; qty: number }[],
): Promise<void> {
  await Promise.all(
    items.map(({ productId, qty }) =>
      runTransaction(db, async (tx) => {
        const ref = doc(db, "products", productId);
        const snap = await tx.get(ref);
        if (!snap.exists()) return;
        const data = snap.data();
        tx.update(ref, {
          soldCount: (data.soldCount ?? 0) + qty,
        });
      }),
    ),
  );
  clearCache("dan_products");
}

/* ═══════════════════════════════════════════════
   Merch Orders
═══════════════════════════════════════════════ */
export type DanDeliveryStatus =
  | "pending"
  | "dispatched"
  | "delivered"
  | "returned";

export interface DanMerchOrder {
  id?: string;
  reference: string;
  name: string;
  email: string;
  phone: string;
  address?: {
    street: string;
    city: string;
    state: string;
  };
  items: {
    productId: string;
    productName: string;
    price: number;
    qty: number;
  }[];
  total: number; // in Naira
  status: "pending" | "paid";
  deliveryStatus: DanDeliveryStatus;
  statusNote?: string; // latest note (kept for quick display)
  statusHistory?: {
    status: DanDeliveryStatus;
    note: string;
    changedAt: number;
  }[];
  createdAt?: Timestamp;
}

export async function getMerchOrder(
  reference: string,
): Promise<DanMerchOrder | null> {
  const snap = await getDoc(doc(db, "merch_orders", reference));
  if (!snap.exists()) return null;
  return toDoc<DanMerchOrder>(snap);
}

export async function getAllMerchOrders(): Promise<DanMerchOrder[]> {
  const snap = await getDocs(
    query(collection(db, "merch_orders"), orderBy("createdAt", "desc")),
  );
  return snap.docs.map((d) => toDoc<DanMerchOrder>(d));
}

export async function updateMerchOrderDelivery(
  id: string,
  deliveryStatus: DanMerchOrder["deliveryStatus"],
  note?: string,
): Promise<void> {
  await updateDoc(doc(db, "merch_orders", id), {
    deliveryStatus,
    statusNote: note ?? null,
    // Append every status change to the audit trail
    statusHistory: arrayUnion({
      status: deliveryStatus,
      note: note ?? "",
      changedAt: Date.now(),
    }),
  });
}

export async function deleteMerchOrder(id: string): Promise<void> {
  await deleteDoc(doc(db, "merch_orders", id));
}

/** Real-time: all merch orders (admin orders page). */
export const subscribeMerchOrders = createSubscription<DanMerchOrder>(
  "merch_orders",
  [orderBy("createdAt", "desc")],
);

/** Real-time: all products (public shop page). */
export const subscribeAllProducts = createSubscription<DanProduct>("products", [
  orderBy("createdAt", "desc"),
]);

/* ═══════════════════════════════════════════════
   Admin Activity Logs
═══════════════════════════════════════════════ */

export interface DanAdminLog {
  id?: string;
  adminEmail: string;
  adminName: string;
  action: string; // e.g. "LOGIN", "CREATE_EVENT", "APPROVE_VENDOR"
  details: string; // human-readable description
  entityType?: string; // "event" | "vendor" | "product" | "order" | "gallery" | "testimonial" | "ticket"
  entityId?: string;
  entityName?: string;
  /** Before → after values for edits (lib/logChanges.ts) */
  changes?: { field: string; before: string | null; after: string | null }[];
  timestamp: Timestamp;
}

export async function createAdminLog(
  data: Omit<DanAdminLog, "id" | "timestamp">,
): Promise<void> {
  await addDoc(collection(db, "admin_logs"), {
    ...data,
    timestamp: serverTimestamp(),
  });
}

export async function getAdminLogs(limitCount = 200): Promise<DanAdminLog[]> {
  const q = query(
    collection(db, "admin_logs"),
    orderBy("timestamp", "desc"),
    limit(limitCount),
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => toDoc<DanAdminLog>(d));
}

export const subscribeAdminLogs = createSubscription<DanAdminLog>(
  "admin_logs",
  [orderBy("timestamp", "desc"), limit(300)],
);

/** Deletes all admin_logs older than 30 days in a single batch. */
export async function deleteOldAdminLogs(): Promise<void> {
  const cutoff = Timestamp.fromDate(new Date(Date.now() - ADMIN_LOG_RETENTION_MS));
  const snap = await getDocs(
    query(collection(db, "admin_logs"), where("timestamp", "<", cutoff)),
  );
  if (snap.empty) return;
  const batch = writeBatch(db);
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}

/* ═══════════════════════════════════════════════
   Deleted Events Archive
   Soft-delete: saves a full snapshot to deleted_events
   before removing from events. Tickets stay intact.
═══════════════════════════════════════════════ */

export interface DanDeletedEvent extends DanEvent {
  deletedAt: Timestamp;
  deletedBy: string; // admin email
  deletedByName: string;
  snapshotTicketsSold: number;
  snapshotRevenue: number; // in Naira at time of deletion
}

export async function archiveAndDeleteEvent(
  event: DanEvent,
  soldTickets: number,
  revenue: number,
  adminEmail: string,
  adminName: string,
): Promise<void> {
  // Save full snapshot to deleted_events using the event's own ID as document key
  await setDoc(doc(db, "deleted_events", event.id!), {
    ...event,
    deletedAt: serverTimestamp(),
    deletedBy: adminEmail,
    deletedByName: adminName,
    snapshotTicketsSold: soldTickets,
    snapshotRevenue: revenue,
  });
  // Remove from live events
  await deleteDoc(doc(db, "events", event.id!));
  clearCache("dan_active_events");
  clearCache("dan_past_events");
  refreshPublicPages("events");
}

export async function permanentlyDeleteArchivedEvent(
  id: string,
): Promise<void> {
  await deleteDoc(doc(db, "deleted_events", id));
}

export const subscribeDeletedEvents = createSubscription<DanDeletedEvent>(
  "deleted_events",
  [orderBy("deletedAt", "desc")],
);

/* ═══════════════════════════════════════════════
   Deleted Products Archive
═══════════════════════════════════════════════ */

export interface DanDeletedProduct extends DanProduct {
  deletedAt: Timestamp;
  deletedBy: string;
  deletedByName: string;
}

export async function archiveAndDeleteProduct(
  product: DanProduct,
  adminEmail: string,
  adminName: string,
): Promise<void> {
  // Save full snapshot to deleted_products using the product's own ID as document key
  await setDoc(doc(db, "deleted_products", product.id!), {
    ...product,
    deletedAt: serverTimestamp(),
    deletedBy: adminEmail,
    deletedByName: adminName,
  });
  await deleteDoc(doc(db, "products", product.id!));
  clearCache("dan_products");
}

export async function permanentlyDeleteArchivedProduct(
  id: string,
): Promise<void> {
  await deleteDoc(doc(db, "deleted_products", id));
}

export const subscribeDeletedProducts = createSubscription<DanDeletedProduct>(
  "deleted_products",
  [orderBy("deletedAt", "desc")],
);
