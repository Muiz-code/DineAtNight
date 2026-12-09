"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowLeft, Copy, Download, Pause, Pencil, Play, Plus, TicketPercent, Trash2, X } from "lucide-react";
import * as XLSX from "xlsx";
import { getAllEvents, type DanEvent } from "@/lib/firestore";
import { logAdminAction } from "@/lib/adminLog";
import { diffObjects, fmt } from "@/lib/logChanges";
import { endOfLagosDay, liveHolds, tierSummary, type CouponCampaign, type CouponCodeDoc } from "@/lib/coupons";
import { adminFetch } from "@/lib/adminSessionClient";
import { toast } from "@/app/admin/_components/toastStore";
import { useConfirm } from "@/app/_components/ConfirmDialog";

const inputCls =
  "w-full px-4 py-2.5 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700";
const labelCls = "block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5";
/** Small number box beside a ticket type name (inputCls is full width, which hid the names) */
const countInputCls =
  "w-24 shrink-0 px-3 py-1.5 bg-white/5 border border-white/10 rounded-lg text-white text-sm text-right focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700";

const dateLabel = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric" });
const dateTimeLabel = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
/** ms → "YYYY-MM-DD" in Lagos, for a date input. */
const toDateInput = (ms: number) => new Date(ms + 60 * 60 * 1000).toISOString().slice(0, 10);

function statusOf(c: CouponCampaign): { label: string; color: string } {
  if (!c.active) return { label: "Paused", color: "#888" };
  if (c.expiresAt != null && Date.now() > c.expiresAt) return { label: "Expired", color: "#FF3333" };
  if (c.redeemedCount >= c.maxUsesTotal) return { label: "All used", color: "#FF9F1C" };
  return { label: "Active", color: "#00FF41" };
}

const EMPTY = {
  name: "",
  eventId: "",
  percentOff: "100",
  kind: "unique" as "unique" | "shared",
  codeCount: "40",
  sharedCode: "",
  maxUses: "40",
  tiers: [] as string[],
  /** Unique codes: how many each ticket type gets ("" = any type), as typed */
  tierCounts: {} as Record<string, string>,
  noExpiry: true,
  expiryDate: "",
};

/**
 * Coupon campaigns: create codes for a sponsor or promo, see who used which
 * code, export them, pause or change the expiry. All reads and writes go
 * through /api/admin/coupons (server-only collections). Rules: lib/coupons.ts.
 */
export default function AdminCouponsPage() {
  const [campaigns, setCampaigns] = useState<CouponCampaign[]>([]);
  const [events, setEvents] = useState<DanEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [open, setOpen] = useState<{ campaign: CouponCampaign; codes: CouponCodeDoc[] } | null>(null);
  const [openLoading, setOpenLoading] = useState(false);
  // "Assign to ticket types" on an open campaign: unused codes per type, as typed
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignCounts, setAssignCounts] = useState<Record<string, string>>({});
  const [assigning, setAssigning] = useState(false);
  // "Edit" on an open campaign: name, percentage off, which ticket types it works for
  const [editForm, setEditForm] = useState<{ name: string; percentOff: string; tiers: string[] } | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Codes list on an open campaign: "all" or one ticket type ("" = codes for any type)
  const [codeTab, setCodeTab] = useState("all");
  const { confirm, dialog } = useConfirm();

  const load = async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [res, evs] = await Promise.all([adminFetch("/api/admin/coupons", { cache: "no-store" }), getAllEvents()]);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error);
      setCampaigns(data.campaigns ?? []);
      setEvents(evs);
    } catch (err) {
      console.error("[admin/coupons] load failed:", err);
      setLoadError("Couldn't load coupon campaigns. Please refresh the page.");
      toast.error("Couldn't load coupon campaigns. Please refresh the page.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  const openCampaign = async (id: string) => {
    setOpenLoading(true);
    try {
      const res = await adminFetch(`/api/admin/coupons/${encodeURIComponent(id)}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error);
      setOpen(data);
    } catch (err) {
      console.error("[admin/coupons] open failed:", err);
      toast.error("Couldn't open that campaign. Please try again.");
    } finally {
      setOpenLoading(false);
    }
  };

  const selectedEvent = events.find((e) => e.id === form.eventId);
  const eventTiers = selectedEvent?.ticketTypes ?? [];
  // Unique codes on an event with ticket types are split per type; otherwise one number
  const splitByTier = form.kind === "unique" && eventTiers.length > 0;
  const tierTotal = Object.values(form.tierCounts).reduce((n, v) => n + (Number(v) || 0), 0);
  const codeTotal = splitByTier ? tierTotal : Number(form.codeCount) || 0;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    let expiresAt: number | null = null;
    if (!form.noExpiry) {
      expiresAt = endOfLagosDay(form.expiryDate);
      if (expiresAt === null) return setFormError("Choose an expiry date, or tick No expiry.");
    }
    if (splitByTier && tierTotal < 1) return setFormError("Enter how many codes each ticket type gets.");
    setSaving(true);
    try {
      const res = await adminFetch("/api/admin/coupons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name,
          eventId: form.eventId,
          percentOff: Number(form.percentOff),
          kind: form.kind,
          ...(form.kind === "shared"
            ? { sharedCode: form.sharedCode, maxUses: Number(form.maxUses), tiers: form.tiers }
            : splitByTier
              ? { tierCounts: Object.fromEntries(Object.entries(form.tierCounts).map(([t, v]) => [t, Number(v) || 0])) }
              : { codeCount: Number(form.codeCount) }),
          expiresAt,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // A rejected form (taken code, bad percentage) stays next to the form; anything else is a toast
        if (res.status < 500 && data.error) setFormError(data.error);
        else toast.error(data.error ?? "Couldn't create the campaign. Please try again.");
        return;
      }
      const c = data.campaign as CouponCampaign;
      await logAdminAction(
        "CREATE_COUPON_CAMPAIGN",
        `Created coupon campaign "${c.name}" — ${c.percentOff}% off, ${c.kind === "unique" ? `${c.codeCount} unique codes (${tierSummary(c)})` : `shared code, ${c.maxUsesTotal} uses`}`,
        { type: "coupon", id: c.id, name: c.name },
      );
      setCreating(false);
      setForm(EMPTY);
      toast.success("Campaign created", { description: `${c.name}: ${c.percentOff}% off.` });
      await load();
      if (c.id) openCampaign(c.id);
    } catch (err) {
      console.error("[admin/coupons] create failed:", err);
      toast.error("Network error. Please check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const removeCampaign = async (c: CouponCampaign) => {
    const ok = await confirm({
      title: `Delete "${c.name}"?`,
      message: `All ${c.codeCount} of its codes go with it. Anyone holding a code won't be able to use it. This can't be undone.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      const res = await adminFetch(`/api/admin/coupons/${encodeURIComponent(c.id!)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? "Couldn't delete the campaign. Please try again.");
        return;
      }
      await logAdminAction("DELETE_COUPON_CAMPAIGN", `Deleted coupon campaign "${c.name}" (${c.codeCount} codes)`, { type: "coupon", id: c.id, name: c.name });
      toast.success("Campaign deleted", { description: c.name });
      setOpen(null);
      await load();
    } catch (err) {
      console.error("[admin/coupons] delete failed:", err);
      toast.error("Network error. Please check your connection and try again.");
    } finally {
      setDeleting(false);
    }
  };

  const patch = async (
    c: CouponCampaign,
    body: { active?: boolean; expiresAt?: number | null; name?: string; tiers?: string[]; percentOff?: number; allowUpgrade?: boolean },
    logText: string,
    /** The toast once it's saved, e.g. "Codes paused" */
    done: string,
  ): Promise<boolean> => {
    try {
      const res = await adminFetch(`/api/admin/coupons/${encodeURIComponent(c.id!)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? "Couldn't save the change. Please try again.");
        return false;
      }
      const changes = diffObjects(c as unknown as Record<string, unknown>, body, {
        labels: { active: "Codes on", expiresAt: "Valid until", percentOff: "Discount", tiers: "Ticket types", allowUpgrade: "Upgrades" },
        formats: { active: fmt.yesNo, allowUpgrade: fmt.yesNo, expiresAt: fmt.date, percentOff: fmt.percent, tiers: (v) => (Array.isArray(v) && v.length ? v.join(", ") : "Any") },
      });
      await logAdminAction("UPDATE_COUPON_CAMPAIGN", logText, { type: "coupon", id: c.id, name: c.name }, changes);
      toast.success(done);
      await load();
      await openCampaign(c.id!);
      return true;
    } catch (err) {
      console.error("[admin/coupons] update failed:", err);
      toast.error("Network error. Please check your connection and try again.");
      return false;
    }
  };

  const saveEdit = async (c: CouponCampaign) => {
    if (!editForm) return;
    const percentOff = Number(editForm.percentOff);
    const changes: string[] = [];
    if (editForm.name.trim() !== c.name) changes.push(`renamed to "${editForm.name.trim()}"`);
    if (percentOff !== c.percentOff) changes.push(`${c.percentOff}% → ${percentOff}% off`);
    const sameTiers = editForm.tiers.length === c.tiers.length && editForm.tiers.every((t) => c.tiers.includes(t));
    if (!sameTiers) changes.push(`ticket types: ${editForm.tiers.length ? editForm.tiers.join(", ") : "any"}`);
    if (!changes.length) return setEditForm(null);
    const ok = await patch(
      c,
      { name: editForm.name.trim(), tiers: editForm.tiers, ...(percentOff !== c.percentOff ? { percentOff } : {}) },
      `Edited coupon campaign "${c.name}": ${changes.join("; ")}`,
      "Campaign saved",
    );
    if (ok) setEditForm(null);
  };

  const saveAssignment = async (c: CouponCampaign) => {
    setAssigning(true);
    const tierCounts = Object.fromEntries(Object.entries(assignCounts).map(([t, v]) => [t, Number(v) || 0]));
    try {
      const res = await adminFetch(`/api/admin/coupons/${encodeURIComponent(c.id!)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tierCounts }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? "Couldn't save the ticket types. Please try again.");
        return;
      }
      const summary = tierSummary({ tiers: c.tiers, tierCounts: data.tierCounts });
      const before = tierSummary(c);
      await logAdminAction(
        "UPDATE_COUPON_CAMPAIGN",
        `Shared out the codes of "${c.name}" between ticket types: ${summary}`,
        { type: "coupon", id: c.id, name: c.name },
        before !== summary ? [{ field: "Codes per ticket type", before: before || null, after: summary || null }] : undefined,
      );
      setAssignOpen(false);
      toast.success("Ticket types saved", { description: summary });
      await load();
      await openCampaign(c.id!);
    } catch (err) {
      console.error("[admin/coupons] assign tiers failed:", err);
      toast.error("Network error. Please check your connection and try again.");
    } finally {
      setAssigning(false);
    }
  };

  const exportCodes = (c: CouponCampaign, codes: CouponCodeDoc[]) => {
    const rows = codes.flatMap((code) => {
      const base = { "#": code.number, Code: code.code, "Ticket type": code.tier ?? (c.tiers.length ? c.tiers.join(" / ") : "Any"), "% off": c.percentOff };
      if (!code.redemptions?.length) return [{ ...base, Status: "Unused", "Used by": "", Email: "", "Ticket reference": "", "Used at": "" }];
      return code.redemptions.map((r) => ({
        ...base,
        Status: r.free ? "Used (free ticket)" : "Used (paid)",
        "Used by": r.name,
        Email: r.email,
        "Ticket reference": r.reference,
        "Used at": dateTimeLabel(r.at),
      }));
    });
    try {
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Codes");
      XLSX.writeFile(wb, `coupons-${c.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success("Spreadsheet downloaded", { description: `${codes.length} code${codes.length === 1 ? "" : "s"}.` });
    } catch (err) {
      console.error("[admin/coupons] export failed:", err);
      toast.error("Couldn't create the spreadsheet. Please try again.");
    }
  };

  const copyCodes = async (codes: CouponCodeDoc[]) => {
    try {
      await navigator.clipboard.writeText(codes.map((c) => c.code).join("\n"));
      toast.success("Codes copied", { description: `${codes.length} code${codes.length === 1 ? "" : "s"} on your clipboard.` });
    } catch (err) {
      console.error("[admin/coupons] couldn't copy to the clipboard:", err);
      toast.error("Couldn't copy the codes", { description: "Your browser blocked it. Try Export instead." });
    }
  };

  // ── Campaign detail ──────────────────────────────────────────────────────
  if (open) {
    const { campaign: c, codes } = open;
    const st = statusOf(c);
    const now = Date.now();
    // For "Assign to ticket types": the types this campaign can use, and its unused codes
    const campaignEvent = events.find((e) => e.id === c.eventId);
    const assignable = c.tiers.length ? c.tiers : (campaignEvent?.ticketTypes ?? []).map((t) => t.name);
    const unusedCount = codes.filter((code) => code.redeemed === 0 && !Object.keys(liveHolds(code.holds, now)).length).length;
    // No code used or at checkout: the campaign can still be deleted or have its percentage changed
    const untouchedCampaign = c.redeemedCount === 0 && unusedCount === codes.length;
    const assignTotal = Object.values(assignCounts).reduce((n, v) => n + (Number(v) || 0), 0);
    // Tabs over the codes list: All, then one per ticket type
    const groupOf = (code: CouponCodeDoc) => code.tier ?? "";
    const groups = [...new Set(codes.map(groupOf))].sort((a, b) => {
      if (!a) return 1;
      if (!b) return -1;
      const ia = assignable.indexOf(a);
      const ib = assignable.indexOf(b);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.localeCompare(b);
    });
    const tabs = [
      { key: "all", label: "All", list: codes },
      ...groups.map((g) => ({
        key: g,
        label: g || (c.tiers.length ? c.tiers.join(" / ") : "Any ticket type"),
        list: codes.filter((code) => groupOf(code) === g),
      })),
    ];
    const activeTab = tabs.find((t) => t.key === codeTab) ?? tabs[0];
    const shownCodes = activeTab.list;
    const usedIn = (list: CouponCodeDoc[]) => list.filter((code) => code.redeemed > 0).length;
    const openAssign = () => {
      const current: Record<string, string> = {};
      for (const code of codes) {
        if (code.redeemed === 0 && code.tier) current[code.tier] = String((Number(current[code.tier]) || 0) + 1);
      }
      setAssignCounts(current);
      setAssignOpen(true);
    };
    return (
      <div className="w-full space-y-6">
        {dialog}
        <button onClick={() => { setOpen(null); setCodeTab("all"); }} className="flex items-center gap-2 text-xs uppercase tracking-widest text-gray-500 hover:text-white">
          <ArrowLeft className="w-3.5 h-3.5" /> All campaigns
        </button>
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold uppercase tracking-widest text-white">{c.name}</h1>
            <p className="text-gray-500 text-xs mt-1">
              {c.eventTitle} · {c.percentOff}% off one ticket · {tierSummary(c)} ·{" "}
              {c.expiresAt ? `Valid until ${dateLabel(c.expiresAt)}` : "No expiry"}
            </p>
          </div>
          <span className="text-[10px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full" style={{ color: st.color, background: `${st.color}15` }}>
            {st.label}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-3">
          {[
            { label: "Used", value: c.redeemedCount },
            { label: "Uses allowed", value: c.maxUsesTotal },
            { label: "Left", value: Math.max(0, c.maxUsesTotal - c.redeemedCount) },
          ].map((s) => (
            <div key={s.label} className="rounded-xl border border-white/8 p-4">
              <p className="text-[10px] text-gray-500 uppercase tracking-widest">{s.label}</p>
              <p className="text-2xl font-bold text-white mt-1">{s.value}</p>
            </div>
          ))}
        </div>

        <div className="flex gap-2 flex-wrap">
          <button onClick={() => copyCodes(codes)} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00]">
            <Copy className="w-3.5 h-3.5" />
            Copy codes
          </button>
          <button onClick={() => exportCodes(c, codes)} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00]">
            <Download className="w-3.5 h-3.5" />
            Export
          </button>
          <button
            onClick={() => patch(c, { active: !c.active }, `${c.active ? "Paused" : "Resumed"} coupon campaign "${c.name}"`, c.active ? "Codes paused" : "Codes resumed")}
            className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00]"
          >
            {c.active ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {c.active ? "Pause codes" : "Resume codes"}
          </button>
          <label className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-white/10 text-gray-400 text-xs">
            <span className="font-bold uppercase tracking-widest">Valid until</span>
            <input
              key={c.expiresAt ?? "none"}
              type="date"
              defaultValue={c.expiresAt ? toDateInput(c.expiresAt) : ""}
              onChange={(e) => {
                const ms = endOfLagosDay(e.target.value);
                if (ms) patch(c, { expiresAt: ms }, `Set coupon campaign "${c.name}" to expire ${e.target.value}`, "Expiry date saved");
              }}
              className="bg-transparent text-white text-xs focus:outline-none"
            />
            {c.expiresAt && (
              <button onClick={() => patch(c, { expiresAt: null }, `Removed the expiry from coupon campaign "${c.name}"`, "Expiry removed")} className="text-gray-500 hover:text-white uppercase tracking-widest text-[10px] font-bold">
                No expiry
              </button>
            )}
          </label>
          <button
            onClick={() => setEditForm({ name: c.name, percentOff: String(c.percentOff), tiers: [...c.tiers] })}
            className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00]"
          >
            <Pencil className="w-3.5 h-3.5" /> Edit
          </button>
          <button
            onClick={() => removeCampaign(c)}
            disabled={deleting || !untouchedCampaign}
            title={untouchedCampaign ? "Delete this campaign and its codes" : "Codes have been used, so it can't be deleted. Pause it instead."}
            className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FF3333]/50 hover:text-[#FF3333] disabled:opacity-30"
          >
            <Trash2 className="w-3.5 h-3.5" /> {deleting ? "Deleting…" : "Delete"}
          </button>
        </div>
        {/* Upgrades: only matters when codes are tied to ticket types */}
        {(c.tiers.length > 0 || codes.some((code) => code.tier)) && (
          <label className="flex items-start gap-3 rounded-xl border border-white/8 p-4 cursor-pointer">
            <input
              type="checkbox"
              checked={c.allowUpgrade === true}
              onChange={(e) =>
                patch(
                  c,
                  { allowUpgrade: e.target.checked },
                  `${e.target.checked ? "Allowed" : "Stopped"} upgrades with coupon campaign "${c.name}"`,
                  e.target.checked ? "Upgrades allowed" : "Upgrades off",
                )
              }
              className="mt-0.5 w-4 h-4 accent-[#FFFF00] cursor-pointer flex-shrink-0"
            />
            <span>
              <span className="block text-sm font-bold text-white">Let buyers put a code&apos;s value towards a pricier ticket</span>
              <span className="block text-xs text-gray-500 mt-0.5">
                E.g. a free Night Market Pass code on VIP: the buyer pays VIP minus the Night Market Pass price. Never towards a cheaper ticket.
              </span>
            </span>
          </label>
        )}
        {!untouchedCampaign && (
          <p className="text-gray-600 text-xs">Codes have been used, so this campaign can&apos;t be deleted or have its percentage changed. Pause it to stop the rest working.</p>
        )}
        {/* Edit: name, percentage off (only while untouched), which ticket types it works for */}
        {editForm && (
          <div className="rounded-xl border border-[#FFFF00]/25 p-4 space-y-4">
            <p className="text-[10px] text-[#FFFF00] uppercase tracking-widest font-bold">Edit campaign</p>
            <div>
              <label className={labelCls}>Campaign name</label>
              <input value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Percentage off one ticket</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="1"
                  max="100"
                  step="1"
                  value={editForm.percentOff}
                  disabled={!untouchedCampaign}
                  onChange={(e) => setEditForm({ ...editForm, percentOff: e.target.value })}
                  className={`${countInputCls} disabled:opacity-40`}
                />
                <span className="text-gray-400 text-sm">%</span>
              </div>
              {!untouchedCampaign && <p className="text-gray-600 text-xs mt-1.5">Locked: codes have been used, and their tickets record this percentage.</p>}
            </div>
            {(campaignEvent?.ticketTypes ?? []).length > 0 && (
              <div>
                <label className={labelCls}>Works for which ticket types?</label>
                <div className="flex flex-wrap gap-2">
                  {(campaignEvent?.ticketTypes ?? []).map((t) => {
                    const on = editForm.tiers.includes(t.name);
                    return (
                      <button
                        type="button"
                        key={t.name}
                        onClick={() => setEditForm({ ...editForm, tiers: on ? editForm.tiers.filter((x) => x !== t.name) : [...editForm.tiers, t.name] })}
                        className="px-3 py-1.5 rounded-full border text-xs transition-all"
                        style={{ borderColor: on ? "#FFFF00" : "rgba(255,255,255,0.12)", color: on ? "#FFFF00" : "rgba(255,255,255,0.5)" }}
                      >
                        {t.name} · ₦{t.price.toLocaleString()}
                      </button>
                    );
                  })}
                </div>
                <p className="text-gray-600 text-xs mt-1.5">
                  {editForm.tiers.length ? `Only ${editForm.tiers.join(", ")}.` : "None chosen = works for every ticket type, including VIP."}
                  {c.kind === "unique" ? " Then use Assign to ticket types to say how many codes each type gets." : ""}
                </p>
              </div>
            )}
            <div className="flex gap-2 justify-end">
              <button onClick={() => setEditForm(null)} className="px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:text-white">
                Cancel
              </button>
              <button
                onClick={() => saveEdit(c)}
                disabled={editForm.name.trim().length < 2}
                className="px-4 py-2 rounded-lg text-black text-xs font-bold uppercase tracking-widest disabled:opacity-40"
                style={{ background: "#FFFF00" }}
              >
                Save changes
              </button>
            </div>
          </div>
        )}

        {/* Ticket types: which codes work for which type (unique codes only) */}
        {c.kind === "unique" && assignable.length > 0 && (
          <div className="rounded-xl border border-white/8 p-4 space-y-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <p className="text-[10px] text-gray-500 uppercase tracking-widest">Ticket types</p>
                <p className="text-sm text-gray-200 mt-0.5">{tierSummary(c)}</p>
              </div>
              {!assignOpen && (
                <button
                  onClick={openAssign}
                  disabled={unusedCount === 0}
                  className="px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] disabled:opacity-30"
                >
                  Assign to ticket types
                </button>
              )}
            </div>
            {assignOpen && (
              <div className="space-y-2">
                <p className="text-gray-500 text-xs">
                  Share out the {unusedCount} unused code{unusedCount === 1 ? "" : "s"}. Codes already used stay as they are.
                  Any left over work for {c.tiers.length ? c.tiers.join(", ") : "any ticket type"}.
                </p>
                <div className="rounded-lg border border-white/8 divide-y divide-white/5">
                  {assignable.map((t) => (
                    <label key={t} className="flex items-center gap-3 px-3 py-2">
                      <span className="flex-1 text-sm text-gray-200">{t}</span>
                      <input
                        type="number"
                        min="0"
                        max={unusedCount}
                        inputMode="numeric"
                        value={assignCounts[t] ?? ""}
                        placeholder="0"
                        aria-label={`Codes for ${t}`}
                        onChange={(e) => setAssignCounts({ ...assignCounts, [t]: e.target.value })}
                        className={countInputCls}
                      />
                    </label>
                  ))}
                  <div className="flex items-center gap-3 px-3 py-2 text-sm">
                    <span className="flex-1 text-gray-500">Any ticket type (the rest)</span>
                    <span className={`w-24 text-right ${assignTotal > unusedCount ? "text-[#FF3333]" : "text-gray-300"}`}>
                      {Math.max(0, unusedCount - assignTotal)}
                    </span>
                  </div>
                </div>
                {assignTotal > unusedCount && (
                  <p className="text-[#FF3333] text-xs">That&apos;s {assignTotal} codes, but only {unusedCount} are unused.</p>
                )}
                <div className="flex gap-2 justify-end">
                  <button onClick={() => setAssignOpen(false)} disabled={assigning} className="px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:text-white">
                    Cancel
                  </button>
                  <button
                    onClick={() => saveAssignment(c)}
                    disabled={assigning || assignTotal > unusedCount}
                    className="px-4 py-2 rounded-lg text-black text-xs font-bold uppercase tracking-widest disabled:opacity-40"
                    style={{ background: "#FFFF00" }}
                  >
                    {assigning ? "Saving…" : "Save ticket types"}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {tabs.length > 2 && (
          <div className="flex items-end justify-between gap-3 flex-wrap border-b border-white/8">
            <div role="tablist" aria-label="Codes by ticket type" className="flex gap-1 overflow-x-auto -mb-px">
              {tabs.map((t) => {
                const on = t.key === activeTab.key;
                return (
                  <button
                    key={t.key || "any"}
                    role="tab"
                    aria-selected={on}
                    onClick={() => setCodeTab(t.key)}
                    className={`flex items-center gap-2 px-3.5 py-2.5 border-b-2 text-xs font-bold uppercase tracking-widest whitespace-nowrap transition-colors ${
                      on ? "border-[#FFFF00] text-[#FFFF00]" : "border-transparent text-gray-500 hover:text-gray-200"
                    }`}
                  >
                    {t.label}
                    <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${on ? "bg-[#FFFF00]/15" : "bg-white/5 text-gray-500"}`}>
                      {usedIn(t.list)}/{t.list.length}
                    </span>
                  </button>
                );
              })}
            </div>
            {activeTab.key !== "all" && (
              <div className="flex gap-1.5 pb-2">
                <button
                  onClick={() => copyCodes(shownCodes)}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 text-gray-400 text-[10px] font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00]"
                >
                  <Copy className="w-3 h-3" /> Copy these
                </button>
                <button
                  onClick={() => exportCodes(c, shownCodes)}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 text-gray-400 text-[10px] font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00]"
                >
                  <Download className="w-3 h-3" /> Export these
                </button>
              </div>
            )}
          </div>
        )}

        <div className="rounded-xl border border-white/8 overflow-hidden">
          <div className="grid grid-cols-[3rem_1fr_1fr_1.2fr_1fr] gap-3 px-4 py-2.5 border-b border-white/8 text-[10px] text-gray-500 uppercase tracking-widest">
            <span>#</span>
            <span>Code</span>
            <span>Ticket type</span>
            <span>Used by</span>
            <span>Status</span>
          </div>
          {shownCodes.map((code) => {
            const held = Object.keys(liveHolds(code.holds, now)).length;
            const last = code.redemptions?.[code.redemptions.length - 1];
            const used = code.redeemed > 0;
            return (
              <div key={code.code} className="grid grid-cols-[3rem_1fr_1fr_1.2fr_1fr] gap-3 px-4 py-3 border-b border-white/5 last:border-0 text-sm items-center">
                <span className="text-gray-600 font-mono text-xs">{code.number}</span>
                <span className="text-white font-mono">{code.code}</span>
                <span className="text-xs text-gray-400 truncate">{code.tier ?? (c.tiers.length ? c.tiers.join(", ") : "Any")}</span>
                <span className="min-w-0">
                  {last ? (
                    <>
                      <span className="block text-gray-200 truncate">{last.name}</span>
                      <span className="block text-gray-600 text-xs truncate">
                        {last.email} · {last.reference}
                      </span>
                    </>
                  ) : (
                    <span className="text-gray-700">—</span>
                  )}
                </span>
                <span className="text-xs">
                  {code.maxUses > 1 ? (
                    <span className="text-gray-300">
                      {code.redeemed} of {code.maxUses} used{held ? ` · ${held} at checkout` : ""}
                    </span>
                  ) : used ? (
                    <span className="text-[#00FF41]">Used {last ? dateTimeLabel(last.at) : ""}</span>
                  ) : held ? (
                    <span className="text-[#FF9F1C]">At checkout now</span>
                  ) : (
                    <span className="text-gray-500">Unused</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
        {codes.some((c) => c.maxUses > 1 && c.redemptions.length > 1) && (
          <p className="text-gray-600 text-xs">A shared code shows its latest use here; Export lists every use.</p>
        )}
      </div>
    );
  }

  // ── Campaign list + create ───────────────────────────────────────────────
  return (
    <div className="w-full space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold uppercase tracking-widest text-white">Coupon Codes</h1>
          <p className="text-gray-600 text-xs mt-1 max-w-xl">
            Codes take a percentage off one ticket per order. At 100% off a single ticket, it&apos;s issued free without
            Paystack. Every ticket records the code, its number and the discount.
          </p>
        </div>
        <button
          onClick={() => { setCreating(true); setFormError(""); }}
          className="flex items-center gap-2 px-3 py-2 rounded-lg border border-[#FFFF00]/40 text-[#FFFF00] text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]"
        >
          <Plus className="w-3.5 h-3.5" /> New campaign
        </button>
      </div>

      {loadError && (
        <p className="text-[#FF3333] text-sm">
          {loadError}{" "}
          <button onClick={load} className="underline underline-offset-2 hover:text-white">Try again</button>
        </p>
      )}

      {loading ? (
        <div className="flex justify-center py-16">
          <div className="w-8 h-8 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
        </div>
      ) : campaigns.length === 0 ? (
        <div className="text-center py-16 text-gray-600 text-sm">No coupon campaigns yet.</div>
      ) : (
        <div className="space-y-2">
          {campaigns.map((c) => {
            const st = statusOf(c);
            return (
              <button
                key={c.id}
                onClick={() => openCampaign(c.id!)}
                disabled={openLoading}
                className="w-full text-left flex items-center gap-4 px-5 py-4 rounded-xl border border-white/8 hover:bg-white/[0.02] transition-colors"
              >
                <div className="w-9 h-9 rounded-full flex items-center justify-center shrink-0" style={{ background: "rgba(255,255,0,0.08)" }}>
                  <TicketPercent className="w-4 h-4" style={{ color: "#FFFF00" }} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-white text-sm font-medium truncate">{c.name}</p>
                  <p className="text-gray-600 text-xs truncate">
                    {c.eventTitle} · {c.percentOff}% off · {c.kind === "unique" ? `${c.codeCount} codes (${tierSummary(c)})` : "shared code"} ·{" "}
                    {c.expiresAt ? `until ${dateLabel(c.expiresAt)}` : "no expiry"}
                  </p>
                </div>
                <span className="text-sm text-gray-300 shrink-0">
                  {c.redeemedCount}/{c.maxUsesTotal} used
                </span>
                <span className="text-[9px] font-bold uppercase tracking-widest px-2 py-0.5 rounded-full shrink-0" style={{ color: st.color, background: `${st.color}15` }}>
                  {st.label}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Create modal */}
      <AnimatePresence>
        {creating && (
          <motion.div className="fixed inset-0 z-[300] flex items-center justify-center px-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => !saving && setCreating(false)} />
            <motion.form
              onSubmit={handleCreate}
              className="relative w-full max-w-lg bg-[#050505] border border-[#FFFF00]/25 rounded-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto"
              initial={{ y: 20, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 20, opacity: 0 }}
            >
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold uppercase tracking-widest" style={{ color: "#FFFF00" }}>New coupon campaign</h2>
                <button type="button" onClick={() => setCreating(false)} className="w-8 h-8 rounded-full border border-white/10 flex items-center justify-center text-gray-400 hover:text-white">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div>
                <label className={labelCls}>Campaign name *</label>
                <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Naira card — 40 free tickets" className={inputCls} />
              </div>

              <div>
                <label className={labelCls}>Event *</label>
                <select
                  required
                  value={form.eventId}
                  onChange={(e) => setForm({ ...form, eventId: e.target.value, tiers: [], tierCounts: {} })}
                  className={`${inputCls} bg-[#0a0a0a] cursor-pointer`}
                >
                  <option value="">Choose an event</option>
                  {events.filter((ev) => !ev.isPast).map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.title}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={labelCls}>Percentage off one ticket *</label>
                <div className="flex items-center gap-2">
                  <input required type="number" min="1" max="100" step="1" value={form.percentOff} onChange={(e) => setForm({ ...form, percentOff: e.target.value })} className={`${inputCls} w-28`} />
                  <span className="text-gray-400 text-sm">%</span>
                </div>
                <p className="text-gray-600 text-xs mt-1.5">
                  {Number(form.percentOff) === 100
                    ? "100%: a 1-ticket order is free and skips Paystack. Extra tickets in the same order are paid for."
                    : "Taken off one ticket; the buyer pays the rest through Paystack."}{" "}
                  This can&apos;t be changed after the codes are created.
                </p>
              </div>

              {form.kind === "shared" && eventTiers.length > 0 && (
                <div>
                  <label className={labelCls}>Works for which ticket types?</label>
                  <div className="flex flex-wrap gap-2">
                    {eventTiers.map((t) => {
                      const on = form.tiers.includes(t.name);
                      return (
                        <button
                          type="button"
                          key={t.name}
                          onClick={() => setForm({ ...form, tiers: on ? form.tiers.filter((x) => x !== t.name) : [...form.tiers, t.name] })}
                          className="px-3 py-1.5 rounded-full border text-xs transition-all"
                          style={{ borderColor: on ? "#FFFF00" : "rgba(255,255,255,0.12)", color: on ? "#FFFF00" : "rgba(255,255,255,0.5)" }}
                        >
                          {t.name} · ₦{t.price.toLocaleString()}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-gray-600 text-xs mt-1.5">
                    {form.tiers.length ? `Only ${form.tiers.join(", ")}.` : "None chosen = works for every ticket type, including VIP."}
                  </p>
                </div>
              )}

              <div>
                <label className={labelCls}>Codes</label>
                <div className="grid grid-cols-2 gap-2">
                  {(["unique", "shared"] as const).map((k) => (
                    <button
                      type="button"
                      key={k}
                      onClick={() => setForm({ ...form, kind: k })}
                      className="px-3 py-2.5 rounded-lg border text-left text-xs"
                      style={{ borderColor: form.kind === k ? "#FFFF00" : "rgba(255,255,255,0.1)", color: form.kind === k ? "#fff" : "rgba(255,255,255,0.5)" }}
                    >
                      <span className="block font-bold uppercase tracking-widest" style={{ color: form.kind === k ? "#FFFF00" : undefined }}>
                        {k === "unique" ? "Unique codes" : "One shared code"}
                      </span>
                      {k === "unique" ? "A different code per person, each works once. Best for sponsors." : "One code for everyone, up to a total number of uses."}
                    </button>
                  ))}
                </div>
              </div>

              {splitByTier ? (
                <div>
                  <label className={labelCls}>How many codes for each ticket type? *</label>
                  <div className="rounded-xl border border-white/8 divide-y divide-white/5">
                    {[...eventTiers.map((t) => ({ key: t.name, label: t.name, hint: `₦${t.price.toLocaleString()}` })), { key: "", label: "Any ticket type", hint: "works on every type" }].map((row) => (
                      <label key={row.key || "any"} className="flex items-center gap-3 px-3 py-2">
                        <span className="flex-1 min-w-0 text-sm text-gray-200 truncate">
                          {row.label} <span className="text-gray-600 text-xs">· {row.hint}</span>
                        </span>
                        <input
                          type="number"
                          min="0"
                          max="400"
                          inputMode="numeric"
                          value={form.tierCounts[row.key] ?? ""}
                          placeholder="0"
                          aria-label={`Codes for ${row.label}`}
                          onChange={(e) => setForm({ ...form, tierCounts: { ...form.tierCounts, [row.key]: e.target.value } })}
                          className={countInputCls}
                        />
                      </label>
                    ))}
                  </div>
                  <p className="text-gray-600 text-xs mt-1.5">
                    {tierTotal} code{tierTotal === 1 ? "" : "s"} in total. Each code only works for its ticket type, so you
                    can hand the right codes to each group. You can change this later for codes nobody has used.
                  </p>
                </div>
              ) : form.kind === "unique" ? (
                <div>
                  <label className={labelCls}>How many codes? *</label>
                  <input required type="number" min="1" max="400" value={form.codeCount} onChange={(e) => setForm({ ...form, codeCount: e.target.value })} className={`${inputCls} w-28`} />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Code *</label>
                    <input required value={form.sharedCode} onChange={(e) => setForm({ ...form, sharedCode: e.target.value.toUpperCase() })} placeholder="e.g. NAIRACARD" className={`${inputCls} font-mono uppercase`} />
                  </div>
                  <div>
                    <label className={labelCls}>Total uses *</label>
                    <input required type="number" min="1" value={form.maxUses} onChange={(e) => setForm({ ...form, maxUses: e.target.value })} className={inputCls} />
                  </div>
                </div>
              )}

              <div>
                <label className={labelCls}>Expiry</label>
                <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer mb-2">
                  <input type="checkbox" checked={form.noExpiry} onChange={(e) => setForm({ ...form, noExpiry: e.target.checked })} className="w-4 h-4 accent-[#FFFF00]" />
                  No expiry
                </label>
                {!form.noExpiry && (
                  <>
                    <input type="date" required value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} className={`${inputCls} w-48`} />
                    <p className="text-gray-600 text-xs mt-1.5">Codes stop working at the end of this day (Lagos time).</p>
                  </>
                )}
              </div>

              {formError && <p className="text-[#FF3333] text-sm">{formError}</p>}

              <button
                type="submit"
                disabled={saving}
                className="w-full py-3 rounded-full font-bold uppercase tracking-widest text-sm text-black disabled:opacity-40"
                style={{ background: "#FFFF00", boxShadow: "0 0 20px rgba(255,255,0,0.3)" }}
              >
                {saving ? "Creating…" : form.kind === "unique" ? `Create ${codeTotal} code${codeTotal === 1 ? "" : "s"}` : "Create code"}
              </button>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
