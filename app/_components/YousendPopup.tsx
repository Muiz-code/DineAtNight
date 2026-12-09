"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { track } from "@vercel/analytics";
import { YOUSEND_URL } from "@/lib/constants";
import { useScrollLock } from "@/lib/useScrollLock";

/** Shown once per browser session, on the event page only. */
const SESSION_KEY = "dan_yousend_seen";
/** Opens as soon as the first flyer is downloaded, but never before this */
const MIN_DELAY_MS = 400;
const SLIDE_MS = 7000;
const YS_CYAN = "#00C2FF";

const SLIDES = [
  {
    id: "free",
    src: "/partners/yousend/free-ticket.webp",
    alt:
      "Get a free Dine at Night ticket. Be among the first. Request your Yousend Naira card to get a free ticket. " +
      "How to claim: 1. Download Yousend and sign up with code DINE26. 2. Get verified and fund your wallet. " +
      "3. Request your Yousend Naira card. 4. Come back here to claim your free ticket. Limited to the first 40 qualifying users.",
    /** White band "REQUEST YOUR YOUSEND NAIRA CARD" → Yousend link */
    hotspot: { label: "Request your Yousend Naira card", left: 0, top: 86.4, width: 100, height: 13.6, radius: "0" },
  },
  {
    id: "pay",
    src: "/partners/yousend/pay-with-yousend.webp",
    alt:
      "Buying from the diaspora? Pay with Yousend. Enjoy a seamless way to pay for your Dine at Night experience from abroad. " +
      "How to pay: 1. Download Yousend and create an account. 2. Sign up with code DINE26. 3. Get verified and fund your wallet. " +
      "4. Select Pay with Yousend at checkout. 5. Complete your payment securely.",
    /** "ENJOY DINE AT NIGHT!" → checkout with Pay with Yousend picked */
    hotspot: { label: "Enjoy Dine at Night: buy tickets and pay with Yousend", left: 53, top: 78.3, width: 28.1, height: 5, radius: "0.6%" },
  },
] as const;

export default function YousendPopup({
  suppressed,
  onBuy,
}: {
  /** Don't open (checkout already open, or a door-QR buyer) */
  suppressed: boolean;
  /** Opens ticket checkout with Pay with Yousend picked; omitted when nothing is on sale */
  onBuy?: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const [slide, setSlide] = useState(0);
  const [paused, setPaused] = useState(false);
  useScrollLock(visible);

  useEffect(() => {
    // Buyers at the venue (door QR link) never see it
    if (new URLSearchParams(window.location.search).has("door")) sessionStorage.setItem(SESSION_KEY, "1");
    if (suppressed || sessionStorage.getItem(SESSION_KEY)) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Download both flyers first so the popup opens complete, with no empty box or jump
    const flyers = SLIDES.map((s) => {
      const img = new Image();
      img.src = s.src;
      return img;
    });
    const started = Date.now();
    const open = () => {
      if (cancelled) return;
      timer = setTimeout(() => {
        if (cancelled) return;
        sessionStorage.setItem(SESSION_KEY, "1");
        setVisible(true);
        track("yousend_popup_shown");
      }, Math.max(0, MIN_DELAY_MS - (Date.now() - started)));
    };
    flyers[0].decode().then(open, open); // a failed download still opens (the box shows its colour)
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [suppressed]);

  // Close if checkout opens underneath
  useEffect(() => {
    if (!suppressed) return;
    const t = setTimeout(() => setVisible(false), 0);
    return () => clearTimeout(t);
  }, [suppressed]);

  useEffect(() => {
    if (!visible || paused) return;
    const t = setTimeout(() => setSlide((s) => (s + 1) % SLIDES.length), SLIDE_MS);
    return () => clearTimeout(t);
  }, [visible, paused, slide]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setVisible(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible]);

  const current = SLIDES[slide];
  const go = (d: number) => setSlide((s) => (s + d + SLIDES.length) % SLIDES.length);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          className="fixed inset-0 z-[190] flex items-center justify-center px-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={(e) => e.target === e.currentTarget && setVisible(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Pay with Yousend"
        >
          <div className="absolute inset-0 bg-black/85" onClick={() => setVisible(false)} />
          <motion.div
            className="relative rounded-2xl overflow-hidden border bg-[#04161c]"
            style={{
              width: "min(94vw, 600px, calc(100svh - 150px))",
              borderColor: `${YS_CYAN}40`,
              boxShadow: `0 0 60px ${YS_CYAN}22`,
            }}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.25, ease: "easeOut" }}
            onMouseEnter={() => setPaused(true)}
            onMouseLeave={() => setPaused(false)}
            onFocus={() => setPaused(true)}
            onBlur={() => setPaused(false)}
          >
            <button
              type="button"
              onClick={() => setVisible(false)}
              aria-label="Close"
              className="absolute top-3 right-3 z-10 w-9 h-9 rounded-full bg-black/60 border border-white/15 flex items-center justify-center text-white hover:bg-black/80"
            >
              <X className="w-4 h-4" />
            </button>

            {/* Flyers (square), swipe or tap the arrows */}
            <div className="relative aspect-square bg-[#005066] touch-pan-y">
              <AnimatePresence initial={false} mode="popLayout">
                <motion.img
                  key={current.id}
                  src={current.src}
                  alt={current.alt}
                  width={1080}
                  height={1080}
                  className="absolute inset-0 w-full h-full object-cover select-none"
                  draggable={false}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.35 }}
                  drag="x"
                  dragConstraints={{ left: 0, right: 0 }}
                  dragElastic={0.2}
                  onDragEnd={(_, info) => {
                    if (info.offset.x < -50) go(1);
                    else if (info.offset.x > 50) go(-1);
                  }}
                />
              </AnimatePresence>
              <Hotspot
                key={current.id}
                spot={current.hotspot}
                href={current.id === "free" ? YOUSEND_URL : !onBuy ? YOUSEND_URL : undefined}
                onClick={() => {
                  track("yousend_click", { from: "popup", slide: current.id });
                  if (current.id === "pay" && onBuy) {
                    setVisible(false);
                    onBuy();
                  }
                }}
              />
            </div>

            <div className="px-4 py-3 space-y-2">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => go(-1)}
                  aria-label="Previous"
                  className="w-8 h-8 rounded-full border border-white/15 flex items-center justify-center text-gray-300 hover:text-white hover:border-white/35"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
              <div className="flex justify-center gap-1.5" role="tablist" aria-label="Yousend offers">
                {SLIDES.map((s, i) => (
                  <button
                    key={s.id}
                    type="button"
                    role="tab"
                    aria-selected={i === slide}
                    aria-label={s.id === "pay" ? "Pay with Yousend" : "Free ticket offer"}
                    onClick={() => setSlide(i)}
                    className="h-1.5 rounded-full transition-all"
                    style={{ width: i === slide ? 22 : 8, background: i === slide ? YS_CYAN : "rgba(255,255,255,0.25)" }}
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

              <p className="text-center text-xs text-gray-300 min-h-[2rem]">
                {current.id === "free" ? (
                  <>Got a free-ticket code from Yousend? Enter it under <span className="text-white font-semibold">Have a code?</span> at checkout.</>
                ) : (
                  <>Paying from abroad? Choose <span className="text-white font-semibold">Pay with Yousend</span> at checkout.</>
                )}
              </p>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

type Spot = (typeof SLIDES)[number]["hotspot"];

/** A real button laid exactly over the button printed on the flyer. */
function Hotspot({ spot, href, onClick }: { spot: Spot; href?: string; onClick: () => void }) {
  const cls =
    "absolute z-[5] block cursor-pointer transition-[background-color,box-shadow] duration-200 " +
    "hover:bg-white/15 hover:shadow-[0_0_0_2px_#00C2FF,0_0_24px_rgba(0,194,255,0.55)] " +
    "focus-visible:outline-none focus-visible:shadow-[0_0_0_3px_#00C2FF] active:bg-white/25";
  const style = {
    left: `${spot.left}%`,
    top: `${spot.top}%`,
    width: `${spot.width}%`,
    height: `${spot.height}%`,
    borderRadius: spot.radius,
  };
  if (href) {
    return <a href={href} target="_blank" rel="noopener noreferrer" aria-label={spot.label} title={spot.label} onClick={onClick} className={cls} style={style} />;
  }
  return <button type="button" aria-label={spot.label} title={spot.label} onClick={onClick} className={cls} style={style} />;
}
