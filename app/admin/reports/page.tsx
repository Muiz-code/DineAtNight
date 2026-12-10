"use client";

/* Admin → Tickets → Reports. Agents send these from the scanner's Report
   button; admins answer here. Two panes like a chat inbox: reports on the
   left, the open conversation on the right (one pane at a time on phones).
   Data comes from the shared store the bell keeps fresh (gateReportsStore). */

import { Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Archive, ArrowLeft, CheckCheck, Check, Inbox, RotateCcw, Search, SendHorizontal, ShieldOff, Ticket, TriangleAlert } from "lucide-react";
import { useConfirm } from "@/app/_components/ConfirmDialog";
import { logAdminAction } from "@/lib/adminLog";
import { toast } from "@/app/admin/_components/toastStore";
import { getReports, getServerReports, reportAction, startReportsPolling, subscribeReports } from "@/app/admin/_components/gateReportsStore";
import { QUICK_REPLIES, initials, reportTypeInfo, type GateReport, MAX_MESSAGE_LENGTH } from "@/lib/gateReportShared";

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
  const selectedId = params.get("id");
  const { reports, loaded, error } = useSyncExternalStore(subscribeReports, getReports, getServerReports);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");

  useEffect(() => startReportsPolling(), []);

  const counts = useMemo(
    () => ({
      all: reports.length,
      unread: reports.filter((r) => r.adminUnread).length,
      open: reports.filter((r) => r.status === "open").length,
      resolved: reports.filter((r) => r.status === "resolved").length,
    }),
    [reports],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return reports.filter((r) => {
      if (filter === "unread" && !r.adminUnread) return false;
      if (filter === "open" && r.status !== "open") return false;
      if (filter === "resolved" && r.status !== "resolved") return false;
      if (!q) return true;
      const hay = [r.scannerName, reportTypeInfo(r.type).label, r.eventTitle, r.ticketReference, r.phoneOf?.name, ...r.messages.map((m) => m.text)]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [reports, filter, query]);

  const selected = reports.find((r) => r.id === selectedId) ?? null;
  const open = (id: string | null) => router.replace(id ? `/admin/reports?id=${id}` : "/admin/reports", { scroll: false });

  return (
    <div className="w-full flex flex-col gap-4">
      <div className={selected ? "hidden md:block" : ""}>
        <h1 className="text-xl sm:text-2xl font-bold text-white uppercase tracking-widest">Reports</h1>
        <p className="text-gray-600 text-sm mt-0.5">Problems sent in by gate agents. Answers go straight to their scanner.</p>
      </div>

      <div className="flex rounded-xl border border-white/8 bg-[#0a0a0a] overflow-hidden h-[calc(100dvh-12.5rem)] md:h-[calc(100dvh-12rem)] min-h-[440px]">
        {/* ── Left: the list ── */}
        <aside className={`${selected ? "hidden md:flex" : "flex"} w-full md:w-[340px] lg:w-[380px] flex-shrink-0 flex-col border-r border-white/8 min-w-0`}>
          <div className="p-3 space-y-3 border-b border-white/8">
            <label className="flex items-center gap-2 rounded-lg bg-white/[0.04] border border-white/8 px-3 py-2 focus-within:border-white/20">
              <Search size={15} className="text-gray-500 flex-shrink-0" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name, ticket or words"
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

          <div className="flex-1 overflow-y-auto admin-scroll">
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
              shown.map((r) => <ReportRow key={r.id} r={r} active={r.id === selectedId} onClick={() => open(r.id)} />)
            )}
          </div>
        </aside>

        {/* ── Right: the conversation ── */}
        <section className={`${selected ? "flex" : "hidden md:flex"} flex-1 flex-col min-w-0`}>
          {selected ? (
            <Thread key={selected.id} r={selected} onBack={() => open(null)} />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center px-6">
              <div className="w-14 h-14 rounded-full bg-white/[0.04] flex items-center justify-center">
                <TriangleAlert size={22} className="text-gray-600" />
              </div>
              <p className="text-sm text-gray-400 mt-4">{selectedId && loaded ? "That report isn't in the list any more." : "Pick a report to read and answer it."}</p>
              <p className="text-xs text-gray-600 mt-1">Urgent ones (lost phone, admin needed, safety) are marked red.</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function ReportRow({ r, active, onClick }: { r: GateReport; active: boolean; onClick: () => void }) {
  const info = reportTypeInfo(r.type);
  const last = r.messages.at(-1);
  const urgent = info.urgent && r.status === "open";
  const seenByAgent = last?.from === "admin" && (r.agentSeenAt ?? 0) >= last.at;
  return (
    <button
      onClick={onClick}
      className={`w-full text-left flex gap-3 px-3 py-3 border-b border-white/[0.04] transition-colors ${active ? "bg-white/[0.07]" : "hover:bg-white/[0.03]"}`}
    >
      <Avatar name={r.scannerName} urgent={urgent} />
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-2">
          <span className={`truncate text-sm ${r.adminUnread ? "font-bold text-white" : "font-semibold text-gray-200"}`}>{r.scannerName}</span>
          <span className={`ml-auto flex-shrink-0 text-[11px] ${r.adminUnread ? "text-[#FFFF00]" : "text-gray-600"}`}>{listTime(r.updatedAt)}</span>
        </div>
        <div className="flex items-center gap-1.5 mt-0.5">
          <span className="truncate text-[11px] font-bold uppercase tracking-wider" style={{ color: urgent ? RED : r.status === "resolved" ? "#6b7280" : "#9ca3af" }}>
            {info.label}
          </span>
          {r.status === "resolved" && <span className="flex-shrink-0 text-[10px] font-bold text-green-500/80">· Resolved</span>}
        </div>
        <div className="flex items-center gap-1 mt-0.5">
          {last?.from === "admin" &&
            (seenByAgent ? <CheckCheck size={14} className="flex-shrink-0" style={{ color: CYAN }} /> : <Check size={14} className="flex-shrink-0 text-gray-500" />)}
          <span className={`truncate text-xs ${r.adminUnread ? "text-gray-200" : "text-gray-500"}`}>
            {last ? (last.from === "admin" ? `${last.name}: ${last.text}` : last.text) : ""}
          </span>
          {r.adminUnread && <span className="ml-auto flex-shrink-0 w-2.5 h-2.5 rounded-full" style={{ background: urgent ? RED : YELLOW }} aria-label="Unread" />}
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

function Thread({ r, onBack }: { r: GateReport; onBack: () => void }) {
  const info = reportTypeInfo(r.type);
  const urgent = info.urgent && r.status === "open";
  const visible = useTabVisible();
  const { confirm, dialog } = useConfirm();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState<"" | "status" | "cutoff">("");
  const list = useRef<HTMLDivElement>(null);
  const marking = useRef(false);

  // Opening it (or a new message arriving while it's open) marks it seen
  useEffect(() => {
    if (!r.adminUnread || !visible || marking.current) return;
    marking.current = true;
    reportAction(r.id, "seen")
      .catch((err) => console.error("[admin/reports] mark seen failed", err))
      .finally(() => {
        marking.current = false;
      });
  }, [r.id, r.adminUnread, r.messages.length, visible]);

  useEffect(() => {
    // Scroll only the message list (scrollIntoView also moves the page around it)
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [r.messages.length, r.status]);

  const send = async (body: string) => {
    const clean = body.trim();
    if (!clean || sending) return;
    setSending(true);
    try {
      await reportAction(r.id, "reply", clean);
      setText("");
    } catch (err) {
      console.error("[admin/reports] reply failed", err);
      toast.error(err instanceof Error ? err.message : "Couldn't send that. Try again.");
    } finally {
      setSending(false);
    }
  };

  const toggleStatus = async () => {
    const resolving = r.status === "open";
    setBusy("status");
    try {
      await reportAction(r.id, resolving ? "resolve" : "reopen");
      await logAdminAction(
        resolving ? "RESOLVE_GATE_REPORT" : "REOPEN_GATE_REPORT",
        `${resolving ? "Resolved" : "Reopened"} gate report "${info.label}" from ${r.scannerName}`,
        { type: "gate_report", id: r.id, name: r.scannerName },
      );
      toast.success(resolving ? `Resolved. ${r.scannerName} has been told.` : "Reopened.");
    } catch (err) {
      console.error("[admin/reports] status change failed", err);
      toast.error(err instanceof Error ? err.message : "Couldn't save that. Try again.");
    } finally {
      setBusy("");
    }
  };

  const cutOff = async () => {
    const who = r.phoneOf;
    if (!who) return;
    const ok = await confirm({
      title: `Cut off ${who.name}'s login?`,
      message: `Whoever has ${who.name}'s phone is signed out straight away and the code stops working. Their scan history is kept. Give ${who.name} a new login from Tickets → Scanner when they're safe.`,
      confirmLabel: "Cut off login",
      danger: true,
    });
    if (!ok) return;
    setBusy("cutoff");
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

  const subtitle = [r.eventTitle, r.ticketReference ? `Ticket ${r.ticketReference}` : null, r.phoneOf ? `Phone: ${r.phoneOf.name}` : null].filter(Boolean).join(" · ");

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Header */}
      <header className="flex items-center gap-3 px-3 sm:px-4 py-3 border-b border-white/8">
        <button onClick={onBack} className="md:hidden p-1.5 -ml-1 rounded-lg text-gray-400 hover:text-white hover:bg-white/5" aria-label="Back to reports">
          <ArrowLeft size={18} />
        </button>
        <Avatar name={r.scannerName} urgent={urgent} size={38} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="truncate font-bold text-white text-sm">{r.scannerName}</span>
            <span
              className="hidden sm:inline flex-shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded"
              style={urgent ? { color: RED, background: "rgba(255,51,51,0.12)" } : { color: "#9ca3af", background: "rgba(255,255,255,0.06)" }}
            >
              {info.label}
            </span>
          </div>
          {/* Phones: the type goes on its own line so the name isn't squeezed out */}
          <p className="sm:hidden truncate text-[11px] font-bold uppercase tracking-wider mt-0.5" style={{ color: urgent ? RED : "#9ca3af" }}>
            {info.label}
          </p>
          <p className="truncate text-xs text-gray-500 mt-0.5">{subtitle || "Gate agent"}</p>
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          {r.ticketReference && (
            <a
              href={`/admin/tickets?search=${encodeURIComponent(r.ticketReference)}${r.eventId ? `&event=${encodeURIComponent(r.eventId)}` : ""}`}
              title="Find this ticket"
              className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/5"
            >
              <Ticket size={17} />
            </a>
          )}
          {r.type === "lost_phone" && r.phoneOf && (
            <button
              onClick={cutOff}
              disabled={busy !== ""}
              title={`Cut off ${r.phoneOf.name}'s login`}
              aria-label={`Cut off ${r.phoneOf.name}'s login`}
              className="flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-bold text-[#FF3333] border border-[#FF3333]/40 hover:bg-[#FF3333]/10 disabled:opacity-50"
            >
              <ShieldOff size={15} />
              <span className="hidden sm:inline">Cut off login</span>
            </button>
          )}
          <button
            onClick={toggleStatus}
            disabled={busy !== ""}
            title={r.status === "open" ? "Mark resolved" : "Reopen"}
            className="flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-bold text-gray-300 border border-white/10 hover:text-white hover:bg-white/5 disabled:opacity-50"
          >
            {r.status === "open" ? <Archive size={15} /> : <RotateCcw size={15} />}
            <span className="hidden sm:inline">{r.status === "open" ? "Resolve" : "Reopen"}</span>
          </button>
        </div>
      </header>

      {/* Messages */}
      <div ref={list} className="flex-1 min-h-0 overflow-y-auto overscroll-contain admin-scroll px-3 sm:px-6 py-4 space-y-2">
        <SystemNote>
          {info.label} reported at the gate · {dayLabel(r.createdAt)} {timeOf(r.createdAt)}
          {info.urgent ? " · Urgent" : ""}
        </SystemNote>
        {r.messages.map((m, i) => {
          const prev = r.messages[i - 1];
          const newDay = !prev || !sameDay(prev.at, m.at);
          const mine = m.from === "admin";
          const seen = mine && (r.agentSeenAt ?? 0) >= m.at;
          const showName = mine && (!prev || prev.from !== "admin" || prev.name !== m.name);
          return (
            <div key={m.id}>
              {newDay && (
                <div className="flex justify-center my-3">
                  <span className="text-[11px] font-semibold text-gray-400 bg-white/[0.06] px-3 py-1 rounded-full">{dayLabel(m.at)}</span>
                </div>
              )}
              <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                <div
                  className={`max-w-[85%] sm:max-w-[70%] rounded-2xl px-3.5 py-2 ${mine ? "rounded-br-md" : "rounded-bl-md"}`}
                  style={mine ? { background: "rgba(255,255,0,0.12)", border: "1px solid rgba(255,255,0,0.18)" } : { background: "#1a1a1a", border: "1px solid rgba(255,255,255,0.06)" }}
                >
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
            </div>
          );
        })}
        {r.status === "resolved" && (
          <SystemNote>
            Resolved{r.resolvedBy ? ` by ${r.resolvedBy}` : ""}
            {r.resolvedAt ? ` · ${dayLabel(r.resolvedAt)} ${timeOf(r.resolvedAt)}` : ""}. If {r.scannerName} writes again, it reopens.
          </SystemNote>
        )}
      </div>

      {/* Quick replies + composer */}
      <div className="border-t border-white/8 px-3 sm:px-4 pt-3 pb-3">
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
            placeholder={`Answer ${r.scannerName}`}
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
          Goes to {r.scannerName}&apos;s scanner straight away. Enter to send, Shift+Enter for a new line.
        </p>
      </div>
      {dialog}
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
