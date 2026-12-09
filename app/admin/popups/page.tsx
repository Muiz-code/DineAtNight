"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, Expand, ExternalLink, Eye, Megaphone, MousePointerClick, Pause, Pencil, Play, Plus, Trash2, X } from "lucide-react";
import ImageUpload from "@/app/_components/ImageUpload";
import PopupView, { ClickHereHint, loadPopupImages } from "@/app/_components/PopupView";
import { logAdminAction } from "@/lib/adminLog";
import { adminFetch } from "@/lib/adminSessionClient";
import { endOfLagosDay } from "@/lib/coupons";
import {
  clickRate,
  DEFAULT_POPUP_ACCENT,
  MAX_POPUP_SLIDES,
  POPUP_HINT_SIDES,
  POPUP_LINK_SHORTCUTS,
  POPUP_PAGES,
  popupHintSide,
  popupStatusLabel,
  totalClicks,
  type Popup,
  type PopupArea,
  type PopupPage,
  type PopupSlide,
  type PopupStats,
  type PublicPopup,
} from "@/lib/popups";
import { toast } from "@/app/admin/_components/toastStore";
import { useConfirm } from "@/app/_components/ConfirmDialog";

type Row = Popup & { id: string; stats: PopupStats };
type Draft = {
  name: string;
  pages: PopupPage[];
  startDate: string; // YYYY-MM-DD (Lagos) or ""
  endDate: string;
  accent: string;
  slides: PopupSlide[];
};

const inputCls =
  "w-full px-3.5 py-2.5 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-600";
const labelCls = "block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5";
const chipCls = (on: boolean) =>
  `px-3 py-1.5 rounded-lg border text-xs font-bold transition-all ${on ? "border-[#FFFF00] bg-[#FFFF00]/10 text-[#FFFF00]" : "border-white/10 text-gray-400 hover:border-white/25"}`;
const ghostBtn =
  "flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-white/30 disabled:opacity-40";

const STATUS_COLORS: Record<ReturnType<typeof popupStatusLabel>, string> = {
  Live: "#00FF41",
  Scheduled: "#FFFF00",
  Draft: "#888",
  Paused: "#FF9F1C",
  Ended: "#FF3333",
};

/** ms → "YYYY-MM-DD" in Lagos (UTC+1), for a date input. */
const toDateInput = (ms: number | null) => (ms ? new Date(ms + 60 * 60 * 1000).toISOString().slice(0, 10) : "");
/** "YYYY-MM-DD" → midnight that day in Lagos. */
const startOfLagosDay = (d: string) => (d ? Date.parse(`${d}T00:00:00+01:00`) || null : null);
/** Other live or scheduled pop-ups on any of the same pages. Visitors get one per page view, newest saved first. */
const sharingPages = (rows: Row[], id: string | null, pages: PopupPage[], now: number) =>
  rows.filter((r) => r.id !== id && ["Live", "Scheduled"].includes(popupStatusLabel(r, now)) && r.pages.some((p) => pages.includes(p)));
const quoteNames = (rs: Row[]) => rs.map((r) => `"${r.name}"`).join(", ");

const dateLabel = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short" });
const pagesLabel = (keys: PopupPage[]) => keys.map((k) => POPUP_PAGES.find((p) => p.key === k)?.label ?? k).join(", ");

const newSlide = (): PopupSlide => ({ image: "", alt: "", caption: "", cta: { kind: "link", url: "", placement: "button", label: "" } });
const emptyDraft = (): Draft => ({ name: "", pages: ["event"], startDate: "", endDate: "", accent: DEFAULT_POPUP_ACCENT, slides: [newSlide()] });
const draftOf = (p: Row): Draft => ({
  name: p.name,
  pages: [...p.pages],
  startDate: toDateInput(p.startsAt),
  endDate: toDateInput(p.endsAt),
  accent: p.accent,
  slides: p.slides.map((s) => ({ ...s, cta: { ...s.cta, area: s.cta.area ? { ...s.cta.area } : undefined } })),
});
const fieldsOf = (d: Draft) => ({
  name: d.name,
  pages: d.pages,
  startsAt: startOfLagosDay(d.startDate),
  endsAt: d.endDate ? endOfLagosDay(d.endDate) : null,
  accent: d.accent,
  slides: d.slides,
});

/** List filter tabs (Scheduled counts as Live) */
const LIST_TABS = [
  { key: "all", label: "All", accent: "#FFFF00" },
  { key: "live", label: "Live", accent: "#00FF41" },
  { key: "draft", label: "Draft", accent: "#888888" },
  { key: "paused", label: "Paused", accent: "#FF9F1C" },
  { key: "ended", label: "Ended", accent: "#FF3333" },
] as const;
type ListTab = (typeof LIST_TABS)[number]["key"];
const tabOf = (status: ReturnType<typeof popupStatusLabel>): ListTab =>
  status === "Live" || status === "Scheduled" ? "live" : status === "Draft" ? "draft" : status === "Paused" ? "paused" : "ended";

function StatusPill({ status }: { status: ReturnType<typeof popupStatusLabel> }) {
  const c = STATUS_COLORS[status];
  return (
    <span className="text-[10px] uppercase font-bold tracking-widest px-2 py-0.5 rounded-full" style={{ color: c, background: `${c}22` }}>
      {status}
    </span>
  );
}

export default function PopupsPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  /** null = the list; "new" or an id = the editor */
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState<{ popup: PublicPopup; aspects: number[] } | null>(null);
  /** The flyer shown in the side preview */
  const [active, setActive] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [listTab, setListTab] = useState<ListTab>("all");
  const { confirm, dialog } = useConfirm();
  const router = useRouter();

  const load = async () => {
    setLoadError("");
    try {
      const res = await adminFetch("/api/admin/popups", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setRows(data.popups ?? []);
      setNow(Date.now());
    } catch (err) {
      console.error("[admin/popups] load failed:", err);
      setLoadError("Couldn't load the pop-ups. Please refresh the page.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const current = editing && editing !== "new" ? rows.find((r) => r.id === editing) ?? null : null;
  const dirty = editing === "new" || (current != null && JSON.stringify(fieldsOf(draft)) !== JSON.stringify(fieldsOf(draftOf(current))));

  const openEditor = (row: Row | null) => {
    setDraft(row ? draftOf(row) : emptyDraft());
    setEditing(row ? row.id : "new");
    setActive(0);
    document.querySelector(".admin-scroll")?.scrollTo({ top: 0 });
  };

  const setSlide = (i: number, change: (s: PopupSlide) => PopupSlide) =>
    setDraft((d) => ({ ...d, slides: d.slides.map((s, k) => (k === i ? change(s) : s)) }));
  const moveSlide = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= draft.slides.length) return;
    setDraft((dr) => {
      const slides = [...dr.slides];
      [slides[i], slides[j]] = [slides[j], slides[i]];
      return { ...dr, slides };
    });
    setActive(j);
  };

  /** Saves the form (and optionally the status). Returns the id, or null if it failed. */
  const save = async (status?: Popup["status"]): Promise<string | null> => {
    setSaving(true);
    try {
      let id = current?.id ?? null;
      if (!id) {
        const res = await adminFetch("/api/admin/popups", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fieldsOf(draft)) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(data.error ?? "Couldn't save the pop-up. Please try again.");
          return null;
        }
        id = data.popup.id as string;
        await logAdminAction("CREATE_POPUP", `Created pop-up "${draft.name}" (draft)`, { type: "popup", id, name: draft.name });
      }
      const body: Record<string, unknown> = {};
      if (current && dirty) body.fields = fieldsOf(draft);
      if (status) body.status = status;
      if (Object.keys(body).length) {
        const res = await adminFetch(`/api/admin/popups/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(data.error ?? "Couldn't save the pop-up. Please try again.");
          return null;
        }
        const what = status === "live" ? "Put live" : status === "paused" ? "Paused" : status === "draft" ? "Moved to draft" : "Edited";
        await logAdminAction(status === "live" ? "POPUP_LIVE" : status === "paused" ? "POPUP_PAUSED" : "UPDATE_POPUP", `${what} pop-up "${draft.name}"`, { type: "popup", id, name: draft.name });
      }
      toast.success(status === "live" ? "Pop-up is live (on the site within a minute)" : status === "paused" ? "Pop-up paused" : "Saved");
      await load();
      setEditing(id);
      return id;
    } catch (err) {
      console.error("[admin/popups] save failed:", err);
      toast.error("Network error. Please check your connection and try again.");
      return null;
    } finally {
      setSaving(false);
    }
  };

  const goLive = async () => {
    const problem = draftProblem(draft);
    if (problem) return toast.error(problem);
    const others = sharingPages(rows, current?.id ?? null, draft.pages, now);
    const ok = await confirm({
      title: "Put this pop-up live?",
      message: (
        <>
          <p>
            Visitors on {pagesLabel(draft.pages)} will see it{draft.startDate ? ` from ${draft.startDate}` : ""}, once per visit. Check the preview first if you haven&apos;t.
          </p>
          {others.length > 0 && (
            <p className="mt-3 text-[#FF9F1C]/90">
              {quoteNames(others)} {others.length === 1 ? "is" : "are"} also on these pages. Visitors only get one pop-up at a time: this one first (it&apos;s the
              newest), then the next one when they open another page.
            </p>
          )}
        </>
      ),
      confirmLabel: "Go live",
    });
    if (ok) await save("live");
  };

  const remove = async (row: Row | null = current) => {
    if (!row) return;
    const ok = await confirm({
      title: `Delete "${row.name}"?`,
      message: "It comes off the site straight away, and its view and click counts are deleted too. This can't be undone.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await adminFetch(`/api/admin/popups/${encodeURIComponent(row.id)}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "Couldn't delete the pop-up. Please try again.");
        return;
      }
      await logAdminAction("DELETE_POPUP", `Deleted pop-up "${row.name}"`, { type: "popup", id: row.id, name: row.name });
      toast.success("Pop-up deleted");
      setEditing(null);
      await load();
    } catch (err) {
      console.error("[admin/popups] delete failed:", err);
      toast.error("Network error. Please check your connection and try again.");
    }
  };

  /** Full-size preview of what's in the form now (saved or not) */
  const preview = async () => {
    const problem = draftProblem(draft);
    if (problem) return toast.error(problem);
    const popup: PublicPopup = { id: "preview", accent: draft.accent, slides: draft.slides };
    setPreviewing({ popup, aspects: await loadPopupImages(popup) });
  };

  /** Saves, then opens the first chosen page with ?popup_preview (only admins see it) */
  const previewOnSite = async () => {
    const problem = draftProblem(draft);
    if (problem) return toast.error(problem);
    const tab = window.open("about:blank", "_blank");
    const id = dirty || !current ? await save() : current.id;
    if (!id) {
      tab?.close();
      return;
    }
    const page = POPUP_PAGES.find((p) => p.key === draft.pages[0]) ?? POPUP_PAGES[1];
    const url = `${page.path}?popup_preview=${encodeURIComponent(id)}`;
    if (tab) tab.location.href = url;
    else router.push(url);
  };

  // ── List ──
  if (!editing) {
    const counts = Object.fromEntries(LIST_TABS.map((t) => [t.key, 0])) as Record<ListTab, number>;
    for (const r of rows) {
      counts.all++;
      counts[tabOf(popupStatusLabel(r, now))]++;
    }
    const shownRows = listTab === "all" ? rows : rows.filter((r) => tabOf(popupStatusLabel(r, now)) === listTab);
    const iconBtn = "w-9 h-9 rounded-lg border border-white/10 flex items-center justify-center text-gray-400 transition-all";
    return (
      <div className="w-full space-y-6">
        {dialog}
        <div className="flex items-start sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-white uppercase tracking-widest">Pop-ups</h1>
            <p className="text-gray-600 text-sm mt-0.5">Flyers that pop up on the site, with their views and clicks</p>
          </div>
          <motion.button
            onClick={() => openEditor(null)}
            className="flex items-center gap-2 px-4 sm:px-5 py-2 sm:py-2.5 rounded-full text-xs sm:text-sm font-bold uppercase tracking-widest text-black flex-shrink-0"
            style={{ background: "#FFFF00", boxShadow: "0 0 20px rgba(255,255,0,0.4)" }}
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.97 }}
          >
            <Plus className="w-4 h-4" />
            <span className="hidden xs:inline">New Pop-up</span>
            <span className="xs:hidden">New</span>
          </motion.button>
        </div>

        {/* Tabs, scrollable on mobile */}
        <div className="overflow-x-auto -mx-4 sm:mx-0 px-4 sm:px-0">
          <div className="flex gap-1 p-1 rounded-xl border border-white/8 bg-white/[0.02] w-fit min-w-max">
            {LIST_TABS.map(({ key, label, accent }) => {
              const on = listTab === key;
              return (
                <button
                  key={key}
                  onClick={() => setListTab(key)}
                  className="relative flex items-center gap-2 px-5 py-2 rounded-lg text-sm font-bold uppercase tracking-widest transition-all duration-200"
                  style={{ color: on ? accent : "rgba(255,255,255,0.3)", background: on ? `${accent}12` : "transparent" }}
                >
                  {label}
                  <span
                    className="text-[10px] px-1.5 py-0.5 rounded-full font-bold"
                    style={{ background: on ? `${accent}25` : "rgba(255,255,255,0.06)", color: on ? accent : "rgba(255,255,255,0.3)" }}
                  >
                    {counts[key]}
                  </span>
                  {on && (
                    <motion.span
                      layoutId="popup-tab-underline"
                      className="absolute bottom-0 left-3 right-3 h-px rounded-full"
                      style={{ background: accent, boxShadow: `0 0 8px ${accent}` }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center h-48">
            <div className="w-8 h-8 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
          </div>
        ) : loadError ? (
          <div className="text-center py-16 space-y-3">
            <p className="text-gray-500 text-sm">{loadError}</p>
            <button onClick={() => void load()} className="px-4 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all">
              Try again
            </button>
          </div>
        ) : shownRows.length === 0 ? (
          <div className="rounded-xl border border-dashed py-16 text-center" style={{ borderColor: "rgba(255,255,255,0.1)" }}>
            <Megaphone className="w-7 h-7 text-gray-700 mx-auto mb-3" />
            <p className="text-gray-600 text-sm">{rows.length ? "No pop-ups here." : "No pop-ups yet."}</p>
            {!rows.length && (
              <button onClick={() => openEditor(null)} className="mt-4 text-[#FFFF00] text-sm underline">
                Make your first pop-up
              </button>
            )}
          </div>
        ) : (
          <motion.div key={listTab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className="space-y-3">
            {shownRows.map((r) => {
              const status = popupStatusLabel(r, now);
              const stats = [
                { label: "Views", value: r.stats.views.toLocaleString() },
                { label: "Clicks", value: totalClicks(r.stats).toLocaleString() },
                { label: "Click rate", value: clickRate(r.stats) },
              ];
              return (
                <div key={r.id} className="rounded-xl border border-white/[0.06] bg-[#0a0a0a] p-3 sm:p-4 flex items-start sm:items-center gap-3 sm:gap-5 hover:border-white/15 transition-colors">
                  <button
                    type="button"
                    onClick={() => openEditor(r)}
                    aria-label={`Edit ${r.name}`}
                    className="relative w-20 h-20 sm:w-[4.5rem] sm:h-[4.5rem] rounded-lg overflow-hidden flex-shrink-0 bg-white/[0.03]"
                  >
                    {r.slides[0]?.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={r.slides[0].image} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover" />
                    ) : (
                      <Megaphone className="w-6 h-6 text-gray-700 absolute inset-0 m-auto" />
                    )}
                  </button>
                  <div className="flex-1 min-w-0 space-y-2">
                    <div className="min-w-0">
                      <StatusPill status={status} />
                      <button type="button" onClick={() => openEditor(r)} className="block text-left max-w-full">
                        <h3 className="text-white font-bold text-base leading-snug truncate mt-1.5 hover:text-[#FFFF00] transition-colors">{r.name}</h3>
                      </button>
                      <p className="text-gray-500 text-xs mt-0.5 truncate">
                        {pagesLabel(r.pages)} · {r.slides.length} flyer{r.slides.length === 1 ? "" : "s"}
                        {r.endsAt ? ` · until ${dateLabel(r.endsAt)}` : ""}
                      </p>
                      {(status === "Live" || status === "Scheduled") && sharingPages(rows, r.id, r.pages, now).length > 0 && (
                        <p className="text-[11px] mt-1 text-[#FF9F1C]/90 leading-snug">
                          Shares a page with {quoteNames(sharingPages(rows, r.id, r.pages, now))}. Visitors see one at a time, newest first.
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 sm:hidden">
                      {stats.map((st) => (
                        <p key={st.label} className="text-xs text-gray-500 whitespace-nowrap">
                          <span className="text-white font-bold tabular-nums">{st.value}</span> {st.label.toLowerCase()}
                        </p>
                      ))}
                    </div>
                  </div>
                  <div className="hidden sm:flex gap-6">
                    {stats.map((st) => (
                      <div key={st.label} className="text-right min-w-[4rem]">
                        <p className="text-white font-bold text-sm tabular-nums">{st.value}</p>
                        <p className="text-[10px] text-gray-600 uppercase tracking-widest">{st.label}</p>
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-col sm:flex-row items-center gap-2">
                    <button onClick={() => openEditor(r)} title="Edit" aria-label={`Edit ${r.name}`} className={`${iconBtn} hover:text-white hover:border-white/30`}>
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button onClick={() => void remove(r)} title="Delete" aria-label={`Delete ${r.name}`} className={`${iconBtn} hover:text-[#FF3333] hover:border-[#FF3333]/30`}>
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </motion.div>
        )}
      </div>
    );
  }

  // ── Editor ──
  const status = current ? popupStatusLabel(current, now) : "Draft";
  const isLive = current?.status === "live";
  const shown = Math.min(active, draft.slides.length - 1);
  return (
    <div className="w-full">
      {dialog}

      {/* Top bar: stays in view while scrolling */}
      <div className="sticky top-14 md:top-0 z-20 -mx-4 sm:-mx-6 md:-mx-8 -mt-4 sm:-mt-6 md:-mt-8 px-4 sm:px-6 md:px-8 py-3 mb-6 bg-[#050505] border-b border-white/8 flex items-center gap-3 flex-wrap">
        <button onClick={() => setEditing(null)} aria-label="All pop-ups" className="w-9 h-9 rounded-lg border border-white/10 flex items-center justify-center text-gray-400 hover:text-white flex-shrink-0">
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="text-white font-bold uppercase tracking-widest truncate">{draft.name.trim() || (current ? current.name : "New pop-up")}</p>
          <div className="flex items-center gap-2 mt-0.5">
            <StatusPill status={status} />
            {dirty && current && <span className="text-[11px] text-[#FFFF00]">Unsaved changes</span>}
          </div>
        </div>
        <div className="w-full sm:w-auto flex gap-2 [&>button]:flex-1 sm:[&>button]:flex-none [&>button]:justify-center">
          <button onClick={preview} className={`${ghostBtn} lg:hidden`}>
            <Eye className="w-3.5 h-3.5" /> Preview
          </button>
          <button onClick={() => save()} disabled={saving || !dirty} className={ghostBtn}>
            {saving ? "Saving…" : current ? "Save" : "Save draft"}
          </button>
          {!isLive ? (
            <button onClick={goLive} disabled={saving} className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[#00FF41] text-black text-xs font-bold uppercase tracking-widest disabled:opacity-40">
              <Play className="w-3.5 h-3.5" /> {dirty ? "Save & go live" : "Go live"}
            </button>
          ) : (
            <button onClick={() => save("paused")} disabled={saving} className="flex items-center gap-2 px-4 py-2 rounded-lg border border-[#FF9F1C]/50 text-[#FF9F1C] text-xs font-bold uppercase tracking-widest disabled:opacity-40">
              <Pause className="w-3.5 h-3.5" /> Pause
            </button>
          )}
        </div>
      </div>

      <div className="grid lg:grid-cols-[minmax(0,1fr)_340px] gap-6 items-start">
        <div className="space-y-4 min-w-0">
          {/* Counts */}
          {current && (
            <div className="rounded-xl border border-white/8 grid grid-cols-4 divide-x divide-white/5" title="A view is counted once per visitor visit. Previews aren't counted.">
              {[
                { label: "Views", value: current.stats.views.toLocaleString() },
                { label: "Clicks", value: totalClicks(current.stats).toLocaleString() },
                { label: "Click rate", value: clickRate(current.stats) },
                { label: "Closed", value: current.stats.closes.toLocaleString() },
              ].map((s) => (
                <div key={s.label} className="px-3 sm:px-4 py-3">
                  <p className="text-[10px] text-gray-500 uppercase tracking-widest">{s.label}</p>
                  <p className="text-xl font-bold text-white mt-0.5">{s.value}</p>
                </div>
              ))}
            </div>
          )}

          {/* Details */}
          <div className="rounded-xl border border-white/8 p-4 space-y-4">
            <div>
              <label className={labelCls}>Name (only admins see it)</label>
              <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Yousend – December" className={inputCls} />
            </div>
            <div>
              <p className={labelCls}>Show on</p>
              <div className="flex gap-2 flex-wrap">
                {POPUP_PAGES.map((p) => {
                  const on = draft.pages.includes(p.key);
                  return (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => setDraft({ ...draft, pages: on ? draft.pages.filter((k) => k !== p.key) : [...draft.pages, p.key] })}
                      className={chipCls(on)}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-[1fr_1fr_auto] gap-3">
              <div>
                <label className={labelCls}>Starts (optional)</label>
                <input type="date" value={draft.startDate} onChange={(e) => setDraft({ ...draft, startDate: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Ends (optional)</label>
                <input type="date" value={draft.endDate} onChange={(e) => setDraft({ ...draft, endDate: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Colour</label>
                <input
                  type="color"
                  value={draft.accent}
                  onChange={(e) => setDraft({ ...draft, accent: e.target.value.toUpperCase() })}
                  title="Colour of the button and slide dots"
                  className="w-[42px] h-[42px] rounded-lg bg-transparent border border-white/10 cursor-pointer"
                />
              </div>
            </div>
          </div>

          {/* Flyers */}
          {draft.slides.map((s, i) => (
            <SlideEditor
              key={i}
              index={i}
              count={draft.slides.length}
              slide={s}
              accent={draft.accent}
              clicks={current ? current.stats.clicks[String(i)] ?? 0 : null}
              selected={i === shown}
              onSelect={() => setActive(i)}
              onChange={(change) => setSlide(i, change)}
              onMove={(d) => moveSlide(i, d)}
              onRemove={() => {
                setDraft((d) => ({ ...d, slides: d.slides.filter((_, k) => k !== i) }));
                setActive(0);
              }}
            />
          ))}
          {draft.slides.length < MAX_POPUP_SLIDES && (
            <button
              onClick={() => {
                setDraft((d) => ({ ...d, slides: [...d.slides, newSlide()] }));
                setActive(draft.slides.length);
              }}
              className="w-full flex items-center justify-center gap-2 py-3 rounded-xl border border-dashed border-white/15 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-white/30 hover:text-white"
            >
              <Plus className="w-4 h-4" /> Add a flyer
            </button>
          )}

          {current && (
            <button onClick={() => remove()} className="flex items-center gap-2 text-gray-500 hover:text-[#FF3333] text-xs font-bold uppercase tracking-widest pt-2">
              <Trash2 className="w-3.5 h-3.5" /> Delete this pop-up
            </button>
          )}
        </div>

        {/* Live preview (desktop) */}
        <aside className="hidden lg:block sticky top-24 space-y-3">
          <p className={labelCls}>What visitors see</p>
          <PopupMock slides={draft.slides} accent={draft.accent} index={shown} onSelect={setActive} />
          <div className="grid grid-cols-2 gap-2">
            <button onClick={preview} className={`${ghostBtn} justify-center`}>
              <Expand className="w-3.5 h-3.5" /> Full size
            </button>
            <button onClick={previewOnSite} disabled={saving} title="Saves, then opens the page with this pop-up. Only admins see it there." className={`${ghostBtn} justify-center`}>
              <ExternalLink className="w-3.5 h-3.5" /> On the site
            </button>
          </div>
          {isLive && dirty && <p className="text-[11px] text-gray-500">Visitors see the saved version until you save.</p>}
        </aside>
      </div>

      <AnimatePresence>
        {previewing && (
          <PopupView
            popup={previewing.popup}
            aspects={previewing.aspects}
            preview
            onClose={() => setPreviewing(null)}
            onCta={(_, slide) => {
              setPreviewing(null);
              toast.success(
                slide.cta.kind === "checkout"
                  ? `On the site this opens ticket checkout${slide.cta.payWithYousend ? " with Pay with Yousend picked" : ""}.`
                  : "The link opened in a new tab.",
              );
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

/** Same checks as the server, so Preview catches them first. */
function draftProblem(d: Draft): string | null {
  if (!d.pages.length) return "Choose at least one page to show the pop-up on.";
  for (const [i, s] of d.slides.entries()) {
    const n = i + 1;
    if (!s.image) return `Flyer ${n}: upload an image.`;
    if (s.cta.kind === "link" && !/^https:\/\/\S+$/i.test(s.cta.url ?? "") && !/^\/\S*$/.test(s.cta.url ?? "")) return `Flyer ${n}: enter the full link, starting with https://`;
    if (s.cta.kind !== "none" && s.cta.placement === "button" && !s.cta.label.trim()) return `Flyer ${n}: give the button some text.`;
    if (s.cta.kind !== "none" && s.cta.placement === "area" && (!s.cta.area || s.cta.area.width < 2 || s.cta.area.height < 2)) return `Flyer ${n}: mark the flyer's button.`;
  }
  return null;
}

/** A row of options where exactly one is picked. */
function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string; disabled?: boolean }[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex flex-wrap rounded-lg bg-white/5 p-1 gap-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={`px-3 py-1.5 rounded-md text-xs font-bold transition-all disabled:opacity-40 ${value === o.value ? "bg-[#FFFF00] text-black" : "text-gray-400 hover:text-white"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The clickable area drawn over a flyer (% of the image). */
function AreaOutline({ area, accent, children }: { area: PopupArea; accent: string; children?: React.ReactNode }) {
  return (
    <span
      className="absolute pointer-events-none"
      style={{
        left: `${area.left}%`,
        top: `${area.top}%`,
        width: `${area.width}%`,
        height: `${area.height}%`,
        border: `2px dashed ${accent}`,
        background: `${accent}33`,
        borderRadius: 6,
      }}
    >
      {children}
    </span>
  );
}

/** A small, still copy of the pop-up, updated as the form changes. */
function PopupMock({ slides, accent, index, onSelect }: { slides: PopupSlide[]; accent: string; index: number; onSelect: (i: number) => void }) {
  const s = slides[index];
  if (!s) return null;
  const cta = s.cta;
  return (
    <div className="rounded-2xl overflow-hidden border bg-[#050505]" style={{ borderColor: `${accent}40`, boxShadow: `0 0 40px ${accent}1a` }}>
      {s.image ? (
        <div className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={s.image} alt="" className="block w-full h-auto" />
          {cta.kind !== "none" && cta.placement === "area" && cta.area && (
            <AreaOutline area={cta.area} accent={accent}>
              <ClickHereHint area={cta.area} hint={cta.hint} accent={accent} />
            </AreaOutline>
          )}
        </div>
      ) : (
        <div className="aspect-[4/5] flex items-center justify-center text-gray-600 text-xs">Upload flyer {index + 1}</div>
      )}
      {(slides.length > 1 || (cta.kind !== "none" && cta.placement === "button") || s.caption) && (
        <div className="px-3 py-3 space-y-2.5">
          {cta.kind !== "none" && cta.placement === "button" && (
            <div className="rounded-full py-2.5 text-center text-xs font-bold uppercase tracking-widest text-black truncate px-3" style={{ background: accent }}>
              {cta.label || "Button text"}
            </div>
          )}
          {slides.length > 1 && (
            <div className="flex justify-center gap-1.5">
              {slides.map((_, k) => (
                <button
                  key={k}
                  type="button"
                  aria-label={`Show flyer ${k + 1}`}
                  onClick={() => onSelect(k)}
                  className="h-1.5 rounded-full transition-all"
                  style={{ width: k === index ? 22 : 8, background: k === index ? accent : "rgba(255,255,255,0.25)" }}
                />
              ))}
            </div>
          )}
          {s.caption && <p className="text-center text-[11px] text-gray-300">{s.caption}</p>}
        </div>
      )}
    </div>
  );
}

function SlideEditor({
  index,
  count,
  slide,
  accent,
  clicks,
  selected,
  onSelect,
  onChange,
  onMove,
  onRemove,
}: {
  index: number;
  count: number;
  slide: PopupSlide;
  accent: string;
  /** Saved pop-ups: clicks on this flyer */
  clicks: number | null;
  selected: boolean;
  onSelect: () => void;
  onChange: (change: (s: PopupSlide) => PopupSlide) => void;
  onMove: (d: number) => void;
  onRemove: () => void;
}) {
  const [marking, setMarking] = useState(false);
  const [more, setMore] = useState(false);
  const cta = slide.cta;
  const setCta = (c: Partial<PopupSlide["cta"]>) => onChange((s) => ({ ...s, cta: { ...s.cta, ...c } }));
  const marked = !!cta.area && cta.area.width >= 2 && cta.area.height >= 2;
  const iconBtn = "w-8 h-8 rounded-lg flex items-center justify-center text-gray-500 hover:text-white disabled:opacity-30";

  return (
    <div
      onFocusCapture={onSelect}
      onPointerDownCapture={onSelect}
      className={`rounded-xl border p-4 transition-colors ${selected ? "border-white/20" : "border-white/8"}`}
    >
      <div className="flex items-center gap-2 mb-3">
        <p className="text-[10px] text-[#FFFF00] uppercase tracking-widest font-bold">Flyer {index + 1}</p>
        {clicks !== null && (
          <span className="flex items-center gap-1 text-[11px] text-gray-500">
            <MousePointerClick className="w-3 h-3" /> {clicks.toLocaleString()} click{clicks === 1 ? "" : "s"}
          </span>
        )}
        <div className="ml-auto flex">
          <button onClick={() => onMove(-1)} disabled={index === 0} aria-label="Move up" className={iconBtn}>
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button onClick={() => onMove(1)} disabled={index === count - 1} aria-label="Move down" className={iconBtn}>
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
          {count > 1 && (
            <button onClick={onRemove} aria-label="Remove flyer" className={`${iconBtn} hover:!text-[#FF3333]`}>
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-4">
        {/* Flyer image */}
        <div className="sm:w-36 flex-shrink-0">
          {slide.image ? (
            <div className="space-y-1.5">
              <div className="relative rounded-lg overflow-hidden border border-white/10 max-w-[180px] sm:max-w-none">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={slide.image} alt="" className="block w-full h-auto" />
                {cta.kind !== "none" && cta.placement === "area" && cta.area && <AreaOutline area={cta.area} accent={accent} />}
              </div>
              <button onClick={() => onChange((s) => ({ ...s, image: "" }))} className="text-[11px] text-gray-500 hover:text-white underline underline-offset-2">
                Change image
              </button>
            </div>
          ) : (
            <ImageUpload value="" onChange={(image) => onChange((s) => ({ ...s, image }))} folder="events/popups" noCrop hint="Any shape" />
          )}
        </div>

        {/* What it does */}
        <div className="flex-1 min-w-0 space-y-3">
          <div>
            <p className={labelCls}>When someone taps it</p>
            <Segmented
              value={cta.kind}
              onChange={(kind) => setCta({ kind })}
              options={[
                { value: "link", label: "Open a link" },
                { value: "checkout", label: "Open ticket checkout" },
                { value: "none", label: "Nothing" },
              ]}
            />
          </div>

          {cta.kind === "link" && (
            <div className="space-y-2">
              <input value={cta.url ?? ""} onChange={(e) => setCta({ url: e.target.value.trim() })} placeholder="https://… (Instagram, WhatsApp, a partner's site)" className={inputCls} />
              <div className="flex gap-2 flex-wrap">
                {POPUP_LINK_SHORTCUTS.map((l) => (
                  <button key={l.url} type="button" onClick={() => setCta({ url: l.url, label: cta.label || l.label })} className={chipCls(cta.url === l.url)}>
                    {l.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {cta.kind === "checkout" && (
            <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
              <input type="checkbox" checked={cta.payWithYousend === true} onChange={(e) => setCta({ payWithYousend: e.target.checked })} className="w-4 h-4 accent-[#FFFF00]" />
              Have &quot;Pay with Yousend&quot; picked
            </label>
          )}

          {cta.kind !== "none" && (
            <div>
              <p className={labelCls}>Button</p>
              <Segmented
                value={cta.placement}
                onChange={(placement) => {
                  setCta({ placement });
                  if (placement === "area" && !marked && slide.image) setMarking(true);
                }}
                options={[
                  { value: "button", label: "Add a button" },
                  { value: "area", label: "Use the flyer's own button", disabled: !slide.image },
                ]}
              />
              <div className="mt-2">
                {cta.placement === "button" ? (
                  <input
                    value={cta.label}
                    onChange={(e) => setCta({ label: e.target.value })}
                    placeholder={cta.kind === "checkout" ? "Button text, e.g. Buy tickets" : "Button text, e.g. Follow us"}
                    maxLength={60}
                    className={inputCls}
                  />
                ) : (
                  <div className="flex items-center gap-3 flex-wrap">
                    <button type="button" onClick={() => setMarking(true)} className={ghostBtn}>
                      <MousePointerClick className="w-3.5 h-3.5" /> {marked ? "Move the button area" : "Mark the button"}
                    </button>
                    {marked ? (
                      <span className="flex items-center gap-1 text-[11px] text-[#00FF41]">
                        <Check className="w-3 h-3" /> Marked
                      </span>
                    ) : (
                      <span className="text-[11px] text-[#FF9F1C]">Not marked yet</span>
                    )}
                  </div>
                )}
                {cta.placement === "area" && marked && (
                  <div className="mt-3">
                    <p className={labelCls}>&quot;Click here&quot; label</p>
                    <div className="flex gap-1.5 flex-wrap">
                      {POPUP_HINT_SIDES.map((h) => (
                        <button
                          key={h.value}
                          type="button"
                          onClick={() => setCta({ hint: h.value === "auto" ? undefined : h.value })}
                          className={chipCls((cta.hint ?? "auto") === h.value)}
                        >
                          {h.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-gray-600 mt-1.5">
                      {(cta.hint ?? "auto") === "auto"
                        ? `Auto: ${({ left: "to the left of", right: "to the right of", top: "above", bottom: "below", off: "" } as const)[popupHintSide(cta.area, undefined)]} the button. Pick a side if it covers words on the flyer.`
                        : cta.hint === "off"
                          ? "No label, just the glowing outline."
                          : "Check the preview: it shouldn't cover words on the flyer."}
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          <div>
            <button type="button" onClick={() => setMore((m) => !m)} className="flex items-center gap-1 text-[11px] text-gray-500 hover:text-white">
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${more ? "rotate-180" : ""}`} /> More
              {!more && (slide.caption ? " · has a line under it" : "")}
            </button>
            {more && (
              <div className="space-y-3 mt-3">
                <div>
                  <label className={labelCls}>Line under the flyer (optional)</label>
                  <input value={slide.caption} onChange={(e) => onChange((s) => ({ ...s, caption: e.target.value }))} maxLength={200} className={inputCls} />
                </div>
                {cta.kind !== "none" && cta.placement === "area" && (
                  <div>
                    <label className={labelCls}>What the button does (read out to blind visitors)</label>
                    <input value={cta.label} onChange={(e) => setCta({ label: e.target.value })} maxLength={60} placeholder="e.g. Request your Yousend card" className={inputCls} />
                  </div>
                )}
                <div>
                  <label className={labelCls}>The flyer&apos;s words (read out to blind visitors)</label>
                  <textarea value={slide.alt} onChange={(e) => onChange((s) => ({ ...s, alt: e.target.value }))} rows={3} maxLength={600} className={inputCls} />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {marking && slide.image && (
        <MarkButtonDialog
          image={slide.image}
          area={cta.area}
          accent={accent}
          onClose={() => setMarking(false)}
          onDone={(area) => {
            setCta({ area });
            setMarking(false);
          }}
        />
      )}
    </div>
  );
}

/** Big flyer to drag a box over its printed button. */
function MarkButtonDialog({ image, area, accent, onClose, onDone }: { image: string; area?: PopupArea; accent: string; onClose: () => void; onDone: (a: PopupArea) => void }) {
  const [value, setValue] = useState<PopupArea | undefined>(area);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const ok = !!value && value.width >= 2 && value.height >= 2;
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/85 p-4" role="dialog" aria-modal="true" aria-label="Mark the button">
      <div className="bg-[#0a0a0a] border border-white/10 rounded-2xl overflow-hidden max-w-3xl w-full">
        <div className="flex items-center justify-between px-5 py-3 border-b border-white/8">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-white">Mark the button</p>
            <p className="text-[11px] text-gray-500 mt-0.5">Drag a box over the button printed on the flyer. Tapping inside the box does the action.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-500 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 flex justify-center bg-black/40">
          <AreaPicker image={image} area={value} accent={accent} onChange={setValue} />
        </div>
        <div className="flex gap-2 px-5 py-3 border-t border-white/8 items-center">
          <button type="button" onClick={() => setValue({ left: 0, top: 0, width: 100, height: 100 })} className={chipCls(false)}>
            Whole flyer
          </button>
          <div className="ml-auto flex gap-2">
            <button type="button" onClick={onClose} className={ghostBtn}>
              Cancel
            </button>
            <button type="button" disabled={!ok} onClick={() => value && onDone(value)} className="px-4 py-2 rounded-lg bg-[#FFFF00] text-black text-xs font-bold uppercase tracking-widest disabled:opacity-40">
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The flyer, with the clickable area drawn by dragging (stored as % of the image). */
function AreaPicker({ image, area, accent, onChange }: { image: string; area?: PopupArea; accent: string; onChange: (a: PopupArea) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x: number; y: number } | null>(null);
  const point = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    const clamp = (v: number) => Math.min(100, Math.max(0, v));
    return { x: clamp(((e.clientX - r.left) / r.width) * 100), y: clamp(((e.clientY - r.top) / r.height) * 100) };
  };
  const dragRect = drag
    ? { left: Math.min(drag.x0, drag.x), top: Math.min(drag.y0, drag.y), width: Math.abs(drag.x - drag.x0), height: Math.abs(drag.y - drag.y0) }
    : null;
  // A tap without dragging keeps the box that's there
  const drawing = !!dragRect && (dragRect.width >= 1 || dragRect.height >= 1);
  const rect = drawing ? dragRect : area;
  return (
    <div
      ref={box}
      className="relative inline-block rounded-lg overflow-hidden border border-white/10 cursor-crosshair select-none touch-none"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const p = point(e);
        setDrag({ x0: p.x, y0: p.y, x: p.x, y: p.y });
      }}
      onPointerMove={(e) => {
        if (!drag) return;
        const p = point(e);
        setDrag({ ...drag, x: p.x, y: p.y });
      }}
      onPointerUp={() => {
        if (drawing && dragRect && dragRect.width >= 1 && dragRect.height >= 1) {
          const r1 = (v: number) => Math.round(v * 10) / 10;
          onChange({ left: r1(dragRect.left), top: r1(dragRect.top), width: r1(dragRect.width), height: r1(dragRect.height) });
        }
        setDrag(null);
      }}
      onPointerCancel={() => setDrag(null)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={image} alt="" draggable={false} className="block w-auto h-auto max-w-full max-h-[65vh] pointer-events-none" />
      {rect && <AreaOutline area={rect} accent={accent} />}
    </div>
  );
}
