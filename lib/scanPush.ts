/**
 * Phone notifications for gate agents (server-only): when an admin answers or
 * resolves an agent's report, their phone shows it even while it's locked or
 * the scanner is in the background (Web Push).
 *
 * The agent switches alerts on from the Report sheet on /scan
 * (lib/agentPush.ts in the browser, public/sw.js shows them). Each phone's
 * subscription is kept on the agent's scanners/{id} doc under `pushSubs`, at
 * most MAX_DEVICES of them. Logging out, being cut off or being removed clears
 * them, so a lost or shared phone stops getting someone's alerts.
 *
 * Off until VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set (generate a pair
 * with `npx web-push generate-vapid-keys`).
 */

import crypto from "crypto";
import webpush from "web-push";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin";
import { reportTypeInfo, type GateReport } from "./gateReportShared";

export type PushSub = { endpoint: string; keys: { p256dh: string; auth: string } };
type StoredSub = PushSub & { at: number };

/** Phones one agent can get alerts on (a second phone, a replaced one). */
export const MAX_DEVICES = 3;

// Only real browser push services: the server POSTs to whatever endpoint is
// stored, so anything else is refused (no requests to arbitrary addresses).
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge, Android
  /^web\.push\.apple\.com$/, // Safari, iPhone home-screen apps
  /^([a-z0-9-]+\.)*push\.apple\.com$/,
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*notify\.windows\.com$/, // older Edge
];

const scanners = () => adminDb().collection("scanners");

export function pushPublicKey(): string | null {
  return process.env.VAPID_PUBLIC_KEY?.trim() || null;
}

const configured = () => !!(process.env.VAPID_PUBLIC_KEY?.trim() && process.env.VAPID_PRIVATE_KEY?.trim());

let vapidSet = false;
function ensureVapid() {
  if (vapidSet) return;
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT?.trim() || "https://www.dineatnight.com",
    process.env.VAPID_PUBLIC_KEY!.trim(),
    process.env.VAPID_PRIVATE_KEY!.trim(),
  );
  vapidSet = true;
}

const B64URL = /^[A-Za-z0-9_-]+=*$/;

/** A browser's PushSubscription (as JSON), checked; null if it isn't one we'll use. */
export function parseSubscription(v: unknown): PushSub | null {
  if (!v || typeof v !== "object") return null;
  const { endpoint, keys } = v as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof endpoint !== "string" || endpoint.length > 1000) return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !PUSH_HOSTS.some((h) => h.test(url.hostname))) return null;
  const p256dh = keys?.p256dh;
  const auth = keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string") return null;
  if (p256dh.length > 200 || auth.length > 100 || !B64URL.test(p256dh) || !B64URL.test(auth)) return null;
  return { endpoint, keys: { p256dh, auth } };
}

const subKey = (endpoint: string) => crypto.createHash("sha256").update(endpoint).digest("hex").slice(0, 20);

/** Saves this phone for the agent's alerts. False if the agent can't get them (not staff, cut off, logged out). */
export async function savePushSubscription(scannerId: string, sub: PushSub, now = Date.now()): Promise<boolean> {
  const db = adminDb();
  return db.runTransaction(async (tx) => {
    const ref = scanners().doc(scannerId);
    const s = (await tx.get(ref)).data();
    if (!s || s.kind !== "staff" || s.revoked || !s.sessionId) return false;
    const subs: Record<string, StoredSub> = { ...(s.pushSubs ?? {}) };
    subs[subKey(sub.endpoint)] = { ...sub, at: now };
    // Newest MAX_DEVICES phones only
    const kept = Object.entries(subs)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, MAX_DEVICES);
    tx.update(ref, { pushSubs: Object.fromEntries(kept) });
    return true;
  });
}

/** Stops alerts on one phone (the agent switched them off). */
export async function removePushSubscription(scannerId: string, endpoint: string): Promise<void> {
  await scanners()
    .doc(scannerId)
    .update({ [`pushSubs.${subKey(endpoint)}`]: FieldValue.delete() })
    .catch(() => {});
}

/** The update that clears every phone's alerts; added to logout, cut off and remove. */
export const CLEAR_PUSH = { pushSubs: FieldValue.delete() } as const;

type Payload = { title: string; body: string; url: string; tag: string };

/** What the agent's phone shows for an admin's reply or "resolved". */
export function reportPushPayload(report: GateReport, kind: "reply" | "resolve"): Payload {
  const label = reportTypeInfo(report.type).label;
  const about = report.ticketReference ? `${label} · ${report.ticketReference}` : label;
  const last = [...report.messages].reverse().find((m) => m.from === "admin");
  const clip = (s: string) => (s.length > 180 ? `${s.slice(0, 177)}…` : s);
  return kind === "resolve"
    ? { title: "Report resolved", body: `${about}: marked resolved by ${report.resolvedBy ?? "an admin"}.`, url: `/scan?report=${report.id}`, tag: `report-${report.id}` }
    : { title: `${last?.name ?? "An admin"} replied`, body: clip(`${last?.text ?? ""}\n${about}`.trim()), url: `/scan?report=${report.id}`, tag: `report-${report.id}` };
}

/**
 * Sends the alert to every phone the agent switched alerts on for. Phones the
 * push service says are gone (unsubscribed, app removed) are dropped. Never
 * throws: a failed alert mustn't break the admin's reply.
 */
export async function notifyAgent(report: GateReport, kind: "reply" | "resolve"): Promise<number> {
  const ref = scanners().doc(report.scannerId);
  // The last attempt, kept on the agent's doc (pushLast) so a missing alert can be traced
  const record = (outcome: { sent: number; failed?: { host: string; status: number | null; reason: string }[]; note?: string }) =>
    ref.update({ pushLast: { at: Date.now(), report: report.id, kind, ...outcome } }).catch(() => {});
  if (!configured()) {
    await record({ sent: 0, note: process.env.VAPID_PUBLIC_KEY?.trim() ? "VAPID_PRIVATE_KEY missing" : "VAPID keys missing" });
    return 0;
  }
  try {
    const s = (await ref.get()).data();
    // Logged out or cut off: no alerts (logout and cut off also clear them)
    if (!s || s.kind !== "staff" || s.revoked || !s.sessionId) return 0;
    const subs = Object.entries((s.pushSubs ?? {}) as Record<string, StoredSub>);
    if (!subs.length) {
      await record({ sent: 0, note: "alerts not switched on" });
      return 0;
    }
    ensureVapid();
    const body = JSON.stringify(reportPushPayload(report, kind));
    const gone: string[] = [];
    const failed: { host: string; status: number | null; reason: string }[] = [];
    let sent = 0;
    await Promise.all(
      subs.map(async ([key, sub]) => {
        try {
          await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, body, { TTL: 60 * 60, urgency: "high" });
          sent++;
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode ?? null;
          const reason = String((err as { body?: string }).body || (err as Error).message || "").slice(0, 200);
          failed.push({ host: new URL(sub.endpoint).hostname, status, reason });
          if (status === 404 || status === 410) gone.push(key);
          else console.error(`[scanPush] alert to ${report.scannerName} failed (${status ?? "no status"}): ${reason}`);
        }
      }),
    );
    if (gone.length) await ref.update(Object.fromEntries(gone.map((k) => [`pushSubs.${k}`, FieldValue.delete()]))).catch(() => {});
    await record({ sent, ...(failed.length ? { failed } : {}) });
    return sent;
  } catch (err) {
    console.error("[scanPush] notifyAgent failed", err);
    await record({ sent: 0, note: `error: ${String((err as Error)?.message ?? err).slice(0, 200)}` });
    return 0;
  }
}
