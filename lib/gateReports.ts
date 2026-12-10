/**
 * Gate reports, server-only (see lib/gateReportShared.ts for what they are).
 * Stored in `gate_reports`, closed to browsers by firestore.rules: agents go
 * through /api/scan/reports*, admins through /api/admin/gate-reports.
 *
 * Cheap polling: every change writes a new version token to
 * gate_reports_meta/summary (the admin bell checks that one document) and to
 * the reporting agent's scanners/{id}.reportsVersion (already read on every
 * scanner request to check the session). Nothing else is read until a version
 * changes.
 */

import crypto from "crypto";
import type { Transaction } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin";
import { isValidReference } from "./payments";
import { currentGateEvent, type ScanActor } from "./scanners";
import {
  MAX_MESSAGES,
  cleanText,
  defaultReportText,
  parseReportType,
  type GateReport,
  type ReportMessage,
} from "./gateReportShared";

const reports = () => adminDb().collection("gate_reports");
const meta = () => adminDb().collection("gate_reports_meta").doc("summary");

/** How many reports the admin page loads (newest activity first). */
export const ADMIN_REPORT_LIMIT = 300;
/** Resolved reports stay on the agent's phone this long. */
const AGENT_KEEP_MS = 24 * 60 * 60 * 1000;

const newVersion = (now: number) => `${now.toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
const messageId = () => crypto.randomBytes(6).toString("hex");

/** Marks a change for the admin bell and the reporting agent's phone. */
function bump(tx: Transaction, scannerId: string, now: number) {
  const version = newVersion(now);
  tx.set(meta(), { version, updatedAt: now }, { merge: true });
  tx.set(adminDb().collection("scanners").doc(scannerId), { reportsVersion: version }, { merge: true });
}

const toReport = (id: string, data: Omit<GateReport, "id">): GateReport => ({ ...data, id, messages: data.messages ?? [] });

/* ── Agents ──────────────────────────────────────────────────────────────── */

/** Gate agents an agent can name in a lost-phone report (not removed ones). */
export async function reportableAgents(): Promise<{ id: string; name: string }[]> {
  const snap = await adminDb().collection("scanners").where("kind", "==", "staff").get();
  return snap.docs
    .filter((d) => d.get("revoked") !== true)
    .map((d) => ({ id: d.id, name: String(d.get("name") ?? "") }))
    .filter((a) => a.name)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export type NewReportInput = { type?: unknown; text?: unknown; ticketReference?: unknown; phoneOfId?: unknown };

export async function createReport(
  actor: ScanActor,
  input: NewReportInput,
  now = Date.now(),
): Promise<{ report: GateReport } | { error: string }> {
  const type = parseReportType(input.type);
  if (!type) return { error: "Choose what you're reporting." };
  const typed = cleanText(input.text);
  if (type === "other" && !typed) return { error: "Say what happened." };
  const ref = typeof input.ticketReference === "string" ? input.ticketReference.trim() : "";
  const ticketReference = ref && isValidReference(ref) ? ref : undefined;

  const db = adminDb();
  let phoneOf: { id: string; name: string } | undefined;
  if (type === "lost_phone" && typeof input.phoneOfId === "string" && /^[0-9a-f]{24}$/.test(input.phoneOfId)) {
    const s = await db.collection("scanners").doc(input.phoneOfId).get();
    if (s.exists && s.get("kind") === "staff") phoneOf = { id: s.id, name: String(s.get("name") ?? "") };
  }
  const event = await currentGateEvent().catch((err) => {
    console.error("[gateReports] current event lookup failed", err);
    return null;
  });

  const first: ReportMessage = { id: messageId(), from: "agent", name: actor.name, text: typed ?? defaultReportText(type, phoneOf), at: now };
  const data: Omit<GateReport, "id"> = {
    type,
    status: "open",
    scannerId: actor.id,
    scannerName: actor.name,
    ...(event ? { eventId: event.id, eventTitle: event.title } : {}),
    ...(ticketReference ? { ticketReference } : {}),
    ...(phoneOf ? { phoneOf } : {}),
    messages: [first],
    createdAt: now,
    updatedAt: now,
    adminUnread: true,
    agentUnread: false,
  };
  const docRef = reports().doc();
  await db.runTransaction(async (tx) => {
    tx.create(docRef, data);
    bump(tx, actor.id, now);
  });
  return { report: toReport(docRef.id, data) };
}

/** This agent's reports: every open one, and resolved ones from the last day. */
export async function listAgentReports(scannerId: string, now = Date.now()): Promise<GateReport[]> {
  const snap = await reports().where("scannerId", "==", scannerId).get();
  return snap.docs
    .map((d) => toReport(d.id, d.data() as Omit<GateReport, "id">))
    .filter((r) => r.status === "open" || now - r.updatedAt < AGENT_KEEP_MS)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 20);
}

type ActionResult = { report: GateReport } | { error: string; status: number };

/** Reads one report, applies `change` (null = nothing to write), bumps the version. */
async function change(
  id: string,
  now: number,
  apply: (r: GateReport) => Partial<Omit<GateReport, "id">> | { error: string; status: number } | null,
): Promise<ActionResult> {
  if (!/^[A-Za-z0-9]{1,40}$/.test(id)) return { error: "Report not found.", status: 404 };
  const db = adminDb();
  return db.runTransaction(async (tx) => {
    const ref = reports().doc(id);
    const snap = await tx.get(ref);
    if (!snap.exists) return { error: "Report not found.", status: 404 };
    const report = toReport(id, snap.data() as Omit<GateReport, "id">);
    const patch = apply(report);
    if (patch && "error" in patch) return patch as { error: string; status: number };
    if (!patch) return { report };
    tx.update(ref, patch);
    bump(tx, report.scannerId, now);
    return { report: { ...report, ...patch } as GateReport };
  });
}

/** The agent answers in their own report, or marks the admins' answers seen. */
export function agentAction(
  actor: ScanActor,
  id: string,
  action: unknown,
  text: unknown,
  now = Date.now(),
): Promise<ActionResult> {
  return change(id, now, (r) => {
    if (r.scannerId !== actor.id) return { error: "Report not found.", status: 404 };
    if (action === "seen") return r.agentUnread ? { agentUnread: false, agentSeenAt: now } : null;
    if (action !== "reply") return { error: "Invalid request.", status: 400 };
    const body = cleanText(text);
    if (!body) return { error: "Write a message first.", status: 400 };
    if (r.messages.length >= MAX_MESSAGES) return { error: "This report is full. Send a new report.", status: 400 };
    return {
      messages: [...r.messages, { id: messageId(), from: "agent", name: actor.name, text: body, at: now }],
      adminUnread: true,
      agentUnread: false,
      agentSeenAt: now,
      status: "open",
      updatedAt: now,
    };
  });
}

/* ── Admins ──────────────────────────────────────────────────────────────── */

/** The version token the admin bell compares; "" before the first report. */
export async function adminReportsVersion(): Promise<string> {
  return String((await meta().get()).get("version") ?? "");
}

export async function listAdminReports(): Promise<GateReport[]> {
  const snap = await reports().orderBy("updatedAt", "desc").limit(ADMIN_REPORT_LIMIT).get();
  const list = snap.docs.map((d) => toReport(d.id, d.data() as Omit<GateReport, "id">));
  const names = await ticketHolders(list.map((r) => r.ticketReference));
  return list.map((r) => {
    const holder = r.ticketReference ? names.get(r.ticketReference) : undefined;
    return holder ? { ...r, ticketHolder: holder } : r;
  });
}

/**
 * The name on each ticket a report mentions, so admins can tell one customer's
 * report from another's. One batched read; a failure just leaves names out.
 */
async function ticketHolders(refs: (string | undefined)[]): Promise<Map<string, string>> {
  const unique = [...new Set(refs.filter((r): r is string => !!r && isValidReference(r)))];
  const names = new Map<string, string>();
  if (!unique.length) return names;
  try {
    const db = adminDb();
    const docs = unique.map((r) => db.collection("tickets").doc(r));
    const snaps = typeof db.getAll === "function" ? await db.getAll(...docs) : await Promise.all(docs.map((d) => d.get()));
    for (const s of snaps) {
      const name = s.exists ? s.get("name") : null;
      if (typeof name === "string" && name.trim()) names.set(s.id, name.trim());
    }
  } catch (err) {
    console.error("[gateReports] ticket names lookup failed", err);
  }
  return names;
}

export function adminAction(
  adminName: string,
  id: string,
  action: unknown,
  text: unknown,
  now = Date.now(),
): Promise<ActionResult> {
  return change(id, now, (r) => {
    switch (action) {
      case "seen":
        return r.adminUnread ? { adminUnread: false, adminSeenAt: now } : null;
      case "reply": {
        const body = cleanText(text);
        if (!body) return { error: "Write a message first.", status: 400 };
        if (r.messages.length >= MAX_MESSAGES) return { error: "This report is full.", status: 400 };
        return {
          messages: [...r.messages, { id: messageId(), from: "admin", name: adminName, text: body, at: now }],
          agentUnread: true,
          adminUnread: false,
          adminSeenAt: now,
          updatedAt: now,
        };
      }
      case "resolve":
        return r.status === "resolved" ? null : { status: "resolved", resolvedBy: adminName, resolvedAt: now, adminUnread: false, adminSeenAt: now, agentUnread: true, updatedAt: now };
      case "reopen":
        return r.status === "open" ? null : { status: "open", updatedAt: now };
      default:
        return { error: "Invalid request.", status: 400 };
    }
  });
}
