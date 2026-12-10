/* ── Gate reports in the admin: one shared store ──────────────────
   The bell (always mounted in app/admin/layout.tsx) keeps this up to date
   by asking /api/admin/gate-reports every few seconds with the last version
   it saw; the server answers "unchanged" after reading one document. The
   Gate Reports page reads the same store, so both always agree.

   New activity (a new report, or an agent writing back) chimes, shows a
   toast, and raises a desktop notification when the tab is in the background. */

import type { GateReport } from "@/lib/gateReportShared";
import { reportTypeInfo } from "@/lib/gateReportShared";
import { toast } from "./toastStore";

export type ReportsState = { reports: GateReport[]; loaded: boolean; error: string };

const VISIBLE_POLL_MS = 4000;
const HIDDEN_POLL_MS = 20000;

let state: ReportsState = { reports: [], loaded: false, error: "" };
let version = "";
const listeners = new Set<() => void>();
const set = (next: Partial<ReportsState>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};

export const subscribeReports = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const getReports = () => state;
const EMPTY: ReportsState = { reports: [], loaded: false, error: "" };
export const getServerReports = () => EMPTY;

/** Unread = an agent wrote something no admin has opened yet. */
export const unreadReports = (reports: GateReport[]) => reports.filter((r) => r.adminUnread);

/** Reports with something new compared with `before` (for the alert). */
export function newActivity(before: GateReport[], after: GateReport[]): GateReport[] {
  return after.filter((r) => {
    if (!r.adminUnread) return false;
    const old = before.find((b) => b.id === r.id);
    return !old || r.messages.length > old.messages.length || (old.status === "resolved" && r.status === "open");
  });
}

/* ── Alerts ── */

function chime(urgent: boolean) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notes = urgent ? [988, 740, 988, 740] : [880, 660];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      osc.type = "sine";
      const t = ctx.currentTime + i * 0.18;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.17);
    });
    setTimeout(() => void ctx.close(), notes.length * 200 + 200);
  } catch {
    // The browser blocks sound until the admin has clicked something on the page
  }
}

function alertFor(fresh: GateReport[]) {
  const urgent = fresh.some((r) => reportTypeInfo(r.type).urgent);
  chime(urgent);
  for (const r of fresh.slice(0, 3)) {
    const title = `${reportTypeInfo(r.type).label} · ${r.scannerName}`;
    const body = r.messages.at(-1)?.text ?? "";
    if (urgent) toast.error(title, { description: body });
    else toast.info(title, { description: body });
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.visibilityState !== "visible") {
        const n = new Notification(`Gate report: ${title}`, { body, tag: `gate-report-${r.id}` });
        n.onclick = () => {
          window.focus();
          window.location.href = `/admin/reports?id=${r.id}`;
        };
      }
    } catch {}
  }
}

/* ── Loading ── */

let inFlight: Promise<void> | null = null;

export function refreshReports(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      const res = await fetch(`/api/admin/gate-reports?v=${encodeURIComponent(version)}`, { cache: "no-store" });
      if (!res.ok) {
        if (res.status !== 401) set({ error: "Couldn't load the gate reports. Retrying…", loaded: true });
        return;
      }
      const data = (await res.json()) as { version: string; unchanged?: boolean; reports?: GateReport[] };
      if (data.unchanged || !data.reports) {
        if (state.error) set({ error: "" });
        return;
      }
      const fresh = state.loaded ? newActivity(state.reports, data.reports) : [];
      version = data.version;
      set({ reports: data.reports, loaded: true, error: "" });
      if (fresh.length) alertFor(fresh);
    } catch (err) {
      console.error("[gate reports] refresh failed", err);
      set({ error: "Couldn't load the gate reports. Retrying…", loaded: true });
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

let pollers = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Keeps the store fresh while at least one caller wants it. Returns stop(). */
export function startReportsPolling(): () => void {
  pollers += 1;
  if (pollers === 1) {
    const loop = async () => {
      await refreshReports();
      if (pollers > 0) timer = setTimeout(loop, document.visibilityState === "visible" ? VISIBLE_POLL_MS : HIDDEN_POLL_MS);
    };
    void loop();
    document.addEventListener("visibilitychange", onVisible);
  }
  return () => {
    pollers = Math.max(0, pollers - 1);
    if (pollers === 0) {
      if (timer) clearTimeout(timer);
      timer = null;
      document.removeEventListener("visibilitychange", onVisible);
    }
  };
}
function onVisible() {
  if (document.visibilityState === "visible") void refreshReports();
}

/** Seen / reply / resolve / reopen; the store takes the server's copy. Throws a plain message. */
export async function reportAction(id: string, action: "seen" | "reply" | "resolve" | "reopen", text?: string): Promise<GateReport> {
  const res = await fetch("/api/admin/gate-reports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, action, text }),
  });
  const data = (await res.json().catch(() => ({}))) as { report?: GateReport; error?: string };
  if (!res.ok || !data.report) throw new Error(data.error ?? "Couldn't save that. Try again.");
  set({ reports: state.reports.map((r) => (r.id === id ? data.report! : r)) });
  // Our own change moved the version on; catch up without alerting
  void refreshReports();
  return data.report;
}
