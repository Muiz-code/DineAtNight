"use client";

/**
 * Admin → Vendors → "Fix event names": match vendors' typed / out-of-date
 * event names to the real events. Suggestions are pre-filled; nothing is
 * saved until the admin clicks Save.
 */
import { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { CalendarCheck, X } from "lucide-react";
import { setVendorEvents, type DanVendor } from "@/lib/firestore";
import { logAdminAction } from "@/lib/adminLog";
import { NO_EVENT } from "@/lib/vendorExport";
import { toast } from "./toastStore";
import {
  eventFixGroups,
  fixOutcome,
  fixedVendorEvents,
  type EventFixChoice,
  type RealEvent,
} from "@/lib/vendorEvents";

const encode = (c: EventFixChoice) => (c.kind === "event" ? `event:${c.title}` : c.kind);
const decode = (s: string): EventFixChoice =>
  s.startsWith("event:") ? { kind: "event", title: s.slice(6) } : ({ kind: s } as EventFixChoice);

const fmtDate = (ms: number) =>
  new Date(ms).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric" });

export default function VendorEventFixModal({
  vendors,
  events,
  onClose,
  onSaved,
}: {
  vendors: DanVendor[];
  events: RealEvent[];
  onClose: () => void;
  onSaved: (changes: { id: string; events: string[] }[]) => void;
}) {
  const groups = useMemo(() => eventFixGroups(vendors, events), [vendors, events]);
  const [choices, setChoices] = useState<Record<string, EventFixChoice>>(() =>
    Object.fromEntries(groups.map((g) => [g.key, g.suggested])),
  );
  const [saving, setSaving] = useState(false);

  const sortedEvents = useMemo(() => [...events].sort((a, b) => b.dateMs - a.dateMs), [events]);
  const changes = useMemo(
    () =>
      vendors.flatMap((v) => {
        const next = fixedVendorEvents(v, choices, events);
        return next && v.id ? [{ id: v.id, events: next }] : [];
      }),
    [vendors, choices, events],
  );

  const save = async () => {
    setSaving(true);
    try {
      await setVendorEvents(changes);
      const summary = groups
        .filter((g) => choices[g.key]?.kind !== "keep")
        .map((g) => {
          const from = g.key === NO_EVENT ? "(no event)" : `"${g.spellings[0]}"`;
          const c = choices[g.key];
          const to = c.kind === "event" ? `"${c.title}"` : c.kind === "byDate" ? "each vendor's event by registration date" : "removed";
          return `${from} → ${to}`;
        })
        .join("; ");
      await logAdminAction("FIX_VENDOR_EVENTS", `Matched event names for ${changes.length} vendors: ${summary}`);
      toast.success("Event names saved", { description: `${changes.length} vendor${changes.length !== 1 ? "s" : ""} updated.` });
      onSaved(changes);
    } catch (err) {
      console.error("[vendors] failed to save event names:", err);
      toast.error("Couldn't save the event names. Check your connection and try again.");
      setSaving(false);
    }
  };

  return (
    <motion.div
      className="fixed inset-0 z-[500] flex items-end sm:items-center justify-center sm:p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      role="dialog"
      aria-modal="true"
      aria-label="Fix event names"
    >
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={saving ? undefined : onClose} />
      <motion.div
        className="relative w-full max-w-3xl max-h-[92vh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-white/10 bg-[#0a0a0a] overflow-hidden"
        initial={{ y: 30, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
      >
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-white/8 flex-shrink-0">
          <div>
            <h2 className="text-base font-bold uppercase tracking-widest text-[#FFFF00]">Fix event names</h2>
            <p className="text-gray-500 text-xs mt-1 leading-relaxed max-w-xl">
              These vendors&apos; event names look wrong: the name doesn&apos;t match any of your events (typed by hand, or
              the event was renamed), or it matches an event that had already happened when they applied. Choose the
              right event for each. We&apos;ve suggested one from the name or from when the vendors registered.
            </p>
          </div>
          <button onClick={onClose} disabled={saving} className="text-gray-600 hover:text-white disabled:opacity-30" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
          {groups.length === 0 ? (
            <div className="py-12 text-center text-sm text-gray-500">
              <CalendarCheck className="w-8 h-8 mx-auto mb-3 text-[#00FF41] opacity-70" />
              Every vendor&apos;s event matches one of your events.
            </div>
          ) : (
            groups.map((g) => {
              const choice = choices[g.key] ?? { kind: "keep" };
              const dates = g.vendors.map((v) => (v.submittedAt?.seconds ?? 0) * 1000).filter(Boolean).sort((a, b) => a - b);
              const outcome = fixOutcome(g, choice, events);
              return (
                <div key={g.key} className="rounded-xl border border-white/8 bg-white/[0.02] p-4">
                  <div className="flex flex-col sm:flex-row sm:items-start gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-bold text-white">
                        {g.key === NO_EVENT ? "No event chosen" : `“${g.spellings[0]}”`}
                        <span className="ml-2 text-xs font-normal text-gray-500">
                          {g.vendors.length} vendor{g.vendors.length !== 1 ? "s" : ""}
                        </span>
                      </p>
                      {g.reason === "after" && g.matchedEvent && (
                        <p className="text-[11px] text-[#FF9F1C] mt-0.5">
                          Matches “{g.matchedEvent.title}” ({fmtDate(g.matchedEvent.dateMs)}), but they applied after it had already happened.
                        </p>
                      )}
                      {g.reason === "unmatched" && (
                        <p className="text-[11px] text-[#FF9F1C] mt-0.5">Doesn&apos;t match any of your events.</p>
                      )}
                      {g.spellings.length > 1 && (
                        <p className="text-[11px] text-gray-600 mt-0.5">Also typed as: {g.spellings.slice(1).map((s) => `“${s}”`).join(", ")}</p>
                      )}
                      <p className="text-[11px] text-gray-500 mt-1 truncate" title={g.vendors.map((v) => v.brandName).join(", ")}>
                        {g.vendors.slice(0, 5).map((v) => v.brandName).join(", ")}
                        {g.vendors.length > 5 ? ` +${g.vendors.length - 5} more` : ""}
                      </p>
                      {dates.length > 0 && (
                        <p className="text-[11px] text-gray-600 mt-0.5">
                          Registered {dates.length === 1 || fmtDate(dates[0]) === fmtDate(dates[dates.length - 1])
                            ? fmtDate(dates[0])
                            : `${fmtDate(dates[0])} – ${fmtDate(dates[dates.length - 1])}`}
                        </p>
                      )}
                    </div>
                    <select
                      value={encode(choice)}
                      onChange={(e) => setChoices((p) => ({ ...p, [g.key]: decode(e.target.value) }))}
                      disabled={saving}
                      className="sm:w-72 px-3 py-2 bg-[#0a0a0a] border border-white/15 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] cursor-pointer"
                    >
                      {sortedEvents.map((e) => (
                        <option key={e.title} value={`event:${e.title}`}>
                          {e.title} ({fmtDate(e.dateMs)})
                        </option>
                      ))}
                      {sortedEvents.length > 1 && <option value="byDate">Match each by registration date</option>}
                      {g.key !== NO_EVENT && <option value="remove">Remove the event name</option>}
                      <option value="keep">Leave as it is</option>
                    </select>
                  </div>
                  <div className="flex flex-wrap gap-1.5 mt-3">
                    {outcome.map((o) => (
                      <span
                        key={o.label}
                        className="text-[11px] px-2 py-0.5 rounded-full border"
                        style={o.label === "Unchanged"
                          ? { borderColor: "rgba(255,255,255,0.1)", color: "rgba(255,255,255,0.4)" }
                          : { borderColor: "rgba(0,255,65,0.3)", color: "#00FF41" }}
                      >
                        → {o.label} · {o.count}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })
          )}
          {events.length === 0 && (
            <p className="text-xs text-[#FF9F1C]">There are no events yet, so there&apos;s nothing to match to.</p>
          )}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-3 px-6 py-4 border-t border-white/8 flex-shrink-0">
          <p className="text-xs text-gray-500 flex-1">
            {changes.length
              ? `${changes.length} vendor${changes.length !== 1 ? "s" : ""} will be updated. Their status, approval and visibility don't change.`
              : "No changes to save."}
          </p>
          <div className="flex gap-2 justify-end">
            <button onClick={onClose} disabled={saving} className="px-4 py-2 rounded-full text-xs font-bold uppercase tracking-widest border border-white/10 text-gray-400 hover:text-white disabled:opacity-30">
              Cancel
            </button>
            <button
              onClick={save}
              disabled={saving || changes.length === 0}
              className="px-5 py-2 rounded-full text-xs font-bold uppercase tracking-widest text-black disabled:opacity-30"
              style={{ background: "#FFFF00" }}
            >
              {saving ? "Saving…" : `Save ${changes.length || ""}`.trim()}
            </button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
