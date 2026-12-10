/**
 * Ticket scanner accounts + gate check-in (server-only, Firebase Admin SDK).
 *
 * Staff who scan tickets at the gate don't get admin accounts. An admin adds
 * them by name and gets a one-time code; the code is exchanged once on /scan
 * for a session cookie. Logging out (or an admin issuing a new code / revoking)
 * ends that session for good — the person then needs a new code.
 *
 * Firestore:
 *   scanners/{id}            account + running scan counts (admins get an
 *                            `admin_<email>` doc the first time they scan)
 *   scanner_codes/{hmac}     lookup from an unused code's hash to its scanner
 * Neither collection has client rules, so only this server code can touch them.
 *
 * Cookie `dan_scanner` = `scannerId:sessionId:expiry:hmac` (see lib/session.ts).
 *
 * Override: admins can always "Admit anyway" (let one person in outside their
 * tier's entry time) and extend a tier's entry time for everyone at the gate.
 * An admin can also give that power to ONE gate agent (`canOverride`); giving
 * it to someone takes it from whoever had it.
 */

import crypto from "crypto";
import type { NextRequest } from "next/server";
import { AggregateField, FieldValue, type Timestamp, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin";
import { adminNameFor, getAdminEmail, hmacHex, verifyHmacHex } from "./session";
import type { DanEvent, DanTicket } from "./firestore";
import {
  MAX_GATE_EXTENSION_MINUTES,
  checkEntry,
  clampMinutes,
  entryLabel,
  entryWindow,
  hasEntryWindow,
  timestampMillis,
  type GateExtension,
  eventDayIssue,
  type EventDayIssue,
} from "./entryWindow";
import { isStaffPass } from "./staffPassRules";
import { blocksEntry } from "./disputes";

export const SCANNER_COOKIE = "dan_scanner";
export const SCANNER_SESSION_MAX_AGE = 60 * 60 * 24; // 24 hours in seconds

export type ScanActor = { id: string; name: string; kind: "staff" | "admin" };

type ScannerDoc = {
  kind: "staff" | "admin";
  name: string;
  email?: string; // admins only
  createdBy?: string;
  createdAt?: Timestamp;
  codeHash: string | null; // set while an unused code exists
  codeIssuedAt?: Timestamp | null;
  sessionId: string | null; // set while logged in
  sessionStartedAt?: Timestamp | null;
  loggedOutAt?: Timestamp | null;
  revoked: boolean;
  newCodeRequestedAt?: Timestamp | null;
  scanCount?: number; // tickets confirmed
  admittedCount?: number; // people admitted (sum of ticket quantities)
  /** The same two counts per event (event id → counts), from Dec 2026 on. Test tickets aren't counted. */
  eventCounts?: Record<string, { scans?: number; admitted?: number }>;
  lastScanAt?: Timestamp | null;
  canOverride?: boolean; // staff only: the one gate agent who may override (see top of file)
  /** The session in which the agent last accepted the gate rules (lib/gateRules.ts); each login asks again */
  rulesAcceptedSessionId?: string | null;
  rulesAcceptedAt?: Timestamp | null;
  /** Changes whenever one of this agent's gate reports changes (lib/gateReports.ts) */
  reportsVersion?: string;
  /** Phones that get report alerts while logged in (lib/scanPush.ts), keyed by a hash of the endpoint */
  pushSubs?: Record<string, { endpoint: string; keys: { p256dh: string; auth: string }; at: number }>;
};

/** What the admin page sees — no hashes or session ids. Times are epoch ms. */
export type ScannerSummary = {
  id: string;
  kind: "staff" | "admin";
  name: string;
  /** Admins: always. Staff: true for at most one agent. */
  canOverride: boolean;
  status: "code_issued" | "logged_in" | "logged_out" | "revoked";
  /** All-time counts */
  scanCount: number;
  admittedCount: number;
  /** Counts per event id (the Scan page shows the current event's) */
  eventCounts: Record<string, { scans: number; admitted: number }>;
  lastScanAt: number | null;
  createdAt: number | null;
  newCodeRequestedAt: number | null;
};

const scanners = () => adminDb().collection("scanners");
const codes = () => adminDb().collection("scanner_codes");
const millis = (t: Timestamp | null | undefined) => (t ? t.toMillis() : null);

/* ── One-time codes ──────────────────────────────────────────────────────── */

// No 0/O, 1/I/L — codes get read out loud and typed on phones
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** A fresh code like "K7M2-X9QP" (31^8 ≈ 850 billion possibilities). */
export function generateCode(): string {
  const chars = Array.from(crypto.randomBytes(8), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

/** Uppercases and strips spaces/dashes so "k7m2 x9qp" matches "K7M2-X9QP". */
export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

async function codeHash(code: string): Promise<string> {
  const hash = await hmacHex(`scanner-code:${normalizeCode(code)}`);
  if (!hash) throw new Error("SESSION_SECRET is not set");
  return hash;
}

const randomId = () => crypto.randomBytes(12).toString("hex");

/* ── Admin: manage accounts ──────────────────────────────────────────────── */

/** Staff accounts that hold override (normally 0 or 1). Read inside a transaction. */
async function overrideHolders(tx: Transaction) {
  const snap = await tx.get(scanners().where("canOverride", "==", true));
  return snap.docs;
}

/**
 * Adds a scanner account and returns its one-time code (shown to the admin
 * once). `canOverride` makes them the gate agent with override, taking it from
 * whoever had it.
 */
export async function createScanner(
  name: string,
  createdBy: string,
  canOverride = false,
): Promise<{ id: string; code: string; overrideTakenFrom: string[] }> {
  const id = randomId();
  const code = generateCode();
  const hash = await codeHash(code);
  const overrideTakenFrom: string[] = [];
  await adminDb().runTransaction(async (tx) => {
    overrideTakenFrom.length = 0; // transactions can re-run
    const holders = canOverride ? await overrideHolders(tx) : [];
    for (const h of holders) {
      tx.update(h.ref, { canOverride: false });
      overrideTakenFrom.push(String(h.get("name") ?? ""));
    }
    tx.set(codes().doc(hash), { scannerId: id, createdAt: FieldValue.serverTimestamp() });
    tx.set(scanners().doc(id), {
      kind: "staff",
      name,
      createdBy,
      createdAt: FieldValue.serverTimestamp(),
      codeHash: hash,
      codeIssuedAt: FieldValue.serverTimestamp(),
      sessionId: null,
      revoked: false,
      newCodeRequestedAt: null,
      scanCount: 0,
      admittedCount: 0,
      lastScanAt: null,
      canOverride,
    });
  });
  return { id, code, overrideTakenFrom };
}

/**
 * Gives override to this gate agent (taking it from anyone else who has it),
 * or takes it away. Revoked accounts can't be given it.
 * Returns null if there's no such agent, else the names it was taken from.
 */
export async function setScannerOverride(id: string, on: boolean): Promise<{ takenFrom: string[] } | "revoked" | null> {
  return adminDb().runTransaction(async (tx) => {
    const ref = scanners().doc(id);
    const snap = await tx.get(ref);
    const s = snap.data() as ScannerDoc | undefined;
    if (!s || s.kind !== "staff") return null;
    if (!on) {
      tx.update(ref, { canOverride: false });
      return { takenFrom: [] };
    }
    if (s.revoked) return "revoked" as const;
    const others = (await overrideHolders(tx)).filter((h) => h.id !== id);
    for (const h of others) tx.update(h.ref, { canOverride: false });
    tx.update(ref, { canOverride: true });
    return { takenFrom: others.map((h) => String(h.get("name") ?? "")) };
  });
}

/**
 * Issues a new one-time code. Any old unused code stops working and any
 * logged-in session is signed out. Also un-revokes the account.
 */
export async function issueNewCode(id: string): Promise<{ code: string } | null> {
  const code = generateCode();
  const hash = await codeHash(code);
  const ok = await adminDb().runTransaction(async (tx) => {
    const ref = scanners().doc(id);
    const snap = await tx.get(ref);
    const s = snap.data() as ScannerDoc | undefined;
    if (!s || s.kind !== "staff") return false;
    if (s.codeHash) tx.delete(codes().doc(s.codeHash));
    tx.set(codes().doc(hash), { scannerId: id, createdAt: FieldValue.serverTimestamp() });
    tx.update(ref, {
      codeHash: hash,
      codeIssuedAt: FieldValue.serverTimestamp(),
      sessionId: null,
      revoked: false,
      newCodeRequestedAt: null,
    });
    return true;
  });
  return ok ? { code } : null;
}

/** Signs the account out, cancels any unused code and removes override. Scan history is kept. */
export async function revokeScanner(id: string): Promise<boolean> {
  return adminDb().runTransaction(async (tx) => {
    const ref = scanners().doc(id);
    const snap = await tx.get(ref);
    const s = snap.data() as ScannerDoc | undefined;
    if (!s || s.kind !== "staff") return false;
    if (s.codeHash) tx.delete(codes().doc(s.codeHash));
    // Cut off: the phone (maybe lost or stolen) also stops getting report alerts (lib/scanPush.ts)
    tx.update(ref, { codeHash: null, sessionId: null, revoked: true, newCodeRequestedAt: null, canOverride: false, pushSubs: FieldValue.delete() });
    return true;
  });
}

/**
 * Removes a gate agent from the system: their account, any unused code and
 * their session (they're signed out at once). The audit trail stays: every
 * ticket they let in keeps their name in `confirmedBy`, and the admin page
 * writes the removal, with their totals, to the activity log.
 * Returns what they did, for that log entry; null if there's no such agent.
 */
export async function deleteScanner(id: string): Promise<{ name: string; scanCount: number; admittedCount: number } | null> {
  return adminDb().runTransaction(async (tx) => {
    const ref = scanners().doc(id);
    const snap = await tx.get(ref);
    const s = snap.data() as ScannerDoc | undefined;
    if (!s || s.kind !== "staff") return null;
    if (s.codeHash) tx.delete(codes().doc(s.codeHash));
    tx.delete(ref);
    return { name: s.name, scanCount: s.scanCount ?? 0, admittedCount: s.admittedCount ?? 0 };
  });
}

/**
 * The night is over (the daily job, 06:00 Lagos the morning after): signs every
 * gate agent out and cancels any unused code, so nobody can scan after the
 * event. Accounts, override and scan history stay; agents get a new code for
 * the next event. Written to the activity log with the events that ended.
 */
export async function endGateShift(endedEvents: string[]): Promise<{ loggedOut: number; codesCancelled: number }> {
  const db = adminDb();
  const snap = await scanners().where("kind", "==", "staff").get();
  const batch = db.batch();
  let loggedOut = 0;
  let codesCancelled = 0;
  for (const d of snap.docs) {
    const s = d.data() as ScannerDoc;
    if (!s.sessionId && !s.codeHash) continue;
    if (s.sessionId) loggedOut++;
    if (s.codeHash) {
      codesCancelled++;
      batch.delete(codes().doc(s.codeHash));
    }
    batch.update(d.ref, { sessionId: null, codeHash: null, newCodeRequestedAt: null, loggedOutAt: FieldValue.serverTimestamp(), pushSubs: FieldValue.delete() });
  }
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  batch.set(db.collection("admin_logs").doc(), {
    adminEmail: "system",
    adminName: "Automatic",
    action: "GATE_SHIFT_ENDED",
    details: `${endedEvents.join(", ")} ended at 6 AM: ${plural(loggedOut, "gate agent")} logged out, ${plural(codesCancelled, "unused code")} cancelled`,
    entityType: "event",
    entityName: endedEvents.join(", "),
    timestamp: FieldValue.serverTimestamp(),
  });
  await batch.commit();
  return { loggedOut, codesCancelled };
}

export async function listScanners(): Promise<ScannerSummary[]> {
  const snap = await scanners().get();
  return snap.docs
    .map((d) => {
      const s = d.data() as ScannerDoc;
      const status: ScannerSummary["status"] =
        s.kind === "admin"
          ? "logged_in"
          : s.revoked
            ? "revoked"
            : s.sessionId
              ? "logged_in"
              : s.codeHash
                ? "code_issued"
                : "logged_out";
      return {
        id: d.id,
        kind: s.kind,
        name: s.name,
        canOverride: s.kind === "admin" || s.canOverride === true,
        status,
        scanCount: s.scanCount ?? 0,
        admittedCount: s.admittedCount ?? 0,
        eventCounts: Object.fromEntries(
          Object.entries(s.eventCounts ?? {}).map(([id, c]) => [id, { scans: c?.scans ?? 0, admitted: c?.admitted ?? 0 }]),
        ),
        lastScanAt: millis(s.lastScanAt),
        createdAt: millis(s.createdAt),
        newCodeRequestedAt: millis(s.newCodeRequestedAt),
      };
    })
    .sort((a, b) => b.scanCount - a.scanCount || (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

export type CheckinProgress = {
  eventId: string;
  eventTitle: string;
  ticketsCheckedIn: number;
  ticketsSold: number; // paid + checked in
  peopleCheckedIn: number;
  peopleSold: number;
};

/** The event the gate is checking in for: the next active one (still "upcoming" on the night itself). */
export async function currentGateEvent(): Promise<{ id: string; title: string } | null> {
  const events = await adminDb().collection("events").where("status", "==", "active").get();
  const now = Date.now();
  const next = events.docs
    .map((d) => ({ id: d.id, title: d.get("title") as string, at: millis(d.get("date")) ?? 0, past: d.get("isPast") === true }))
    .filter((e) => !e.past && e.at >= now - 24 * 60 * 60 * 1000)
    .sort((a, b) => a.at - b.at)[0];
  return next ? { id: next.id, title: next.title } : null;
}

/**
 * Check-in progress for one event. Uses count/sum aggregations, so it reads no
 * ticket documents — this needs the composite index tickets (eventId, status,
 * quantity) in firestore.indexes.json.
 */
export async function getCheckinProgress(next: { id: string; title: string }): Promise<CheckinProgress> {
  const db = adminDb();
  const totals = async (status: "paid" | "confirmed") => {
    const snap = await db
      .collection("tickets")
      .where("eventId", "==", next.id)
      .where("status", "==", status)
      .aggregate({ tickets: AggregateField.count(), people: AggregateField.sum("quantity") })
      .get();
    const { tickets, people } = snap.data();
    return { tickets: tickets ?? 0, people: people ?? 0 };
  };
  const [paid, confirmed] = await Promise.all([totals("paid"), totals("confirmed")]);
  return {
    eventId: next.id,
    eventTitle: next.title,
    ticketsCheckedIn: confirmed.tickets,
    ticketsSold: paid.tickets + confirmed.tickets,
    peopleCheckedIn: confirmed.people,
    peopleSold: paid.people + confirmed.people,
  };
}

/**
 * What the admin gate screen shows: the event the gate is on, its check-in
 * progress, and whether either couldn't be loaded ("event" = couldn't tell
 * which event is next; "counts" = the event is known but its totals failed),
 * so a failure is never shown as "no upcoming event".
 */
export type GateInfo = {
  event: { id: string; title: string } | null;
  progress: CheckinProgress | null;
  failed: "event" | "counts" | null;
};

export async function getGateInfo(): Promise<GateInfo> {
  let event: { id: string; title: string } | null;
  try {
    event = await currentGateEvent();
  } catch (err) {
    console.error("[scanners] couldn't find the current gate event:", err);
    return { event: null, progress: null, failed: "event" };
  }
  if (!event) return { event: null, progress: null, failed: null };
  try {
    return { event, progress: await getCheckinProgress(event), failed: null };
  } catch (err) {
    console.error("[scanners] check-in totals failed:", err);
    return { event, progress: null, failed: "counts" };
  }
}

/* ── Staff: log in / out ─────────────────────────────────────────────────── */

/** Exchanges a one-time code for a session. Null if the code is wrong or already used. */
export async function redeemCode(code: string): Promise<{ scannerId: string; sessionId: string; name: string } | null> {
  if (normalizeCode(code).length !== 8) return null;
  const hash = await codeHash(code);
  const sessionId = randomId();
  return adminDb().runTransaction(async (tx) => {
    const codeRef = codes().doc(hash);
    const codeSnap = await tx.get(codeRef);
    const scannerId = codeSnap.data()?.scannerId as string | undefined;
    if (!scannerId) return null;
    const ref = scanners().doc(scannerId);
    const snap = await tx.get(ref);
    const s = snap.data() as ScannerDoc | undefined;
    // The code doc is deleted here, so the same code can never be used twice
    tx.delete(codeRef);
    if (!s || s.revoked || s.codeHash !== hash) return null;
    tx.update(ref, {
      codeHash: null,
      sessionId,
      sessionStartedAt: FieldValue.serverTimestamp(),
      newCodeRequestedAt: null,
    });
    return { scannerId, sessionId, name: s.name };
  });
}

export async function createScannerSessionValue(scannerId: string, sessionId: string): Promise<string> {
  const expiry = Math.floor(Date.now() / 1000) + SCANNER_SESSION_MAX_AGE;
  const payload = `${scannerId}:${sessionId}:${expiry}`;
  return `${payload}:${await hmacHex(`scanner:${payload}`)}`;
}

/** Checks the cookie's signature and expiry only (no database read). */
export async function parseScannerSessionValue(
  value: string | undefined,
): Promise<{ scannerId: string; sessionId: string } | null> {
  const parts = value?.split(":") ?? [];
  if (parts.length !== 4) return null;
  const [scannerId, sessionId, expiryStr, signature] = parts;
  const expiry = Number(expiryStr);
  if (!expiry || Date.now() / 1000 > expiry) return null;
  if (!(await verifyHmacHex(`scanner:${scannerId}:${sessionId}:${expiryStr}`, signature))) return null;
  return { scannerId, sessionId };
}

/**
 * The scanner behind this cookie, if its session is still the live one —
 * logging out, a new code or a revoke all end it immediately.
 */
export async function getScannerFromCookie(
  value: string | undefined,
): Promise<
  | (ScanActor & {
      scanCount: number;
      admittedCount: number;
      eventCounts: ScannerDoc["eventCounts"];
      canOverride: boolean;
      rulesAccepted: boolean;
      reportsVersion: string;
    })
  | null
> {
  const parsed = await parseScannerSessionValue(value);
  if (!parsed) return null;
  const snap = await scanners().doc(parsed.scannerId).get();
  const s = snap.data() as ScannerDoc | undefined;
  if (!s || s.kind !== "staff" || s.revoked || s.sessionId !== parsed.sessionId) return null;
  return {
    id: parsed.scannerId,
    name: s.name,
    kind: "staff",
    scanCount: s.scanCount ?? 0,
    admittedCount: s.admittedCount ?? 0,
    eventCounts: s.eventCounts ?? {},
    canOverride: s.canOverride === true,
    rulesAccepted: !!s.rulesAcceptedSessionId && s.rulesAcceptedSessionId === parsed.sessionId,
    reportsVersion: s.reportsVersion ?? "",
  };
}

/**
 * Records that the agent behind this cookie has read and accepted the gate
 * rules, for this login only. False if the session is no longer the live one.
 */
export async function acceptGateRules(value: string | undefined): Promise<boolean> {
  const parsed = await parseScannerSessionValue(value);
  if (!parsed) return false;
  return adminDb().runTransaction(async (tx) => {
    const ref = scanners().doc(parsed.scannerId);
    const s = (await tx.get(ref)).data() as ScannerDoc | undefined;
    if (!s || s.kind !== "staff" || s.revoked || s.sessionId !== parsed.sessionId) return false;
    tx.update(ref, { rulesAcceptedSessionId: parsed.sessionId, rulesAcceptedAt: FieldValue.serverTimestamp() });
    return true;
  });
}

/** Ends the session behind this cookie (if it is still the live one). */
export async function endScannerSession(value: string | undefined): Promise<string | null> {
  const parsed = await parseScannerSessionValue(value);
  if (!parsed) return null;
  await adminDb().runTransaction(async (tx) => {
    const ref = scanners().doc(parsed.scannerId);
    const snap = await tx.get(ref);
    if ((snap.data() as ScannerDoc | undefined)?.sessionId === parsed.sessionId) {
      // Logged out: this phone stops getting report alerts (lib/scanPush.ts)
      tx.update(ref, { sessionId: null, loggedOutAt: FieldValue.serverTimestamp(), pushSubs: FieldValue.delete() });
    }
  });
  return parsed.scannerId;
}

/** Flags the account so admins see "new code requested". */
export async function requestNewCode(scannerId: string): Promise<boolean> {
  if (!/^[0-9a-f]{24}$/.test(scannerId)) return false;
  return adminDb().runTransaction(async (tx) => {
    const ref = scanners().doc(scannerId);
    const snap = await tx.get(ref);
    const s = snap.data() as ScannerDoc | undefined;
    if (!s || s.kind !== "staff" || s.revoked) return false;
    tx.update(ref, { newCodeRequestedAt: FieldValue.serverTimestamp() });
    return true;
  });
}

/** Stats doc id for an admin scanning tickets themselves. */
export function adminScannerId(email: string): string {
  return `admin_${email.toLowerCase().replace(/\//g, "_")}`;
}

/**
 * Who is scanning: a signed-in admin (they can always scan and override), else
 * a staff scanner with a live session. Null = not allowed. `canOverride` is
 * kept apart from `actor`, which gets saved on admitted tickets.
 */
export async function getScanActor(
  req: NextRequest,
): Promise<{
  actor: ScanActor;
  canOverride: boolean;
  email?: string;
  scanCount?: number;
  admittedCount?: number;
  eventCounts?: ScannerDoc["eventCounts"];
  /** Staff must accept the gate rules after each login before scanning; admins don't */
  rulesAccepted: boolean;
  /** Staff only: see lib/gateReports.ts. Undefined for admins (their page reads the list) */
  reportsVersion?: string;
} | null> {
  const adminEmail = await getAdminEmail(req);
  if (adminEmail) {
    return {
      actor: { id: adminScannerId(adminEmail), name: adminNameFor(adminEmail) ?? adminEmail, kind: "admin" },
      canOverride: true,
      email: adminEmail,
      rulesAccepted: true,
    };
  }
  const scanner = await getScannerFromCookie(req.cookies.get(SCANNER_COOKIE)?.value);
  if (!scanner) return null;
  const { scanCount, admittedCount, eventCounts, canOverride, rulesAccepted, reportsVersion, ...actor } = scanner;
  return { actor, canOverride, scanCount, admittedCount, eventCounts, rulesAccepted, reportsVersion };
}

/* ── Gate check-in ───────────────────────────────────────────────────────── */

/** The ticket details shown at the gate — no email/phone/amount. */
export type GateTicket = Pick<DanTicket, "reference" | "name" | "eventTitle" | "quantity" | "status"> & {
  ticketType: string | null;
  /** A vendor staff pass: the gate shows "Vendor staff · Brand" and checks the name against ID */
  staffPass?: { brandName: string };
  /** Bought through the door QR on the night (a guest's ticket goes by the buyer's) */
  boughtAtDoor?: boolean;
};

/** For tickets bought together and sent to different emails: e.g. Ada's order, 2 of 3 in. */
export type OrderProgress = { buyer: string; scanned: number; total: number };

/** A ticket's tier entry window, as the gate shows it. */
export type GateEntry = { label: string; startMs: number; endMs: number; opensMs: number };

/** Why a ticket was let in anyway: outside its entry time, or not on its event's day. */
export type EntryOverrideReason = "early" | "late" | "wrong_event";

export type ScanResult =
  | { result: "confirmed"; ticket: GateTicket; order?: OrderProgress; overridden?: EntryOverrideReason; disputeOverridden?: true }
  // Outside the tier's entry window: not admitted (the ticket stays valid). canOverride =
  // this scanner may "Admit anyway" (re-send with override: true).
  | { result: "too_early" | "too_late"; ticket: GateTicket; entry: GateEntry; canOverride: boolean; order?: OrderProgress }
  // Not on its own event's day (lib/entryWindow.ts eventDayIssue): the event is over, is on a
  // later day, or was deleted. eventDateMs = that event's start (null if deleted). Same override rule.
  | { result: "wrong_event"; ticket: GateTicket; issue: EventDayIssue; eventDateMs: number | null; canOverride: boolean; order?: OrderProgress }
  // The buyer disputed the payment with their bank (lib/disputes.ts): "open" = not settled yet,
  // "lost" = the bank reversed it. Not admitted; an override holder may let them in (overrideDispute).
  | { result: "disputed"; ticket: GateTicket; dispute: "open" | "lost"; canOverride: boolean; order?: OrderProgress }
  | { result: "already"; ticket: GateTicket; confirmedBy: string | null; confirmedAt: number | null; order?: OrderProgress }
  | { result: "unpaid"; ticket: GateTicket }
  | { result: "not_found" };

/**
 * Admits a paid ticket and credits the scan to `actor`. A transaction, so two
 * gates scanning the same ticket at once cannot both admit it.
 *
 * If the ticket's tier has an entry window (lib/entryWindow.ts), it's refused
 * before the window opens (start minus the event's grace and any gate
 * extension) and from the end time (plus any gate extension) on. Vendor staff
 * passes skip this check.
 *
 * Every ticket, staff passes included, must also be scanned on its own event's
 * day (eventDayIssue): one for an event that's over, on a later day, or
 * deleted comes back wrong_event. The ticket's event is read here, so this
 * check never depends on a separate "which event is tonight" lookup.
 *
 * A ticket whose payment the buyer disputed with their bank (lib/disputes.ts)
 * comes back disputed; `overrideDispute` lets an override holder admit it,
 * recorded as disputeOverride. It is separate from `override` so each refusal
 * is seen and accepted on its own.
 *
 * `override` admits it anyway — only when the scanner `canOverride` (an admin,
 * or the one gate agent given override) — and the ticket records who did it.
 */
export async function confirmTicketScan(
  reference: string,
  actor: ScanActor,
  actorEmail?: string,
  opts: { override?: boolean; overrideDispute?: boolean; canOverride?: boolean; now?: number } = {},
): Promise<ScanResult> {
  const db = adminDb();
  return db.runTransaction(async (tx) => {
    const ticketRef = db.collection("tickets").doc(reference);
    const snap = await tx.get(ticketRef);
    if (!snap.exists) return { result: "not_found" as const };
    const t = snap.data() as DanTicket & { confirmedBy?: { name?: string } };
    const ticket: GateTicket = {
      reference,
      name: t.name,
      eventTitle: t.eventTitle,
      quantity: t.quantity,
      status: t.status,
      ticketType: t.ticketType ?? null,
      ...(isStaffPass(t) ? { staffPass: { brandName: t.brandName ?? "" } } : {}),
      ...(t.soldAtGate ? { boughtAtDoor: true } : {}),
    };

    // Part of an order split across emails? Read the rest of it (all reads
    // must happen before the transaction's writes).
    let order: OrderProgress | undefined;
    const orderRef = t.parentReference ?? (t.guestReferences?.length ? reference : null);
    if (orderRef) {
      const buyer = orderRef === reference ? t : ((await tx.get(db.collection("tickets").doc(orderRef))).data() as DanTicket | undefined);
      if (buyer) {
        if (buyer.soldAtGate) ticket.boughtAtDoor = true;
        const refs = [orderRef, ...(buyer.guestReferences ?? [])];
        const statuses = await Promise.all(
          refs.map(async (r) => (r === reference ? t.status : ((await tx.get(db.collection("tickets").doc(r))).data() as DanTicket | undefined)?.status)),
        );
        const willAdmit = t.status === "paid" ? 1 : 0; // this scan, if it goes ahead
        order = {
          buyer: buyer.name,
          scanned: statuses.filter((s) => s === "confirmed").length + willAdmit,
          total: refs.length,
        };
      }
    }

    if (t.status === "confirmed") {
      return {
        result: "already" as const,
        ticket,
        confirmedBy: t.confirmedBy?.name ?? null,
        confirmedAt: millis(t.confirmedAt),
        ...(order ? { order } : {}),
      };
    }
    if (t.status !== "paid") return { result: "unpaid" as const, ticket };

    // Payment disputed with the buyer's bank. Its own override flag, so letting a
    // disputed ticket in never also waves through a wrong day or time unseen.
    const disputed = blocksEntry(t.dispute) ? t.dispute.status : null;
    if (disputed && !(opts.overrideDispute && opts.canOverride === true)) {
      return {
        result: "disputed" as const,
        ticket,
        dispute: disputed,
        canOverride: opts.canOverride === true,
        // `order.scanned` counted this ticket as admitted; it wasn't
        ...(order ? { order: { ...order, scanned: order.scanned - 1 } } : {}),
      };
    }

    // The ticket's own event (last read before the writes)
    const now = opts.now ?? Date.now();
    const eventSnap = t.eventId && !t.eventId.includes("/") ? await tx.get(db.collection("events").doc(t.eventId)) : null;
    const event = eventSnap?.exists ? (eventSnap.data() as DanEvent) : null;
    const eventMs = timestampMillis(event?.date);

    // Only on its event's day, staff passes included. An event with no date can't be checked.
    const dayIssue: EventDayIssue | null = !event ? "missing" : eventMs === null ? null : eventDayIssue(now, eventMs);
    let overridden: EntryOverrideReason | undefined;
    if (dayIssue) {
      const canOverride = opts.canOverride === true;
      if (!(opts.override && canOverride)) {
        return {
          result: "wrong_event" as const,
          ticket,
          issue: dayIssue,
          eventDateMs: eventMs,
          canOverride,
          // `order.scanned` counted this ticket as admitted; it wasn't
          ...(order ? { order: { ...order, scanned: order.scanned - 1 } } : {}),
        };
      }
      overridden = "wrong_event";
    }

    // Tier entry window. Vendor staff passes have none, and a ticket let in
    // on another day isn't held to its own event's times.
    const tier = !dayIssue && !isStaffPass(t) ? event?.ticketTypes?.find((tt) => tt.name === t.ticketType) : undefined;
    const window = tier && eventMs !== null ? entryWindow(eventMs, tier, event?.entryGraceMinutes, event?.gateExtensions?.[tier.name]) : null;
    const verdict = window ? checkEntry(now, window) : "ok";
    if (verdict !== "ok" && window && tier) {
      const canOverride = opts.canOverride === true;
      if (!(opts.override && canOverride)) {
        return {
          result: verdict === "early" ? ("too_early" as const) : ("too_late" as const),
          ticket,
          entry: { label: entryLabel(tier) ?? "", ...window },
          canOverride,
          // `order.scanned` counted this ticket as admitted; it wasn't
          ...(order ? { order: { ...order, scanned: order.scanned - 1 } } : {}),
        };
      }
      overridden = verdict;
    }

    tx.update(ticketRef, {
      status: "confirmed",
      confirmedAt: FieldValue.serverTimestamp(),
      confirmedBy: actor,
      ...(disputed ? { disputeOverride: { by: actor.name, at: now, status: disputed } } : {}),
      ...(overridden
        ? {
            entryOverride: {
              reason: overridden,
              by: actor.name,
              at: now,
              ...(overridden === "wrong_event" && dayIssue ? { issue: dayIssue } : {}),
            },
          }
        : {}),
    });
    tx.set(
      db.collection("scanners").doc(actor.id),
      {
        kind: actor.kind,
        name: actor.name,
        ...(actorEmail ? { email: actorEmail } : {}),
        scanCount: FieldValue.increment(1),
        admittedCount: FieldValue.increment(t.quantity ?? 1),
        // Per event, so one event's scans (or tests) don't add to the next one's
        ...(t.eventId && !(t as { test?: boolean }).test
          ? { eventCounts: { [t.eventId]: { scans: FieldValue.increment(1), admitted: FieldValue.increment(t.quantity ?? 1) } } }
          : {}),
        lastScanAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    return {
      result: "confirmed" as const,
      ticket: { ...ticket, status: "confirmed" as const },
      ...(order ? { order } : {}),
      ...(overridden ? { overridden } : {}),
      ...(disputed ? { disputeOverridden: true as const } : {}),
    };
  });
}

/* ── Gate controls (override holders) ────────────────────────────────────── */

/** One tier's entry time as the gate controls show it. Times are epoch ms. */
export type GateTier = {
  name: string;
  label: string; // printed entry time, e.g. "8:00 PM – 12:00 AM"
  startMs: number;
  endMs: number; // with any late extension
  opensMs: number; // with grace and any early extension
  earlyMinutes: number;
  lateMinutes: number;
  by: string | null; // who last changed the extension
};

export type GateControls = { eventId: string; eventTitle: string; graceMinutes: number; tiers: GateTier[] };

/** The next upcoming active event (still "upcoming" on the night itself). */
async function nextEvent(): Promise<{ id: string; data: DanEvent } | null> {
  const events = await adminDb().collection("events").where("status", "==", "active").get();
  const now = Date.now();
  const next = events.docs
    .map((d) => ({ id: d.id, data: d.data() as DanEvent, at: timestampMillis(d.get("date")) ?? 0 }))
    .filter((e) => e.data.isPast !== true && e.at >= now - 24 * 60 * 60 * 1000)
    .sort((a, b) => a.at - b.at)[0];
  return next ? { id: next.id, data: next.data } : null;
}

function gateTiers(event: DanEvent): GateTier[] {
  const eventMs = timestampMillis(event.date);
  if (eventMs === null) return [];
  return (event.ticketTypes ?? []).flatMap((tier) => {
    const ext = event.gateExtensions?.[tier.name];
    const w = hasEntryWindow(tier) ? entryWindow(eventMs, tier, event.entryGraceMinutes, ext) : null;
    if (!w) return [];
    return [
      {
        name: tier.name,
        label: entryLabel(tier) ?? "",
        ...w,
        earlyMinutes: clampMinutes(ext?.earlyMinutes, MAX_GATE_EXTENSION_MINUTES),
        lateMinutes: clampMinutes(ext?.lateMinutes, MAX_GATE_EXTENSION_MINUTES),
        by: ext?.by ?? null,
      },
    ];
  });
}

/** Entry times for the next event's tiers, with any extensions. Null when there's no upcoming event. */
export async function getGateControls(): Promise<GateControls | null> {
  const next = await nextEvent();
  if (!next) return null;
  const grace = Number(next.data.entryGraceMinutes);
  return {
    eventId: next.id,
    eventTitle: next.data.title,
    graceMinutes: Number.isFinite(grace) && grace > 0 ? grace : 0,
    tiers: gateTiers(next.data),
  };
}

/**
 * Sets how much earlier a tier opens and how much later it closes at the gate
 * tonight, for everyone with that tier (`tier: "all"` = every tier with an
 * entry time). Minutes are totals, 0–240; both 0 removes the extension.
 * Callers must check the person may override. Logged in admin_logs.
 */
export async function setGateExtension(
  eventId: string,
  tier: string,
  minutes: { earlyMinutes: unknown; lateMinutes: unknown },
  actor: { name: string; email?: string },
): Promise<GateControls | "not_found" | "no_tier"> {
  const db = adminDb();
  const early = clampMinutes(minutes.earlyMinutes, MAX_GATE_EXTENSION_MINUTES);
  const late = clampMinutes(minutes.lateMinutes, MAX_GATE_EXTENSION_MINUTES);
  return db.runTransaction(async (tx) => {
    const ref = db.collection("events").doc(eventId);
    const snap = await tx.get(ref);
    if (!snap.exists) return "not_found" as const;
    const event = snap.data() as DanEvent;
    const withTimes = (event.ticketTypes ?? []).filter((tt) => hasEntryWindow(tt)).map((tt) => tt.name);
    const names = tier === "all" ? withTimes : withTimes.filter((n) => n === tier);
    if (!names.length) return "no_tier" as const;

    const extensions: Record<string, GateExtension> = { ...(event.gateExtensions ?? {}) };
    for (const n of names) {
      if (early || late) extensions[n] = { earlyMinutes: early, lateMinutes: late, by: actor.name, at: Date.now() };
      else delete extensions[n];
    }
    tx.update(ref, { gateExtensions: extensions });

    const which = tier === "all" ? "all tiers" : tier;
    tx.set(db.collection("admin_logs").doc(), {
      adminEmail: actor.email ?? "gate",
      adminName: actor.name,
      action: "GATE_ENTRY_EXTENSION",
      details:
        early || late
          ? `Gate entry for ${which}: opens ${early} min earlier, closes ${late} min later (${event.title})`
          : `Gate entry for ${which} back to the printed times (${event.title})`,
      entityType: "event",
      entityId: eventId,
      entityName: event.title,
      timestamp: FieldValue.serverTimestamp(),
    });

    const updated = { ...event, gateExtensions: extensions };
    const grace = Number(event.entryGraceMinutes);
    return {
      eventId,
      eventTitle: event.title,
      graceMinutes: Number.isFinite(grace) && grace > 0 ? grace : 0,
      tiers: gateTiers(updated),
    };
  });
}
