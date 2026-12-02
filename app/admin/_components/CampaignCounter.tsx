"use client";

import { useState } from "react";
import { Pause, Play, Send, XCircle } from "lucide-react";
import { STATUS_LABEL, isActiveStatus, type CampaignProgress, type CampaignStatus } from "@/lib/newsletterQueue";

/** What the Sent tab knows about a queued campaign (a `newsletters` doc with `campaign: true`) */
export interface CampaignInfo {
  status: CampaignStatus;
  progress: CampaignProgress;
  /** Plain-language problem from the last run */
  lastError: string;
  nextRunAt: number | null;
  createdAtMs: number;
  /** A run holds it until then (ms) — it's being sent right now */
  leaseUntil: number;
}

export type CampaignAction = "pause" | "resume" | "cancel" | "send-now";

const STATUS_COLOR: Record<CampaignStatus, string> = {
  sending: "#00FF41",
  scheduled: "#FFFF00",
  paused: "#FF9F1C",
  cancelled: "#808080",
  done: "#00FF41",
};

const n = (x: number) => x.toLocaleString("en-NG");

/** "tomorrow around 8 AM" — the daily run is 07:00 UTC (08:00 Lagos), give or take an hour */
function nextRunLabel(nextRunAt: number | null, now: number): string {
  if (!nextRunAt || nextRunAt <= now) return "as soon as there's room today";
  const day = (ms: number) => new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", year: "numeric", month: "numeric", day: "numeric" }).format(ms);
  const runAt = nextRunAt + 7 * 3600_000; // midnight UTC → the 07:00 UTC run
  const label = day(runAt) === day(now + 24 * 3600_000)
    ? "tomorrow"
    : new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", weekday: "long", day: "numeric", month: "short" }).format(runAt);
  return `${label} around 8 AM`;
}

/** The Sent tab counter and actions for one queued campaign. */
export default function CampaignCounter({
  info,
  estimate,
  leftToday,
  now,
  busy,
  message,
  onAction,
}: {
  info: CampaignInfo;
  /** From estimateQueue: how many go in the next daily run, and about how many days are left */
  estimate?: { nextRun: number; daysLeft: number };
  /** Newsletter emails that can still go today (all providers); null while loading */
  leftToday: number | null;
  now: number;
  busy: boolean;
  /** Result of the last action, in plain words */
  message: { ok: boolean; msg: string } | null;
  onAction: (action: CampaignAction) => void;
}) {
  const [confirmCancel, setConfirmCancel] = useState(false);
  const p = info.progress;
  const remaining = p.pending + p.copiesPending;
  const sendingNow = info.leaseUntil > now;
  const active = isActiveStatus(info.status);
  const pct = p.total > 0 ? Math.round(((p.sent + p.skipped + p.failed + p.uncertain) / p.total) * 100) : 100;
  const status = sendingNow ? "sending" : info.status;

  const notes = [
    p.skipped ? `${n(p.skipped)} skipped (unsubscribed or removed)` : "",
    p.retrying ? `${n(p.retrying)} being tried again` : "",
    p.failed ? `${n(p.failed)} couldn't be delivered` : "",
    p.uncertain ? `${n(p.uncertain)} may not have arrived (the send was interrupted, so they won't be sent again)` : "",
  ].filter(Boolean);

  const btn = "flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold uppercase tracking-widest transition-all disabled:opacity-30";

  return (
    <div className="space-y-2.5" onClick={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="text-[9px] uppercase tracking-widest font-bold px-2 py-0.5 rounded-full" style={{ color: STATUS_COLOR[status], background: "rgba(255,255,255,0.05)" }}>
          {sendingNow ? "Sending now" : STATUS_LABEL[info.status]}
        </span>
        <span className="text-white font-semibold">Sent {n(p.sent)} / {n(p.total)}</span>
        {p.copiesTotal > 0 && <span className="text-gray-500">{n(p.copiesSent)} of {n(p.copiesTotal)} {p.copiesTotal === 1 ? "copy" : "copies"} sent</span>}
        {remaining > 0 && <span className="text-gray-500">{n(remaining)} remaining</span>}
      </div>

      <div className="h-1.5 rounded-full bg-white/5 overflow-hidden" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full" style={{ width: `${pct}%`, background: info.status === "cancelled" ? "#808080" : "#FFFF00" }} />
      </div>

      {active && remaining > 0 && (
        <p className="text-gray-400 text-xs">
          {estimate && estimate.nextRun > 0
            ? <>Next run {nextRunLabel(info.nextRunAt, now)}: {n(estimate.nextRun)} · about {estimate.daysLeft} {estimate.daysLeft === 1 ? "day" : "days"} left</>
            : estimate
              ? <>Waiting for earlier emails in the queue · about {estimate.daysLeft} {estimate.daysLeft === 1 ? "day" : "days"} left</>
              : <>Next run {nextRunLabel(info.nextRunAt, now)}</>}
        </p>
      )}

      {(p.byProvider.mailjet > 0 || p.byProvider.resend > 0) && (
        <p className="text-gray-600 text-xs">Sent through Mailjet {n(p.byProvider.mailjet)} · Resend {n(p.byProvider.resend)}</p>
      )}
      {notes.length > 0 && <p className="text-gray-500 text-xs">{notes.join(" · ")}</p>}
      {info.lastError && <p className="text-xs" style={{ color: "#FF9F1C" }}>{info.lastError}</p>}

      {(active || info.status === "paused") && remaining > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {active && (
            <button type="button" onClick={() => onAction("pause")} disabled={busy} className={`${btn} border-white/10 text-gray-400 hover:border-[#FF9F1C]/50 hover:text-[#FF9F1C]`}>
              <Pause className="w-3 h-3" />Pause
            </button>
          )}
          {info.status === "paused" && (
            <button type="button" onClick={() => onAction("resume")} disabled={busy} className={`${btn} border-[#FFFF00]/40 text-[#FFFF00] hover:border-[#FFFF00]`}>
              <Play className="w-3 h-3" />Resume
            </button>
          )}
          {active && !sendingNow && (leftToday ?? 0) > 0 && (
            <button type="button" onClick={() => onAction("send-now")} disabled={busy} className={`${btn} border-[#00FF41]/40 text-[#00FF41] hover:border-[#00FF41]`}>
              <Send className="w-3 h-3" />Send more now ({n(Math.min(leftToday ?? 0, remaining))})
            </button>
          )}
          {confirmCancel ? (
            <span className="flex items-center gap-2 text-xs text-gray-400">
              Stop sending to the {n(remaining)} remaining?
              <button type="button" onClick={() => { setConfirmCancel(false); onAction("cancel"); }} disabled={busy} className={`${btn} border-[#FF3333]/50 text-[#FF3333]`}>
                Yes, cancel
              </button>
              <button type="button" onClick={() => setConfirmCancel(false)} className={`${btn} border-white/10 text-gray-400`}>Keep</button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirmCancel(true)} disabled={busy} className={`${btn} border-white/10 text-gray-500 hover:border-[#FF3333]/50 hover:text-[#FF3333]`}>
              <XCircle className="w-3 h-3" />Cancel remaining
            </button>
          )}
          {busy && <span className="w-3.5 h-3.5 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />}
        </div>
      )}
      {message && <p className="text-xs" style={{ color: message.ok ? "#00FF41" : "#FF3333" }}>{message.msg}</p>}
    </div>
  );
}
