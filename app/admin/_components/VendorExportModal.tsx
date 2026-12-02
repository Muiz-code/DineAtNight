"use client";

/**
 * Admin → Vendors → Export: filter by status / category / event / week
 * registered or approved, pick the columns, preview the sheet(s), then
 * download an .xlsx. Read-only — exporting never approves, publishes or
 * emails a vendor.
 */
import { useMemo, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import * as XLSX from "xlsx";
import { Check, ChevronDown, Download, RotateCcw, X } from "lucide-react";
import type { DanVendor } from "@/lib/firestore";
import { toast } from "./toastStore";
import {
  VENDOR_EXPORT_COLUMNS,
  DEFAULT_EXPORT_COLUMNS,
  NO_EVENT,
  buildVendorExport,
  columnWidths,
  filterVendorsForExport,
  vendorCategoryOptions,
  vendorEventGroups,
  vendorWeekOptions,
  type VendorDateBasis,
  type VendorExportColumn,
} from "@/lib/vendorExport";

const STATUSES: { key: DanVendor["status"]; label: string; color: string }[] = [
  { key: "approved", label: "Approved", color: "#00FF41" },
  { key: "pending", label: "Pending", color: "#FFFF00" },
  { key: "declined", label: "Declined", color: "#FF3333" },
];

const PREVIEW_ROWS = 100;
type MenuKey = "status" | "category" | "event" | "when" | "columns";

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
}

/** "All" / the one choice / "3 selected" */
function summary(selected: string[], allLabel = "All"): string {
  return selected.length === 0 ? allLabel : selected.length === 1 ? selected[0] : `${selected.length} selected`;
}

/** A filter button that opens a menu below it. */
function FilterMenu({
  name,
  value,
  active,
  open,
  onToggle,
  children,
  align = "left",
}: {
  name: string;
  value: string;
  active: boolean;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
  align?: "left" | "right";
}) {
  return (
    <div className="relative">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex items-center gap-2 pl-3.5 pr-2.5 py-2 rounded-lg border text-left transition-all max-w-[240px]"
        style={{
          borderColor: open ? "#FFFF00" : active ? "rgba(255,255,0,0.35)" : "rgba(255,255,255,0.1)",
          background: active ? "rgba(255,255,0,0.06)" : "rgba(255,255,255,0.02)",
        }}
      >
        <span className="min-w-0">
          <span className="block text-[9px] uppercase tracking-[0.18em] text-gray-500">{name}</span>
          <span className={`block text-xs font-bold truncate ${active ? "text-[#FFFF00]" : "text-gray-200"}`}>{value}</span>
        </span>
        <ChevronDown className={`w-3.5 h-3.5 flex-shrink-0 text-gray-500 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          className={`absolute z-20 mt-2 w-[min(320px,calc(100vw-2rem))] rounded-xl border border-white/12 bg-[#121212] shadow-2xl shadow-black/60 ${align === "right" ? "right-0" : "left-0"}`}
        >
          {children}
        </div>
      )}
    </div>
  );
}

/** A tickable row in a menu. */
function MenuOption({
  checked,
  onClick,
  label,
  count,
  dot,
}: {
  checked: boolean;
  onClick: () => void;
  label: string;
  count?: number;
  dot?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left hover:bg-white/[0.05] transition-colors"
    >
      <span
        className="w-4 h-4 rounded flex items-center justify-center border flex-shrink-0"
        style={{ borderColor: checked ? "#FFFF00" : "rgba(255,255,255,0.2)", background: checked ? "#FFFF00" : "transparent" }}
      >
        {checked && <Check className="w-3 h-3 text-black" strokeWidth={3} />}
      </span>
      {dot && <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: dot }} />}
      <span className={`flex-1 text-sm ${checked ? "text-white" : "text-gray-300"}`}>{label}</span>
      {count !== undefined && <span className="text-[11px] text-gray-500 tabular-nums">{count}</span>}
    </button>
  );
}

function MenuHeader({ title, onClear, clearLabel = "All" }: { title: string; onClear?: () => void; clearLabel?: string }) {
  return (
    <div className="flex items-center justify-between px-3 pt-3 pb-1">
      <span className="text-[10px] uppercase tracking-widest text-gray-500">{title}</span>
      {onClear && (
        <button type="button" onClick={onClear} className="text-[11px] text-[#FFFF00] hover:underline">
          {clearLabel}
        </button>
      )}
    </div>
  );
}

/** A removable pill for an active filter. */
function Pill({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full text-[11px] bg-[#FFFF00]/10 text-[#FFFF00] border border-[#FFFF00]/20">
      {label}
      <button type="button" onClick={onRemove} aria-label={`Remove ${label}`} className="hover:text-white">
        <X className="w-3 h-3" />
      </button>
    </span>
  );
}

export default function VendorExportModal({
  vendors,
  eventTitles,
  initialStatus,
  initialEvents = [],
  onClose,
  onFixEvents,
}: {
  vendors: DanVendor[];
  /** Titles of events in the system, used to name hand-typed event groups */
  eventTitles: string[];
  initialStatus: DanVendor["status"] | null;
  /** Event keys to start with (the Vendors page's event filter) */
  initialEvents?: string[];
  onClose: () => void;
  /** Opens "Fix event names" when some vendors' events don't match a real event */
  onFixEvents?: () => void;
}) {
  const [statuses, setStatuses] = useState<DanVendor["status"][]>(initialStatus ? [initialStatus] : []);
  const [categories, setCategories] = useState<string[]>([]);
  const [events, setEvents] = useState<string[]>(initialEvents);
  const [dateBasis, setDateBasis] = useState<VendorDateBasis>("registered");
  const [weeks, setWeeks] = useState<number[]>([]);
  const [columns, setColumns] = useState<VendorExportColumn[]>(DEFAULT_EXPORT_COLUMNS);
  const [splitByEvent, setSplitByEvent] = useState(false);
  const [previewSheet, setPreviewSheet] = useState(0);
  const [menu, setMenu] = useState<MenuKey | null>(null);
  const [now] = useState(() => Date.now());

  // Options reflect the chosen status, so the counts match what you'd get
  const byStatus = useMemo(
    () => filterVendorsForExport(vendors, { statuses, categories: [], events: [] }),
    [vendors, statuses],
  );
  const categoryOptions = useMemo(() => vendorCategoryOptions(byStatus), [byStatus]);
  const eventGroups = useMemo(() => vendorEventGroups(vendors, eventTitles), [vendors, eventTitles]);
  const eventOptions = useMemo(() => {
    const counts = new Map(vendorEventGroups(byStatus, eventTitles).map((g) => [g.key, g.count]));
    return eventGroups.filter((g) => counts.has(g.key)).map((g) => ({ ...g, count: counts.get(g.key)! }));
  }, [byStatus, eventGroups, eventTitles]);
  const weekOptions = useMemo(() => vendorWeekOptions(byStatus, dateBasis, now), [byStatus, dateBasis, now]);
  const unmatchedEvents = eventOptions.filter((e) => e.key !== NO_EVENT && !eventTitles.includes(e.label)).length;

  // A choice the status filter has hidden no longer applies
  const activeCategories = categories.filter((c) => categoryOptions.some((o) => o.name === c));
  const activeEvents = events.filter((k) => eventOptions.some((o) => o.key === k));
  const activeWeeks = weeks.filter((w) => weekOptions.some((o) => o.start === w));

  const matched = filterVendorsForExport(vendors, {
    statuses, categories: activeCategories, events: activeEvents, dateBasis, weeks: activeWeeks,
  });
  const sheets = buildVendorExport(matched, { columns, splitByEvent, eventGroups, events: activeEvents });
  const sheet = sheets[Math.min(previewSheet, sheets.length - 1)];
  const canDownload = matched.length > 0 && columns.length > 0;

  const statusLabel = (k: DanVendor["status"]) => STATUSES.find((s) => s.key === k)!.label;
  const eventLabel = (k: string) => eventOptions.find((e) => e.key === k)?.label ?? k;
  const weekLabel = (w: number) => weekOptions.find((o) => o.start === w)?.label ?? "";
  const basisWord = dateBasis === "registered" ? "Registered" : "Approved";

  const pills = [
    ...statuses.map((s) => ({ label: statusLabel(s), remove: () => setStatuses(statuses.filter((x) => x !== s)) })),
    ...activeCategories.map((c) => ({ label: c, remove: () => setCategories(activeCategories.filter((x) => x !== c)) })),
    ...activeEvents.map((e) => ({ label: eventLabel(e), remove: () => setEvents(activeEvents.filter((x) => x !== e)) })),
    ...activeWeeks.map((w) => ({ label: `${basisWord}: ${weekLabel(w)}`, remove: () => setWeeks(activeWeeks.filter((x) => x !== w)) })),
  ];
  const clearAll = () => {
    setStatuses([]);
    setCategories([]);
    setEvents([]);
    setWeeks([]);
  };

  const download = () => {
    const wb = XLSX.utils.book_new();
    for (const s of sheets) {
      const ws = XLSX.utils.aoa_to_sheet([s.header, ...s.rows]);
      ws["!cols"] = columnWidths(s).map((wch) => ({ wch }));
      ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: s.rows.length, c: s.header.length - 1 } }) };
      XLSX.utils.book_append_sheet(wb, ws, s.name);
    }
    const parts = [
      statuses.length === 1 ? statuses[0] : null,
      activeCategories.length === 1 ? activeCategories[0] : null,
      activeEvents.length === 1 ? eventLabel(activeEvents[0]) : null,
      activeWeeks.length === 1 ? `${basisWord} ${weekOptions.find((o) => o.start === activeWeeks[0])?.range}` : null,
      splitByEvent ? "by-event" : null,
    ].filter(Boolean) as string[];
    const slug = ["dan-vendors", ...parts].join("-").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-+$/, "");
    try {
      XLSX.writeFile(wb, `${slug}-${new Date().toISOString().slice(0, 10)}.xlsx`);
      const rows = sheets.reduce((n, s) => n + s.rows.length, 0);
      toast.success("Spreadsheet downloaded", { description: `${rows} vendor row${rows === 1 ? "" : "s"}.` });
    } catch (err) {
      console.error("[VendorExportModal] export failed:", err);
      toast.error("Couldn't create the spreadsheet. Please try again.");
    }
  };

  const flip = (k: MenuKey) => setMenu((m) => (m === k ? null : k));

  return (
    <motion.div
      className="fixed inset-0 z-[500] flex items-end sm:items-center justify-center sm:p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      role="dialog"
      aria-modal="true"
      aria-label="Export vendors"
    >
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={onClose} />
      <motion.div
        className="relative w-full max-w-6xl h-[92vh] sm:h-[88vh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-white/10 bg-[#0a0a0a] overflow-hidden"
        initial={{ y: 30, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4 flex-shrink-0">
          <div>
            <h2 className="text-base font-bold uppercase tracking-widest text-[#FFFF00]">Export vendors</h2>
            <p className="text-gray-500 text-xs mt-1">Download vendor contacts as Excel. Nothing is published or emailed.</p>
          </div>
          <button onClick={onClose} className="p-1 -m-1 text-gray-500 hover:text-white" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Filter bar */}
        <div className="relative z-10 px-6 pb-4 border-b border-white/8 flex-shrink-0">
          {menu && <div className="fixed inset-0" onClick={() => setMenu(null)} aria-hidden />}
          <div className="relative flex flex-wrap items-center gap-2">
            <FilterMenu name="Status" value={summary(statuses.map(statusLabel))} active={statuses.length > 0} open={menu === "status"} onToggle={() => flip("status")}>
              <MenuHeader title="Status" onClear={statuses.length ? () => setStatuses([]) : undefined} />
              <div className="p-1.5">
                {STATUSES.map((s) => (
                  <MenuOption key={s.key} dot={s.color} checked={statuses.includes(s.key)} onClick={() => setStatuses(toggle(statuses, s.key))} label={s.label}
                    count={vendors.filter((v) => v.status === s.key).length} />
                ))}
              </div>
            </FilterMenu>

            <FilterMenu name="Category" value={summary(activeCategories)} active={activeCategories.length > 0} open={menu === "category"} onToggle={() => flip("category")}>
              <MenuHeader title="Category" onClear={activeCategories.length ? () => setCategories([]) : undefined} />
              <div className="p-1.5 max-h-72 overflow-y-auto">
                {categoryOptions.map((c) => (
                  <MenuOption key={c.name} checked={activeCategories.includes(c.name)} onClick={() => setCategories(toggle(activeCategories, c.name))} label={c.name} count={c.count} />
                ))}
              </div>
            </FilterMenu>

            <FilterMenu name="Event" value={summary(activeEvents.map(eventLabel))} active={activeEvents.length > 0} open={menu === "event"} onToggle={() => flip("event")}>
              <MenuHeader title="Event" onClear={activeEvents.length ? () => setEvents([]) : undefined} />
              <div className="p-1.5 max-h-72 overflow-y-auto">
                {eventOptions.map((e) => (
                  <MenuOption key={e.key} checked={activeEvents.includes(e.key)} onClick={() => setEvents(toggle(activeEvents, e.key))} label={e.label} count={e.count} />
                ))}
              </div>
              {unmatchedEvents > 0 && onFixEvents && (
                <div className="px-3 py-2.5 border-t border-white/8 text-[11px] text-gray-500">
                  {unmatchedEvents} name{unmatchedEvents !== 1 ? "s" : ""} here {unmatchedEvents !== 1 ? "don't" : "doesn't"} match one of your events.{" "}
                  <button type="button" onClick={onFixEvents} className="text-[#FFFF00] hover:underline">Fix event names</button>
                </div>
              )}
            </FilterMenu>

            <FilterMenu
              name={basisWord}
              value={activeWeeks.length === 0 ? "Any time" : activeWeeks.length === 1 ? weekLabel(activeWeeks[0]) : `${activeWeeks.length} weeks`}
              active={activeWeeks.length > 0}
              open={menu === "when"}
              onToggle={() => flip("when")}
            >
              <div className="p-3 pb-1">
                <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-white/[0.04]">
                  {(["registered", "approved"] as VendorDateBasis[]).map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => { setDateBasis(b); setWeeks([]); }}
                      className={`py-1.5 rounded-md text-xs font-bold transition-all ${dateBasis === b ? "bg-[#FFFF00] text-black" : "text-gray-400 hover:text-white"}`}
                    >
                      {b === "registered" ? "Registered" : "Approved"}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-gray-600 mt-2 leading-snug">
                  {dateBasis === "registered"
                    ? "When the vendor applied, or last re-applied. Weeks run Monday to Sunday."
                    : "When the vendor was approved. Only approved vendors. Weeks run Monday to Sunday."}
                </p>
              </div>
              <MenuHeader title="Week" onClear={activeWeeks.length ? () => setWeeks([]) : undefined} clearLabel="Any time" />
              <div className="p-1.5 max-h-64 overflow-y-auto">
                {weekOptions.map((w) => (
                  <MenuOption
                    key={w.start}
                    checked={activeWeeks.includes(w.start)}
                    onClick={() => setWeeks(toggle(activeWeeks, w.start))}
                    label={w.label === w.range ? w.range : `${w.label}  ·  ${w.range}`}
                    count={w.count}
                  />
                ))}
              </div>
            </FilterMenu>

            <div className="hidden sm:block w-px h-9 bg-white/10 mx-1" />

            <FilterMenu name="Columns" value={`${columns.length} of ${VENDOR_EXPORT_COLUMNS.length}`} active={false} open={menu === "columns"} onToggle={() => flip("columns")}>
              <MenuHeader title="Columns in the file" onClear={() => setColumns(DEFAULT_EXPORT_COLUMNS)} clearLabel="Reset" />
              <div className="p-1.5 max-h-80 overflow-y-auto">
                {VENDOR_EXPORT_COLUMNS.map((c) => (
                  <MenuOption key={c.key} checked={columns.includes(c.key)} onClick={() => setColumns(toggle(columns, c.key))} label={c.label} />
                ))}
              </div>
            </FilterMenu>

            <label className="flex items-center gap-2.5 px-3 py-2 rounded-lg border border-white/10 bg-white/[0.02] cursor-pointer select-none">
              <span
                className="relative w-8 h-[18px] rounded-full transition-colors"
                style={{ background: splitByEvent ? "#FFFF00" : "rgba(255,255,255,0.15)" }}
              >
                <span className={`absolute top-[2px] w-[14px] h-[14px] rounded-full transition-all ${splitByEvent ? "left-[16px] bg-black" : "left-[2px] bg-white"}`} />
              </span>
              <input
                type="checkbox"
                className="sr-only"
                checked={splitByEvent}
                onChange={(e) => { setSplitByEvent(e.target.checked); setPreviewSheet(0); }}
              />
              <span className="text-xs text-gray-300">One sheet per event</span>
            </label>
          </div>

          {pills.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 mt-3">
              {pills.map((p) => <Pill key={p.label} label={p.label} onRemove={p.remove} />)}
              <button type="button" onClick={clearAll} className="flex items-center gap-1 ml-1 text-[11px] text-gray-500 hover:text-white">
                <RotateCcw className="w-3 h-3" /> Clear all
              </button>
            </div>
          )}
        </div>

        {/* Preview */}
        <div className="flex-1 min-h-0 flex flex-col px-6 py-4">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-3">
            <span className="text-2xl font-bold text-white tabular-nums">{matched.length}</span>
            <span className="text-sm text-gray-400">vendor{matched.length !== 1 ? "s" : ""}</span>
            {splitByEvent && sheets.length > 0 && (
              <span className="text-xs text-gray-500">across {sheets.length} sheet{sheets.length !== 1 ? "s" : ""}</span>
            )}
            <span className="text-xs text-gray-600 sm:ml-auto">Newest {dateBasis === "registered" ? "registration" : "approval"} first</span>
          </div>

          {splitByEvent && sheets.length > 1 && (
            <div className="flex gap-1 mb-2 overflow-x-auto border-b border-white/8">
              {sheets.map((s, i) => (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => setPreviewSheet(i)}
                  className={`px-3 py-2 text-xs whitespace-nowrap border-b-2 -mb-px transition-colors ${i === previewSheet ? "border-[#FFFF00] text-[#FFFF00]" : "border-transparent text-gray-500 hover:text-white"}`}
                >
                  {s.name} <span className="opacity-60">{s.rows.length}</span>
                </button>
              ))}
            </div>
          )}

          {!canDownload || !sheet ? (
            <div className="flex-1 flex items-center justify-center rounded-xl border border-dashed border-white/10 text-sm text-gray-500">
              {columns.length === 0 ? "Pick at least one column." : "No vendors match these filters."}
            </div>
          ) : (
            <div className="flex-1 min-h-0 rounded-xl border border-white/8 overflow-auto">
              <table className="min-w-full text-xs text-left whitespace-nowrap">
                <thead className="sticky top-0 z-[1] bg-[#151515]">
                  <tr>
                    <th className="px-3 py-2.5 w-10 text-gray-600 font-normal">#</th>
                    {sheet.header.map((h) => (
                      <th key={h} className="px-3 py-2.5 text-[10px] uppercase tracking-widest text-gray-400 font-bold">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sheet.rows.slice(0, PREVIEW_ROWS).map((r, i) => (
                    <tr key={i} className="border-t border-white/[0.05] odd:bg-white/[0.015] hover:bg-white/[0.04]">
                      <td className="px-3 py-2 text-gray-600 tabular-nums">{i + 1}</td>
                      {r.map((c, j) => (
                        <td key={j} className={`px-3 py-2 max-w-[280px] truncate ${j === 0 ? "text-white font-bold" : "text-gray-300"}`} title={c}>
                          {c || <span className="text-gray-700">—</span>}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {sheet.rows.length > PREVIEW_ROWS && (
                <p className="px-3 py-2 text-[11px] text-gray-600 border-t border-white/5">
                  Showing the first {PREVIEW_ROWS} of {sheet.rows.length}. The download has them all.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 px-6 py-4 border-t border-white/8 flex-shrink-0">
          <p className="text-[11px] text-gray-600 flex-1">
            This file has vendors&apos; personal contact details. Only share it with people who need it.
          </p>
          <div className="flex gap-2 justify-end">
            <button onClick={onClose} className="px-4 py-2.5 rounded-full text-xs font-bold uppercase tracking-widest border border-white/10 text-gray-400 hover:text-white">
              Cancel
            </button>
            <button
              onClick={download}
              disabled={!canDownload}
              className="flex items-center gap-2 px-5 py-2.5 rounded-full text-xs font-bold uppercase tracking-widest text-black disabled:opacity-30"
              style={{ background: "#FFFF00", boxShadow: canDownload ? "0 0 20px rgba(255,255,0,0.25)" : undefined }}
            >
              <Download className="w-4 h-4" /> Download {matched.length}
            </button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
