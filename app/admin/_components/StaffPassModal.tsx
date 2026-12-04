"use client";

/**
 * Admin → Vendors → "Staff passes" for one approved vendor: create a staff-pass
 * offer per event (price, how many, who pays), get its private link, and later
 * edit, pause, replace or email the link and see the passes bought. Everything
 * goes through /api/admin/staff-passes (server-only collection). Rules:
 * lib/staffPassRules.ts; server: lib/staffPasses.ts.
 */
import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Copy, Link2, Mail, Pause, Pencil, Play, Plus, RefreshCw, Users, X } from "lucide-react";
import { getAllEvents, type DanEvent, type DanVendor } from "@/lib/firestore";
import { adminFetch } from "@/lib/adminSessionClient";
import { logAdminAction } from "@/lib/adminLog";
import { useConfirm } from "@/app/_components/ConfirmDialog";
import { toast } from "./toastStore";
import { DEFAULT_STAFF_PASS_PRICE, PAYER_LABELS, naira, type StaffPassPayer } from "@/lib/staffPassRules";
import type { StaffPassAdminView, StaffPassReview, StaffPassRow } from "@/lib/staffPasses";

const inputCls =
  "w-full px-4 py-2.5 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700";
const labelCls = "block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5";
const btnCls =
  "flex items-center gap-1.5 px-3 py-2 rounded-lg text-[10px] font-bold uppercase tracking-widest border transition-all disabled:opacity-40";

const when = (ms: number | null) =>
  ms ? new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) : "";

function statusOf(o: StaffPassAdminView): { label: string; color: string } {
  if (!o.active) return { label: "Paused", color: "#888" };
  if (o.left <= 0) return { label: o.held ? "All held" : "All bought", color: "#FF9F1C" };
  return { label: "Active", color: "#00FF41" };
}

type Settings = { priceNaira: string; limit: string; payer: StaffPassPayer };

function SettingsFields({ value, onChange }: { value: Settings; onChange: (v: Settings) => void }) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelCls}>Price per pass (₦)</label>
          <input
            className={inputCls}
            type="number"
            min={100}
            step={1}
            inputMode="numeric"
            value={value.priceNaira}
            onChange={(e) => onChange({ ...value, priceNaira: e.target.value })}
            required
          />
        </div>
        <div>
          <label className={labelCls}>How many passes</label>
          <input
            className={inputCls}
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            value={value.limit}
            onChange={(e) => onChange({ ...value, limit: e.target.value })}
            placeholder="e.g. 5"
            required
          />
        </div>
      </div>
      <div>
        <span className={labelCls}>Who pays</span>
        <div className="grid sm:grid-cols-2 gap-2">
          {(Object.keys(PAYER_LABELS) as StaffPassPayer[]).map((p) => (
            <label
              key={p}
              className={
                "flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs cursor-pointer transition-all " +
                (value.payer === p ? "border-[#FFFF00] text-[#FFFF00] bg-[#FFFF00]/5" : "border-white/10 text-gray-400 hover:border-white/25")
              }
            >
              <input type="radio" name="payer" className="accent-[#FFFF00]" checked={value.payer === p} onChange={() => onChange({ ...value, payer: p })} />
              {PAYER_LABELS[p]}
            </label>
          ))}
        </div>
      </div>
    </>
  );
}

function OfferCard({
  offer,
  onChanged,
  confirm,
}: {
  offer: StaffPassAdminView;
  onChanged: (o: StaffPassAdminView) => void;
  confirm: ReturnType<typeof useConfirm>["confirm"];
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [edit, setEdit] = useState<Settings | null>(null);
  const [editError, setEditError] = useState("");
  const [details, setDetails] = useState<{ passes: StaffPassRow[]; review: StaffPassReview[] } | null>(null);
  const [showPasses, setShowPasses] = useState(false);
  const status = statusOf(offer);
  const entity = { type: "vendor", id: offer.vendorId, name: offer.brandName };

  const patch = async (body: Record<string, unknown>, key: string) => {
    setBusy(key);
    try {
      const res = await adminFetch(`/api/admin/staff-passes/${encodeURIComponent(offer.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.offer) {
        if (!data) console.error("[staff passes] PATCH returned", res.status);
        throw new Error(data?.error ?? "Couldn't save the change. Please try again.");
      }
      onChanged(data.offer);
      return data.offer as StaffPassAdminView;
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(offer.url);
      toast.success("Link copied", { description: "Send it to the vendor. Anyone with the link can buy these passes." });
    } catch (err) {
      console.error("[staff passes] copy failed:", err);
      toast.error("Couldn't copy the link. Select it and copy it yourself.");
    }
  };

  const togglePause = async () => {
    if (offer.active) {
      const ok = await confirm({
        title: "Pause this link?",
        message: `The link will show "not available right now" until you resume it. Passes already bought stay valid.`,
        confirmLabel: "Pause link",
      });
      if (!ok) return;
    }
    try {
      await patch({ active: !offer.active }, "pause");
      toast.success(offer.active ? "Link paused" : "Link resumed", { description: `${offer.brandName} · ${offer.eventTitle}` });
      logAdminAction(offer.active ? "PAUSE_STAFF_PASSES" : "RESUME_STAFF_PASSES", `${offer.brandName} · ${offer.eventTitle}`, entity);
    } catch (err) {
      console.error("[staff passes] pause failed:", err);
      toast.error(err instanceof Error ? err.message : "Couldn't save the change. Please try again.");
    }
  };

  const newLink = async () => {
    const ok = await confirm({
      title: "Make a new link?",
      message: "The current link stops working straight away. You'll need to send the new link to the vendor. Passes already bought stay valid.",
      confirmLabel: "Make new link",
      danger: true,
    });
    if (!ok) return;
    try {
      await patch({ newLink: true }, "link");
      toast.success("New link made", { description: "The old link no longer works. Copy or email the new one to the vendor." });
      logAdminAction("NEW_STAFF_PASS_LINK", `${offer.brandName} · ${offer.eventTitle}`, entity);
    } catch (err) {
      console.error("[staff passes] new link failed:", err);
      toast.error(err instanceof Error ? err.message : "Couldn't make a new link. Please try again.");
    }
  };

  const email = async () => {
    const ok = await confirm({
      title: "Email the link to the vendor?",
      message: `${offer.brandName} gets the "Staff pass link" email (wording on Email Templates) at the email on their application.`,
      confirmLabel: "Send email",
    });
    if (!ok) return;
    setBusy("email");
    try {
      const res = await adminFetch(`/api/admin/staff-passes/${encodeURIComponent(offer.id)}/email`, { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        if (!data) console.error("[staff passes] email returned", res.status);
        throw new Error(data?.error ?? "The email couldn't be sent. Please try again.");
      }
      onChanged({ ...offer, lastEmailedAt: Date.now(), lastEmailedTo: data.sentTo });
      toast.success("Link emailed", { description: `Sent to ${data.sentTo}` });
      logAdminAction("EMAIL_STAFF_PASS_LINK", `${offer.brandName} · ${offer.eventTitle} → ${data.sentTo}`, entity);
    } catch (err) {
      console.error("[staff passes] email failed:", err);
      toast.error(err instanceof Error ? err.message : "The email couldn't be sent. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!edit) return;
    setEditError("");
    try {
      const updated = await patch({ priceNaira: Number(edit.priceNaira), limit: Number(edit.limit), payer: edit.payer }, "edit");
      setEdit(null);
      toast.success("Staff passes saved", { description: `${naira(updated.priceNaira)} each · ${updated.limit} passes · ${PAYER_LABELS[updated.payer]}` });
      logAdminAction(
        "EDIT_STAFF_PASSES",
        `${offer.brandName} · ${offer.eventTitle}: ${naira(updated.priceNaira)} each, ${updated.limit} passes, ${PAYER_LABELS[updated.payer]}`,
        entity,
      );
    } catch (err) {
      console.error("[staff passes] edit failed:", err);
      setEditError(err instanceof Error ? err.message : "Couldn't save the change. Please try again.");
    }
  };

  const loadPasses = async () => {
    if (showPasses) return setShowPasses(false);
    setBusy("passes");
    try {
      const res = await adminFetch(`/api/admin/staff-passes/${encodeURIComponent(offer.id)}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.offer) {
        if (!data) console.error("[staff passes] details returned", res.status);
        throw new Error(data?.error ?? "Couldn't load the passes bought. Please try again.");
      }
      setDetails({ passes: data.passes, review: data.review });
      onChanged(data.offer);
      setShowPasses(true);
    } catch (err) {
      console.error("[staff passes] details failed:", err);
      toast.error(err instanceof Error ? err.message : "Couldn't load the passes bought. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="rounded-xl border border-white/8 bg-white/[0.02] p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold text-white">{offer.eventTitle}</p>
          <p className="text-xs text-gray-500 mt-0.5">
            {naira(offer.priceNaira)} each · {PAYER_LABELS[offer.payer]}
          </p>
        </div>
        <span className="text-[10px] uppercase font-bold tracking-widest px-2.5 py-1 rounded-full" style={{ background: `${status.color}15`, color: status.color }}>
          {status.label}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 text-center">
        {[
          { label: "Bought", value: offer.issued, color: "#00FF41" },
          { label: "Paying now", value: offer.held, color: "#FFFF00" },
          { label: "Left", value: `${offer.left} / ${offer.limit}`, color: "#ccc" },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border border-white/5 bg-black/40 py-2">
            <p className="text-[9px] text-gray-600 uppercase tracking-widest">{s.label}</p>
            <p className="text-sm font-bold" style={{ color: s.color }}>{s.value}</p>
          </div>
        ))}
      </div>

      <div>
        <span className={labelCls}>Private link</span>
        <div className="flex gap-2">
          <input readOnly value={offer.url} onFocus={(e) => e.target.select()} className={inputCls + " font-mono text-xs"} aria-label="Private staff-pass link" />
          <button type="button" onClick={copy} className={btnCls + " border-[#FFFF00]/40 text-[#FFFF00] shrink-0"}>
            <Copy className="w-3 h-3" /> Copy
          </button>
        </div>
        <p className="text-[11px] text-gray-600 mt-1.5">
          Link made {when(offer.linkCreatedAt)}
          {offer.lastEmailedAt ? ` · emailed to ${offer.lastEmailedTo} ${when(offer.lastEmailedAt)}` : " · not emailed yet"}
        </p>
      </div>

      {edit ? (
        <form onSubmit={saveEdit} className="space-y-3 rounded-lg border border-[#FFFF00]/20 p-3">
          <SettingsFields value={edit} onChange={setEdit} />
          <p className="text-[11px] text-gray-500">A new price only applies to passes bought from now on.</p>
          {editError && <p className="text-xs text-[#FF3333]">{editError}</p>}
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={() => { setEdit(null); setEditError(""); }} className={btnCls + " border-white/10 text-gray-400"}>
              Cancel
            </button>
            <button type="submit" disabled={busy === "edit"} className={btnCls + " border-[#00FF41]/40 text-[#00FF41]"}>
              {busy === "edit" ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setEdit({ priceNaira: String(offer.priceNaira), limit: String(offer.limit), payer: offer.payer })}
            className={btnCls + " border-white/10 text-gray-300 hover:border-white/25"}
          >
            <Pencil className="w-3 h-3" /> Edit
          </button>
          <button type="button" onClick={togglePause} disabled={!!busy} className={btnCls + " border-white/10 text-gray-300 hover:border-white/25"}>
            {offer.active ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />} {offer.active ? "Pause" : "Resume"}
          </button>
          <button type="button" onClick={newLink} disabled={!!busy} className={btnCls + " border-[#FF3333]/40 text-[#FF3333]"}>
            <RefreshCw className="w-3 h-3" /> New link
          </button>
          <button type="button" onClick={email} disabled={!!busy} className={btnCls + " border-white/10 text-gray-300 hover:border-white/25"}>
            <Mail className="w-3 h-3" /> {busy === "email" ? "Sending…" : "Email link"}
          </button>
          <button type="button" onClick={loadPasses} disabled={busy === "passes"} className={btnCls + " border-[#00FF41]/30 text-[#00FF41]"}>
            <Users className="w-3 h-3" /> {showPasses ? "Hide passes" : busy === "passes" ? "Loading…" : `Passes bought (${offer.issued})`}
          </button>
        </div>
      )}

      {showPasses && details && (
        <div className="space-y-3">
          {details.review.length > 0 && (
            <div className="rounded-lg border border-[#FF3333]/40 p-3 space-y-2">
              <p className="text-xs font-bold text-[#FF3333]">Payments awaiting review / refund ({details.review.length})</p>
              {details.review.map((r) => (
                <p key={r.reference} className="text-xs text-gray-400 break-all">
                  {r.payerName} ({r.payerEmail}) · {r.count} pass{r.count === 1 ? "" : "es"} · {naira(r.amountKobo / 100)} · {r.reference}
                </p>
              ))}
              <p className="text-[11px] text-gray-500">No passes were issued for these. Refund them in Paystack.</p>
            </div>
          )}
          {details.passes.length === 0 ? (
            <p className="text-xs text-gray-500 py-2">No passes bought yet.</p>
          ) : (
            <div className="rounded-lg border border-white/5 divide-y divide-white/5">
              {details.passes.map((p) => (
                <div key={p.reference} className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm text-white">{p.name}</p>
                    <p className="text-xs text-gray-500 break-all">
                      {p.email} · {p.reference}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-gray-300">{naira(p.amountKobo / 100)} · {p.paidByVendor ? "paid by vendor" : "paid by staff"}</p>
                    <p className={"text-[11px] " + (p.status === "confirmed" ? "text-[#00FF41]" : "text-gray-500")}>
                      {p.status === "confirmed" ? `Scanned ${when(p.scannedAt)}${p.scannedBy ? ` by ${p.scannedBy}` : ""}` : "Not scanned yet"}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function StaffPassModal({ vendor, onClose }: { vendor: DanVendor; onClose: () => void }) {
  const [offers, setOffers] = useState<StaffPassAdminView[]>([]);
  const [events, setEvents] = useState<DanEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<Settings & { eventId: string }>({
    eventId: "",
    priceNaira: String(DEFAULT_STAFF_PASS_PRICE),
    limit: "",
    payer: "vendor",
  });
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const { confirm, dialog } = useConfirm();

  useEffect(() => {
    (async () => {
      try {
        const [res, evs] = await Promise.all([
          adminFetch(`/api/admin/staff-passes?vendorId=${encodeURIComponent(vendor.id!)}`, { cache: "no-store" }),
          getAllEvents(),
        ]);
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.offers) throw new Error(data?.error ?? `status ${res.status}`);
        setOffers(data.offers);
        setEvents(evs);
        setCreating(data.offers.length === 0);
      } catch (err) {
        console.error("[staff passes] load failed:", err);
        setLoadError("Couldn't load staff passes. Close this and try again.");
      } finally {
        setLoading(false);
      }
    })();
  }, [vendor.id]);

  const taken = new Set(offers.map((o) => o.eventId));
  const openEvents = events.filter((e) => !e.isPast && e.status !== "ended" && !taken.has(e.id!));

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (!form.eventId) return setFormError("Choose an event.");
    setSaving(true);
    try {
      const res = await adminFetch("/api/admin/staff-passes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vendorId: vendor.id,
          eventId: form.eventId,
          priceNaira: Number(form.priceNaira),
          limit: Number(form.limit),
          payer: form.payer,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.offer) {
        if (!data) console.error("[staff passes] create returned", res.status);
        throw new Error(data?.error ?? "Couldn't create the staff passes. Please try again.");
      }
      setOffers((os) => [data.offer, ...os]);
      setCreating(false);
      setForm((f) => ({ ...f, eventId: "", limit: "" }));
      toast.success("Staff passes created", { description: "Copy the link or email it to the vendor." });
      logAdminAction(
        "CREATE_STAFF_PASSES",
        `${vendor.brandName} · ${data.offer.eventTitle}: ${naira(data.offer.priceNaira)} each, ${data.offer.limit} passes, ${PAYER_LABELS[data.offer.payer as StaffPassPayer]}`,
        { type: "vendor", id: vendor.id, name: vendor.brandName },
      );
    } catch (err) {
      console.error("[staff passes] create failed:", err);
      setFormError(err instanceof Error ? err.message : "Couldn't create the staff passes. Please try again.");
    } finally {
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
      aria-label={`Staff passes for ${vendor.brandName}`}
    >
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={saving ? undefined : onClose} />
      <motion.div
        className="relative w-full max-w-2xl max-h-[92vh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-white/10 bg-[#0a0a0a] overflow-hidden"
        initial={{ y: 30, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
      >
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-white/8 flex-shrink-0">
          <div>
            <h2 className="text-base font-bold uppercase tracking-widest text-[#FFFF00]">Staff passes · {vendor.brandName}</h2>
            <p className="text-gray-500 text-xs mt-1 leading-relaxed max-w-xl">
              Passes for {vendor.brandName}&apos;s staff, bought on a private link. Each pass has the staff member&apos;s name,
              has no entry time, and doesn&apos;t count towards the event&apos;s public tickets. Coupons don&apos;t apply.
            </p>
          </div>
          <button onClick={onClose} className="text-gray-600 hover:text-white" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {loading ? (
            <div className="space-y-3">
              {[1, 2].map((i) => (
                <div key={i} className="h-32 rounded-xl bg-white/5 animate-pulse" />
              ))}
            </div>
          ) : loadError ? (
            <p className="text-sm text-[#FF3333] py-6 text-center">{loadError}</p>
          ) : (
            <>
              {offers.map((o) => (
                <OfferCard key={o.id} offer={o} confirm={confirm} onChanged={(u) => setOffers((os) => os.map((x) => (x.id === u.id ? u : x)))} />
              ))}

              {creating ? (
                <form onSubmit={create} className="rounded-xl border border-[#FFFF00]/25 p-4 space-y-4">
                  <p className="text-xs font-bold text-white uppercase tracking-widest flex items-center gap-2">
                    <Link2 className="w-3.5 h-3.5 text-[#FFFF00]" /> New staff passes
                  </p>
                  <div>
                    <label className={labelCls}>Event</label>
                    <select
                      className={inputCls + " cursor-pointer"}
                      value={form.eventId}
                      onChange={(e) => setForm({ ...form, eventId: e.target.value })}
                      required
                    >
                      <option value="" className="bg-[#0a0a0a]">Choose an event…</option>
                      {openEvents.map((ev) => (
                        <option key={ev.id} value={ev.id} className="bg-[#0a0a0a]">
                          {ev.title}
                          {ev.status === "draft" ? " (draft)" : ""}
                        </option>
                      ))}
                    </select>
                    {openEvents.length === 0 && (
                      <p className="text-[11px] text-gray-500 mt-1.5">
                        {events.some((e) => !e.isPast && e.status !== "ended")
                          ? "This vendor already has staff passes for every upcoming event."
                          : "There are no upcoming events."}
                      </p>
                    )}
                  </div>
                  <SettingsFields value={form} onChange={(v) => setForm({ ...form, ...v })} />
                  {formError && <p className="text-xs text-[#FF3333]">{formError}</p>}
                  <div className="flex gap-2 justify-end">
                    {offers.length > 0 && (
                      <button type="button" onClick={() => { setCreating(false); setFormError(""); }} className={btnCls + " border-white/10 text-gray-400"}>
                        Cancel
                      </button>
                    )}
                    <button type="submit" disabled={saving} className={btnCls + " border-[#00FF41]/40 text-[#00FF41]"}>
                      {saving ? "Creating…" : "Create link"}
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setCreating(true)}
                  className="w-full flex items-center justify-center gap-2 py-3 rounded-xl border border-dashed border-white/15 text-gray-400 hover:text-[#FFFF00] hover:border-[#FFFF00]/40 text-xs font-bold uppercase tracking-widest transition-all"
                >
                  <Plus className="w-4 h-4" /> Staff passes for another event
                </button>
              )}
            </>
          )}
        </div>
      </motion.div>
      {dialog}
    </motion.div>
  );
}
