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
import {
  Check,
  ChevronDown,
  Copy,
  IdCardLanyard,
  Mail,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Send,
  Store,
  X,
} from "lucide-react";
import { getAllEvents, type DanEvent, type DanVendor } from "@/lib/firestore";
import { adminFetch } from "@/lib/adminSessionClient";
import { logAdminAction } from "@/lib/adminLog";
import { useConfirm } from "@/app/_components/ConfirmDialog";
import { toast } from "./toastStore";
import ActionMenu from "./ActionMenu";
import { DEFAULT_STAFF_PASS_PRICE, PAYER_LABELS, naira, type StaffPassPayer } from "@/lib/staffPassRules";
import { EmailPreviewFrame, SettingsFields, btnCls, ghostBtn, inputCls, labelCls, primaryBtn, type Settings } from "./staffPassUi";
import type { StaffPassAdminView, StaffPassReview, StaffPassRow } from "@/lib/staffPasses";

const when = (ms: number | null) =>
  ms ? new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) : "";

function statusOf(o: StaffPassAdminView): { label: string; color: string } {
  if (!o.active) return { label: "Paused", color: "#9CA3AF" };
  if (o.left <= 0) return { label: o.held ? "All held" : "All bought", color: "#FF9F1C" };
  return { label: "Active", color: "#00FF41" };
}

/** Bought / being paid for / left, as one bar. */
function UsageBar({ offer }: { offer: StaffPassAdminView }) {
  const pct = (n: number) => (offer.limit > 0 ? Math.min(100, (n / offer.limit) * 100) : 0);
  return (
    <div className="space-y-1.5">
      <div className="h-1.5 rounded-full bg-white/8 overflow-hidden flex">
        <div className="h-full bg-[#00FF41]" style={{ width: `${pct(offer.issued)}%` }} />
        <div className="h-full bg-[#FFFF00]/70" style={{ width: `${pct(offer.held)}%` }} />
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-gray-500">
        <span>
          <span className="font-bold text-[#00FF41]">{offer.issued}</span> bought
        </span>
        {offer.held > 0 && (
          <span>
            <span className="font-bold text-[#FFFF00]">{offer.held}</span> paying now
          </span>
        )}
        <span>
          <span className="font-bold text-gray-200">{offer.left}</span> left of {offer.limit}
        </span>
      </div>
    </div>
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
  const [copied, setCopied] = useState(false);
  const [previewing, setPreviewing] = useState(false);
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
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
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

  const onEmailed = (sentTo: string) => {
    setPreviewing(false);
    onChanged({ ...offer, lastEmailedAt: Date.now(), lastEmailedTo: sentTo });
    toast.success("Link emailed", { description: `Sent to ${sentTo}` });
    logAdminAction("EMAIL_STAFF_PASS_LINK", `${offer.brandName} · ${offer.eventTitle} → ${sentTo}`, entity);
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
    <div className="rounded-xl border border-white/8 bg-white/2 overflow-hidden">
      {/* Event, status, settings summary */}
      <div className="flex items-start gap-3 px-4 pt-4">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <p className="text-sm font-bold text-white truncate">{offer.eventTitle}</p>
            <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider shrink-0" style={{ color: status.color }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: status.color }} />
              {status.label}
            </span>
          </div>
          <p className="text-xs text-gray-500 mt-0.5">
            {naira(offer.priceNaira)} per pass · {PAYER_LABELS[offer.payer]}
          </p>
        </div>
        {!edit && (
          <button
            type="button"
            onClick={() => setEdit({ priceNaira: String(offer.priceNaira), limit: String(offer.limit), payer: offer.payer })}
            className="w-8 h-8 flex items-center justify-center rounded-lg border border-white/10 text-gray-500 hover:text-white hover:border-white/25 transition-colors"
            aria-label="Edit price, number of passes and who pays"
            title="Edit"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>
        )}
        <ActionMenu
          label={`${offer.brandName} staff passes for ${offer.eventTitle}`}
          items={[
            {
              label: offer.active ? "Pause link" : "Resume link",
              icon: offer.active ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />,
              onClick: togglePause,
              disabled: !!busy,
            },
            { label: "Make a new link", icon: <RefreshCw className="w-3.5 h-3.5" />, onClick: newLink, danger: true, disabled: !!busy },
          ]}
        />
      </div>

      <div className="px-4 py-4 space-y-4">
        {edit ? (
          <form onSubmit={saveEdit} className="space-y-3">
            <SettingsFields value={edit} onChange={setEdit} />
            <p className="text-[11px] text-gray-500">A new price only applies to passes bought from now on.</p>
            {editError && <p className="text-xs text-[#FF3333]">{editError}</p>}
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => { setEdit(null); setEditError(""); }} className={ghostBtn}>
                Cancel
              </button>
              <button type="submit" disabled={busy === "edit"} className={primaryBtn}>
                {busy === "edit" ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        ) : (
          <UsageBar offer={offer} />
        )}

        {/* The private link */}
        <div className="rounded-lg border border-white/8 bg-black/40 p-2 pl-3 flex items-center gap-2">
          <input
            readOnly
            value={offer.url}
            onFocus={(e) => e.target.select()}
            className="flex-1 min-w-0 bg-transparent font-mono text-xs text-gray-300 focus:outline-none truncate"
            aria-label="Private staff-pass link"
          />
          <button type="button" onClick={copy} className={`${btnCls} h-8 ${copied ? "border-[#00FF41]/50 text-[#00FF41]" : "border-white/10 text-gray-300 hover:text-white hover:border-white/25"}`}>
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} {copied ? "Copied" : "Copy"}
          </button>
          <button
            type="button"
            onClick={() => setPreviewing(true)}
            disabled={!!busy}
            className={`${btnCls} h-8 border-[#FFFF00]/40 text-[#FFFF00] hover:bg-[#FFFF00]/10`}
            title="Preview the email, then send it to the vendor"
          >
            <Mail className="w-3.5 h-3.5" /> Email
          </button>
        </div>
        <p className="text-[11px] text-gray-600 -mt-2">
          Made {when(offer.linkCreatedAt)}
          {offer.lastEmailedAt ? ` · emailed to ${offer.lastEmailedTo}, ${when(offer.lastEmailedAt)}` : " · not emailed yet"}
          {!offer.active && <span className="text-gray-400"> · paused: the link shows &quot;not available&quot;</span>}
        </p>
      </div>

      {/* Passes bought */}
      <button
        type="button"
        onClick={loadPasses}
        disabled={busy === "passes"}
        aria-expanded={showPasses}
        className="w-full flex items-center justify-between px-4 py-2.5 border-t border-white/6 text-xs text-gray-400 hover:text-white hover:bg-white/3 transition-colors disabled:opacity-60"
      >
        <span className="font-bold uppercase tracking-wider text-[11px]">
          {busy === "passes" ? "Loading…" : `Passes bought (${offer.issued})`}
        </span>
        <ChevronDown className={`w-4 h-4 transition-transform ${showPasses ? "rotate-180" : ""}`} />
      </button>

      {showPasses && details && (
        <div className="border-t border-white/6">
          {details.review.length > 0 && (
            <div className="m-3 rounded-lg border border-[#FF3333]/40 bg-[#FF3333]/5 p-3 space-y-1.5">
              <p className="text-xs font-bold text-[#FF3333]">Paid but no pass issued: refund in Paystack ({details.review.length})</p>
              {details.review.map((r) => (
                <p key={r.reference} className="text-xs text-gray-400 break-all">
                  {r.payerName} ({r.payerEmail}) · {r.count} pass{r.count === 1 ? "" : "es"} · {naira(r.amountKobo / 100)} · {r.reference}
                </p>
              ))}
            </div>
          )}
          {details.passes.length === 0 ? (
            <p className="text-xs text-gray-500 px-4 py-4">No passes bought yet.</p>
          ) : (
            <ul className="divide-y divide-white/5">
              {details.passes.map((p) => {
                const scanned = p.status === "confirmed";
                return (
                  <li key={p.reference} className="px-4 py-2.5 flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-white truncate">{p.name}</p>
                      <p className="text-[11px] text-gray-500 truncate" title={`${p.email} · ${p.reference}`}>
                        {p.email} · {naira(p.amountKobo / 100)} · {p.paidByVendor ? "vendor paid" : "staff paid"}
                      </p>
                    </div>
                    <span
                      className={`text-[10px] font-bold uppercase tracking-wider shrink-0 ${scanned ? "text-[#00FF41]" : "text-gray-600"}`}
                      title={scanned ? `Scanned ${when(p.scannedAt)}${p.scannedBy ? ` by ${p.scannedBy}` : ""}` : undefined}
                    >
                      {scanned ? `In · ${when(p.scannedAt)}` : "Not in yet"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {previewing &&
        <LinkEmailPreview offer={offer} onClose={() => setPreviewing(false)} onSent={onEmailed} />}
    </div>
  );
}

/**
 * The vendor's link email exactly as it will go out (rendered by the server
 * with this vendor's details and the Email Templates wording), at desktop or
 * phone width, with Send. Nothing is sent until Send is clicked.
 */
function LinkEmailPreview({
  offer,
  onClose,
  onSent,
}: {
  offer: StaffPassAdminView;
  onClose: () => void;
  onSent: (sentTo: string) => void;
}) {
  const [email, setEmail] = useState<{ to: string; validTo: boolean; subject: string; html: string } | null>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const url = `/api/admin/staff-passes/${encodeURIComponent(offer.id)}/email`;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await adminFetch(url, { cache: "no-store" });
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !data?.html) {
          console.error("[staff passes] preview returned", res.status, data);
          setError(data?.error ?? "The preview couldn't be loaded. Please try again.");
        } else {
          setEmail(data);
        }
      } catch (err) {
        console.error("[staff passes] preview failed:", err);
        if (!cancelled) setError("The preview couldn't be loaded. Check your connection and try again.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url]);

  const send = async () => {
    setSending(true);
    setSendError("");
    try {
      const res = await adminFetch(url, { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        if (!data) console.error("[staff passes] email returned", res.status);
        throw new Error(data?.error ?? "The email couldn't be sent. Please try again.");
      }
      onSent(data.sentTo);
    } catch (err) {
      console.error("[staff passes] email failed:", err);
      setSendError(err instanceof Error ? err.message : "The email couldn't be sent. Please try again.");
      setSending(false);
    }
  };

  return (
    <EmailPreviewFrame
      label="Email preview · staff pass link"
      to={email ? email.to || "no email on file" : "…"}
      toProblem={!!email && !email.validTo}
      subject={email?.subject}
      html={email?.html ?? null}
      error={error}
      busy={sending}
      onClose={onClose}
      footer={
        <>
          <p className="flex-1 min-w-48 text-[11px] text-gray-500 leading-snug">
            {sendError ? (
              <span className="text-[#FF3333]">{sendError}</span>
            ) : email && !email.validTo ? (
              <span className="text-[#FF3333]">This vendor has no valid email address. Edit the vendor to add one.</span>
            ) : (
              <>
                Change the wording on <span className="text-gray-300">Email Templates → Staff pass link</span>.
              </>
            )}
          </p>
          <button type="button" onClick={onClose} disabled={sending} className={ghostBtn}>
            Cancel
          </button>
          <button type="button" onClick={send} disabled={!email || !email.validTo || sending} className={primaryBtn}>
            <Send className="w-3.5 h-3.5" /> {sending ? "Sending…" : "Send email"}
          </button>
        </>
      }
    />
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

  const logo = vendor.logoUrl || vendor.imageUrl;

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
        className="relative w-full max-w-xl max-h-[92vh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-white/10 bg-[#0a0a0a] overflow-hidden"
        initial={{ y: 30, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
      >
        {/* Header */}
        <div className="flex items-center gap-3 px-5 py-4 border-b border-white/8 shrink-0">
          <div className="w-10 h-10 rounded-lg overflow-hidden bg-white/5 flex items-center justify-center shrink-0">
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logo} alt="" className="w-full h-full object-cover" />
            ) : (
              <Store className="w-5 h-5 text-gray-700" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-[10px] uppercase tracking-widest text-[#FFFF00] flex items-center gap-1.5">
              <IdCardLanyard className="w-3 h-3" /> Staff passes
            </p>
            <h2 className="text-base font-bold text-white truncate">{vendor.brandName}</h2>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-white hover:bg-white/5 transition-colors"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
          <p className="text-xs text-gray-500 leading-relaxed">
            Staff buy on a private link. Each pass carries the person&apos;s name for the ID check at the gate, has no entry
            time, and doesn&apos;t use up the event&apos;s public tickets. Coupons don&apos;t apply.
          </p>

          {loading ? (
            <div className="space-y-3">
              {[1, 2].map((i) => (
                <div key={i} className="h-40 rounded-xl bg-white/5 animate-pulse" />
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
                <form onSubmit={create} className="rounded-xl border border-white/10 bg-white/2 p-4 space-y-4">
                  <p className="text-sm font-bold text-white">{offers.length ? "Passes for another event" : "Set up staff passes"}</p>
                  <div>
                    <label className={labelCls} htmlFor="sp-event">Event</label>
                    <div className="relative">
                      <select
                        id="sp-event"
                        className={inputCls + " cursor-pointer appearance-none pr-9"}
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
                      <ChevronDown className="w-4 h-4 text-gray-500 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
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
                  <div className="flex gap-2 justify-end pt-1">
                    {offers.length > 0 && (
                      <button type="button" onClick={() => { setCreating(false); setFormError(""); }} className={ghostBtn}>
                        Cancel
                      </button>
                    )}
                    <button type="submit" disabled={saving || openEvents.length === 0} className={primaryBtn}>
                      {saving ? "Creating…" : "Create link"}
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setCreating(true)}
                  className="w-full flex items-center justify-center gap-2 h-11 rounded-xl border border-dashed border-white/15 text-gray-400 hover:text-[#FFFF00] hover:border-[#FFFF00]/40 text-[11px] font-bold uppercase tracking-wider transition-colors"
                >
                  <Plus className="w-4 h-4" /> Passes for another event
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
