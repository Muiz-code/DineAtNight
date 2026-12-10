"use client";

/* Admin → Tickets → Reports. Agents send these from the scanner's Report
   button; admins answer here. Like a chat inbox: one conversation per agent
   on the left, the open conversation on the right (one pane at a time on
   phones). Each report the agent sent shows in their chat as a card with its
   own ticket link and Resolve, and every reply goes to one chosen report, so
   "Let them in" is never ambiguous. Data comes from the shared store the bell
   keeps fresh (gateReportsStore). */

import { Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Archive, ArrowLeft, CheckCheck, Check, ChevronDown, CornerDownRight, Inbox, RotateCcw, Search, SendHorizontal, ShieldOff, Ticket, TriangleAlert, X } from "lucide-react";
import { useConfirm } from "@/app/_components/ConfirmDialog";
import { logAdminAction } from "@/lib/adminLog";
import { toast } from "@/app/admin/_components/toastStore";
import { getReports, getServerReports, reportAction, startReportsPolling, subscribeReports } from "@/app/admin/_components/gateReportsStore";
import { QUICK_REPLIES, initials, reportTypeInfo, type GateReport, type ReportMessage, MAX_MESSAGE_LENGTH } from "@/lib/gateReportShared";

type Filter = "all" | "unread" | "open" | "resolved";
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "open", label: "Open" },
  { key: "resolved", label: "Resolved" },
];

const RED = "#FF3333";
const YELLOW = "#FFFF00";
const CYAN = "#22D3EE";

/* ── Time helpers ── */

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
const timeOf = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
function dayLabel(at: number) {
  const now = Date.now();
  if (sameDay(at, now)) return "Today";
  if (sameDay(at, now - 86_400_000)) return "Yesterday";
  return new Date(at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}
/** List column: time today, otherwise the date. */
const listTime = (at: number) => (sameDay(at, Date.now()) ? timeOf(at) : new Date(at).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "2-digit" }));

/** Background tabs don't count as "seen": the agent would be told we read it. */
const subscribeVisibility = (cb: () => void) => {
  document.addEventListener("visibilitychange", cb);
  return () => document.removeEventListener("visibilitychange", cb);
};
const useTabVisible = () =>
  useSyncExternalStore(
    subscribeVisibility,
    () => document.visibilityState === "visible",
    () => true,
  );

/* ── One conversation per agent ── */

type Convo = {
  scannerId: string;
  scannerName: string;
  /** Oldest first, as they appear in the chat */
  reports: GateReport[];
  updatedAt: number;
  unread: number;
  open: number;
  urgentOpen: boolean;
  /** The newest message across all their reports, with the report it belongs to */
  last: { m: ReportMessage; r: GateReport } | null;
};

function groupByAgent(reports: GateReport[]): Convo[] {
  const map = new Map<string, GateReport[]>();
  for (const r of reports) map.set(r.scannerId, [...(map.get(r.scannerId) ?? []), r]);
  return [...map.values()]
    .map((list) => {
      const sorted = [...list].sort((a, b) => a.createdAt - b.createdAt);
      const newest = [...list].sort((a, b) => b.updatedAt - a.updatedAt)[0];
      let last: Convo["last"] = null;
      for (const r of list) for (const m of r.messages) if (!last || m.at > last.m.at) last = { m, r };
      return {
        scannerId: newest.scannerId,
        scannerName: newest.scannerName,
        reports: sorted,
        updatedAt: newest.updatedAt,
        unread: list.filter((r) => r.adminUnread).length,
        open: list.filter((r) => r.status === "open").length,
        urgentOpen: list.some((r) => r.status === "open" && reportTypeInfo(r.type).urgent),
        last,
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** "Problem with a ticket · Ada Obi" — what tells two reports apart. */
function reportName(r: GateReport) {
  const who = r.ticketHolder ?? r.ticketReference ?? r.phoneOf?.name;
  return `${reportTypeInfo(r.type).label}${who ? ` · ${who}` : ""}`;
}

/** Which report a reply goes to by default: the open one with the latest activity, else the latest. */
function defaultTarget(c: Convo): GateReport {
  const byActivity = [...c.reports].sort((a, b) => b.updatedAt - a.updatedAt);
  return byActivity.find((r) => r.status === "open") ?? byActivity[0];
}

function Avatar({ name, urgent, size = 40 }: { name: string; urgent?: boolean; size?: number }) {
  return (
    <div
      className="relative flex-shrink-0 rounded-full flex items-center justify-center font-bold text-black"
      style={{ width: size, height: size, fontSize: size * 0.36, background: urgent ? RED : YELLOW }}
      aria-hidden
    >
      {initials(name)}
    </div>
  );
}

/* ── Page ── */

export default function GateReportsPage() {
  return (
    <Suspense fallback={null}>
      <GateReportsInbox />
    </Suspense>
  );
}

function GateReportsInbox() {
  const router = useRouter();
  const params = useSearchParams();
  const { reports, loaded, error } = useSyncExternalStore(subscribeReports, getReports, getServerReports);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");

  useEffect(() => startReportsPolling(), []);

  const convos = useMemo(() => groupByAgent(reports), [reports]);

  // ?agent=<scannerId>, or ?id=<reportId> from the bell and notifications (opens that agent's chat on that report)
  const linkedReport = reports.find((r) => r.id === params.get("id")) ?? null;
  const agentId = params.get("agent") ?? linkedReport?.scannerId ?? null;
  const selected = convos.find((c) => c.scannerId === agentId) ?? null;

  const counts = useMemo(
    () => ({
      all: convos.length,
      unread: convos.filter((c) => c.unread > 0).length,
      open: convos.filter((c) => c.open > 0).length,
      resolved: convos.filter((c) => c.open === 0).length,
    }),
    [convos],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return convos.filter((c) => {
      if (filter === "unread" && c.unread === 0) return false;
      if (filter === "open" && c.open === 0) return false;
      if (filter === "resolved" && c.open > 0) return false;
      if (!q) return true;
      const hay = [
        c.scannerName,
        ...c.reports.flatMap((r) => [reportTypeInfo(r.type).label, r.eventTitle, r.ticketReference, r.ticketHolder, r.phoneOf?.name, ...r.messages.map((m) => m.text)]),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [convos, filter, query]);

  const open = (scannerId: string | null) =>
    router.replace(scannerId ? `/admin/reports?agent=${encodeURIComponent(scannerId)}` : "/admin/reports", { scroll: false });

  return (
    <div className="w-full flex flex-col gap-4">
      <div className={selected ? "hidden md:block" : ""}>
        <h1 className="text-xl sm:text-2xl font-bold text-white uppercase tracking-widest">Reports</h1>
        <p className="text-gray-600 text-sm mt-0.5">Problems sent in by gate agents, one chat per agent. Answers go straight to their scanner.</p>
      </div>

      <div className="flex rounded-xl border border-white/8 bg-[#0a0a0a] overflow-hidden h-[calc(100dvh-12.5rem)] md:h-[calc(100dvh-12rem)] min-h-[440px]">
        {/* ── Left: one row per agent ── */}
        <aside className={`${selected ? "hidden md:flex" : "flex"} w-full md:w-[340px] lg:w-[380px] flex-shrink-0 flex-col border-r border-white/8 min-w-0`}>
          <div className="p-3 space-y-3 border-b border-white/8">
            <label className="flex items-center gap-2 rounded-lg bg-white/[0.04] border border-white/8 px-3 py-2 focus-within:border-white/20">
              <Search size={15} className="text-gray-500 flex-shrink-0" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search agent, customer, ticket or words"
                className="bg-transparent outline-none text-sm text-white placeholder:text-gray-600 w-full"
              />
            </label>
            <div className="flex gap-1.5 overflow-x-auto scrollbar-hide">
              {FILTERS.map((f) => {
                const on = filter === f.key;
                const n = counts[f.key];
                return (
                  <button
                    key={f.key}
                    onClick={() => setFilter(f.key)}
                    className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-bold transition-colors border ${
                      on ? "bg-[#FFFF00] text-black border-[#FFFF00]" : "text-gray-400 border-white/10 hover:text-white hover:bg-white/5"
                    }`}
                  >
                    {f.label}
                    {f.key !== "all" && n > 0 && <span className={`ml-1.5 ${on ? "text-black/60" : "text-gray-600"}`}>{n}</span>}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain admin-scroll">
            {error && <p className="px-4 py-2 text-xs text-[#FF3333]">{error}</p>}
            {!loaded ? (
              <ListSkeleton />
            ) : shown.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <Inbox size={28} className="mx-auto text-gray-700" />
                <p className="text-sm text-gray-400 mt-3">{reports.length === 0 ? "No reports yet" : "Nothing matches"}</p>
                <p className="text-xs text-gray-600 mt-1">
                  {reports.length === 0 ? "When an agent taps Report at the gate, it lands here and the bell rings." : "Try another filter or search."}
                </p>
              </div>
            ) : (
              shown.map((c) => <ConvoRow key={c.scannerId} c={c} active={c.scannerId === selected?.scannerId} onClick={() => open(c.scannerId)} />)
            )}
          </div>
        </aside>

        {/* ── Right: the agent's chat ── */}
        <section className={`${selected ? "flex" : "hidden md:flex"} flex-1 flex-col min-w-0`}>
          {selected ? (
            <Thread key={`${selected.scannerId}:${linkedReport?.id ?? ""}`} c={selected} linkedId={linkedReport?.scannerId === selected.scannerId ? linkedReport.id : null} onBack={() => open(null)} />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center px-6">
              <div className="w-14 h-14 rounded-full bg-white/[0.04] flex items-center justify-center">
                <TriangleAlert size={22} className="text-gray-600" />
              </div>
              <p className="text-sm text-gray-400 mt-4">{agentId && loaded ? "That chat isn't in the list any more." : "Pick an agent to read and answer their reports."}</p>
              <p className="text-xs text-gray-600 mt-1">Urgent ones (lost phone, admin needed, safety) are marked red.</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function ConvoRow({ c, active, onClick }: { c: Convo; active: boolean; onClick: () => void }) {
  const last = c.last;
  const seenByAgent = last?.m.from === "admin" && (last.r.agentSeenAt ?? 0) >= last.m.at;
  const statusLine =
    c.open > 0
      ? `${c.open} open${c.reports.length > c.open ? ` · ${c.reports.length - c.open} resolved` : ""}`
      : `${c.reports.length} resolved`;
  return (
    <button
      onClick={onClick}
      className={`w-full text-left flex gap-3 px-3 py-3 border-b border-white/[0.04] transition-colors ${active ? "bg-white/[0.07]" : "hover:bg-white/[0.03]"}`}
    >
      <Avatar name={c.scannerName} urgent={c.urgentOpen} />
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-2">
          <span className={`truncate text-sm ${c.unread ? "font-bold text-white" : "font-semibold text-gray-200"}`}>{c.scannerName}</span>
          <span className={`ml-auto flex-shrink-0 text-[11px] ${c.unread ? "text-[#FFFF00]" : "text-gray-600"}`}>{listTime(c.updatedAt)}</span>
        </div>
        <p className="truncate text-[11px] font-bold uppercase tracking-wider mt-0.5" style={{ color: c.urgentOpen ? RED : c.open ? "#9ca3af" : "#6b7280" }}>
          {statusLine}
          {c.urgentOpen && " · Urgent"}
        </p>
        <div className="flex items-center gap-1 mt-0.5">
          {last?.m.from === "admin" &&
            (seenByAgent ? <CheckCheck size={14} className="flex-shrink-0" style={{ color: CYAN }} /> : <Check size={14} className="flex-shrink-0 text-gray-500" />)}
          <span className={`truncate text-xs ${c.unread ? "text-gray-200" : "text-gray-500"}`}>
            {last ? (last.m.from === "admin" ? `${last.m.name}: ${last.m.text}` : last.m.text) : ""}
          </span>
          {c.unread > 0 && (
            <span
              className="ml-auto flex-shrink-0 min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold text-black flex items-center justify-center"
              style={{ background: c.urgentOpen ? RED : YELLOW }}
              aria-label={`${c.unread} unread`}
            >
              {c.unread}
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

function ListSkeleton() {
  return (
    <div className="animate-pulse">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex gap-3 px-3 py-3 border-b border-white/[0.04]">
          <div className="w-10 h-10 rounded-full bg-white/[0.06]" />
          <div className="flex-1 space-y-2 py-1">
            <div className="h-3 w-1/2 rounded bg-white/[0.06]" />
            <div className="h-2.5 w-3/4 rounded bg-white/[0.04]" />
          </div>
        </div>
      ))}
    </div>
  );
}

/* ── Conversation ── */

type Item =
  | { kind: "report"; at: number; r: GateReport }
  | { kind: "msg"; at: number; r: GateReport; m: ReportMessage }
  | { kind: "resolved"; at: number; r: GateReport };

/** Every report card, message and "resolved" note from this agent, in time order. */
function timeline(c: Convo): Item[] {
  const items: Item[] = [];
  for (const r of c.reports) {
    items.push({ kind: "report", at: r.createdAt, r });
    for (const m of r.messages) items.push({ kind: "msg", at: m.at, r, m });
    if (r.status === "resolved" && r.resolvedAt) items.push({ kind: "resolved", at: r.resolvedAt, r });
  }
  const rank = { report: 0, msg: 1, resolved: 2 } as const;
  return items.sort((a, b) => a.at - b.at || rank[a.kind] - rank[b.kind]);
}

function Thread({ c, linkedId, onBack }: { c: Convo; linkedId: string | null; onBack: () => void }) {
  const visible = useTabVisible();
  const { confirm, dialog } = useConfirm();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState<string>(""); // the report id being changed
  const [picking, setPicking] = useState(false);
  // The report replies go to: the linked one, else the one picked, else the latest open one
  const [pickedId, setPickedId] = useState<string | null>(linkedId);
  const target = c.reports.find((r) => r.id === pickedId) ?? defaultTarget(c);
  const many = c.reports.length > 1;
  const list = useRef<HTMLDivElement>(null);
  const marking = useRef(false);
  const items = useMemo(() => timeline(c), [c]);
  const messageCount = c.reports.reduce((n, r) => n + r.messages.length, 0);
  const events = [...new Set(c.reports.map((r) => r.eventTitle).filter(Boolean))];

  // Opening the chat (or a new message arriving while it's open) marks all of it seen
  const unreadIds = c.reports.filter((r) => r.adminUnread).map((r) => r.id).join(",");
  useEffect(() => {
    if (!unreadIds || !visible || marking.current) return;
    marking.current = true;
    Promise.all(unreadIds.split(",").map((id) => reportAction(id, "seen")))
      .catch((err) => console.error("[admin/reports] mark seen failed", err))
      .finally(() => {
        marking.current = false;
      });
  }, [unreadIds, visible]);

  useEffect(() => {
    // Scroll only the message list (scrollIntoView also moves the page around it)
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messageCount, items.length]);

  const send = async (body: string) => {
    const clean = body.trim();
    if (!clean || sending) return;
    setSending(true);
    try {
      await reportAction(target.id, "reply", clean);
      setText("");
    } catch (err) {
      console.error("[admin/reports] reply failed", err);
      toast.error(err instanceof Error ? err.message : "Couldn't send that. Try again.");
    } finally {
      setSending(false);
    }
  };

  const toggleStatus = async (r: GateReport) => {
    const resolving = r.status === "open";
    const label = reportTypeInfo(r.type).label;
    setBusy(r.id);
    try {
      await reportAction(r.id, resolving ? "resolve" : "reopen");
      await logAdminAction(
        resolving ? "RESOLVE_GATE_REPORT" : "REOPEN_GATE_REPORT",
        `${resolving ? "Resolved" : "Reopened"} gate report "${label}" from ${r.scannerName}`,
        { type: "gate_report", id: r.id, name: r.scannerName },
      );
      toast.success(resolving ? `Resolved. ${r.scannerName} has been told.` : "Reopened.", { description: reportName(r) });
    } catch (err) {
      console.error("[admin/reports] status change failed", err);
      toast.error(err instanceof Error ? err.message : "Couldn't save that. Try again.");
    } finally {
      setBusy("");
    }
  };

  const cutOff = async (r: GateReport) => {
    const who = r.phoneOf;
    if (!who) return;
    const ok = await confirm({
      title: `Cut off ${who.name}'s login?`,
      message: `Whoever has ${who.name}'s phone is signed out straight away and the code stops working. Their scan history is kept. Give ${who.name} a new login from Tickets → Scanner when they're safe.`,
      confirmLabel: "Cut off login",
      danger: true,
    });
    if (!ok) return;
    setBusy(r.id);
    try {
      const res = await fetch("/api/admin/scanners", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke", id: who.id }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        if (!data) console.error("[admin/reports] scanners route returned no JSON, status", res.status);
        toast.error(data?.error === "Scanner not found." ? `${who.name}'s login was already removed.` : (data?.error ?? "Couldn't cut off that login. Try again."));
        return;
      }
      await logAdminAction("REVOKE_SCANNER", `Revoked ticket scanner "${who.name}" (lost phone, reported by ${r.scannerName})`, { type: "scanner", id: who.id, name: who.name });
      await reportAction(r.id, "reply", `${who.name}'s login has been cut off. That phone can't scan any more.`);
      toast.success(`${who.name}'s login is cut off.`);
    } catch (err) {
      console.error("[admin/reports] cut off failed", err);
      toast.error("Network error. Please check your connection and try again.");
    } finally {
      setBusy("");
    }
  };

  const subtitle = [`${c.reports.length} report${c.reports.length === 1 ? "" : "s"}`, c.open ? `${c.open} open` : "all resolved", ...events].join(" · ");
  const pickOrder = [...c.reports].sort((a, b) => Number(b.status === "open") - Number(a.status === "open") || b.updatedAt - a.updatedAt);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Header */}
      <header className="flex items-center gap-3 px-3 sm:px-4 py-3 border-b border-white/8">
        <button onClick={onBack} className="md:hidden p-1.5 -ml-1 rounded-lg text-gray-400 hover:text-white hover:bg-white/5" aria-label="Back to reports">
          <ArrowLeft size={18} />
        </button>
        <Avatar name={c.scannerName} urgent={c.urgentOpen} size={38} />
        <div className="min-w-0 flex-1">
          <span className="block truncate font-bold text-white text-sm">{c.scannerName}</span>
          <p className="truncate text-xs text-gray-500 mt-0.5">{subtitle}</p>
        </div>
      </header>

      {/* Report cards and messages, oldest first */}
      <div ref={list} className="flex-1 min-h-0 overflow-y-auto overscroll-contain admin-scroll px-3 sm:px-6 py-4 space-y-2">
        {items.map((it, i) => {
          const prev = items[i - 1];
          const newDay = !prev || !sameDay(prev.at, it.at);
          return (
            <div key={`${it.kind}-${it.r.id}-${it.kind === "msg" ? it.m.id : ""}`}>
              {newDay && (
                <div className="flex justify-center my-3">
                  <span className="text-[11px] font-semibold text-gray-400 bg-white/[0.06] px-3 py-1 rounded-full">{dayLabel(it.at)}</span>
                </div>
              )}
              {it.kind === "report" ? (
                <ReportCard
                  r={it.r}
                  targeted={many && it.r.id === target.id}
                  busy={busy === it.r.id}
                  disabled={busy !== ""}
                  onReply={many ? () => setPickedId(it.r.id) : undefined}
                  onToggle={() => toggleStatus(it.r)}
                  onCutOff={() => cutOff(it.r)}
                />
              ) : it.kind === "resolved" ? (
                <SystemNote>
                  {reportName(it.r)}: resolved{it.r.resolvedBy ? ` by ${it.r.resolvedBy}` : ""} · {timeOf(it.at)}
                </SystemNote>
              ) : (
                <Bubble
                  m={it.m}
                  r={it.r}
                  // Which report it's about, when the agent has more than one and it changed
                  tag={many && !(prev && prev.r.id === it.r.id) ? reportName(it.r) : null}
                  showName={it.m.from === "admin" && !(prev?.kind === "msg" && prev.m.from === "admin" && prev.m.name === it.m.name && prev.r.id === it.r.id)}
                  onPick={many ? () => setPickedId(it.r.id) : undefined}
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Reply target + quick replies + composer */}
      <div className="border-t border-white/8 px-3 sm:px-4 pt-3 pb-3">
        {many && (
          <div className="relative mb-2">
            <button
              onClick={() => setPicking((p) => !p)}
              aria-expanded={picking}
              className="w-full flex items-center gap-2 rounded-lg bg-white/[0.04] border border-white/10 hover:border-white/20 px-3 py-2 text-left"
            >
              <CornerDownRight size={14} className="flex-shrink-0 text-[#FFFF00]" />
              <span className="text-[11px] uppercase tracking-widest text-gray-500 flex-shrink-0">Replying to</span>
              <span className="truncate text-xs font-semibold text-white">{reportName(target)}</span>
              {target.status === "resolved" && <span className="flex-shrink-0 text-[10px] font-bold text-green-500/80">Resolved</span>}
              <ChevronDown size={14} className={`ml-auto flex-shrink-0 text-gray-500 transition-transform ${picking ? "rotate-180" : ""}`} />
            </button>
            {picking && (
              <div className="absolute bottom-full mb-1 left-0 right-0 z-10 rounded-lg border border-white/10 bg-[#141414] shadow-2xl max-h-64 overflow-y-auto overscroll-contain">
                <div className="flex items-center justify-between px-3 py-2 border-b border-white/8">
                  <span className="text-[11px] uppercase tracking-widest text-gray-500">Which report?</span>
                  <button onClick={() => setPicking(false)} aria-label="Close" className="text-gray-500 hover:text-white">
                    <X size={14} />
                  </button>
                </div>
                {pickOrder.map((r) => {
                  const urgent = reportTypeInfo(r.type).urgent && r.status === "open";
                  return (
                    <button
                      key={r.id}
                      onClick={() => {
                        setPickedId(r.id);
                        setPicking(false);
                      }}
                      className={`w-full flex items-center gap-2 px-3 py-2.5 text-left hover:bg-white/[0.05] ${r.id === target.id ? "bg-white/[0.06]" : ""}`}
                    >
                      <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: r.status === "open" ? (urgent ? RED : YELLOW) : "#4b5563" }} />
                      <span className="truncate text-xs text-gray-200">{reportName(r)}</span>
                      <span className="ml-auto flex-shrink-0 text-[10px] text-gray-500">
                        {r.status === "open" ? "Open" : "Resolved"} · {timeOf(r.createdAt)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        <div className="flex gap-1.5 overflow-x-auto scrollbar-hide pb-2">
          {QUICK_REPLIES.map((q) => (
            <button
              key={q}
              onClick={() => send(q)}
              disabled={sending}
              className="flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold text-gray-300 border border-white/10 hover:border-[#FFFF00]/40 hover:text-white disabled:opacity-50"
            >
              {q}
            </button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(text);
          }}
          className="flex items-end gap-2"
        >
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send(text);
              }
            }}
            rows={1}
            maxLength={MAX_MESSAGE_LENGTH}
            placeholder={`Answer ${c.scannerName}`}
            className="flex-1 resize-none max-h-32 rounded-2xl bg-white/[0.04] border border-white/10 focus:border-white/25 outline-none px-4 py-2.5 text-sm text-white placeholder:text-gray-600"
          />
          <button
            type="submit"
            disabled={sending || !text.trim()}
            aria-label="Send"
            className="flex-shrink-0 w-10 h-10 rounded-full flex items-center justify-center bg-[#FFFF00] text-black disabled:opacity-40 transition-opacity"
          >
            <SendHorizontal size={17} />
          </button>
        </form>
        <p className="text-[11px] text-gray-600 mt-2 px-1">
          Goes to {c.scannerName}&apos;s scanner straight away{many ? ", on the report above" : ""}. Enter to send, Shift+Enter for a new line.
        </p>
      </div>
      {dialog}
    </div>
  );
}

/** One report the agent sent: what it's about, and its own ticket link, Resolve and (lost phone) Cut off. */
function ReportCard({
  r,
  targeted,
  busy,
  disabled,
  onReply,
  onToggle,
  onCutOff,
}: {
  r: GateReport;
  targeted: boolean;
  busy: boolean;
  disabled: boolean;
  onReply?: () => void;
  onToggle: () => void;
  onCutOff: () => void;
}) {
  const info = reportTypeInfo(r.type);
  const urgent = info.urgent && r.status === "open";
  const accent = urgent ? RED : r.status === "open" ? YELLOW : "#4b5563";
  const details = [
    r.ticketHolder,
    r.ticketReference ? `Ticket ${r.ticketReference}` : null,
    r.phoneOf ? `Phone: ${r.phoneOf.name}` : null,
    r.eventTitle,
  ].filter(Boolean);
  return (
    <div className="flex justify-center my-3">
      <div
        className="w-full max-w-md rounded-xl border bg-white/[0.02] px-3.5 py-3 transition-colors"
        style={{ borderColor: targeted ? `${YELLOW}80` : `${accent}55`, boxShadow: targeted ? `0 0 0 1px ${YELLOW}40` : undefined }}
      >
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: accent }} />
          <span className="truncate text-[11px] font-bold uppercase tracking-wider" style={{ color: urgent ? RED : "#d1d5db" }}>
            {info.label}
          </span>
          <span className={`ml-auto flex-shrink-0 text-[10px] font-bold uppercase tracking-widest ${r.status === "open" ? (urgent ? "text-[#FF3333]" : "text-[#FFFF00]") : "text-green-500/80"}`}>
            {r.status === "open" ? (urgent ? "Urgent" : "Open") : "Resolved"}
          </span>
        </div>
        {details.length > 0 && <p className="text-xs text-gray-400 mt-1.5 break-words">{details.join(" · ")}</p>}
        <p className="text-[10px] text-gray-600 mt-1">Reported {timeOf(r.createdAt)}</p>
        <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
          {onReply && (
            <button
              onClick={onReply}
              className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold border ${targeted ? "text-black bg-[#FFFF00] border-[#FFFF00]" : "text-gray-300 border-white/10 hover:text-white hover:bg-white/5"}`}
            >
              <CornerDownRight size={13} /> {targeted ? "Replying here" : "Reply to this"}
            </button>
          )}
          {r.ticketReference && (
            <a
              href={`/admin/tickets?search=${encodeURIComponent(r.ticketReference)}${r.eventId ? `&event=${encodeURIComponent(r.eventId)}` : ""}`}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-gray-300 border border-white/10 hover:text-white hover:bg-white/5"
            >
              <Ticket size={13} /> Ticket
            </a>
          )}
          {r.type === "lost_phone" && r.phoneOf && (
            <button
              onClick={onCutOff}
              disabled={disabled}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-[#FF3333] border border-[#FF3333]/40 hover:bg-[#FF3333]/10 disabled:opacity-50"
            >
              <ShieldOff size={13} /> Cut off login
            </button>
          )}
          <button
            onClick={onToggle}
            disabled={disabled}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-gray-300 border border-white/10 hover:text-white hover:bg-white/5 disabled:opacity-50"
          >
            {r.status === "open" ? <Archive size={13} /> : <RotateCcw size={13} />}
            {busy ? "Saving…" : r.status === "open" ? "Resolve" : "Reopen"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Bubble({ m, r, tag, showName, onPick }: { m: ReportMessage; r: GateReport; tag: string | null; showName: boolean; onPick?: () => void }) {
  const mine = m.from === "admin";
  const seen = mine && (r.agentSeenAt ?? 0) >= m.at;
  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div
        onClick={onPick}
        className={`max-w-[85%] sm:max-w-[70%] rounded-2xl px-3.5 py-2 ${mine ? "rounded-br-md" : "rounded-bl-md"} ${onPick ? "cursor-pointer" : ""}`}
        style={mine ? { background: "rgba(255,255,0,0.12)", border: "1px solid rgba(255,255,0,0.18)" } : { background: "#1a1a1a", border: "1px solid rgba(255,255,255,0.06)" }}
      >
        {tag && (
          <p className="flex items-center gap-1 text-[10px] font-semibold text-gray-500 mb-1 truncate">
            <CornerDownRight size={11} className="flex-shrink-0" /> {tag}
          </p>
        )}
        {showName && <p className="text-[11px] font-bold text-[#FFFF00]/80 mb-0.5">{m.name}</p>}
        <p className="text-sm text-gray-100 whitespace-pre-wrap break-words">{m.text}</p>
        <div className="flex items-center justify-end gap-1 mt-1">
          <span className="text-[10px] text-gray-500">{timeOf(m.at)}</span>
          {mine &&
            (seen ? (
              <CheckCheck size={13} style={{ color: CYAN }} aria-label="Seen" />
            ) : (
              <Check size={13} className="text-gray-500" aria-label="Sent" />
            ))}
        </div>
      </div>
    </div>
  );
}

function SystemNote({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex justify-center my-2">
      <span className="text-center text-[11px] font-medium text-[#FFFF00]/80 bg-[#FFFF00]/[0.06] border border-[#FFFF00]/15 px-3 py-1.5 rounded-lg max-w-[90%]">
        {children}
      </span>
    </div>
  );
}
