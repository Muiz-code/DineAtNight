"use client";

/**
 * Sponsor logo editor (Events → Edit → Extras → a sponsor's wand button):
 * remove a logo's background (lib/removeBackground.ts), trim its empty edges,
 * choose the tile behind it and how big it sits. The preview is the site's
 * own tile (SponsorTile), so what you see is what goes live.
 */
import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Eraser, Loader2, RotateCcw, Wand2, X } from "lucide-react";
import type { DanSponsor } from "@/lib/firestore";
import { SponsorTile, logoScaleOf } from "@/app/_components/SponsorStrip";
import { removeBackground, type RemoveMode } from "@/lib/removeBackground";
import { adminFetch } from "@/lib/adminSessionClient";

const WORK_MAX_SIDE = 1200;

/** The logo's pixels on a canvas, scaled down if huge. */
async function loadPixels(url: string): Promise<ImageData> {
  // Same-site, data: and blob: images can be read directly; storage links go through the admin proxy (no CORS)
  const direct = url.startsWith("/") || url.startsWith("data:") || url.startsWith("blob:") || url.startsWith(window.location.origin);
  const res = direct
    ? await fetch(url, { cache: "no-store" })
    : await adminFetch(`/api/admin/logo-source?url=${encodeURIComponent(url)}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`logo fetch ${res.status}`);
  const blob = await res.blob();
  const svg = blob.type.includes("svg") || /\.svg(\?|$)/i.test(url);
  const img = await decodeImage(svg ? new Blob([blob], { type: "image/svg+xml" }) : blob, svg);
  // Vector logos are drawn at full working size; photos only ever shrink
  const k = svg ? WORK_MAX_SIDE / Math.max(img.width, img.height) : Math.min(1, WORK_MAX_SIDE / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * k));
  const h = Math.max(1, Math.round(img.height * k));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img.source, 0, 0, w, h);
  img.done();
  return ctx.getImageData(0, 0, w, h);
}

/**
 * Decodes an image. createImageBitmap is fastest but can't read SVG files
 * (some sponsors upload SVG logos), so those, and anything else it refuses,
 * go through an <img> element instead.
 */
async function decodeImage(
  blob: Blob,
  svg: boolean,
): Promise<{ source: CanvasImageSource; width: number; height: number; done: () => void }> {
  if (!svg) {
    try {
      const bitmap = await createImageBitmap(blob);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, done: () => bitmap.close() };
    } catch (err) {
      console.warn("[LogoEditor] createImageBitmap failed, trying <img>:", err);
    }
  }
  const src = URL.createObjectURL(blob);
  const el = new Image();
  el.src = src;
  try {
    await el.decode();
  } catch (err) {
    URL.revokeObjectURL(src);
    throw err;
  }
  // An SVG with only a viewBox can report 0×0; fall back to a 2:1 logo shape
  const width = el.naturalWidth || 600;
  const height = el.naturalHeight || 300;
  return { source: el, width, height, done: () => URL.revokeObjectURL(src) };
}

function toCanvas(px: { data: Uint8ClampedArray; width: number; height: number }): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = px.width;
  canvas.height = px.height;
  canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(px.data), px.width, px.height), 0, 0);
  return canvas;
}

type Props = {
  sponsor: DanSponsor;
  /** Uploads the edited PNG and gives back its URL. */
  upload: (png: Blob) => Promise<string>;
  onSave: (sponsor: DanSponsor) => void;
  onClose: () => void;
};

export default function LogoEditor({ sponsor, upload, onSave, onClose }: Props) {
  const [bg, setBg] = useState<"dark" | "light">(sponsor.logoBg === "light" ? "light" : "dark");
  const [scale, setScale] = useState(Math.round(logoScaleOf(sponsor) * 100));
  const [source, setSource] = useState<ImageData | null>(null);
  const [loadingSource, setLoadingSource] = useState(false);
  const [removing, setRemoving] = useState(false); // background removal switched on
  const [mode, setMode] = useState<RemoveMode>("everywhere");
  const [tolerance, setTolerance] = useState(18);
  const [edited, setEdited] = useState<{ url: string; canvas: HTMLCanvasElement; bg: [number, number, number] | null } | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !saving && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  // Re-run the removal (briefly debounced) whenever its settings change
  useEffect(() => {
    if (!removing || !source) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const result = removeBackground(source, { mode, tolerance });
      const canvas = toCanvas(result);
      setEdited({ url: canvas.toDataURL("image/png"), canvas, bg: result.background });
    }, 120);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [removing, source, mode, tolerance]);

  const startRemoving = async () => {
    setError("");
    if (!source) {
      setLoadingSource(true);
      try {
        setSource(await loadPixels(sponsor.logoUrl));
      } catch (err) {
        console.error("[logo editor] couldn't load the logo:", err);
        setError("The logo couldn't be opened for editing. Please try again, or upload it again.");
        return;
      } finally {
        setLoadingSource(false);
      }
    }
    setRemoving(true);
  };

  const undo = () => {
    setRemoving(false);
    setEdited(null);
  };

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      let logoUrl = sponsor.logoUrl;
      if (removing && edited) {
        const png = await new Promise<Blob>((resolve, reject) =>
          edited.canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png"),
        );
        logoUrl = await upload(png);
      }
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { logoBg, logoScale, ...rest } = sponsor;
      onSave({
        ...rest,
        logoUrl,
        ...(bg === "light" ? { logoBg: "light" as const } : {}),
        ...(scale !== 100 ? { logoScale: scale } : {}),
      });
    } catch (err) {
      console.error("[logo editor] save failed:", err);
      setError("The edited logo couldn't be saved. Please try again.");
      setSaving(false);
    }
  };

  const preview: DanSponsor = {
    ...sponsor,
    logoUrl: removing && edited ? edited.url : sponsor.logoUrl,
    logoBg: bg === "light" ? "light" : undefined,
    logoScale: scale,
  };
  const swatch = edited?.bg ? `rgb(${edited.bg.join(",")})` : null;

  return (
    <motion.div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      role="dialog"
      aria-modal="true"
      aria-label={`Edit logo for ${sponsor.name || "sponsor"}`}
    >
      <div className="absolute inset-0 bg-black/85 backdrop-blur-sm" onClick={() => !saving && onClose()} />
      <motion.div
        className="relative w-full sm:max-w-lg bg-[#070707] border border-[#FFFF00]/20 sm:rounded-2xl rounded-t-3xl p-6 space-y-5 max-h-[94svh] overflow-y-auto"
        initial={{ y: 30, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 30, opacity: 0 }}
      >
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#FFFF00]/10 text-[#FFFF00] flex items-center justify-center flex-shrink-0">
            <Wand2 className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-white font-bold">Edit logo</h2>
            <p className="text-gray-500 text-xs mt-0.5 truncate">{sponsor.name || "Sponsor"}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close"
            className="w-9 h-9 rounded-full border border-white/10 flex items-center justify-center text-gray-400 hover:text-white flex-shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Live preview: the site's own tile */}
        <div className="rounded-2xl bg-black border border-white/[0.06] py-8 flex items-center justify-center">
          <SponsorTile sp={preview} />
        </div>

        {/* Tile background */}
        <div className="space-y-2">
          <p className="text-[11px] uppercase tracking-widest text-gray-400">Tile background</p>
          <div className="grid grid-cols-2 gap-2">
            {(["dark", "light"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={bg === v}
                onClick={() => setBg(v)}
                className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border text-sm transition-colors ${
                  bg === v ? "border-[#FFFF00]/60 bg-[#FFFF00]/[0.06] text-white" : "border-white/10 text-gray-400 hover:text-white"
                }`}
              >
                <span className={`w-5 h-5 rounded-md ${v === "light" ? "bg-[#f4f4ef]" : "bg-[#0d0d0d] border border-white/20"}`} />
                {v === "light" ? "Light" : "Dark"}
              </button>
            ))}
          </div>
        </div>

        {/* Size */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="logo-size" className="text-[11px] uppercase tracking-widest text-gray-400">
              Logo size
            </label>
            <span className="text-xs text-white tabular-nums">{scale}%</span>
          </div>
          <input
            id="logo-size"
            type="range"
            min={50}
            max={150}
            step={5}
            value={scale}
            onChange={(e) => setScale(Number(e.target.value))}
            className="w-full accent-[#FFFF00]"
          />
          <div className="flex justify-between text-[10px] text-gray-600">
            <span>Smaller</span>
            <button type="button" onClick={() => setScale(100)} className="hover:text-white">
              Reset
            </button>
            <span>Bigger</span>
          </div>
        </div>

        {/* Background removal */}
        <div className="rounded-xl border border-white/10 p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm text-white font-semibold">Remove background</p>
              <p className="text-[11px] text-gray-500 mt-0.5">
                {removing && swatch ? (
                  <span className="inline-flex items-center gap-1.5">
                    Removing <span className="w-3 h-3 rounded-sm border border-white/30" style={{ background: swatch }} /> and trimming empty edges
                  </span>
                ) : removing && edited && !edited.bg ? (
                  "This logo has no solid background. Its empty edges were trimmed."
                ) : (
                  "For logos uploaded on a white or coloured box."
                )}
              </p>
            </div>
            {removing ? (
              <button
                type="button"
                onClick={undo}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:text-white flex-shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Undo
              </button>
            ) : (
              <button
                type="button"
                onClick={startRemoving}
                disabled={!sponsor.logoUrl || loadingSource}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#FFFF00]/40 text-[#FFFF00] text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00] disabled:opacity-40 flex-shrink-0"
              >
                {loadingSource ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eraser className="w-3.5 h-3.5" />} Remove
              </button>
            )}
          </div>
          {removing && (
            <div className="space-y-3 border-t border-white/5 pt-3">
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ["everywhere", "Everywhere", "Also inside shapes and letters"],
                    ["edges", "Around the logo", "Keeps colour inside shapes"],
                  ] as const
                ).map(([v, label, hint]) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={mode === v}
                    onClick={() => setMode(v)}
                    className={`text-left px-3 py-2 rounded-xl border transition-colors ${
                      mode === v ? "border-[#FFFF00]/60 bg-[#FFFF00]/[0.06]" : "border-white/10 hover:border-white/25"
                    }`}
                  >
                    <span className={`block text-sm ${mode === v ? "text-white" : "text-gray-300"}`}>{label}</span>
                    <span className="block text-[10px] text-gray-500">{hint}</span>
                  </button>
                ))}
              </div>
              <div>
                <div className="flex items-center justify-between">
                  <label htmlFor="logo-tolerance" className="text-[11px] uppercase tracking-widest text-gray-400">
                    How much to remove
                  </label>
                  <span className="text-xs text-white tabular-nums">{tolerance}</span>
                </div>
                <input
                  id="logo-tolerance"
                  type="range"
                  min={2}
                  max={60}
                  value={tolerance}
                  onChange={(e) => setTolerance(Number(e.target.value))}
                  className="w-full accent-[#FFFF00]"
                />
                <p className="text-[10px] text-gray-600">Raise it if a faint box or halo is left. Lower it if parts of the logo disappear.</p>
              </div>
            </div>
          )}
        </div>

        {error && <p className="text-[#FF3333] text-xs">{error}</p>}

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="flex-1 py-3 rounded-full border border-white/15 text-gray-300 text-xs font-bold uppercase tracking-widest hover:text-white"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || (removing && !edited)}
            className="flex-[2] py-3 rounded-full bg-[#FFFF00] text-black text-xs font-bold uppercase tracking-widest disabled:opacity-40 flex items-center justify-center gap-2"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {saving ? "Saving…" : "Use this logo"}
          </button>
        </div>
        <p className="text-[11px] text-gray-600 text-center">
          The original file is kept. Press Save Changes on the event to put it live.
        </p>
      </motion.div>
    </motion.div>
  );
}
