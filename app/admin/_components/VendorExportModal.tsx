"use client";

/**
 * Admin → Vendors → Export: choose status / category / event and the columns,
 * preview the sheet(s), then download an .xlsx. Read-only — exporting never
 * approves, publishes or emails a vendor.
 */
import { useMemo, useState } from "react";
import { motion } from "framer-motion";
import * as XLSX from "xlsx";
import { Download, X } from "lucide-react";
import type { DanVendor } from "@/lib/firestore";
import {
  VENDOR_EXPORT_COLUMNS,
  DEFAULT_EXPORT_COLUMNS,
  buildVendorExport,
  columnWidths,
  filterVendorsForExport,
  vendorCategoryOptions,
  vendorEventGroups,
  type VendorExportColumn,
} from "@/lib/vendorExport";

const STATUSES: { key: DanVendor["status"]; label: string }[] = [
  { key: "approved", label: "Approved" },
  { key: "pending", label: "Pending" },
  { key: "declined", label: "Declined" },
];

const PREVIEW_ROWS = 100;

function Chip({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="px-3 py-1.5 rounded-full text-[11px] font-bold tracking-wide border transition-all"
      style={{
        borderColor: active ? "#FFFF00" : "rgba(255,255,255,0.1)",
        color: active ? "#FFFF00" : "rgba(255,255,255,0.5)",
        background: active ? "rgba(255,255,0,0.08)" : "transparent",
      }}
    >
      {label}
    </button>
  );
}

/** Toggle a value in a multi-select where an empty list means "All". */
function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
}

export default function VendorExportModal({
  vendors,
  eventTitles,
  initialStatus,
  onClose,
}: {
  vendors: DanVendor[];
  /** Titles of events in the system, used to name hand-typed event groups */
  eventTitles: string[];
  initialStatus: DanVendor["status"] | null;
  onClose: () => void;
}) {
  const [statuses, setStatuses] = useState<DanVendor["status"][]>(initialStatus ? [initialStatus] : []);
  const [categories, setCategories] = useState<string[]>([]);
  const [events, setEvents] = useState<string[]>([]);
  const [columns, setColumns] = useState<VendorExportColumn[]>(DEFAULT_EXPORT_COLUMNS);
  const [splitByEvent, setSplitByEvent] = useState(false);
  const [previewSheet, setPreviewSheet] = useState(0);

  // Category/event options reflect the chosen statuses, so counts match what you'd get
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

  // A chosen category/event that the status choice has hidden no longer applies
  const activeCategories = categories.filter((c) => categoryOptions.some((o) => o.name === c));
  const activeEvents = events.filter((k) => eventOptions.some((o) => o.key === k));

  const matched = filterVendorsForExport(vendors, { statuses, categories: activeCategories, events: activeEvents });
  const sheets = buildVendorExport(matched, { columns, splitByEvent, eventGroups, events: activeEvents });
  const sheet = sheets[Math.min(previewSheet, sheets.length - 1)];
  const canDownload = matched.length > 0 && columns.length > 0;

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
      activeEvents.length === 1 ? eventOptions.find((e) => e.key === activeEvents[0])?.label : null,
      splitByEvent ? "by-event" : null,
    ].filter(Boolean) as string[];
    const slug = ["dan-vendors", ...parts].join("-").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-+$/, "");
    XLSX.writeFile(wb, `${slug}-${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const label = "block text-[10px] text-gray-500 uppercase tracking-widest mb-2";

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
        className="relative w-full max-w-6xl max-h-[92vh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-[#FFFF00]/25 bg-[#0a0a0a] overflow-hidden"
        initial={{ y: 30, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/8 flex-shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm font-bold uppercase tracking-widest text-[#FFFF00]">Export Vendors</h2>
            <p className="text-gray-600 text-xs mt-0.5">
              Download vendor contacts as Excel. Nothing is published or emailed.
            </p>
          </div>
          <button onClick={onClose} className="text-gray-600 hover:text-white" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Filters */}
          <div className="grid gap-5 lg:grid-cols-3">
            <div>
              <span className={label}>Status</span>
              <div className="flex flex-wrap gap-1.5">
                <Chip active={statuses.length === 0} onClick={() => setStatuses([])} label="All" />
                {STATUSES.map((s) => (
                  <Chip key={s.key} active={statuses.includes(s.key)} onClick={() => setStatuses(toggle(statuses, s.key))} label={s.label} />
                ))}
              </div>
            </div>
            <div>
              <span className={label}>Category</span>
              <div className="flex flex-wrap gap-1.5">
                <Chip active={activeCategories.length === 0} onClick={() => setCategories([])} label="All" />
                {categoryOptions.map((c) => (
                  <Chip key={c.name} active={activeCategories.includes(c.name)} onClick={() => setCategories(toggle(activeCategories, c.name))} label={`${c.name} (${c.count})`} />
                ))}
              </div>
            </div>
            <div>
              <span className={label}>Event</span>
              <div className="flex flex-wrap gap-1.5">
                <Chip active={activeEvents.length === 0} onClick={() => setEvents([])} label="All" />
                {eventOptions.map((e) => (
                  <Chip key={e.key} active={activeEvents.includes(e.key)} onClick={() => setEvents(toggle(activeEvents, e.key))} label={`${e.label} (${e.count})`} />
                ))}
              </div>
              <label className="flex items-center gap-2 mt-3 text-xs text-gray-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={splitByEvent}
                  onChange={(e) => {
                    setSplitByEvent(e.target.checked);
                    setPreviewSheet(0);
                  }}
                  className="w-4 h-4 accent-[#FFFF00]"
                />
                One sheet per event
              </label>
            </div>
          </div>

          {/* Columns */}
          <div>
            <span className={label}>Columns in the file</span>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {VENDOR_EXPORT_COLUMNS.map((c) => (
                <label key={c.key} className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={columns.includes(c.key)}
                    onChange={() => setColumns(toggle(columns, c.key))}
                    className="w-4 h-4 accent-[#FFFF00]"
                  />
                  {c.label}
                </label>
              ))}
            </div>
          </div>

          {/* Preview */}
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="text-[10px] text-gray-500 uppercase tracking-widest">Preview</span>
              <span className="text-xs text-gray-400">
                {matched.length} vendor{matched.length !== 1 ? "s" : ""}
                {splitByEvent && sheets.length > 0 ? ` · ${sheets.length} sheet${sheets.length !== 1 ? "s" : ""}` : ""}
              </span>
            </div>
            {splitByEvent && sheets.length > 1 && (
              <div className="flex flex-wrap gap-1.5 mb-2">
                {sheets.map((s, i) => (
                  <Chip key={s.name} active={i === previewSheet} onClick={() => setPreviewSheet(i)} label={`${s.name} (${s.rows.length})`} />
                ))}
              </div>
            )}
            {!canDownload || !sheet ? (
              <div className="px-4 py-10 rounded-xl border border-white/8 text-center text-sm text-gray-600">
                {columns.length === 0 ? "Pick at least one column." : "No vendors match these choices."}
              </div>
            ) : (
              <div className="rounded-xl border border-white/8 overflow-auto max-h-[45vh]">
                <table className="text-xs text-left whitespace-nowrap">
                  <thead className="sticky top-0 bg-[#141414]">
                    <tr>
                      <th className="px-3 py-2 text-gray-600 font-normal">#</th>
                      {sheet.header.map((h) => (
                        <th key={h} className="px-3 py-2 text-[10px] uppercase tracking-widest text-gray-400 font-bold">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {sheet.rows.slice(0, PREVIEW_ROWS).map((r, i) => (
                      <tr key={i} className="border-t border-white/5">
                        <td className="px-3 py-2 text-gray-600">{i + 1}</td>
                        {r.map((c, j) => (
                          <td key={j} className="px-3 py-2 text-gray-200 max-w-[320px] truncate" title={c}>{c}</td>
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

          <p className="text-[11px] text-gray-600">
            This file has vendors&apos; personal contact details. Only share it with people who need it.
          </p>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-white/8 flex-shrink-0">
          <button onClick={onClose} className="px-4 py-2 rounded-full text-xs font-bold uppercase tracking-widest border border-white/10 text-gray-400 hover:text-white">
            Cancel
          </button>
          <button
            onClick={download}
            disabled={!canDownload}
            className="flex items-center gap-2 px-5 py-2 rounded-full text-xs font-bold uppercase tracking-widest text-black disabled:opacity-30"
            style={{ background: "#FFFF00" }}
          >
            <Download className="w-4 h-4" /> Download {matched.length} vendor{matched.length !== 1 ? "s" : ""}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
