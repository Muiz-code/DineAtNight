"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, ArrowLeft, Bell, BellOff, BellRing, Check, CheckCheck, ChevronRight, Plus, Send, Share, Ticket, X } from "lucide-react";
import {
  REPORT_TYPES,
  reportTypeInfo,
  type GateReport,
  type ReportType,
} from "@/lib/gateReportShared";
import { useScrollLock } from "@/lib/useScrollLock";
import { useVisibleViewport } from "@/lib/useVisibleViewport";
import { AlertError, alertState, disableAlerts, enableAlerts, playAnswerChime, unlockChimeOnFirstTap, type AlertState } from "@/lib/agentPush";

/** How often the scanner checks for answers while a report is open (one cheap request). */
const POLL_MS = 5000;
/** The "Admin replied" banner hides itself after this; the badge on Report stays until it's read. */
const BANNER_MS = 10000;

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit", hour12: false });

/** home: the agent's reports (or, with none yet, what can be reported); picker: start a new one; form: write it, chat-style */
/** Unread admin messages in a report, like a chat's count (at least 1 while it's marked unread, e.g. just resolved). */
const unreadCount = (r: GateReport) =>
  r.agentUnread ? Math.max(1, r.messages.filter((m) => m.from === "admin" && m.at > (r.agentSeenAt ?? 0)).length) : 0;

type View = { kind: "closed" } | { kind: "home" } | { kind: "picker" } | { kind: "form"; type: ReportType } | { kind: "thread"; id: string };

/**
 * The ticket agent's Report button on /scan: pick what happened, send it, and
 * see the admins' answers come back (lib/gateReports.ts). Answers chime, buzz
 * the phone and show a banner even while the sheet is closed; with alerts on
 * (lib/agentPush.ts) they also reach the phone while it's locked.
 */
export default function GateReports({ lastReference = "", onSessionEnded }: { lastReference?: string; onSessionEnded?: () => void }) {
  const [reports, setReports] = useState<GateReport[]>([]);
  const [view, setView] = useState<View>({ kind: "closed" });
  const [banner, setBanner] = useState<GateReport | null>(null);
  const version = useRef("");
  const loaded = useRef(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/scan/reports?v=${encodeURIComponent(version.current)}`, { cache: "no-store" });
      if (res.status === 401) return onSessionEnded?.();
      if (!res.ok) return;
      const data = (await res.json()) as { version: string; unchanged?: boolean; reports?: GateReport[] };
      if (data.unchanged || !data.reports) return;
      version.current = data.version;
      setReports((prev) => {
        // A new answer from an admin: buzz and show it, unless it's already open
        if (loaded.current) {
          const fresh = data.reports!.find((r) => {
            const old = prev.find((p) => p.id === r.id);
            return r.agentUnread && (!old || r.messages.length > old.messages.length || r.status !== old.status);
          });
          if (fresh) {
            try {
              navigator.vibrate?.([200, 100, 200]);
            } catch {}
            playAnswerChime(fresh.status === "resolved");
            setBanner(fresh);
          }
        }
        loaded.current = true;
        return data.reports!;
      });
    } catch (err) {
      console.error("[gate reports] load failed", err);
    }
  }, [onSessionEnded]);

  useEffect(() => {
    void load();
  }, [load]);

  // Sound needs one tap on the page first (phones' rule)
  useEffect(() => unlockChimeOnFirstTap(), []);

  // A tapped alert (public/sw.js) opens its report: from /scan?report=<id>, or a
  // message when the scanner was already open. A push also means "check now".
  const [pendingOpen, setPendingOpen] = useState<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("report");
    if (id) {
      params.delete("report");
      const rest = params.toString();
      window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
      // Opened once the list has it (see below)
      const t = setTimeout(() => setPendingOpen(id), 0);
      return () => clearTimeout(t);
    }
  }, []);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; id?: string | null } | null;
      if (data?.type === "dan-report-update") void load();
      if (data?.type === "dan-open-report") {
        void load();
        if (data.id) setPendingOpen(data.id);
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [load]);

  // Check for answers while something is open, or the sheet is up
  const anyOpen = reports.some((r) => r.status === "open");
  useEffect(() => {
    if (!anyOpen && view.kind === "closed") return;
    const tick = () => {
      if (document.visibilityState === "visible") void load();
    };
    const t = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [anyOpen, view.kind, load]);

  // The banner covers the header (Report, Log out), so it doesn't stay forever
  useEffect(() => {
    if (!banner) return;
    const t = setTimeout(() => setBanner(null), BANNER_MS);
    return () => clearTimeout(t);
  }, [banner]);

  const sheetOpen = view.kind !== "closed";
  useScrollLock(sheetOpen);
  const visible = useVisibleViewport();

  const unread = reports.reduce((n, r) => n + unreadCount(r), 0);
  const openThread = (id: string) => {
    setBanner(null);
    setView({ kind: "thread", id });
  };
  // Open the report a tapped alert pointed at, once it's in the list
  if (pendingOpen && reports.some((r) => r.id === pendingOpen)) {
    setPendingOpen(null);
    setBanner(null);
    setView({ kind: "thread", id: pendingOpen });
  }
  const upsert = (r: GateReport) => setReports((prev) => [r, ...prev.filter((p) => p.id !== r.id)].sort((a, b) => b.updatedAt - a.updatedAt));

  return (
    <>
      <button
        onClick={() => setView({ kind: "home" })}
        className="relative flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border border-[#FF3333]/40 text-[#FF3333] hover:bg-[#FF3333]/10 flex-shrink-0"
      >
        <AlertTriangle className="w-3.5 h-3.5" /> Report
        {unread > 0 && (
          <motion.span
            key={unread}
            className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#FFFF00] text-black text-[10px] font-black flex items-center justify-center"
            initial={{ scale: 0 }}
            animate={{ scale: [0, 1.3, 1] }}
            transition={{ duration: 0.4 }}
          >
            {unread}
          </motion.span>
        )}
      </button>

      {/* An admin answered */}
      <AnimatePresence>
        {banner && view.kind !== "thread" && (
          <motion.div
            key={banner.id + banner.messages.length}
            className="fixed left-3 right-3 top-[max(env(safe-area-inset-top),0.75rem)] z-[90] mx-auto max-w-md flex items-start rounded-xl border border-[#FFFF00]/40 bg-[#111] shadow-[0_10px_40px_rgba(0,0,0,0.7)]"
            initial={{ y: -80, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: -80, opacity: 0 }}
          >
            <button onClick={() => openThread(banner.id)} className="flex-1 min-w-0 px-4 py-3 text-left">
              <p className="text-[10px] font-bold uppercase tracking-widest text-[#FFFF00]">
                {banner.status === "resolved" ? `Marked resolved by ${banner.resolvedBy ?? "an admin"}` : "Admin replied"}
              </p>
              <p className="text-white text-sm mt-0.5 line-clamp-2">
                {banner.messages.filter((m) => m.from === "admin").at(-1)?.text ?? reportTypeInfo(banner.type).label}
              </p>
              <p className="text-gray-500 text-[11px] mt-1">Tap to open</p>
            </button>
            <button onClick={() => setBanner(null)} className="p-3 text-gray-500 hover:text-white" aria-label="Dismiss">
              <X className="w-4 h-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {sheetOpen && (
          <motion.div
            className="fixed inset-x-0 z-[80] bg-black flex flex-col overflow-hidden"
            style={visible}
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", damping: 32, stiffness: 320 }}
            role="dialog"
            aria-modal="true"
            aria-label="Gate reports"
          >
           <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={view.kind === "thread" ? `thread-${view.id}` : view.kind === "form" ? `form-${view.type}` : view.kind}
              className="flex-1 min-h-0 flex flex-col"
              initial={{ opacity: 0, x: 28 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -28 }}
              transition={{ duration: 0.18, ease: "easeOut" }}
            >
            {view.kind === "home" && (
              <Home
                reports={reports}
                onClose={() => setView({ kind: "closed" })}
                onPick={(type) => setView({ kind: "form", type })}
                onNew={() => setView({ kind: "picker" })}
                onOpen={openThread}
              />
            )}
            {view.kind === "picker" && (
              <>
                <SheetHeader title="New report" onBack={() => setView({ kind: "home" })} />
                <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 pb-[max(env(safe-area-inset-bottom),1rem)] max-w-lg w-full mx-auto" data-lenis-prevent>
                  <TypePicker onPick={(type) => setView({ kind: "form", type })} />
                </div>
              </>
            )}
            {view.kind === "form" && (
              <Form
                type={view.type}
                lastReference={lastReference}
                onBack={() => setView({ kind: reports.length ? "picker" : "home" })}
                onSent={(r) => {
                  upsert(r);
                  setView({ kind: "thread", id: r.id });
                }}
                onSessionEnded={onSessionEnded}
              />
            )}
            {view.kind === "thread" && (
              <Thread
                report={reports.find((r) => r.id === view.id) ?? null}
                onBack={() => setView({ kind: "home" })}
                onChanged={upsert}
                onSessionEnded={onSessionEnded}
              />
            )}
            </motion.div>
           </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

function SheetHeader({ title, onBack, onClose }: { title: string; onBack?: () => void; onClose?: () => void }) {
  return (
    <div className="flex items-center gap-3 px-4 h-14 border-b border-white/10 flex-shrink-0 box-content pt-[env(safe-area-inset-top)]">
      {onBack && (
        <button onClick={onBack} className="text-gray-400 hover:text-white" aria-label="Back">
          <ArrowLeft className="w-5 h-5" />
        </button>
      )}
      <h2 className="flex-1 text-sm font-bold uppercase tracking-widest text-white truncate">{title}</h2>
      {onClose && (
        <button onClick={onClose} className="text-gray-400 hover:text-white" aria-label="Close">
          <X className="w-5 h-5" />
        </button>
      )}
    </div>
  );
}

/** What can be reported: urgent ones first, in red. */
function TypePicker({ onPick }: { onPick: (t: ReportType) => void }) {
  return (
    <div className="space-y-2">
      <p className="text-[10px] font-bold uppercase tracking-widest text-gray-500 px-1">What&apos;s happening?</p>
      {REPORT_TYPES.map((t, i) => (
        <motion.button
          key={t.key}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.035 * i, duration: 0.22 }}
          whileTap={{ scale: 0.98 }}
          onClick={() => onPick(t.key)}
          className={`w-full flex items-center gap-3 rounded-xl border px-4 py-3 text-left ${t.urgent ? "border-[#FF3333]/40 bg-[#FF3333]/[0.06]" : "border-white/10 bg-white/[0.03]"}`}
        >
          <div className="flex-1 min-w-0">
            <p className={`text-sm font-bold ${t.urgent ? "text-[#FF6666]" : "text-white"}`}>{t.label}</p>
            <p className="text-gray-500 text-xs mt-0.5">{t.hint}</p>
          </div>
          <ChevronRight className="w-4 h-4 text-gray-600 flex-shrink-0" />
        </motion.button>
      ))}
    </div>
  );
}

/**
 * The Report button's first screen. No reports yet: straight to what can be
 * reported. Otherwise their reports like a chat list, open ones first, with
 * "New report" at the bottom.
 */
function Home({
  reports,
  onClose,
  onPick,
  onNew,
  onOpen,
}: {
  reports: GateReport[];
  onClose: () => void;
  onPick: (t: ReportType) => void;
  onNew: () => void;
  onOpen: (id: string) => void;
}) {
  if (reports.length === 0) {
    return (
      <>
        <SheetHeader title="Report a problem" onClose={onClose} />
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 pb-[max(env(safe-area-inset-bottom),1rem)] space-y-5 max-w-lg w-full mx-auto" data-lenis-prevent>
          <PhoneAlerts />
          <TypePicker onPick={onPick} />
        </div>
      </>
    );
  }
  const sorted = [...reports].sort((a, b) => Number(b.status === "open") - Number(a.status === "open") || b.updatedAt - a.updatedAt);
  return (
    <>
      <SheetHeader title="Your reports" onClose={onClose} />
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 space-y-5 max-w-lg w-full mx-auto" data-lenis-prevent>
        <PhoneAlerts />
        <div className="rounded-xl border border-white/10 overflow-hidden divide-y divide-white/[0.06]">
          {sorted.map((r, i) => {
            const info = reportTypeInfo(r.type);
            const last = r.messages.at(-1);
            const urgent = info.urgent && r.status === "open";
            return (
              <motion.button
                key={r.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.03 * i, duration: 0.2 }}
                onClick={() => onOpen(r.id)}
                className="w-full flex items-center gap-3 px-4 py-3.5 text-left bg-white/[0.02] active:bg-white/[0.06]"
              >
                <span
                  className="w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0"
                  style={{ background: r.status === "resolved" ? "rgba(0,255,65,0.1)" : urgent ? "rgba(255,51,51,0.15)" : "rgba(255,255,0,0.1)" }}
                >
                  {r.status === "resolved" ? (
                    <CheckCheck className="w-4 h-4 text-[#00FF41]" />
                  ) : (
                    <AlertTriangle className={`w-4 h-4 ${urgent ? "text-[#FF3333]" : "text-[#FFFF00]"}`} />
                  )}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-2">
                    <p className={`truncate text-sm ${r.agentUnread ? "font-black text-white" : "font-bold text-gray-100"}`}>{info.label}</p>
                    <span className={`ml-auto flex-shrink-0 text-[10px] ${r.agentUnread ? "text-[#FFFF00]" : "text-gray-600"}`}>{timeOf(r.updatedAt)}</span>
                  </div>
                  <div className="flex items-center gap-2 mt-0.5">
                    <p className={`truncate text-xs ${r.agentUnread ? "text-gray-200" : "text-gray-500"}`}>
                      {last ? `${last.from === "admin" ? `${last.name}: ` : "You: "}${last.text}` : ""}
                    </p>
                    {r.agentUnread ? (
                      <span
                        className="ml-auto min-w-[20px] h-5 px-1.5 rounded-full bg-[#FFFF00] text-black text-[11px] font-black flex items-center justify-center flex-shrink-0"
                        aria-label={`${unreadCount(r)} new`}
                      >
                        {unreadCount(r)}
                      </span>
                    ) : (
                      r.status === "resolved" && <span className="ml-auto flex-shrink-0 text-[9px] font-bold uppercase tracking-widest text-[#00FF41]">Resolved</span>
                    )}
                  </div>
                </div>
              </motion.button>
            );
          })}
        </div>
      </div>
      <div className="border-t border-white/10 px-4 pt-3 pb-[max(env(safe-area-inset-bottom),0.75rem)] flex-shrink-0">
        <motion.button
          whileTap={{ scale: 0.98 }}
          onClick={onNew}
          className="max-w-lg mx-auto w-full flex items-center justify-center gap-2 py-3.5 rounded-full bg-[#FFFF00] text-black text-sm font-black uppercase tracking-widest"
        >
          <Plus className="w-4 h-4" /> New report
        </motion.button>
      </div>
    </>
  );
}

/**
 * Writing a new report, laid out like the chat it turns into: what it's about
 * at the top, any details as a card, and "What happened?" as the message box.
 * Sending opens the report's chat.
 */
function Form({
  type,
  lastReference,
  onBack,
  onSent,
  onSessionEnded,
}: {
  type: ReportType;
  lastReference: string;
  onBack: () => void;
  onSent: (r: GateReport) => void;
  onSessionEnded?: () => void;
}) {
  const info = reportTypeInfo(type);
  const [text, setText] = useState("");
  const [ticketReference, setTicketReference] = useState(type === "ticket_problem" ? lastReference : "");
  const [agents, setAgents] = useState<{ id: string; name: string }[] | null>(null);
  const [phoneOfId, setPhoneOfId] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const accent = info.urgent ? "#FF3333" : "#FFFF00";

  useEffect(() => {
    if (type !== "lost_phone") return;
    fetch("/api/scan/reports?agents=1", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { agents: [] }))
      .then((d: { agents?: { id: string; name: string }[] }) => setAgents(d.agents ?? []))
      .catch(() => setAgents([]));
  }, [type]);

  const send = async () => {
    if (sending) return;
    setSending(true);
    setError("");
    try {
      const res = await fetch("/api/scan/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, text, ticketReference, phoneOfId }),
      });
      if (res.status === 401) return onSessionEnded?.();
      const data = (await res.json()) as { report?: GateReport; error?: string };
      if (!res.ok || !data.report) {
        setError(data.error ?? "Couldn't send the report. Try again, or find an admin in person.");
        return;
      }
      onSent(data.report);
    } catch {
      setError("No connection. Try again, or find an admin in person.");
    } finally {
      setSending(false);
    }
  };

  // "Something else" needs words; everything else can go as it is (urgent ones especially)
  const needsWords = type === "other" && !text.trim();
  return (
    <>
      <SheetHeader title={info.label} onBack={onBack} />
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 max-w-lg w-full mx-auto flex flex-col gap-3" data-lenis-prevent>
        <div className="mt-auto" />
        <p className="mx-auto w-fit max-w-full rounded-lg border px-3 py-1.5 text-center text-[11px]" style={{ color: accent, borderColor: `${accent}40`, background: `${accent}10` }}>
          {/* Lost phone asks "whose?" in its own card below */}
          {type === "lost_phone" ? "Urgent · the admins are alerted straight away" : `${info.urgent ? "Urgent · " : ""}${info.hint}`}
        </p>

        {type === "lost_phone" && (
          <div className="rounded-2xl rounded-bl-md border border-white/10 bg-white/[0.05] px-4 py-3 max-w-[90%] space-y-2.5">
            <p className="text-sm text-white font-bold">Whose phone is missing?</p>
            <div className="flex flex-wrap gap-1.5">
              {agents === null ? (
                <span className="text-xs text-gray-500">Loading the gate team…</span>
              ) : (
                [...agents, { id: "", name: "Not sure" }].map((a) => {
                  const on = phoneOfId === a.id;
                  return (
                    <button
                      key={a.id || "unsure"}
                      onClick={() => setPhoneOfId(a.id)}
                      className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${on ? "bg-[#FF3333] border-[#FF3333] text-black" : "border-white/15 text-gray-300"}`}
                    >
                      {a.name}
                    </button>
                  );
                })
              )}
            </div>
            <p className="text-[11px] text-gray-500">An admin can cut off its login straight away. If you can, tell an admin in person too.</p>
          </div>
        )}

        {type === "ticket_problem" && (
          <label className="flex items-center gap-2 rounded-2xl rounded-bl-md border border-white/10 bg-white/[0.05] px-4 py-3 max-w-[90%]">
            <Ticket className="w-4 h-4 text-[#FFFF00] flex-shrink-0" />
            <span className="sr-only">Ticket reference</span>
            <input
              value={ticketReference}
              onChange={(e) => setTicketReference(e.target.value)}
              placeholder="Ticket reference, if you have it"
              autoCapitalize="characters"
              className="flex-1 min-w-0 bg-transparent text-white text-base font-mono placeholder:font-sans placeholder:text-gray-500 focus:outline-none"
            />
            {ticketReference && (
              <button onClick={() => setTicketReference("")} className="text-gray-500 hover:text-white flex-shrink-0" aria-label="Clear ticket reference">
                <X className="w-4 h-4" />
              </button>
            )}
          </label>
        )}

        <p className="text-center text-gray-600 text-[11px]">
          {needsWords ? "Say what happened, then send." : "Send it as it is, or add a few words: they help the admin act fast."}
        </p>
      </div>

      <div className="border-t border-white/10 px-4 pt-3 pb-[max(env(safe-area-inset-bottom),0.75rem)] flex-shrink-0">
        <div className="max-w-lg mx-auto flex items-end gap-2">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !needsWords) {
                e.preventDefault();
                void send();
              }
            }}
            rows={1}
            maxLength={1000}
            placeholder={type === "other" ? "What happened?" : "What happened? (optional)"}
            className="flex-1 min-w-0 px-4 py-3 bg-white/5 border border-white/10 rounded-2xl text-white text-base leading-snug focus:outline-none focus:border-[#FFFF00] resize-none max-h-32"
          />
          <motion.button
            whileTap={{ scale: 0.92 }}
            onClick={send}
            disabled={sending || needsWords}
            className="h-11 px-4 rounded-full text-black flex items-center justify-center gap-1.5 text-xs font-black uppercase tracking-widest disabled:opacity-40 flex-shrink-0"
            style={{ background: accent }}
            aria-label="Send to admins"
          >
            {sending ? <span className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" /> : <Send className="w-4 h-4" />}
            Send
          </motion.button>
        </div>
        {error && <p className="text-[#FF3333] text-xs text-center mt-2">{error}</p>}
      </div>
    </>
  );
}

function Thread({
  report,
  onBack,
  onChanged,
  onSessionEnded,
}: {
  report: GateReport | null;
  onBack: () => void;
  onChanged: (r: GateReport) => void;
  onSessionEnded?: () => void;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const count = report?.messages.length ?? 0;

  const post = useCallback(
    async (body: Record<string, unknown>) => {
      if (!report) return null;
      const res = await fetch(`/api/scan/reports/${report.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        onSessionEnded?.();
        return null;
      }
      const data = (await res.json()) as { report?: GateReport; error?: string };
      if (data.report) onChanged(data.report);
      return res.ok ? data.report ?? null : Promise.reject(new Error(data.error ?? "Couldn't send that. Try again."));
    },
    [report, onChanged, onSessionEnded],
  );

  // Opening it marks the admins' answers seen (they see ✓✓)
  const unread = report?.agentUnread;
  useEffect(() => {
    if (unread) post({ action: "seen" }).catch(() => {});
  }, [unread, count, post]);

  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: count > 1 ? "smooth" : "auto" });
  }, [count]);

  const send = async () => {
    if (!text.trim()) return;
    setSending(true);
    setError("");
    try {
      await post({ action: "reply", text });
      setText("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send that. Try again.");
    } finally {
      setSending(false);
    }
  };

  const seenAt = report?.adminSeenAt ?? 0;

  if (!report) {
    return (
      <>
        <SheetHeader title="Report" onBack={onBack} />
        <p className="p-6 text-center text-gray-500 text-sm">This report isn&apos;t available any more.</p>
      </>
    );
  }
  const info = reportTypeInfo(report.type);
  return (
    <>
      <SheetHeader title={info.label} onBack={onBack} />
      <div ref={list} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 max-w-lg w-full mx-auto space-y-2" data-lenis-prevent>
        {report.status === "open" && <PhoneAlerts compact />}
        <p className="mx-auto w-fit max-w-full rounded-lg bg-[#FFFF00]/[0.07] border border-[#FFFF00]/20 px-3 py-1.5 text-center text-[11px] text-[#FFFF00]/90">
          {report.phoneOf ? `${report.phoneOf.name}'s phone · ` : ""}
          {report.ticketReference ? `Ticket ${report.ticketReference} · ` : ""}
          Sent to the admins{report.eventTitle ? ` · ${report.eventTitle}` : ""}
        </p>
        <AnimatePresence initial={false}>
        {report.messages.map((m) => {
          const mine = m.from === "agent";
          return (
            <motion.div
              key={m.id}
              className={`flex ${mine ? "justify-end" : "justify-start"}`}
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ type: "spring", damping: 24, stiffness: 380 }}
            >
              <div className={`max-w-[80%] rounded-2xl px-3.5 py-2 ${mine ? "bg-[#FFFF00]/[0.12] border border-[#FFFF00]/20 rounded-br-md" : "bg-white/[0.06] border border-white/10 rounded-bl-md"}`}>
                {!mine && <p className="text-[10px] font-bold text-[#FFFF00] mb-0.5">{m.name}</p>}
                <p className="text-white text-sm whitespace-pre-wrap break-words">{m.text}</p>
                <p className="flex items-center justify-end gap-1 text-[10px] text-gray-500 mt-0.5">
                  {timeOf(m.at)}
                  {mine &&
                    (seenAt >= m.at ? (
                      <CheckCheck className="w-3.5 h-3.5 text-[#00FF41]" aria-label="Seen by an admin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" aria-label="Sent" />
                    ))}
                </p>
              </div>
            </motion.div>
          );
        })}
        </AnimatePresence>
        {report.status === "resolved" && (
          <p className="mx-auto w-fit rounded-lg bg-[#00FF41]/10 border border-[#00FF41]/25 px-3 py-1.5 text-[11px] text-[#00FF41]">
            Marked resolved by {report.resolvedBy ?? "an admin"}
            {report.resolvedAt ? ` at ${timeOf(report.resolvedAt)}` : ""}
          </p>
        )}
        {report.status === "open" && !report.messages.some((m) => m.from === "admin") && (
          <p className="text-center text-gray-600 text-[11px] pt-2">
            {seenAt ? "An admin has seen it." : "Waiting for an admin to see it."} If it&apos;s urgent, find an admin in person too.
          </p>
        )}
      </div>
      <div className="border-t border-white/10 px-4 pt-3 pb-[max(env(safe-area-inset-bottom),0.75rem)] flex-shrink-0">
        <div className="max-w-lg mx-auto flex items-end gap-2">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={1}
            maxLength={1000}
            placeholder="Message the admins"
            className="flex-1 min-w-0 px-4 py-3 bg-white/5 border border-white/10 rounded-2xl text-white text-base leading-snug focus:outline-none focus:border-[#FFFF00] resize-none max-h-32"
          />
          <motion.button
            whileTap={{ scale: 0.9 }}
            onClick={send}
            disabled={sending || !text.trim()}
            className="w-11 h-11 rounded-full bg-[#FFFF00] text-black flex items-center justify-center disabled:opacity-40 flex-shrink-0"
            aria-label="Send"
          >
            {sending ? <span className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" /> : <Send className="w-4 h-4" />}
          </motion.button>
        </div>
        {error && <p className="text-[#FF3333] text-xs text-center mt-2">{error}</p>}
      </div>
    </>
  );
}

/**
 * "Alerts when your phone is locked": switches report alerts on for this phone
 * (lib/agentPush.ts). On an iPhone in Safari it explains the Home Screen step
 * instead. `compact` (inside a report): only shown while alerts are off.
 */
function PhoneAlerts({ compact = false }: { compact?: boolean }) {
  const [state, setState] = useState<AlertState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    alertState().then((s) => {
      if (live) setState(s);
    });
    return () => {
      live = false;
    };
  }, []);

  const turnOn = async () => {
    setBusy(true);
    setError("");
    try {
      setState(await enableAlerts());
    } catch (err) {
      console.error("[gate reports] alerts on failed", err);
      setError(err instanceof AlertError ? err.message : "Couldn't switch alerts on. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const turnOff = async () => {
    setBusy(true);
    setState(await disableAlerts());
    setBusy(false);
  };

  if (!state || state === "unsupported" || state === "unavailable") return null;
  if (compact && state !== "off" && state !== "needs-install") return null;

  if (state === "on") {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-[#00FF41]/25 bg-[#00FF41]/[0.05] px-4 py-3">
        <BellRing className="w-4 h-4 text-[#00FF41] flex-shrink-0" />
        <p className="flex-1 text-xs text-gray-300">Alerts on. This phone tells you when an admin answers, even when it&apos;s locked.</p>
        <button onClick={turnOff} disabled={busy} className="text-[11px] font-bold uppercase tracking-widest text-gray-500 hover:text-white disabled:opacity-50">
          Turn off
        </button>
      </div>
    );
  }

  if (state === "needs-install") {
    if (compact) {
      return (
        <p className="mx-auto w-fit max-w-full rounded-lg border border-white/10 px-3 py-1.5 text-center text-[11px] text-gray-400">
          Keep this screen open to see the answer. For alerts while your phone is locked, see Report.
        </p>
      );
    }
    return (
      <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 space-y-1.5">
        <p className="flex items-center gap-2 text-sm font-bold text-white">
          <Bell className="w-4 h-4 text-[#FFFF00]" /> Get alerts when your phone is locked
        </p>
        <p className="text-xs text-gray-400 leading-relaxed">
          On iPhone, tap <Share className="inline w-3.5 h-3.5 -mt-0.5" /> Share, then <span className="text-white">Add to Home Screen</span>. Open DAN Scanner from
          your Home Screen and come back here to switch alerts on. You&apos;ll need a new login code from an admin there.
        </p>
      </div>
    );
  }

  if (state === "denied") {
    if (compact) return null;
    return (
      <div className="flex items-start gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
        <BellOff className="w-4 h-4 text-gray-500 flex-shrink-0 mt-0.5" />
        <p className="text-xs text-gray-400">Alerts are blocked for this site. To get them, allow notifications for this site in your phone&apos;s settings.</p>
      </div>
    );
  }

  // Off
  return (
    <div className={`rounded-xl border border-[#FFFF00]/30 bg-[#FFFF00]/[0.04] ${compact ? "px-3 py-2.5" : "px-4 py-3"}`}>
      <div className="flex items-center gap-3">
        <Bell className="w-4 h-4 text-[#FFFF00] flex-shrink-0" />
        <p className="flex-1 text-xs text-gray-300">
          {compact ? "Get an alert when an admin answers, even with your phone locked." : "Get an alert when an admin answers, even when your phone is locked."}
        </p>
        <button
          onClick={turnOn}
          disabled={busy}
          className="flex-shrink-0 rounded-lg bg-[#FFFF00] px-3 py-2 text-[11px] font-black uppercase tracking-widest text-black disabled:opacity-50"
        >
          {busy ? "…" : "Turn on"}
        </button>
      </div>
      {error && <p className="text-[#FF3333] text-xs mt-2">{error}</p>}
    </div>
  );
}
