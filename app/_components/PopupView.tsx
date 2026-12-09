"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { ChevronLeft, ChevronRight, Pointer, X } from "lucide-react";
import { useScrollLock } from "@/lib/useScrollLock";
import type { PopupSlide, PublicPopup } from "@/lib/popups";

const SLIDE_MS = 7000;

/**
 * Downloads every flyer and returns each one's width ÷ height, so the pop-up
 * opens complete (no empty box or jump) at the right shape. A flyer that fails
 * to load counts as square.
 */
export async function loadPopupImages(popup: PublicPopup): Promise<number[]> {
  return Promise.all(
    popup.slides.map(async (s) => {
      const img = new Image();
      img.src = s.image;
      try {
        await img.decode();
        return img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1;
      } catch {
        return 1;
      }
    }),
  );
}

/**
 * A site pop-up: flyer slides with a call to action each. Used on the site
 * (SitePopups) and for the admin preview, so the preview is exactly what visitors see.
 */
export default function PopupView({
  popup,
  aspects,
  onClose,
  onCta,
  preview,
}: {
  popup: PublicPopup;
  /** width ÷ height of each flyer (loadPopupImages) */
  aspects: number[];
  onClose: () => void;
  /** A slide's CTA was tapped. Links open by themselves (new tab); checkout is up to the caller. */
  onCta: (slideIndex: number, slide: PopupSlide) => void;
  /** Admin preview: shows a PREVIEW badge */
  preview?: boolean;
}) {
  useScrollLock(true);
  const [slide, setSlide] = useState(0);
  const [paused, setPaused] = useState(false);
  const n = popup.slides.length;
  const accent = popup.accent;

  useEffect(() => {
    if (n < 2 || paused) return;
    const t = setTimeout(() => setSlide((s) => (s + 1) % n), SLIDE_MS);
    return () => clearTimeout(t);
  }, [n, paused, slide]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const i = Math.min(slide, n - 1);
  const current = popup.slides[i];
  const go = (d: number) => setSlide((s) => (s + d + n) % n);
  // One width for every slide, so it fits the screen for the tallest flyer
  const narrowest = Math.min(...aspects.map((a) => (a > 0 ? a : 1)), 10);
  const width = `min(94vw, 600px, calc((100svh - 170px) * ${narrowest.toFixed(4)}))`;
  const aspect = aspects[i] > 0 ? aspects[i] : 1;
  const cta = current.cta;
  const hasButton = cta.kind !== "none" && cta.placement === "button";

  return (
    <motion.div
      className="fixed inset-0 z-[190] flex items-center justify-center px-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      role="dialog"
      aria-modal="true"
      aria-label={current.alt ? current.alt.slice(0, 80) : "Pop-up"}
    >
      <div className="absolute inset-0 bg-black/85" onClick={onClose} />
      <motion.div
        className="relative rounded-2xl overflow-hidden border bg-[#050505]"
        style={{ width, borderColor: `${accent}40`, boxShadow: `0 0 60px ${accent}22` }}
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 8 }}
        transition={{ duration: 0.25, ease: "easeOut" }}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocus={() => setPaused(true)}
        onBlur={() => setPaused(false)}
      >
        {preview && (
          <span className="absolute top-3 left-3 z-10 rounded-full bg-[#FFFF00] px-2.5 py-1 text-[10px] font-black uppercase tracking-widest text-black">
            Preview
          </span>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3 right-3 z-10 w-9 h-9 rounded-full bg-black/60 border border-white/15 flex items-center justify-center text-white hover:bg-black/80"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="relative touch-pan-y" style={{ aspectRatio: aspect }}>
          <AnimatePresence initial={false} mode="popLayout">
            <motion.img
              key={i}
              src={current.image}
              alt={current.alt}
              className="absolute inset-0 w-full h-full object-cover select-none"
              draggable={false}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.35 }}
              drag={n > 1 ? "x" : false}
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={0.2}
              onDragEnd={(_, info) => {
                if (info.offset.x < -50) go(1);
                else if (info.offset.x > 50) go(-1);
              }}
            />
          </AnimatePresence>
          {cta.kind !== "none" && cta.placement === "area" && cta.area && (
            <CtaControl
              key={`area-${i}`}
              slide={current}
              accent={accent}
              hotspot
              onClick={() => onCta(i, current)}
              className="absolute z-[5] block cursor-pointer transition-[background-color,box-shadow] duration-200 hover:bg-white/15 active:bg-white/25  focus-visible:outline-none"
              style={{
                left: `${cta.area.left}%`,
                top: `${cta.area.top}%`,
                width: `${cta.area.width}%`,
                height: `${cta.area.height}%`,
                borderRadius: "6px",
              }}
            />
          )}
        </div>

        {(n > 1 || hasButton || current.caption) && (
          <div className="px-4 py-3 space-y-2.5">
            {hasButton && (
              <CtaControl
                slide={current}
                accent={accent}
                onClick={() => onCta(i, current)}
                className="flex w-full items-center justify-center rounded-full py-3 text-sm font-bold uppercase tracking-widest text-black transition-transform hover:scale-[1.01] active:scale-[0.98]"
                style={{ background: accent }}
              >
                {cta.label}
              </CtaControl>
            )}
            {n > 1 && (
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => go(-1)}
                  aria-label="Previous"
                  className="w-8 h-8 rounded-full border border-white/15 flex items-center justify-center text-gray-300 hover:text-white hover:border-white/35"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="flex justify-center gap-1.5" role="tablist" aria-label="Slides">
                  {popup.slides.map((_, k) => (
                    <button
                      key={k}
                      type="button"
                      role="tab"
                      aria-selected={k === i}
                      aria-label={`Slide ${k + 1}`}
                      onClick={() => setSlide(k)}
                      className="h-1.5 rounded-full transition-all"
                      style={{ width: k === i ? 22 : 8, background: k === i ? accent : "rgba(255,255,255,0.25)" }}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => go(1)}
                  aria-label="Next"
                  className="w-8 h-8 rounded-full border border-white/15 flex items-center justify-center text-gray-300 hover:text-white hover:border-white/35"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
            {current.caption && <p className="text-center text-xs text-gray-300">{current.caption}</p>}
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}

/** The CTA as a link (opens a new tab) or a button (checkout), with its label for screen readers. */
function CtaControl({
  slide,
  accent,
  onClick,
  className,
  style,
  hotspot = false,
  children,
}: {
  slide: PopupSlide;
  accent: string;
  onClick: () => void;
  className: string;
  style: React.CSSProperties;
  /** A tap area marked on the flyer: shows a pulsing outline and a hand so people know it's tappable. */
  hotspot?: boolean;
  children?: React.ReactNode;
}) {
  const still = useReducedMotion();
  const area = slide.cta.area;
  // Where "Click here" goes: beside the area pointing right when there's room on its left (flyers usually have art
  // there, not text), otherwise above it pointing down, or below it pointing up when the area is at the very top.
  const side: "left" | "top" | "bottom" = !area ? "top" : area.left >= 30 ? "left" : area.top >= 12 ? "top" : "bottom";
  const label = slide.cta.label || (slide.cta.kind === "checkout" ? "Buy tickets" : "Open link");
  const ring = `0 0 0 2px ${accent}, 0 0 24px ${accent}88`;
  const common = {
    "aria-label": children ? undefined : label,
    onClick,
    className,
    style,
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => !children && (e.currentTarget.style.boxShadow = ring),
    onMouseLeave: (e: React.MouseEvent<HTMLElement>) => !children && (e.currentTarget.style.boxShadow = ""),
    onFocus: (e: React.FocusEvent<HTMLElement>) => !children && (e.currentTarget.style.boxShadow = ring),
    onBlur: (e: React.FocusEvent<HTMLElement>) => !children && (e.currentTarget.style.boxShadow = ""),
  };
  const content = hotspot ? (
    <>
      <motion.span
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{ borderRadius: "inherit", boxShadow: `0 0 0 2px ${accent}, 0 0 18px ${accent}aa` }}
        initial={{ opacity: 0 }}
        animate={still ? { opacity: 0.8 } : { opacity: [0, 1, 0] }}
        transition={still ? undefined : { duration: 1.8, repeat: Infinity, repeatDelay: 0.4, ease: "easeInOut" }}
      />
      {/* A small "Click here" bubble outside the area whose tail touches its edge and points at it, so it never
          covers the button's text. Dark with an accent outline so it shows even on a button the accent's colour. */}
      <span
        aria-hidden
        className={`pointer-events-none absolute ${
          side === "left"
            ? "right-full top-1/2 -translate-y-1/2 translate-x-[2px]"
            : side === "top"
              ? "bottom-full left-1/2 -translate-x-1/2 translate-y-[2px]"
              : "top-full left-1/2 -translate-x-1/2 -translate-y-[2px]"
        }`}
      >
        <motion.span
          className={`flex items-center ${side === "left" ? "flex-row" : side === "top" ? "flex-col" : "flex-col-reverse"}`}
          animate={still ? undefined : side === "left" ? { x: [0, 3, 0] } : { y: side === "top" ? [0, 3, 0] : [0, -3, 0] }}
          transition={still ? undefined : { duration: 1.4, repeat: Infinity, repeatDelay: 0.3, ease: "easeInOut" }}
        >
          <span
            className="flex items-center gap-1 whitespace-nowrap rounded-full bg-[#0a0a0a] py-1 pl-2 pr-2.5 text-[10px] font-bold uppercase leading-none tracking-wider text-white"
            style={{ border: `1.5px solid ${accent}`, boxShadow: `0 3px 10px rgba(0,0,0,0.5), 0 0 10px ${accent}55` }}
          >
            <Pointer className={`h-3 w-3 ${side === "left" ? "rotate-90" : side === "top" ? "rotate-180" : ""}`} style={{ color: accent }} />
            Click here
          </span>
          {side === "left" ? (
            <svg width="7" height="12" viewBox="0 0 7 12" className="-ml-px">
              <path d="M0.5 0 L6.5 6 L0.5 12" fill="#0a0a0a" stroke={accent} strokeWidth="1.5" strokeLinejoin="round" />
            </svg>
          ) : (
            <svg width="12" height="7" viewBox="0 0 12 7" className={side === "top" ? "-mt-px" : "-mb-px rotate-180"}>
              <path d="M0 0.5 L6 6.5 L12 0.5" fill="#0a0a0a" stroke={accent} strokeWidth="1.5" strokeLinejoin="round" />
            </svg>
          )}
        </motion.span>
      </span>
    </>
  ) : (
    children
  );
  if (slide.cta.kind === "link" && slide.cta.url) {
    const external = /^https:/i.test(slide.cta.url);
    return (
      <a href={slide.cta.url} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})} {...common}>
        {content}
      </a>
    );
  }
  return (
    <button type="button" {...common}>
      {content}
    </button>
  );
}
