"use client";

/**
 * Admin → Vendors → Approved → "Staff passes" (bulk): give many approved
 * vendors staff passes for one event at once. Same price, number of passes and
 * payer for all; each vendor gets their own private link, emailed to them if
 * chosen. Vendors who already have passes for the event keep theirs (their
 * link is emailed only if it never was). Server: /api/admin/staff-passes/bulk.
 */
import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, Check, ChevronDown, Copy, Eye, IdCardLanyard, Mail, Search, Store, X } from "lucide-react";
import { getAllEvents, type DanEvent, type DanVendor } from "@/lib/firestore";
import { adminFetch } from "@/lib/adminSessionClient";
import { logAdminAction } from "@/lib/adminLog";
import { useConfirm } from "@/app/_components/ConfirmDialog";
import { DEFAULT_STAFF_PASS_PRICE, PAYER_LABELS, naira, type StaffPassPayer } from "@/lib/staffPassRules";
import type { StaffPassAdminView } from "@/lib/staffPasses";
import { toast } from "./toastStore";
import { EmailPreviewFrame, SettingsFields, ghostBtn, inputCls, labelCls, primaryBtn, type Settings } from "./staffPassUi";

const VALID_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Row = {
  vendorId: string;
  brandName: string;
  outcome: "created" | "existing" | "skipped";
  url?: string;
  emailed?: boolean;
  note?: string;
};
type Result = { eventTitle: string; rows: Row[]; created: number; existing: number; skipped: number; emailed: number; emailsLeft: number | null };

/** What happens to a vendor for the chosen event. */
type Plan = { kind: "new" } | { kind: "has"; emailed: boolean };

export default function BulkStaffPassModal({
  vendors,
  preselected,
  onClose,
}: {
  /** Approved vendors */
  vendors: DanVendor[];
  /** Vendors ticked on the Vendors page; none = all */
  preselected: string[];
  onClose: () => void;
}) {
  const [events, setEvents] = useState<DanEvent[]>([]);
  const [offers, setOffers] = useState<StaffPassAdminView[]>([]);
  const [emailsLeft, setEmailsLeft] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [eventId, setEventId] = useState("");
  const [settings, setSettings] = useState<Settings>({ priceNaira: String(DEFAULT_STAFF_PASS_PRICE), limit: "2", payer: "vendor" });
  const [picked, setPicked] = useState<Set<string>>(() => new Set(preselected.length ? preselected : vendors.map((v) => v.id!)));
  const [query, setQuery] = useState("");
  const [sendEmail, setSendEmail] = useState(true);

  const [formError, setFormError] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [preview, setPreview] = useState<{ to: string; subject?: string; html: string | null; error?: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const { confirm, dialog } = useConfirm();

  useEffect(() => {
    (async () => {
      try {
        const [evs, res, quota] = await Promise.all([
          getAllEvents(),
          adminFetch("/api/admin/staff-passes", { cache: "no-store" }),
          adminFetch("/api/admin/staff-passes/bulk", { cache: "no-store" }),
        ]);
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.offers) throw new Error(data?.error ?? `status ${res.status}`);
        const q = await quota.json().catch(() => null);
        if (!quota.ok) console.error("[bulk staff passes] allowance returned", quota.status, q);
        const open = evs.filter((e) => !e.isPast && e.status !== "ended");
        setEvents(open);
        setOffers(data.offers);
        setEmailsLeft(typeof q?.emailsLeft === "number" ? q.emailsLeft : null);
        if (open.length === 1) setEventId(open[0].id!);
      } catch (err) {
        console.error("[bulk staff passes] load failed:", err);
        setLoadError("Couldn't load events and staff passes. Close this and try again.");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !running && !preview && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, running, preview]);

  const sorted = useMemo(() => [...vendors].sort((a, b) => a.brandName.localeCompare(b.brandName)), [vendors]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? sorted.filter((v) => `${v.brandName} ${v.ownerName} ${v.email}`.toLowerCase().includes(q)) : sorted;
  }, [sorted, query]);

  const planFor = (vendorId: string): Plan => {
    const o = offers.find((x) => x.vendorId === vendorId && x.eventId === eventId);
    return o ? { kind: "has", emailed: !!o.lastEmailedAt } : { kind: "new" };
  };

  const chosen = sorted.filter((v) => picked.has(v.id!));
  const counts = (() => {
    let create = 0;
    let has = 0;
    let email = 0;
    let noEmail = 0;
    for (const v of chosen) {
      const p = eventId ? planFor(v.id!) : ({ kind: "new" } as Plan);
      if (p.kind === "new") create++;
      else has++;
      const due = p.kind === "new" || !p.emailed;
      if (due && VALID_EMAIL.test((v.email ?? "").trim())) email++;
      else if (due) noEmail++;
    }
    return { create, has, email, noEmail };
  })();

  const overLimit = sendEmail && emailsLeft !== null && counts.email > emailsLeft;
  const allShownPicked = shown.length > 0 && shown.every((v) => picked.has(v.id!));
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const toggleShown = () =>
    setPicked((s) => {
      const n = new Set(s);
      for (const v of shown) {
        if (allShownPicked) n.delete(v.id!);
        else n.add(v.id!);
      }
      return n;
    });

  const settingsProblem = (): string => {
    if (!eventId) return "Choose an event.";
    if (chosen.length === 0) return "Choose at least one vendor.";
    if (!(Number(settings.limit) >= 1)) return "Enter how many passes each vendor gets.";
    if (!(Number(settings.priceNaira) >= 100)) return "Enter a price of at least ₦100.";
    return "";
  };

  const openPreview = async () => {
    const problem = settingsProblem();
    if (problem) return setFormError(problem);
    setFormError("");
    const first = chosen.find((v) => planFor(v.id!).kind === "new") ?? chosen[0];
    setPreview({ to: first.email || "no email on file", html: null });
    try {
      const res = await adminFetch("/api/admin/staff-passes/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preview: true, vendorId: first.id, eventId, ...settingsBody() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.html) {
        console.error("[bulk staff passes] preview returned", res.status, data);
        setPreview((p) => p && { ...p, error: data?.error ?? "The preview couldn't be loaded. Please try again." });
      } else {
        setPreview({ to: data.to || "no email on file", subject: data.subject, html: data.html });
      }
    } catch (err) {
      console.error("[bulk staff passes] preview failed:", err);
      setPreview((p) => p && { ...p, error: "The preview couldn't be loaded. Check your connection and try again." });
    }
  };

  const settingsBody = () => ({ priceNaira: Number(settings.priceNaira), limit: Number(settings.limit), payer: settings.payer });

  const run = async () => {
    const problem = settingsProblem();
    if (problem) return setFormError(problem);
    setFormError("");
    const ev = events.find((e) => e.id === eventId);
    const ok = await confirm({
      title: `Staff passes for ${chosen.length} vendor${chosen.length === 1 ? "" : "s"}?`,
      message:
        `${counts.create} new link${counts.create === 1 ? "" : "s"} for ${ev?.title ?? "this event"}: ${settings.limit} pass${settings.limit === "1" ? "" : "es"} each at ${naira(Number(settings.priceNaira))}, ${PAYER_LABELS[settings.payer as StaffPassPayer].toLowerCase()}.` +
        (counts.has ? ` ${counts.has} already have passes and keep theirs.` : "") +
        (sendEmail ? ` ${Math.min(counts.email, emailsLeft ?? counts.email)} vendor${counts.email === 1 ? "" : "s"} will be emailed their link.` : " No emails will be sent."),
      confirmLabel: sendEmail ? "Create and email" : "Create links",
    });
    if (!ok) return;
    setRunning(true);
    try {
      const res = await adminFetch("/api/admin/staff-passes/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId, vendorIds: chosen.map((v) => v.id), sendEmail, ...settingsBody() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.rows) {
        if (!data) console.error("[bulk staff passes] returned", res.status);
        throw new Error(data?.error ?? "Couldn't create the staff passes. Please try again.");
      }
      setResult(data);
      toast.success("Staff passes created", {
        description: `${data.created} new link${data.created === 1 ? "" : "s"}${sendEmail ? ` · ${data.emailed} emailed` : ""}`,
      });
      logAdminAction(
        "BULK_STAFF_PASSES",
        `${data.eventTitle}: ${data.created} new, ${data.existing} already had passes, ${data.emailed} emailed · ${settings.limit} each at ${naira(Number(settings.priceNaira))}, ${PAYER_LABELS[settings.payer as StaffPassPayer]}`,
      );
    } catch (err) {
      console.error("[bulk staff passes] failed:", err);
      setFormError(err instanceof Error ? err.message : "Couldn't create the staff passes. Please try again.");
    } finally {
      setRunning(false);
    }
  };

  const copyLinks = async () => {
    if (!result) return;
    const text = result.rows.filter((r) => r.url).map((r) => `${r.brandName}: ${r.url}`).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error("[bulk staff passes] copy failed:", err);
      toast.error("Couldn't copy the links. Open each vendor's Staff passes to copy them.");
    }
  };

  return (
    <motion.div
      className="fixed inset-0 z-[500] flex items-end sm:items-center justify-center sm:p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      role="dialog"
      aria-modal="true"
      aria-label="Bulk staff passes"
    >
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={running ? undefined : onClose} />
      <motion.div
        className="relative w-full max-w-2xl max-h-[94vh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-white/10 bg-[#0a0a0a] overflow-hidden"
        initial={{ y: 30, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
      >
        {/* Header */}
        <div className="flex items-center gap-3 px-5 py-4 border-b border-white/8 shrink-0">
          <div className="w-10 h-10 rounded-lg bg-[#FFFF00]/10 text-[#FFFF00] flex items-center justify-center shrink-0">
            <IdCardLanyard className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-bold text-white">Bulk staff passes</h2>
            <p className="text-xs text-gray-500 truncate">Each vendor gets their own private link to bring in staff.</p>
          </div>
          <button
            onClick={onClose}
            disabled={running}
            className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-white hover:bg-white/5 transition-colors"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {loading ? (
          <div className="p-5 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-16 rounded-xl bg-white/5 animate-pulse" />
            ))}
          </div>
        ) : loadError ? (
          <p className="text-sm text-[#FF3333] p-8 text-center">{loadError}</p>
        ) : result ? (
          /* ── Results ── */
          <>
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              <div className="grid grid-cols-3 gap-2">
                {[
                  { label: "New links", value: result.created, color: "#FFFF00" },
                  { label: "Emailed", value: result.emailed, color: "#00FF41" },
                  { label: "Already had passes", value: result.existing, color: "#9CA3AF" },
                ].map((s) => (
                  <div key={s.label} className="rounded-xl border border-white/8 bg-white/2 px-3 py-2.5">
                    <p className="text-[10px] uppercase tracking-widest text-gray-500">{s.label}</p>
                    <p className="text-xl font-bold mt-0.5" style={{ color: s.color }}>{s.value}</p>
                  </div>
                ))}
              </div>
              {result.rows.some((r) => r.note?.startsWith("Not emailed: today")) && (
                <p className="flex items-start gap-2 text-xs text-[#FF9F1C] leading-relaxed">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-px" />
                  Today&apos;s email limit was reached. Their links are made: run Bulk staff passes again tomorrow for the
                  same event and it emails only the ones not sent yet.
                </p>
              )}
              <ul className="rounded-xl border border-white/8 divide-y divide-white/5">
                {result.rows.map((r) => (
                  <li key={r.vendorId} className="px-4 py-2.5 flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-white truncate">{r.brandName}</p>
                      <p className="text-[11px] text-gray-500 truncate">
                        {r.outcome === "created" ? "New link" : r.outcome === "existing" ? "Already had passes" : "Left out"}
                        {r.note ? ` · ${r.note}` : ""}
                      </p>
                    </div>
                    {r.emailed ? (
                      <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[#00FF41] shrink-0">
                        <Mail className="w-3 h-3" /> Emailed
                      </span>
                    ) : r.outcome === "skipped" ? (
                      <span className="text-[10px] font-bold uppercase tracking-wider text-gray-600 shrink-0">Skipped</span>
                    ) : (
                      <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 shrink-0">Not emailed</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex items-center gap-2 px-5 py-3 border-t border-white/8 shrink-0">
              <button type="button" onClick={copyLinks} className={ghostBtn}>
                {copied ? <Check className="w-3.5 h-3.5 text-[#00FF41]" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? "Copied" : "Copy all links"}
              </button>
              <button type="button" onClick={onClose} className={`${primaryBtn} ml-auto`}>
                Done
              </button>
            </div>
          </>
        ) : (
          /* ── Set up ── */
          <>
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
              {/* 1. Event and settings */}
              <section className="space-y-3">
                <div>
                  <label className={labelCls} htmlFor="bsp-event">Event</label>
                  <div className="relative">
                    <select
                      id="bsp-event"
                      className={inputCls + " cursor-pointer appearance-none pr-9"}
                      value={eventId}
                      onChange={(e) => setEventId(e.target.value)}
                    >
                      <option value="" className="bg-[#0a0a0a]">Choose an event…</option>
                      {events.map((ev) => (
                        <option key={ev.id} value={ev.id} className="bg-[#0a0a0a]">
                          {ev.title}
                          {ev.status === "draft" ? " (draft)" : ""}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-gray-500 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  {events.length === 0 && <p className="text-[11px] text-gray-500 mt-1.5">There are no upcoming events.</p>}
                </div>
                <SettingsFields value={settings} onChange={setSettings} limitLabel="Passes per vendor" vendors={counts.create} />
              </section>

              {/* 2. Vendors */}
              <section className="space-y-2">
                <div className="flex items-end justify-between gap-3">
                  <div>
                    <span className={labelCls + " mb-0"}>Vendors</span>
                    <p className="text-[11px] text-gray-500 mt-1">
                      <span className="text-gray-200 font-bold">{chosen.length}</span> of {vendors.length} approved vendors
                      {eventId && counts.has > 0 && ` · ${counts.has} already have passes for this event`}
                    </p>
                  </div>
                  <button type="button" onClick={toggleShown} className="text-[11px] font-bold uppercase tracking-wider text-[#FFFF00] hover:underline shrink-0">
                    {allShownPicked ? "Untick all" : "Tick all"}
                    {query && " shown"}
                  </button>
                </div>
                <div className="relative">
                  <Search className="w-4 h-4 text-gray-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    className={inputCls + " pl-9"}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search vendors"
                    aria-label="Search vendors"
                  />
                </div>
                <ul className="rounded-xl border border-white/8 divide-y divide-white/5 max-h-72 overflow-y-auto">
                  {shown.map((v) => {
                    const on = picked.has(v.id!);
                    const plan = eventId ? planFor(v.id!) : null;
                    const noEmail = !VALID_EMAIL.test((v.email ?? "").trim());
                    const logo = v.logoUrl || v.imageUrl;
                    return (
                      <li key={v.id}>
                        <label className={`flex items-center gap-3 px-3 py-2 cursor-pointer transition-colors ${on ? "bg-[#FFFF00]/[0.03]" : "hover:bg-white/2"}`}>
                          <input type="checkbox" checked={on} onChange={() => toggle(v.id!)} className="w-4 h-4 accent-[#FFFF00] shrink-0" />
                          <span className="w-8 h-8 rounded-md overflow-hidden bg-white/5 flex items-center justify-center shrink-0">
                            {logo ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={logo} alt="" className="w-full h-full object-cover" />
                            ) : (
                              <Store className="w-4 h-4 text-gray-700" />
                            )}
                          </span>
                          <span className="flex-1 min-w-0">
                            <span className="block text-sm text-white truncate">{v.brandName}</span>
                            <span className={`block text-[11px] truncate ${noEmail ? "text-[#FF3333]" : "text-gray-500"}`}>
                              {noEmail ? "No valid email: link made, not emailed" : v.email}
                            </span>
                          </span>
                          {plan?.kind === "has" && (
                            <span
                              className="text-[10px] font-bold uppercase tracking-wider text-gray-500 shrink-0 text-right"
                              title={plan.emailed ? "Keeps their passes. Already emailed, so no email." : "Keeps their passes. Their link was never emailed, so it will be."}
                            >
                              Has passes
                              <span className="block font-normal normal-case tracking-normal text-gray-600">
                                {plan.emailed ? "already emailed" : "not emailed yet"}
                              </span>
                            </span>
                          )}
                        </label>
                      </li>
                    );
                  })}
                  {shown.length === 0 && <li className="px-4 py-6 text-center text-xs text-gray-500">No vendors match.</li>}
                </ul>
              </section>

              {/* 3. Email */}
              <section className="rounded-xl border border-white/8 bg-white/2 p-3.5 space-y-2">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} className="mt-0.5 w-4 h-4 accent-[#FFFF00] shrink-0" />
                  <span>
                    <span className="block text-sm text-white font-bold">Email each vendor their link</span>
                    <span className="block text-[11px] text-gray-500 mt-0.5 leading-snug">
                      Uses the Staff pass link wording on Email Templates. Each email has that vendor&apos;s own link.
                    </span>
                  </span>
                </label>
                {sendEmail && (
                  <div className="pl-7 space-y-1.5">
                    <p className="text-[11px] text-gray-400">
                      {counts.email} email{counts.email === 1 ? "" : "s"} to send
                      {counts.noEmail > 0 && ` · ${counts.noEmail} with no valid email`}
                      {emailsLeft !== null && ` · ${emailsLeft} can go today`}
                    </p>
                    {overLimit && (
                      <p className="flex items-start gap-1.5 text-[11px] text-[#FF9F1C] leading-snug">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
                        Only the first {emailsLeft} go today (the rest of today&apos;s emails are kept for tickets). Every link is still
                        made; run this again tomorrow and it emails only the ones not sent.
                      </p>
                    )}
                    <button type="button" onClick={openPreview} className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#FFFF00] hover:underline">
                      <Eye className="w-3.5 h-3.5" /> Preview email
                    </button>
                  </div>
                )}
              </section>
            </div>

            {/* Footer */}
            <div className="flex flex-wrap items-center gap-3 px-5 py-3 border-t border-white/8 shrink-0">
              <p className="flex-1 min-w-40 text-[11px] leading-snug">
                {formError ? (
                  <span className="text-[#FF3333]">{formError}</span>
                ) : (
                  <span className="text-gray-500">
                    {counts.create} new link{counts.create === 1 ? "" : "s"}
                    {sendEmail && ` · ${overLimit ? emailsLeft : counts.email} email${counts.email === 1 ? "" : "s"}`}
                  </span>
                )}
              </p>
              <button type="button" onClick={onClose} disabled={running} className={ghostBtn}>
                Cancel
              </button>
              <button type="button" onClick={run} disabled={running || !eventId || chosen.length === 0} className={primaryBtn}>
                {running ? "Working…" : sendEmail ? "Create and email" : "Create links"}
              </button>
            </div>
          </>
        )}
      </motion.div>

      {preview && (
        <EmailPreviewFrame
          label="Email preview · bulk staff passes"
          to={preview.to}
          subject={preview.subject}
          html={preview.html}
          error={preview.error}
          onClose={() => setPreview(null)}
          footer={
            <>
              <p className="flex-1 min-w-48 text-[11px] text-gray-500 leading-snug">
                One of the {counts.email} emails. Each vendor sees their own name and link. Change the wording on{" "}
                <span className="text-gray-300">Email Templates → Staff pass link</span>.
              </p>
              <button type="button" onClick={() => setPreview(null)} className={primaryBtn}>
                Looks good
              </button>
            </>
          }
        />
      )}
      {dialog}
    </motion.div>
  );
}
