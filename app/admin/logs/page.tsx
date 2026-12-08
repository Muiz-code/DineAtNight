"use client";

/**
 * Activity log: every admin action from the last 30 days, grouped by day.
 * Click an entry to see it in full in a side panel, with the other changes
 * made to the same item. Labels and colours come from lib/adminLogView.ts.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Image as ImageIcon,
  LogIn,
  Mail,
  MessageSquare,
  ScanLine,
  Search,
  ShoppingBag,
  Sparkles,
  Store,
  Ticket,
  TicketPercent,
  X,
} from "lucide-react";
import { subscribeAdminLogs, deleteOldAdminLogs, type DanAdminLog } from "@/lib/firestore";
import { AREAS, actionInfo, dayKey, dayLabel, timeAgo, type LogArea } from "@/lib/adminLogView";
import { looksLikeImage, type LogChange } from "@/lib/logChanges";
import { toast } from "@/app/admin/_components/toastStore";

const AREA_ICON: Record<LogArea, typeof Ticket> = {
  events: CalendarDays,
  tickets: Ticket,
  coupons: TicketPercent,
  vendors: Store,
  gate: ScanLine,
  emails: Mail,
  shop: ShoppingBag,
  gallery: ImageIcon,
  reviews: MessageSquare,
  account: LogIn,
  other: Sparkles,
};

const millis = (log: DanAdminLog) => log.timestamp?.toMillis?.() ?? 0;
const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit" });
const fullDate = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", {
    timeZone: "Africa/Lagos",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

function initials(name: string): string {
  return (
    name
      .replace(/\(.*?\)/g, "")
      .split(/\s+/)
      .filter(Boolean)
      .map((n) => n[0])
      .join("")
      .toUpperCase()
      .slice(0, 2) || "?"
  );
}
const AVATAR_COLORS = ["#FFFF00", "#00FF41", "#FF3333", "#FFB800", "#00CFFF", "#FF00FF"];
function avatarColor(email: string): string {
  let hash = 0;
  for (let i = 0; i < email.length; i++) hash = (hash * 31 + email.charCodeAt(i)) % AVATAR_COLORS.length;
  return AVATAR_COLORS[hash];
}
function Avatar({ name, email, size = 28 }: { name: string; email: string; size?: number }) {
  const color = avatarColor(email);
  return (
    <span
      className="rounded-full flex items-center justify-center font-bold shrink-0"
      style={{ width: size, height: size, fontSize: size * 0.36, background: `${color}18`, color, border: `1px solid ${color}40` }}
    >
      {initials(name)}
    </span>
  );
}

/* ── Filter dropdown with counts ─────────────────────────────── */
type MenuOption = { value: string; label: string; count: number; color?: string; group?: string };

function FilterMenu({
  label,
  value,
  options,
  onChange,
  allLabel,
  menuSide = "right-0",
}: {
  /** Where the menu lines up with the button, e.g. "left-0 sm:left-auto sm:right-0" */
  menuSide?: string;
  label: string;
  value: string;
  options: MenuOption[];
  onChange: (v: string) => void;
  allLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const current = options.find((o) => o.value === value);
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
  };
  let lastGroup: string | undefined;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`h-10 flex items-center gap-2 pl-3 pr-2.5 rounded-lg border bg-white/[0.04] text-sm transition-colors ${
          value !== "all" ? "border-[#FFFF00]/40 text-white" : "border-white/10 text-gray-300 hover:border-white/25"
        }`}
      >
        <span className="text-gray-500 text-xs">{label}</span>
        {current?.color && <span className="w-2 h-2 rounded-full" style={{ background: current.color }} />}
        <span className="max-w-[10rem] truncate">{current?.label ?? allLabel}</span>
        <ChevronDown className={`w-4 h-4 text-gray-500 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="listbox"
            aria-label={label}
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.12 }}
            className={`absolute ${menuSide} z-30 mt-2 w-[min(18rem,calc(100vw-2rem))] max-h-96 overflow-y-auto rounded-xl border border-white/10 bg-[#111] p-1.5 shadow-2xl shadow-black/60`}
          >
            {[{ value: "all", label: allLabel, count: options.reduce((n, o) => n + o.count, 0) } as MenuOption, ...options].map((o) => {
              const header = o.group && o.group !== lastGroup ? o.group : null;
              lastGroup = o.group ?? lastGroup;
              const selected = o.value === value;
              return (
                <div key={o.value}>
                  {header && <p className="px-3 pt-3 pb-1 text-[10px] uppercase tracking-widest text-gray-600">{header}</p>}
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => pick(o.value)}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left text-sm transition-colors ${
                      selected ? "bg-[#FFFF00]/10 text-white" : "text-gray-300 hover:bg-white/5"
                    }`}
                  >
                    {o.color && <span className="w-2 h-2 rounded-full shrink-0" style={{ background: o.color }} />}
                    <span className="flex-1 truncate">{o.label}</span>
                    <span className="text-[11px] text-gray-500 tabular-nums">{o.count}</span>
                    {selected && <Check className="w-3.5 h-3.5 text-[#FFFF00]" />}
                  </button>
                </div>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ── Page ─────────────────────────────────────────────────────── */
export default function AdminLogsPage() {
  const [logs, setLogs] = useState<DanAdminLog[]>([]);
  const [logsLoading, setLogsLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filterAdmin, setFilterAdmin] = useState("all");
  const [filterAction, setFilterAction] = useState("all");
  const [area, setArea] = useState<LogArea | "all">("all");
  const [clearing, setClearing] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    const unsub = subscribeAdminLogs((items) => {
      setLogs(items);
      setLogsLoading(false);
    });
    return () => unsub();
  }, []);

  const handleClearOldLogs = async () => {
    setClearing(true);
    try {
      await deleteOldAdminLogs();
      toast.success("Old logs cleared", { description: "Entries older than 30 days were removed." });
    } catch (err) {
      console.error("[admin/logs] clearing old logs failed:", err);
      toast.error("Couldn't clear the old logs. Please try again.");
    } finally {
      setClearing(false);
    }
  };

  const entries = useMemo(
    () => logs.map((log, i) => ({ log, key: log.id ?? `row-${i}`, ms: millis(log), info: actionInfo(log.action, log.entityType) })),
    [logs],
  );

  const filtered = entries.filter(({ log, info }) => {
    if (area !== "all" && info.area !== area) return false;
    if (filterAdmin !== "all" && log.adminEmail !== filterAdmin) return false;
    if (filterAction !== "all" && log.action !== filterAction) return false;
    if (search) {
      const q = search.toLowerCase();
      return [log.details, log.adminName, log.adminEmail, log.entityName ?? "", info.label].some((t) => t.toLowerCase().includes(q));
    }
    return true;
  });

  // Filter menus: counts over everything else that's selected
  const adminOptions: MenuOption[] = Array.from(
    entries.reduce((m, { log }) => {
      const cur = m.get(log.adminEmail) ?? { label: log.adminName || log.adminEmail, count: 0 };
      cur.count++;
      return m.set(log.adminEmail, cur);
    }, new Map<string, { label: string; count: number }>()),
  )
    .map(([value, v]) => ({ value, ...v, color: avatarColor(value) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const actionOptions: MenuOption[] = Array.from(
    entries.reduce((m, { log, info }) => {
      const cur = m.get(log.action) ?? { label: info.label, count: 0, color: info.color, group: AREAS[info.area].label };
      cur.count++;
      return m.set(log.action, cur);
    }, new Map<string, { label: string; count: number; color: string; group: string }>()),
  )
    .map(([value, v]) => ({ value, ...v }))
    .sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
  const areaCounts = entries.reduce<Record<string, number>>((m, { info }) => ((m[info.area] = (m[info.area] ?? 0) + 1), m), {});
  const areaTabs = (Object.keys(AREAS) as LogArea[]).filter((a) => areaCounts[a]);

  // Day groups
  const groups: { key: string; label: string; items: typeof filtered }[] = [];
  for (const e of filtered) {
    const k = e.ms ? dayKey(e.ms) : "unknown";
    const last = groups[groups.length - 1];
    if (last?.key === k) last.items.push(e);
    else groups.push({ key: k, label: e.ms ? dayLabel(e.ms) : "Just now", items: [e] });
  }

  const openIndex = filtered.findIndex((e) => e.key === openId);
  const opened = openIndex >= 0 ? filtered[openIndex] : null;
  const filtersOn = area !== "all" || filterAdmin !== "all" || filterAction !== "all" || search;

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold uppercase tracking-widest" style={{ color: "#FFFF00", textShadow: "0 0 20px rgba(255,255,0,0.4)" }}>
            Activity Log
          </h1>
          <p className="text-gray-500 text-xs mt-1">
            Everything admins did in the last 30 days. Click an entry to see it in full.
          </p>
        </div>
        <button
          onClick={handleClearOldLogs}
          disabled={clearing}
          title="Remove entries older than 30 days"
          className="shrink-0 px-3 py-1.5 rounded-lg border border-white/10 text-gray-500 text-xs font-bold uppercase tracking-widest hover:border-white/20 hover:text-gray-300 disabled:opacity-40 transition-all"
        >
          {clearing ? "Clearing…" : "Clear old logs"}
        </button>
      </div>

      {/* Area tabs */}
      <div className="overflow-x-auto -mx-4 sm:mx-0 px-4 sm:px-0">
        <div role="tablist" aria-label="Area" className="flex gap-1.5 min-w-max">
          {(["all", ...areaTabs] as const).map((a) => {
            const on = area === a;
            const Icon = a === "all" ? null : AREA_ICON[a];
            return (
              <button
                key={a}
                role="tab"
                aria-selected={on}
                onClick={() => setArea(a)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold transition-colors ${
                  on ? "border-[#FFFF00]/50 bg-[#FFFF00]/10 text-[#FFFF00]" : "border-white/10 text-gray-400 hover:text-white hover:border-white/25"
                }`}
              >
                {Icon && <Icon className="w-3.5 h-3.5" />}
                {a === "all" ? "All" : AREAS[a].label}
                <span className={`tabular-nums ${on ? "text-[#FFFF00]/70" : "text-gray-600"}`}>
                  {a === "all" ? entries.length : areaCounts[a]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Search + filters */}
      <div className="flex flex-wrap gap-2.5">
        <div className="relative flex-1 min-w-56">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-600 pointer-events-none" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, ticket, coupon, event…"
            className="w-full h-10 pl-9 pr-4 bg-white/[0.04] border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-yellow-400/50 placeholder:text-gray-600 transition-all"
          />
        </div>
        <FilterMenu label="Admin" allLabel="Everyone" value={filterAdmin} options={adminOptions} onChange={setFilterAdmin} />
        <FilterMenu label="Action" allLabel="All actions" menuSide="left-0 sm:left-auto sm:right-0" value={filterAction} options={actionOptions} onChange={setFilterAction} />
        {filtersOn && (
          <button
            onClick={() => {
              setArea("all");
              setFilterAdmin("all");
              setFilterAction("all");
              setSearch("");
            }}
            className="h-10 px-3 rounded-lg text-xs text-gray-400 hover:text-white"
          >
            Clear filters
          </button>
        )}
      </div>

      {logsLoading ? (
        <div className="flex items-center justify-center py-20">
          <div className="w-8 h-8 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/10 text-center py-16">
          <p className="text-gray-500 text-sm">{logs.length === 0 ? "No activity logged yet." : "No entries match your filters."}</p>
        </div>
      ) : (
        <div className="space-y-6">
          {groups.map((g) => (
            <section key={g.key}>
              <h2 className="sticky top-0 z-10 -mx-1 px-1 py-2 bg-black/90 backdrop-blur text-[11px] font-bold uppercase tracking-widest text-gray-500">
                {g.label} <span className="text-gray-700 font-normal">· {g.items.length}</span>
              </h2>
              <ul className="rounded-xl border border-white/[0.06] divide-y divide-white/[0.05] overflow-hidden bg-[#0a0a0a]">
                {g.items.map(({ log, key, ms, info }) => {
                  const Icon = AREA_ICON[info.area];
                  const active = key === openId;
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        onClick={() => setOpenId(key)}
                        className={`w-full flex items-start gap-3 sm:gap-4 px-3.5 sm:px-4 py-3.5 text-left transition-colors ${
                          active ? "bg-[#FFFF00]/[0.06]" : "hover:bg-white/[0.03]"
                        }`}
                      >
                        <span
                          className="mt-0.5 w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                          style={{ background: `${info.color}14`, color: info.color, border: `1px solid ${info.color}30` }}
                        >
                          <Icon className="w-4 h-4" />
                        </span>
                        <span className="flex-1 min-w-0">
                          <span className="flex items-baseline gap-2 flex-wrap">
                            <span className="text-white text-sm font-semibold">{info.label}</span>
                            {log.entityName && <span className="text-gray-500 text-xs truncate max-w-[16rem]">{log.entityName}</span>}
                          </span>
                          <span className="block text-gray-400 text-[13px] leading-snug mt-0.5 line-clamp-2">{log.details}</span>
                          <span className="flex items-center gap-1.5 mt-1.5 text-[11px] text-gray-500">
                            <Avatar name={log.adminName} email={log.adminEmail} size={16} />
                            {log.adminName}
                            {!!log.changes?.length && (
                              <span className="ml-1 px-1.5 py-px rounded-md bg-white/[0.06] text-gray-400">
                                {log.changes.length} {log.changes.length === 1 ? "change" : "changes"}
                              </span>
                            )}
                          </span>
                        </span>
                        <span className="text-[11px] text-gray-500 tabular-nums whitespace-nowrap pt-0.5">{ms ? clock(ms) : "now"}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {logs.length >= 300 && (
            <p className="text-center text-gray-600 text-xs">Showing the latest 300 entries.</p>
          )}
        </div>
      )}

      {/* Side preview */}
      <AnimatePresence>
        {opened && (
          <LogPanel
            key="panel"
            entry={opened}
            history={entries.filter(
              (e) =>
                e.key !== opened.key &&
                ((opened.log.entityId && e.log.entityId === opened.log.entityId) ||
                  (!opened.log.entityId && opened.log.entityName && e.log.entityName === opened.log.entityName)),
            )}
            onClose={() => setOpenId(null)}
            onOpen={setOpenId}
            onPrev={openIndex > 0 ? () => setOpenId(filtered[openIndex - 1].key) : undefined}
            onNext={openIndex < filtered.length - 1 ? () => setOpenId(filtered[openIndex + 1].key) : undefined}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

type Entry = { log: DanAdminLog; key: string; ms: number; info: ReturnType<typeof actionInfo> };

/** A logged picture; the link instead if it no longer loads (e.g. the file was replaced and deleted). */
function ChangeImage({ src }: { src: string }) {
  const [broken, setBroken] = useState(false);
  return (
    <a href={src} target="_blank" rel="noreferrer" className={broken ? "break-all underline decoration-white/20 hover:text-white" : "inline-block"}>
      {broken ? (
        src
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" onError={() => setBroken(true)} className="h-14 max-w-[9rem] rounded-md object-contain bg-white/[0.04] border border-white/10" />
      )}
    </a>
  );
}

/** Before → after for each field an edit changed. */
function ChangeList({ changes }: { changes: LogChange[] }) {
  const value = (v: string | null, kind: "before" | "after") => {
    if (v == null) return <span className="text-gray-600 italic">{kind === "before" ? "Not set" : "Removed"}</span>;
    if (looksLikeImage(v)) return <ChangeImage src={v} />;
    return <span className="whitespace-pre-wrap break-words">{v}</span>;
  };
  return (
    <div className="rounded-xl border border-white/[0.08] bg-white/[0.02]">
      <p className="px-4 pt-3 pb-2 text-[10px] uppercase tracking-widest text-gray-500">
        {changes.length === 1 ? "What changed" : `What changed · ${changes.length}`}
      </p>
      <ul className="divide-y divide-white/[0.05]">
        {changes.map((c, i) => (
          <li key={`${c.field}-${i}`} className="px-4 py-3">
            <p className="text-xs font-semibold text-white mb-1.5">{c.field}</p>
            <div className="grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-1.5 text-[13px] leading-snug">
              <span className="text-[10px] uppercase tracking-widest text-red-400/70 pt-0.5">Before</span>
              <span className="text-gray-400 min-w-0">{value(c.before, "before")}</span>
              <span className="text-[10px] uppercase tracking-widest text-[#00FF41]/70 pt-0.5">After</span>
              <span className="text-gray-100 min-w-0">{value(c.after, "after")}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function LogPanel({
  entry,
  history,
  onClose,
  onOpen,
  onPrev,
  onNext,
}: {
  entry: Entry;
  history: Entry[];
  onClose: () => void;
  onOpen: (key: string) => void;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const { log, ms, info } = entry;
  const Icon = AREA_ICON[info.area];
  const area = AREAS[info.area];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if ((e.key === "ArrowUp" || e.key === "k") && onPrev) onPrev();
      if ((e.key === "ArrowDown" || e.key === "j") && onNext) onNext();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onPrev, onNext]);

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${what} copied`);
    } catch (err) {
      console.error("[admin/logs] copy failed:", err);
      toast.error(`Couldn't copy the ${what.toLowerCase()}`);
    }
  };

  const facts: { label: string; value: React.ReactNode; copy?: string }[] = [
    {
      label: "Who",
      value: (
        <span className="flex items-center gap-2">
          <Avatar name={log.adminName} email={log.adminEmail} size={22} />
          <span className="min-w-0">
            <span className="block text-white">{log.adminName}</span>
            <span className="block text-gray-500 text-xs break-all">{log.adminEmail}</span>
          </span>
        </span>
      ),
    },
    {
      label: "When",
      value: ms ? (
        <span>
          <span className="block text-white">{fullDate(ms)}</span>
          <span className="block text-gray-500 text-xs">{timeAgo(ms)} · Lagos time</span>
        </span>
      ) : (
        "Just now"
      ),
    },
    { label: "Area", value: area.label },
    ...(log.entityName ? [{ label: "Item", value: log.entityName, copy: log.entityName }] : []),
    ...(log.entityId ? [{ label: "Item ID", value: <span className="font-mono text-xs break-all">{log.entityId}</span>, copy: log.entityId }] : []),
  ];

  return (
    <>
      <motion.div
        className="fixed inset-0 z-40 bg-black/60 lg:bg-black/30"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
      />
      <motion.aside
        role="dialog"
        aria-modal="true"
        aria-label={info.label}
        className="fixed z-50 inset-y-0 right-0 w-full sm:w-[440px] bg-[#0a0a0a] border-l border-white/10 flex flex-col shadow-2xl shadow-black"
        initial={{ x: "100%" }}
        animate={{ x: 0 }}
        exit={{ x: "100%" }}
        transition={{ type: "tween", duration: 0.22 }}
      >
        <div className="flex items-center gap-2 px-5 py-3.5 border-b border-white/[0.06]">
          <span className="text-[10px] uppercase tracking-widest text-gray-500 flex-1">Activity</span>
          <button
            onClick={onPrev}
            disabled={!onPrev}
            aria-label="Newer entry"
            title="Newer (↑)"
            className="w-8 h-8 rounded-lg border border-white/10 flex items-center justify-center text-gray-400 hover:text-white disabled:opacity-30"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            onClick={onNext}
            disabled={!onNext}
            aria-label="Older entry"
            title="Older (↓)"
            className="w-8 h-8 rounded-lg border border-white/10 flex items-center justify-center text-gray-400 hover:text-white disabled:opacity-30"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <button
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-lg border border-white/10 flex items-center justify-center text-gray-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          <div className="flex items-start gap-3">
            <span
              className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
              style={{ background: `${info.color}14`, color: info.color, border: `1px solid ${info.color}30` }}
            >
              <Icon className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-white text-lg font-bold leading-tight">{info.label}</h2>
              <p className="text-gray-500 text-xs mt-1">
                {log.adminName} · {ms ? timeAgo(ms) : "just now"}
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
            <p className="text-[10px] uppercase tracking-widest text-gray-500 mb-2">What happened</p>
            <p className="text-gray-200 text-sm leading-relaxed whitespace-pre-wrap break-words">{log.details}</p>
            <button
              onClick={() => copy(log.details, "Details")}
              className="mt-3 inline-flex items-center gap-1.5 text-[11px] text-gray-500 hover:text-white"
            >
              <Copy className="w-3 h-3" /> Copy
            </button>
          </div>

          {!!log.changes?.length && <ChangeList changes={log.changes} />}

          <dl className="rounded-xl border border-white/[0.08] divide-y divide-white/[0.05]">
            {facts.map((f) => (
              <div key={f.label} className="flex items-start gap-3 px-4 py-3">
                <dt className="w-16 shrink-0 text-[11px] uppercase tracking-widest text-gray-500 pt-0.5">{f.label}</dt>
                <dd className="flex-1 min-w-0 text-sm text-gray-200">{f.value}</dd>
                {f.copy && (
                  <button
                    onClick={() => copy(f.copy!, f.label)}
                    aria-label={`Copy ${f.label.toLowerCase()}`}
                    className="text-gray-600 hover:text-white pt-0.5"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </dl>

          {area.href && (
            <Link
              href={area.href}
              className="flex items-center justify-between gap-2 rounded-xl border border-white/10 px-4 py-3 text-sm text-gray-300 hover:text-[#FFFF00] hover:border-[#FFFF00]/30 transition-colors"
            >
              Open {area.label}
              <ArrowUpRight className="w-4 h-4" />
            </Link>
          )}

          {history.length > 0 && (
            <div>
              <p className="text-[10px] uppercase tracking-widest text-gray-500 mb-2">
                Other changes to {log.entityName ? `“${log.entityName}”` : "this item"} · {history.length}
              </p>
              <ol className="relative border-l border-white/10 ml-1.5 space-y-1">
                {history.slice(0, 20).map((h) => (
                  <li key={h.key} className="relative pl-4">
                    <span className="absolute -left-[5px] top-3 w-2 h-2 rounded-full" style={{ background: h.info.color }} />
                    <button
                      onClick={() => onOpen(h.key)}
                      className="w-full text-left rounded-lg px-2 py-2 hover:bg-white/[0.04] transition-colors"
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="text-sm text-white">{h.info.label}</span>
                        <span className="text-[11px] text-gray-500 whitespace-nowrap">{h.ms ? timeAgo(h.ms) : "now"}</span>
                      </span>
                      <span className="block text-xs text-gray-500 line-clamp-1">
                        {h.log.adminName} · {h.log.details}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      </motion.aside>
    </>
  );
}
