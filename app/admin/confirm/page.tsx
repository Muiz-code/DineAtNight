"use client";

export const dynamic = "force-dynamic";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { Check, ChevronDown, Copy, KeyRound, Link2, Plus, RefreshCw, Share2, ShieldCheck, ShieldOff, Ticket, Trash2, UserCheck, Users, X, Activity } from "lucide-react";
import TicketScanner from "@/app/_components/TicketScanner";
import GateControls from "@/app/_components/GateControls";
import { useConfirm } from "@/app/_components/ConfirmDialog";
import { logAdminAction } from "@/lib/adminLog";
import type { LogChange } from "@/lib/logChanges";
import { toast } from "@/app/admin/_components/toastStore";
import type { GateInfo, ScannerSummary } from "@/lib/scanners";

const NO_GATE: GateInfo = { event: null, progress: null, failed: null };

const STATUS: Record<ScannerSummary["status"], { label: string; color: string }> = {
  code_issued: { label: "Code not used", color: "#FFFF00" },
  logged_in: { label: "Logged in", color: "#00FF41" },
  logged_out: { label: "Logged out", color: "rgba(255,255,255,0.45)" },
  revoked: { label: "Revoked", color: "#FF3333" },
};

const SCAN_URL = `${(process.env.NEXT_PUBLIC_APP_URL ?? "https://www.dineatnight.com").replace(/\/$/, "")}/scan`;

/** The message an admin sends a new gate agent. */
const agentMessage = ({ name, code }: { name: string; code: string }) =>
  [
    `Hi ${name}, you're scanning tickets at the Dine At Night gate.`,
    "",
    `1. Open ${SCAN_URL} on your phone`,
    `2. Enter this code: ${code}`,
    "",
    "The code works once, on one phone. Don't log out until your shift ends, and don't share it.",
  ].join("\n");

const timeOf = (ms: number | null) =>
  ms
    ? new Date(ms).toLocaleString("en-NG", { hour: "numeric", minute: "2-digit", day: "numeric", month: "short" })
    : "—";

const card = "rounded-xl border border-white/8 bg-[#0a0a0a]";

/* ── Data: scanner accounts + check-in progress, refreshed every 30s ── */
function useScannerData() {
  const [scanners, setScanners] = useState<ScannerSummary[]>([]);
  const [gate, setGate] = useState<GateInfo>(NO_GATE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // Refreshes every 30s: only toast when it first stops working, not on every retry
  const failing = useRef(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/scanners", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setScanners(data.scanners);
      setGate(data.gate ?? NO_GATE);
      setError("");
      failing.current = false;
    } catch (err) {
      console.error("[admin/confirm] couldn't load scanners:", err);
      setError("Could not load scanner accounts.");
      if (!failing.current) toast.error("Could not load scanner accounts.", { description: "It tries again every 30 seconds. Refresh the page if it keeps happening." });
      failing.current = true;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  return { scanners, gate, loading, error, reload: load };
}

/* ── Stat cards ── */
function Stat({ icon: Icon, label, value, sub }: { icon: typeof Users; label: string; value: string | number; sub?: string }) {
  return (
    <div className={`${card} px-4 py-4`}>
      <div className="flex items-center gap-2 text-gray-500">
        <Icon className="w-3.5 h-3.5" />
        <span className="text-[10px] uppercase tracking-widest">{label}</span>
      </div>
      <p className="text-2xl font-bold text-white mt-2 leading-none">{value}</p>
      {sub && <p className="text-gray-600 text-[11px] mt-1.5 truncate">{sub}</p>}
    </div>
  );
}

/**
 * One agent's counts for the current event (so earlier events and test scans
 * don't add up). With no upcoming event, their all-time totals.
 */
function countsFor(s: ScannerSummary, eventId: string | null) {
  if (!eventId) return { scans: s.scanCount, admitted: s.admittedCount };
  const c = s.eventCounts?.[eventId];
  return { scans: c?.scans ?? 0, admitted: c?.admitted ?? 0 };
}

function StatCards({ scanners, gate }: { scanners: ScannerSummary[]; gate: GateInfo }) {
  const { progress } = gate;
  const eventId = gate.event?.id ?? null;
  const scans = scanners.reduce((n, s) => n + countsFor(s, eventId).scans, 0);
  const admitted = scanners.reduce((n, s) => n + countsFor(s, eventId).admitted, 0);
  const scope = gate.event ? "This event" : "All time";
  const active = scanners.filter((s) => s.kind === "staff" && s.status === "logged_in").length;
  const pct = progress && progress.peopleSold ? Math.round((progress.peopleCheckedIn / progress.peopleSold) * 100) : 0;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
        <Stat icon={UserCheck} label="People admitted" value={admitted} sub={`${scope} · all scanners`} />
        <Stat icon={Ticket} label="Tickets scanned" value={scans} sub={`${scope} · one ticket can admit several`} />
        <Stat icon={Users} label="Scanners on duty" value={active} sub={`${scanners.filter((s) => s.kind === "staff").length} staff accounts`} />
        <Stat
          icon={Activity}
          label="Checked in"
          value={progress ? `${pct}%` : "—"}
          sub={
            progress
              ? `${progress.peopleCheckedIn} of ${progress.peopleSold} people`
              : gate.failed
                ? "Couldn't load. Trying again shortly"
                : "No upcoming event"
          }
        />
      </div>
      {progress && (
        <div className={`${card} px-4 py-3`}>
          <div className="flex items-center justify-between text-xs mb-2 gap-3">
            <span className="text-gray-400 truncate">{progress.eventTitle}</span>
            <span className="text-gray-500 flex-shrink-0">
              {progress.ticketsCheckedIn} / {progress.ticketsSold} tickets
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-white/5 overflow-hidden">
            <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: "#00FF41" }} />
          </div>
        </div>
      )}
    </div>
  );
}

/** Copies text and says so; plain-language toast if the browser blocks it. */
async function copyText(text: string, what: string, to?: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`, to ? { description: `Send it to ${to}.` } : undefined);
  } catch (err) {
    console.error("[admin/confirm] couldn't copy to the clipboard:", err);
    toast.error(`Couldn't copy the ${what.toLowerCase()}`, { description: "Your browser blocked it. Write it down instead." });
  }
}

/* ── Gate override: one seat, picked from a list of gate agents ── */
function OverridePicker({
  holder,
  choices,
  disabled,
  onPick,
}: {
  holder: ScannerSummary | null;
  choices: ScannerSummary[];
  disabled: boolean;
  onPick: (s: ScannerSummary | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const avatar = (name: string | null) => (
    <span
      className={`w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 ${
        name ? "bg-[#FF9F1C]/15 text-[#FF9F1C]" : "bg-white/5 text-gray-400"
      }`}
    >
      {name ? name.trim().charAt(0).toUpperCase() : <ShieldCheck className="w-3.5 h-3.5" />}
    </span>
  );
  const pick = (s: ScannerSummary | null) => {
    setOpen(false);
    if ((s?.id ?? null) !== (holder?.id ?? null)) onPick(s);
  };
  const option = (s: ScannerSummary | null) => {
    const selected = (s?.id ?? null) === (holder?.id ?? null);
    const st = s ? STATUS[s.status] : null;
    return (
      <button
        key={s?.id ?? "admins"}
        type="button"
        role="option"
        aria-selected={selected}
        onClick={() => pick(s)}
        className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors ${
          selected ? "bg-[#FF9F1C]/10" : "hover:bg-white/5"
        }`}
      >
        {avatar(s?.name ?? null)}
        <span className="flex-1 min-w-0">
          <span className="block text-sm text-white truncate">{s ? s.name : "Admins only"}</span>
          <span className="block text-[11px] truncate" style={{ color: st?.color ?? "rgba(255,255,255,0.4)" }}>
            {s ? `${st!.label} · ${s.scanCount} scanned` : "No gate agent can override"}
          </span>
        </span>
        {selected && <Check className="w-4 h-4 text-[#FF9F1C] shrink-0" />}
      </button>
    );
  };

  return (
    <div ref={boxRef} className="relative sm:w-64">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Who has gate override"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={`w-full flex items-center gap-3 pl-2.5 pr-3 py-2 rounded-xl border bg-black/40 text-left transition-colors disabled:opacity-50 ${
          open ? "border-[#FF9F1C]/60" : "border-white/10 hover:border-white/25"
        }`}
      >
        {avatar(holder?.name ?? null)}
        <span className="flex-1 min-w-0">
          <span className="block text-[10px] uppercase tracking-widest text-gray-500">Override</span>
          <span className="block text-sm text-white font-semibold truncate">{holder ? holder.name : "Admins only"}</span>
        </span>
        <ChevronDown className={`w-4 h-4 text-gray-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="listbox"
            aria-label="Who has gate override"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.12 }}
            className="absolute right-0 z-30 mt-2 w-full sm:w-72 max-h-80 overflow-y-auto rounded-xl border border-white/10 bg-[#111] p-1.5 shadow-2xl shadow-black/60"
          >
            {option(null)}
            <p className="px-3 pt-2.5 pb-1 text-[10px] uppercase tracking-widest text-gray-600">Gate agents</p>
            {choices.map((s) => option(s))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ── Scanner accounts table ── */
function ScannersPanel({
  scanners,
  gate,
  loading,
  error,
  reload,
}: {
  scanners: ScannerSummary[];
  gate: GateInfo;
  loading: boolean;
  error: string;
  reload: () => Promise<void>;
}) {
  const eventId = gate.event?.id ?? null;
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null); // "create" or a scanner id
  const [issued, setIssued] = useState<{ name: string; code: string } | null>(null);
  const { confirm, dialog } = useConfirm();
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  // The one gate agent who can override (admins always can)
  const holder = scanners.find((s) => s.kind === "staff" && s.canOverride) ?? null;
  const overrideChoices = scanners.filter((s) => s.kind === "staff" && s.status !== "revoked");

  const act = async (body: Record<string, string | boolean>, key: string, log: { action: string; details: string; name: string; changes?: LogChange[] }) => {
    setBusy(key);
    try {
      const res = await fetch("/api/admin/scanners", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      // A crashed route replies with an HTML page, not JSON
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        if (!data) console.error("[admin/confirm] scanners route returned no JSON, status", res.status);
        toast.error(data?.error ?? "Something went wrong. Please try again.");
        return;
      }
      // New codes open the one-time code window; a revoke gets a toast
      if (data.code) setIssued({ name: log.name, code: data.code });
      if (body.action === "revoke") toast.success("Scanner revoked", { description: `${log.name} is signed out and their code no longer works.` });
      if (body.action === "delete") toast.success("Agent deleted", { description: `${log.name} is signed out. Their scans stay on record.` });
      if (body.action === "create") setName("");
      if (body.action === "set-override") {
        toast.success(body.on ? `${log.name} can now override` : `Override removed from ${log.name}`, {
          description: body.on
            ? `They can Admit anyway and change entry times at the gate${data.takenFrom?.length ? `. Removed from ${data.takenFrom.join(", ")}` : ""}.`
            : "Only admins can override until you give it to someone.",
        });
      }
      await logAdminAction(log.action, log.details, { type: "scanner", id: data.id ?? body.id, name: log.name }, log.changes);
      await reload();
    } catch (err) {
      console.error("[admin/confirm] scanner action failed:", err);
      toast.error("Network error. Please check your connection and try again.");
    } finally {
      setBusy(null);
    }
  };

  const newCode = (s: ScannerSummary) =>
    act({ action: "new-code", id: s.id }, s.id, {
      action: "SCANNER_NEW_CODE",
      details: `Issued a new scanner code for "${s.name}"`,
      name: s.name,
    });
  const toggleOverride = async (s: ScannerSummary) => {
    const on = !s.canOverride;
    const other = on && holder && holder.id !== s.id ? holder : null;
    const ok = await confirm({
      title: on ? `Give override to ${s.name}?` : `Remove override from ${s.name}?`,
      message: on
        ? `They'll be able to Admit anyway (let one person in outside their entry time) and make a ticket type's entry time earlier or later for everyone at the gate.${other ? ` Only one gate agent can have it, so ${other.name} will lose it.` : ""}`
        : "They'll scan as normal. Admins can still override.",
      confirmLabel: on ? "Give override" : "Remove",
      danger: !on,
    });
    if (!ok) return;
    act({ action: "set-override", id: s.id, on }, s.id, {
      action: on ? "SCANNER_GIVE_OVERRIDE" : "SCANNER_REMOVE_OVERRIDE",
      details: on
        ? `Gave gate override to "${s.name}"${other ? ` (removed from "${other.name}")` : ""}`
        : `Removed gate override from "${s.name}"`,
      name: s.name,
      changes: [{ field: "Gate override", before: holder?.name ?? "Admins only", after: on ? s.name : "Admins only" }],
    });
  };

  const revoke = async (s: ScannerSummary) => {
    const ok = await confirm({
      title: `Revoke ${s.name}?`,
      message: "They'll be signed out straight away and their code will stop working. Their scan history is kept.",
      confirmLabel: "Revoke",
      danger: true,
    });
    if (!ok) return;
    act({ action: "revoke", id: s.id }, s.id, {
      action: "REVOKE_SCANNER",
      details: `Revoked ticket scanner "${s.name}"`,
      name: s.name,
    });
  };

  const removeAgent = async (s: ScannerSummary) => {
    const ok = await confirm({
      title: `Delete ${s.name}?`,
      message: `They'll be signed out and removed from this list for good. Their record stays: the ${s.scanCount} ticket${
        s.scanCount === 1 ? "" : "s"
      } they scanned still show their name, and the deletion goes in the Activity log with their totals.`,
      confirmLabel: "Delete agent",
      danger: true,
    });
    if (!ok) return;
    act({ action: "delete", id: s.id }, s.id, {
      action: "DELETE_SCANNER",
      details: `Deleted gate agent "${s.name}" (${s.scanCount} ticket${s.scanCount === 1 ? "" : "s"} scanned, ${s.admittedCount} ${
        s.admittedCount === 1 ? "person" : "people"
      } admitted${s.canOverride ? ", had gate override" : ""})`,
      name: s.name,
    });
  };

  const totals = scanners.reduce(
    (t, s) => {
      const c = countsFor(s, eventId);
      return { scans: t.scans + c.scans, admitted: t.admitted + c.admitted };
    },
    { scans: 0, admitted: 0 },
  );
  /** All-time totals, shown small when they differ from this event's. */
  const allTime = (s: ScannerSummary) => {
    const c = countsFor(s, eventId);
    return eventId && (c.scans !== s.scanCount || c.admitted !== s.admittedCount)
      ? `All time: ${s.scanCount} ticket${s.scanCount === 1 ? "" : "s"} · ${s.admittedCount} ${s.admittedCount === 1 ? "person" : "people"}`
      : null;
  };
  const requests = scanners.filter((s) => s.newCodeRequestedAt && s.status !== "revoked");

  const StatusBadge = ({ s }: { s: ScannerSummary }) => {
    const st = s.kind === "admin" ? { label: "Admin", color: "#00BFFF" } : STATUS[s.status];
    return (
      <span
        className="inline-block text-[10px] font-bold uppercase tracking-widest px-2 py-0.5 rounded-full border whitespace-nowrap"
        style={{ color: st.color, borderColor: `${st.color}55` }}
      >
        {st.label}
      </span>
    );
  };

  const OverrideBadge = ({ s }: { s: ScannerSummary }) =>
    s.kind === "staff" && s.canOverride ? (
      <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-[#FF9F1C]">
        <ShieldCheck className="w-3 h-3" /> Override
      </span>
    ) : null;

  const Actions = ({ s }: { s: ScannerSummary }) =>
    s.kind === "staff" ? (
      <div className="flex gap-2 justify-end">
        <button
          onClick={() => newCode(s)}
          disabled={busy === s.id}
          title="Issue a new one-time code (signs out their current session)"
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-widest border border-white/10 text-gray-300 hover:text-[#FFFF00] hover:border-yellow-400/30 transition-all disabled:opacity-40 whitespace-nowrap"
        >
          <RefreshCw className="w-3 h-3" /> New code
        </button>
        {s.status !== "revoked" && (
          <button
            onClick={() => revoke(s)}
            disabled={busy === s.id}
            title="Sign out and block this scanner"
            aria-label={`Revoke ${s.name}`}
            className="w-8 h-8 rounded-lg border border-white/10 flex items-center justify-center text-gray-500 hover:text-[#FF3333] hover:border-red-400/25 transition-all disabled:opacity-40"
          >
            <ShieldOff className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          onClick={() => removeAgent(s)}
          disabled={busy === s.id}
          title="Delete this agent (their scans stay on record)"
          aria-label={`Delete ${s.name}`}
          className="w-8 h-8 rounded-lg border border-white/10 flex items-center justify-center text-gray-500 hover:text-[#FF3333] hover:border-red-400/25 transition-all disabled:opacity-40"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    ) : (
      <span className="text-gray-700 text-xs">—</span>
    );

  return (
    <div className={card}>
      {/* Header + add */}
      <div className="px-5 py-4 border-b border-white/8 space-y-3">
        <div>
          <div className="flex items-center gap-2 text-[#FFFF00]">
            <Users className="w-4 h-4" />
            <span className="text-sm font-bold uppercase tracking-widest">Ticket Scanners</span>
          </div>
          <p className="text-gray-600 text-xs mt-1 leading-relaxed">
            Add someone by name to get a one-time code. They open{" "}
            <span className="text-gray-400 font-mono break-all">{SCAN_URL}</span> on their phone and enter it.
          </p>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act({ action: "create", name }, "create", {
              action: "CREATE_SCANNER",
              details: `Added ticket scanner "${name.trim()}"`,
              name: name.trim(),
            });
          }}
        >
          <div className="flex gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Person's name, e.g. Tunde (Gate A)"
            maxLength={60}
            className="flex-1 min-w-0 px-4 py-2.5 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700"
          />
          <button
            type="submit"
            disabled={busy === "create" || name.trim().length < 2}
            className="flex items-center gap-1.5 px-4 rounded-lg font-bold text-xs uppercase tracking-widest text-black flex-shrink-0 disabled:opacity-40"
            style={{ background: "#FFFF00" }}
          >
            <Plus className="w-4 h-4" /> Get code
          </button>
          </div>
        </form>

        {/* Gate override: one seat, so one picker instead of a button per row */}
        <div className="rounded-xl border border-[#FF9F1C]/25 bg-[#FF9F1C]/[0.04] p-3.5 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex items-start gap-2.5 flex-1 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#FF9F1C]/10 text-[#FF9F1C] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-white">
                Gate override: <span className="text-[#FF9F1C]">{holder ? holder.name : "Admins only"}</span>
              </p>
              <p className="text-[11px] text-gray-500 leading-relaxed mt-0.5">
                One gate agent can Admit anyway and move entry times for everyone. Admins always can.
              </p>
            </div>
          </div>
          {overrideChoices.length > 0 ? (
            <OverridePicker
              holder={holder}
              choices={overrideChoices}
              disabled={busy !== null}
              onPick={(next) => {
                if (next) toggleOverride(next);
                else if (holder) toggleOverride(holder);
              }}
            />
          ) : (
            <p className="text-[11px] text-gray-500 sm:text-right">Add a gate agent first to give them override.</p>
          )}
        </div>

        {requests.length > 0 && (
          <p className="rounded-lg border border-[#FFFF00]/30 bg-[#FFFF00]/5 px-3 py-2 text-xs text-[#FFFF00]">
            New code requested by {requests.map((s) => s.name).join(", ")} — tap “New code” on their row.
          </p>
        )}
      </div>

      {loading ? (
        <p className="px-5 py-10 text-center text-gray-700 text-xs">Loading…</p>
      ) : error ? (
        <p className="px-5 py-10 text-center text-[#FF3333] text-xs">{error}</p>
      ) : scanners.length === 0 ? (
        <div className="px-5 py-10 text-center space-y-1">
          <Users className="w-7 h-7 text-gray-800 mx-auto" />
          <p className="text-gray-500 text-sm">No scanners yet</p>
          <p className="text-gray-700 text-xs">Add your gate staff above. Admin scans show here too.</p>
        </div>
      ) : (
        <>
          <p className="px-5 pt-3 text-[11px] text-gray-500">
            {gate.event ? (
              <>
                Counts for <span className="text-gray-300">{gate.event.title}</span>. Test tickets and earlier events
                aren&apos;t included.
              </>
            ) : gate.failed ? (
              "Couldn't check which event is next, so these are all-time counts for now. It tries again every 30 seconds."
            ) : (
              "No upcoming event, so these are all-time counts."
            )}
          </p>
          {/* Desktop table */}
          <table className="hidden md:table w-full text-sm">
            <thead>
              <tr className="text-[10px] uppercase tracking-widest text-gray-600 border-b border-white/8">
                <th className="text-left font-medium px-5 py-3">Name</th>
                <th className="text-left font-medium px-3 py-3">Status</th>
                <th className="text-right font-medium px-3 py-3">Tickets</th>
                <th className="text-right font-medium px-3 py-3">People</th>
                <th className="text-left font-medium px-3 py-3">Last scan</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody>
              {scanners.map((s) => (
                <tr key={s.id} className="border-b border-white/5 hover:bg-white/[0.02]">
                  <td className="px-5 py-3">
                    <p className="text-white font-medium">{s.name}</p>
                    <OverrideBadge s={s} />
                    {allTime(s) && <p className="text-[10px] text-gray-600 mt-0.5">{allTime(s)}</p>}
                    {s.newCodeRequestedAt && s.status !== "revoked" && (
                      <p className="text-[10px] text-[#FFFF00] mt-0.5">Wants a new code</p>
                    )}
                  </td>
                  <td className="px-3 py-3"><StatusBadge s={s} /></td>
                  <td className="px-3 py-3 text-right text-gray-200 font-bold tabular-nums" title={allTime(s) ?? undefined}>
                    {countsFor(s, eventId).scans}
                  </td>
                  <td className="px-3 py-3 text-right text-gray-200 font-bold tabular-nums" title={allTime(s) ?? undefined}>
                    {countsFor(s, eventId).admitted}
                  </td>
                  <td className="px-3 py-3 text-gray-500 text-xs whitespace-nowrap">{timeOf(s.lastScanAt)}</td>
                  <td className="pl-2 pr-4 py-3"><Actions s={s} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-white/[0.02]">
                <td className="px-5 py-3 text-[10px] uppercase tracking-widest text-gray-500 font-bold" colSpan={2}>
                  Total · {scanners.length} {scanners.length === 1 ? "account" : "accounts"}
                </td>
                <td className="px-3 py-3 text-right text-[#00FF41] font-bold tabular-nums">{totals.scans}</td>
                <td className="px-3 py-3 text-right text-[#00FF41] font-bold tabular-nums">{totals.admitted}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>

          {/* Mobile cards */}
          <div className="md:hidden divide-y divide-white/5">
            {scanners.map((s) => (
              <div key={s.id} className="px-5 py-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-white font-medium truncate">{s.name}</p>
                  <StatusBadge s={s} />
                </div>
                <OverrideBadge s={s} />
                {s.newCodeRequestedAt && s.status !== "revoked" && (
                  <p className="text-[10px] text-[#FFFF00]">Wants a new code</p>
                )}
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <p className="text-gray-500 text-xs">
                    <span className="text-gray-200 font-bold">{countsFor(s, eventId).scans}</span> tickets ·{" "}
                    <span className="text-gray-200 font-bold">{countsFor(s, eventId).admitted}</span> people
                    <br />
                    {allTime(s) && (
                      <>
                        <span className="text-gray-600 text-[11px]">{allTime(s)}</span>
                        <br />
                      </>
                    )}
                    Last scan {timeOf(s.lastScanAt)}
                  </p>
                  <Actions s={s} />
                </div>
              </div>
            ))}
            <div className="px-5 py-3 flex justify-between text-xs bg-white/[0.02]">
              <span className="uppercase tracking-widest text-gray-500 font-bold text-[10px]">Total</span>
              <span className="text-[#00FF41] font-bold">
                {totals.scans} tickets · {totals.admitted} people
              </span>
            </div>
          </div>
        </>
      )}

      {dialog}

      {/* One-time code — shown once */}
      <AnimatePresence>
        {issued && (
          <motion.div
            className="fixed inset-0 z-[400] flex items-center justify-center px-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div className="absolute inset-0 bg-black/80" onClick={() => setIssued(null)} />
            <motion.div
              className="relative w-full max-w-md rounded-2xl border border-[#FFFF00]/30 bg-[#0a0a0a] p-6 space-y-4 text-center max-h-[92svh] overflow-y-auto"
              initial={{ scale: 0.94, y: 16 }}
              animate={{ scale: 1, y: 0 }}
            >
              <button onClick={() => setIssued(null)} className="absolute top-4 right-4 text-gray-600 hover:text-white" aria-label="Close">
                <X className="w-4 h-4" />
              </button>
              <KeyRound className="w-6 h-6 text-[#FFFF00] mx-auto" />
              <div>
                <p className="text-white font-bold">Send {issued.name} their details</p>
                <p className="text-gray-500 text-xs mt-1">The code won&apos;t be shown again. It works once, on one phone.</p>
              </div>
              <dl className="rounded-xl border border-white/10 divide-y divide-white/5 text-left">
                {[
                  { label: "Name", value: issued.name, Icon: UserCheck, mono: false },
                  { label: "Scan link", value: SCAN_URL, Icon: Link2, mono: false },
                  { label: "One-time code", value: issued.code, Icon: KeyRound, mono: true },
                ].map(({ label, value, Icon, mono }) => (
                  <div key={label} className="flex items-center gap-3 px-3.5 py-2.5">
                    <Icon className="w-4 h-4 text-gray-500 shrink-0" />
                    <div className="flex-1 min-w-0">
                      <dt className="text-[10px] uppercase tracking-widest text-gray-500">{label}</dt>
                      <dd
                        className={
                          mono
                            ? "font-mono text-xl font-bold tracking-[0.18em] text-[#FFFF00]"
                            : "text-sm text-white break-all"
                        }
                      >
                        {value}
                      </dd>
                    </div>
                    <button
                      type="button"
                      onClick={() => copyText(value, label)}
                      aria-label={`Copy ${label.toLowerCase()}`}
                      title={`Copy ${label.toLowerCase()}`}
                      className="w-8 h-8 rounded-lg border border-white/10 flex items-center justify-center text-gray-400 hover:text-[#FFFF00] hover:border-[#FFFF00]/30 shrink-0"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </dl>
              <pre className="rounded-xl bg-white/[0.03] border border-white/5 px-3.5 py-3 text-left text-xs text-gray-400 whitespace-pre-wrap font-sans leading-relaxed">
                {agentMessage(issued)}
              </pre>
              <div className="flex gap-2">
                <button
                  onClick={() => copyText(agentMessage(issued), "Details", issued.name)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-full text-xs font-bold uppercase tracking-widest text-black"
                  style={{ background: "#FFFF00" }}
                >
                  <Copy className="w-3.5 h-3.5" /> Copy details
                </button>
                {canShare && (
                  <button
                    onClick={() =>
                      navigator.share({ title: "Dine At Night gate scanner", text: agentMessage(issued) }).catch((err) => {
                        if ((err as Error)?.name !== "AbortError") console.error("[admin/confirm] share failed:", err);
                      })
                    }
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-full text-xs font-bold uppercase tracking-widest border border-white/15 text-gray-300 hover:text-white"
                  >
                    <Share2 className="w-3.5 h-3.5" /> Share
                  </button>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function ScanContent() {
  const prefill = useSearchParams().get("ref") ?? "";
  const data = useScannerData();

  return (
    <div className="w-full space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white uppercase tracking-widest">Scan Tickets</h1>
        <p className="text-gray-600 text-sm mt-0.5">
          Admit attendees and track every scanner. Your own scans are counted under your name.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)] gap-6 items-start">
        {/* Scanner */}
        <div className="space-y-6">
          <TicketScanner
            prefillRef={prefill}
            onAdmitted={(t) => {
              logAdminAction("CONFIRM_TICKET", `Confirmed ticket ${t.reference} for "${t.name}"${t.boughtAtDoor ? " (bought at the door)" : ""} — ${t.eventTitle}`, {
                type: "ticket",
                id: t.reference,
                name: t.name,
              });
              data.reload();
            }}
          />
          <GateControls />
        </div>

        {/* Tracking */}
        <div className="space-y-6 min-w-0">
          <StatCards scanners={data.scanners} gate={data.gate} />
          <ScannersPanel scanners={data.scanners} gate={data.gate} loading={data.loading} error={data.error} reload={data.reload} />
        </div>
      </div>
    </div>
  );
}

export default function AdminScanPage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center h-48">
          <div className="w-8 h-8 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <ScanContent />
    </Suspense>
  );
}
