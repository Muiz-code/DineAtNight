"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUp, Eye, ExternalLink, Megaphone, Pause, Play, Plus, Trash2 } from "lucide-react";
import ImageUpload from "@/app/_components/ImageUpload";
import PopupView, { loadPopupImages } from "@/app/_components/PopupView";
import { logAdminAction } from "@/lib/adminLog";
import { adminFetch } from "@/lib/adminSessionClient";
import { endOfLagosDay } from "@/lib/coupons";
import {
  clickRate,
  DEFAULT_POPUP_ACCENT,
  MAX_POPUP_SLIDES,
  POPUP_LINK_SHORTCUTS,
  POPUP_PAGES,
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
  "w-full px-4 py-2.5 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700";
const labelCls = "block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5";
const chipCls = (on: boolean) =>
  `px-3 py-1.5 rounded-lg border text-xs font-bold transition-all ${on ? "border-[#FFFF00] bg-[#FFFF00]/10 text-[#FFFF00]" : "border-white/10 text-gray-400 hover:border-white/25"}`;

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
const dateLabel = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric" });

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

export default function PopupsPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  /** null = the list; "new" or an id = the editor */
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState<{ popup: PublicPopup; aspects: number[] } | null>(null);
  const [now, setNow] = useState(() => Date.now());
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
    window.scrollTo({ top: 0 });
  };

  const setSlide = (i: number, change: (s: PopupSlide) => PopupSlide) =>
    setDraft((d) => ({ ...d, slides: d.slides.map((s, k) => (k === i ? change(s) : s)) }));
  const moveSlide = (i: number, d: number) =>
    setDraft((dr) => {
      const slides = [...dr.slides];
      const j = i + d;
      if (j < 0 || j >= slides.length) return dr;
      [slides[i], slides[j]] = [slides[j], slides[i]];
      return { ...dr, slides };
    });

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

  const remove = async () => {
    if (!current) return;
    const ok = await confirm({
      title: `Delete "${current.name}"?`,
      message: "It comes off the site straight away, and its view and click counts are deleted too. This can't be undone.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await adminFetch(`/api/admin/popups/${encodeURIComponent(current.id)}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "Couldn't delete the pop-up. Please try again.");
        return;
      }
      await logAdminAction("DELETE_POPUP", `Deleted pop-up "${current.name}"`, { type: "popup", id: current.id, name: current.name });
      toast.success("Pop-up deleted");
      setEditing(null);
      await load();
    } catch (err) {
      console.error("[admin/popups] delete failed:", err);
      toast.error("Network error. Please check your connection and try again.");
    }
  };

  /** Preview what's in the form now (saved or not) */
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
    return (
      <div className="space-y-6">
        {dialog}
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold text-white">Pop-ups</h1>
            <p className="text-gray-500 text-sm mt-1">
              Flyers that pop up on the site, like the Yousend offer. Each counts its views and clicks. New pop-ups start as drafts, so you can preview them first.
            </p>
          </div>
          <button
            onClick={() => openEditor(null)}
            className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#FFFF00] text-black text-xs font-bold uppercase tracking-widest"
          >
            <Plus className="w-4 h-4" /> New pop-up
          </button>
        </div>
        {loading ? (
          <p className="text-gray-500 text-sm">Loading…</p>
        ) : loadError ? (
          <p className="text-[#FF3333] text-sm">{loadError}</p>
        ) : rows.length === 0 ? (
          <div className="rounded-xl border border-white/8 p-10 text-center space-y-2">
            <Megaphone className="w-8 h-8 text-gray-600 mx-auto" />
            <p className="text-gray-400 text-sm">No pop-ups yet.</p>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {rows.map((r) => {
              const status = popupStatusLabel(r, now);
              return (
                <button key={r.id} onClick={() => openEditor(r)} className="text-left rounded-xl border border-white/8 hover:border-white/20 overflow-hidden transition-all">
                  <div className="flex gap-3 p-4">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {r.slides[0]?.image && <img src={r.slides[0].image} alt="" className="w-16 h-16 rounded-lg object-cover flex-shrink-0" />}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full" style={{ background: STATUS_COLORS[status] }} />
                        <span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: STATUS_COLORS[status] }}>
                          {status}
                        </span>
                      </div>
                      <p className="text-white font-bold truncate mt-1">{r.name}</p>
                      <p className="text-gray-500 text-xs truncate">
                        {r.pages.map((k) => POPUP_PAGES.find((p) => p.key === k)?.label ?? k).join(", ")} · {r.slides.length} flyer{r.slides.length === 1 ? "" : "s"}
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 border-t border-white/5 text-center">
                    {[
                      { label: "Views", value: r.stats.views.toLocaleString() },
                      { label: "Clicks", value: totalClicks(r.stats).toLocaleString() },
                      { label: "Click rate", value: clickRate(r.stats) },
                    ].map((s) => (
                      <div key={s.label} className="py-2.5">
                        <p className="text-white font-bold text-sm">{s.value}</p>
                        <p className="text-[10px] text-gray-500 uppercase tracking-widest">{s.label}</p>
                      </div>
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // ── Editor ──
  const status = current ? popupStatusLabel(current, now) : "Draft";
  const isLive = current?.status === "live";
  return (
    <div className="space-y-6 max-w-4xl">
      {dialog}
      <button onClick={() => setEditing(null)} className="flex items-center gap-2 text-gray-400 hover:text-white text-xs font-bold uppercase tracking-widest">
        <ArrowLeft className="w-4 h-4" /> All pop-ups
      </button>

      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-white">{current ? current.name : "New pop-up"}</h1>
          <p className="text-xs mt-1 font-bold uppercase tracking-widest" style={{ color: STATUS_COLORS[status] }}>
            {status}
            {current?.status === "live" && current.endsAt ? ` · until ${dateLabel(current.endsAt)}` : ""}
            {status === "Scheduled" && current?.startsAt ? ` · from ${dateLabel(current.startsAt)}` : ""}
          </p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <button onClick={preview} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-white/30">
            <Eye className="w-3.5 h-3.5" /> Preview
          </button>
          <button
            onClick={previewOnSite}
            disabled={saving}
            title="Saves, then opens the page with this pop-up. Only admins see it there."
            className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-white/30 disabled:opacity-40"
          >
            <ExternalLink className="w-3.5 h-3.5" /> Preview on site
          </button>
        </div>
      </div>

      {/* Counts */}
      {current && (
        <div className="rounded-xl border border-white/8 p-4 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: "Views", value: current.stats.views.toLocaleString() },
              { label: "Clicks", value: totalClicks(current.stats).toLocaleString() },
              { label: "Click rate", value: clickRate(current.stats) },
              { label: "Closed", value: current.stats.closes.toLocaleString() },
            ].map((s) => (
              <div key={s.label}>
                <p className="text-[10px] text-gray-500 uppercase tracking-widest">{s.label}</p>
                <p className="text-2xl font-bold text-white mt-1">{s.value}</p>
              </div>
            ))}
          </div>
          {current.slides.length > 1 && (
            <div className="flex gap-3 flex-wrap border-t border-white/5 pt-3">
              {current.slides.map((s, i) => (
                <div key={i} className="flex items-center gap-2 text-xs text-gray-400">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={s.image} alt="" className="w-8 h-8 rounded object-cover" />
                  Flyer {i + 1}: <span className="text-white font-bold">{(current.stats.clicks[String(i)] ?? 0).toLocaleString()}</span> clicks
                </div>
              ))}
            </div>
          )}
          <p className="text-[11px] text-gray-600">A view is counted once per visitor visit. Previews aren&apos;t counted.</p>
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
        <div className="grid sm:grid-cols-3 gap-4">
          <div>
            <label className={labelCls}>From (optional)</label>
            <input type="date" value={draft.startDate} onChange={(e) => setDraft({ ...draft, startDate: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Until (optional)</label>
            <input type="date" value={draft.endDate} onChange={(e) => setDraft({ ...draft, endDate: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Colour</label>
            <div className="flex items-center gap-2">
              <input type="color" value={draft.accent} onChange={(e) => setDraft({ ...draft, accent: e.target.value.toUpperCase() })} className="w-11 h-10 rounded-lg bg-transparent border border-white/10 cursor-pointer" />
              <span className="text-gray-400 text-xs font-mono">{draft.accent}</span>
            </div>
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
          onChange={(change) => setSlide(i, change)}
          onMove={(d) => moveSlide(i, d)}
          onRemove={() => setDraft((d) => ({ ...d, slides: d.slides.filter((_, k) => k !== i) }))}
        />
      ))}
      {draft.slides.length < MAX_POPUP_SLIDES && (
        <button
          onClick={() => setDraft((d) => ({ ...d, slides: [...d.slides, newSlide()] }))}
          className="w-full flex items-center justify-center gap-2 py-3 rounded-xl border border-dashed border-white/15 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-white/30 hover:text-white"
        >
          <Plus className="w-4 h-4" /> Add another flyer
        </button>
      )}

      {/* Save / live */}
      <div className="sticky bottom-0 -mx-4 px-4 py-3 bg-[#050505]/95 border-t border-white/8 flex gap-2 flex-wrap items-center">
        <button
          onClick={() => save()}
          disabled={saving || !dirty}
          className="px-4 py-2.5 rounded-lg border border-white/15 text-white text-xs font-bold uppercase tracking-widest hover:border-white/30 disabled:opacity-40"
        >
          {saving ? "Saving…" : current ? "Save changes" : "Save as draft"}
        </button>
        {!isLive ? (
          <button
            onClick={async () => {
              const ok = await confirm({
                title: "Put this pop-up live?",
                message: `Visitors on ${draft.pages.map((k) => POPUP_PAGES.find((p) => p.key === k)?.label).join(", ")} will see it${draft.startDate ? ` from ${draft.startDate}` : ""}, once per visit. Preview it first if you haven't.`,
                confirmLabel: "Go live",
              });
              if (ok) await save("live");
            }}
            disabled={saving}
            className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#00FF41] text-black text-xs font-bold uppercase tracking-widest disabled:opacity-40"
          >
            <Play className="w-3.5 h-3.5" /> {dirty ? "Save & go live" : "Go live"}
          </button>
        ) : (
          <button
            onClick={() => save("paused")}
            disabled={saving}
            className="flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[#FF9F1C]/50 text-[#FF9F1C] text-xs font-bold uppercase tracking-widest disabled:opacity-40"
          >
            <Pause className="w-3.5 h-3.5" /> Pause
          </button>
        )}
        {dirty && current && <span className="text-[11px] text-[#FFFF00]">Unsaved changes{isLive ? " (visitors see the saved version)" : ""}</span>}
        {current && (
          <button onClick={remove} className="ml-auto flex items-center gap-2 px-3 py-2.5 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FF3333]/50 hover:text-[#FF3333]">
            <Trash2 className="w-3.5 h-3.5" /> Delete
          </button>
        )}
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
  for (const [i, s] of d.slides.entries()) {
    const n = i + 1;
    if (!s.image) return `Flyer ${n}: upload an image.`;
    if (s.cta.kind === "link" && !/^https:\/\/\S+$/i.test(s.cta.url ?? "") && !/^\/\S*$/.test(s.cta.url ?? "")) return `Flyer ${n}: enter the full link, starting with https://`;
    if (s.cta.kind !== "none" && s.cta.placement === "button" && !s.cta.label.trim()) return `Flyer ${n}: give the button some text.`;
    if (s.cta.kind !== "none" && s.cta.placement === "area" && (!s.cta.area || s.cta.area.width < 2 || s.cta.area.height < 2)) return `Flyer ${n}: draw the clickable area on the flyer.`;
  }
  return null;
}

function SlideEditor({
  index,
  count,
  slide,
  accent,
  onChange,
  onMove,
  onRemove,
}: {
  index: number;
  count: number;
  slide: PopupSlide;
  accent: string;
  onChange: (change: (s: PopupSlide) => PopupSlide) => void;
  onMove: (d: number) => void;
  onRemove: () => void;
}) {
  const cta = slide.cta;
  const setCta = (c: Partial<PopupSlide["cta"]>) => onChange((s) => ({ ...s, cta: { ...s.cta, ...c } }));
  return (
    <div className="rounded-xl border border-white/8 p-4 space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-[10px] text-[#FFFF00] uppercase tracking-widest font-bold">Flyer {index + 1}</p>
        <div className="flex gap-1">
          <button onClick={() => onMove(-1)} disabled={index === 0} aria-label="Move up" className="w-8 h-8 rounded-lg border border-white/10 flex items-center justify-center text-gray-400 hover:text-white disabled:opacity-30">
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button onClick={() => onMove(1)} disabled={index === count - 1} aria-label="Move down" className="w-8 h-8 rounded-lg border border-white/10 flex items-center justify-center text-gray-400 hover:text-white disabled:opacity-30">
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
          {count > 1 && (
            <button onClick={onRemove} aria-label="Remove flyer" className="w-8 h-8 rounded-lg border border-white/10 flex items-center justify-center text-gray-400 hover:text-[#FF3333]">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <div className="space-y-2">
          {cta.kind !== "none" && cta.placement === "area" && slide.image ? (
            <AreaPicker image={slide.image} area={cta.area} accent={accent} onChange={(area) => setCta({ area })} />
          ) : (
            <ImageUpload value={slide.image} onChange={(image) => onChange((s) => ({ ...s, image }))} folder="events/popups" noCrop hint="The flyer, any shape. Big images are shrunk on upload." />
          )}
          {cta.kind !== "none" && cta.placement === "area" && slide.image && (
            <div className="flex gap-2 flex-wrap">
              <button onClick={() => setCta({ area: { left: 0, top: 0, width: 100, height: 100 } })} className={chipCls(false)}>
                Whole flyer
              </button>
              <button onClick={() => onChange((s) => ({ ...s, image: "" }))} className={chipCls(false)}>
                Change image
              </button>
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div>
            <p className={labelCls}>Button</p>
            <div className="flex gap-2 flex-wrap">
              {(
                [
                  { kind: "link", label: "Open a link" },
                  { kind: "checkout", label: "Open ticket checkout" },
                  { kind: "none", label: "No button" },
                ] as const
              ).map((o) => (
                <button key={o.kind} type="button" onClick={() => setCta({ kind: o.kind })} className={chipCls(cta.kind === o.kind)}>
                  {o.label}
                </button>
              ))}
            </div>
          </div>

          {cta.kind === "link" && (
            <div className="space-y-2">
              <label className={labelCls}>Link (Instagram, WhatsApp, a partner&apos;s site…)</label>
              <input value={cta.url ?? ""} onChange={(e) => setCta({ url: e.target.value.trim() })} placeholder="https://" className={inputCls} />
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
              Open checkout with &quot;Pay with Yousend&quot; picked
            </label>
          )}

          {cta.kind !== "none" && (
            <>
              <div>
                <p className={labelCls}>Where</p>
                <div className="flex gap-2 flex-wrap">
                  <button type="button" onClick={() => setCta({ placement: "button" })} className={chipCls(cta.placement === "button")}>
                    Button under the flyer
                  </button>
                  <button type="button" onClick={() => setCta({ placement: "area" })} disabled={!slide.image} className={`${chipCls(cta.placement === "area")} disabled:opacity-40`}>
                    Over the flyer&apos;s own button
                  </button>
                </div>
                {cta.placement === "area" && (
                  <p className="text-[11px] text-gray-500 mt-1.5">Drag on the flyer to draw the clickable area over its printed button.</p>
                )}
              </div>
              <div>
                <label className={labelCls}>{cta.placement === "button" ? "Button text" : "What the area does (for screen readers)"}</label>
                <input
                  value={cta.label}
                  onChange={(e) => setCta({ label: e.target.value })}
                  placeholder={cta.kind === "checkout" ? "Buy tickets" : "Follow us on Instagram"}
                  maxLength={60}
                  className={inputCls}
                />
              </div>
            </>
          )}

          <div>
            <label className={labelCls}>Line under the flyer (optional)</label>
            <input value={slide.caption} onChange={(e) => onChange((s) => ({ ...s, caption: e.target.value }))} maxLength={200} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>The flyer&apos;s text (for screen readers)</label>
            <textarea value={slide.alt} onChange={(e) => onChange((s) => ({ ...s, alt: e.target.value }))} rows={2} maxLength={600} className={inputCls} />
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
  const rect = drag
    ? { left: Math.min(drag.x0, drag.x), top: Math.min(drag.y0, drag.y), width: Math.abs(drag.x - drag.x0), height: Math.abs(drag.y - drag.y0) }
    : area;
  return (
    <div
      ref={box}
      className="relative rounded-lg overflow-hidden border border-white/10 cursor-crosshair select-none touch-none"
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
        if (drag && rect && rect.width >= 1 && rect.height >= 1) {
          const r1 = (v: number) => Math.round(v * 10) / 10;
          onChange({ left: r1(rect.left), top: r1(rect.top), width: r1(rect.width), height: r1(rect.height) });
        }
        setDrag(null);
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={image} alt="" draggable={false} className="block w-full h-auto pointer-events-none" />
      {rect && (
        <span
          className="absolute pointer-events-none"
          style={{
            left: `${rect.left}%`,
            top: `${rect.top}%`,
            width: `${rect.width}%`,
            height: `${rect.height}%`,
            border: `2px dashed ${accent}`,
            background: `${accent}33`,
            borderRadius: 6,
          }}
        />
      )}
    </div>
  );
}
