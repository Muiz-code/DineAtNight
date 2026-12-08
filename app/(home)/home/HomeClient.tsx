"use client";

import { useEffect, useState, useRef, useMemo, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { galleryLoader } from "@/lib/galleryImages";
import Link from "next/link";
import { Images, heroCarouselImages } from "@/assets/images";
import {
  animate,
  AnimatePresence,
  motion,
  useInView,
  useReducedMotion,
  useScroll,
  useTransform,
} from "framer-motion";
import { PastEventsGrid, UpcomingEventCard } from "@/app/_components/EventCards";
import NeonMarquee from "../../_components/NeonMarquee";
import SponsorStrip from "@/app/_components/SponsorStrip";
import {
  subscribeActiveEvents,
  subscribePastEvents,
  subscribeGalleryItems,
  getVendorCategories,
  vendorDisplayImages,
  type DanEvent,
  fetchApprovedVendors,
  hydrateEvents,
  hydrateGallery,
  type PublicVendor,
  type DanGalleryItem,
} from "@/lib/firestore";
import { getCache, setCache } from "@/lib/cache";
import { newSeed, seededShuffle } from "@/lib/random";
import type { SerializedEvent, SerializedGalleryItem } from "@/lib/publicData";
import { ChevronLeft, ChevronRight, Volume2, VolumeX } from "lucide-react";
import { track } from "@vercel/analytics";
import Footer from "@/app/_components/Footer";
import SectionFadeIn from "@/app/_components/SectionFadeIn";
import InstagramProfile from "@/app/_components/InstagramProfile";
import BigCountdown from "@/app/_components/BigCountdown";
// import { video } from "framer-motion/client";

// Heavy / below-fold components — loaded after initial render
const Loader = dynamic(() => import("../../_components/loader"), {
  ssr: false,
  loading: () => null,
});
const VendorModal = dynamic(() => import("../../_components/VendorModal"), {
  ssr: false,
  loading: () => null,
});
const NewsletterModal = dynamic(
  () => import("../../_components/NewsletterModal"),
  { ssr: false, loading: () => null },
);
const TestimonialSection = dynamic(
  () => import("../../_components/TestimonialSection"),
  { ssr: false, loading: () => null },
);

/* ═══════════════════════════════════════════════
   Motion Variants
═══════════════════════════════════════════════ */
const glowPulse = {
  animate: {
    filter: [
      "drop-shadow(0 0 20px rgba(255,255,0,0.5))",
      "drop-shadow(0 0 55px rgba(255,255,0,1))",
      "drop-shadow(0 0 20px rgba(255,255,0,0.5))",
    ],
    transition: { duration: 2.5, repeat: Infinity, ease: "easeInOut" as const },
  },
};

/* ═══════════════════════════════════════════════
   Neon Button
═══════════════════════════════════════════════ */
const NeonButton = ({
  children,
  color = "#fff",
  glowColor,
  delay = 0,
  onClick,
  compact = false,
}: {
  children: React.ReactNode;
  color?: string;
  glowColor: string;
  delay?: number;
  onClick?: () => void;
  /** Phones: smaller text so two buttons fit side by side */
  compact?: boolean;
}) => (
  <motion.button
    onClick={onClick}
    className={`relative w-full sm:w-auto py-3 sm:px-8 font-semibold bg-transparent rounded-full uppercase group overflow-hidden cursor-pointer ${
      compact ? "px-2 text-xs tracking-wider sm:text-base sm:tracking-widest" : "px-8 text-base tracking-widest"
    }`}
    style={{
      border: `2px solid ${glowColor}`,
      color,
      textShadow: `0 0 10px ${glowColor}`,
      boxShadow: `0 0 15px ${glowColor}, inset 0 0 15px ${glowColor}20`,
    }}
    whileHover={{
      boxShadow: `0 0 35px ${glowColor}, 0 0 70px ${glowColor}, inset 0 0 35px ${glowColor}40`,
      scale: 1.04,
    }}
    animate={{
      boxShadow: [
        `0 0 15px ${glowColor}, inset 0 0 15px ${glowColor}20`,
        `0 0 28px ${glowColor}, inset 0 0 20px ${glowColor}35`,
        `0 0 15px ${glowColor}, inset 0 0 15px ${glowColor}20`,
      ],
    }}
    transition={{
      duration: 2,
      repeat: Infinity,
      ease: "easeInOut" as const,
      delay,
    }}
  >
    <span
      className="absolute inset-0 opacity-0 group-hover:opacity-20 transition-opacity duration-300"
      style={{ backgroundColor: glowColor }}
    />
    <span className="relative z-10">{children}</span>
  </motion.button>
);

/* ═══════════════════════════════════════════════
   Reel Card (vertical video, plays muted while on screen)
═══════════════════════════════════════════════ */
const subscribeDesktop = (cb: () => void) => {
  const mq = window.matchMedia("(min-width: 768px)");
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};
/** md and up; false on the server and first render */
const useIsDesktop = () =>
  useSyncExternalStore(subscribeDesktop, () => window.matchMedia("(min-width: 768px)").matches, () => false);

/**
 * Vertical clip shown like a Reel. Plays muted and loops while it's on screen:
 * on phones the one in view; on desktop the featured (middle) one, and the
 * others while hovered. Tap for sound (only one clip has sound at a time).
 * With reduced motion it only plays after a tap.
 */
const ReelCard = ({
  src,
  poster,
  color,
  glowColor,
  featured,
  soundOn,
  onToggleSound,
  className = "",
}: {
  src: string;
  poster?: string;
  color: string;
  glowColor: string;
  featured: boolean;
  soundOn: boolean;
  onToggleSound: () => void;
  className?: string;
}) => {
  const ref = useRef<HTMLButtonElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  // Nearly all of it on screen, so the clip peeking in on phones stays paused
  const inView = useInView(ref, { amount: 0.9 });
  const reduced = useReducedMotion();
  const isDesktop = useIsDesktop();
  const [hovered, setHovered] = useState(false);
  const [playing, setPlaying] = useState(false);

  const shouldPlay = soundOn || (!reduced && inView && (!isDesktop || featured || hovered));

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !soundOn;
    if (shouldPlay) v.play().catch(() => {});
    else v.pause();
  }, [shouldPlay, soundOn]);

  return (
    <button
      ref={ref}
      type="button"
      onClick={onToggleSound}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      aria-label={soundOn ? "Mute video" : "Play video with sound"}
      className={`relative block aspect-[9/16] rounded-2xl overflow-hidden border bg-black transition-[border-color,box-shadow] duration-300 ${className}`}
      style={{
        borderColor: soundOn || hovered ? color : "rgba(255,255,255,0.1)",
        boxShadow: soundOn || hovered ? `0 0 30px ${glowColor}` : featured ? `0 0 24px ${glowColor.replace("0.5", "0.2")}` : "none",
      }}
    >
      <video
        ref={videoRef}
        className="absolute inset-0 w-full h-full object-cover"
        muted
        loop
        playsInline
        preload="none"
        poster={poster}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      >
        <source src={src} type="video/mp4" />
      </video>

      {/* Dim while paused, with a play mark */}
      <span
        className={`absolute inset-0 flex items-center justify-center transition-opacity duration-300 ${playing ? "opacity-0" : "opacity-100 bg-black/40"}`}
        aria-hidden
      >
        <span
          className="w-12 h-12 rounded-full border-2 flex items-center justify-center bg-black/60"
          style={{ borderColor: color, boxShadow: `0 0 18px ${glowColor}` }}
        >
          <span
            className="w-0 h-0 border-t-[8px] border-t-transparent border-l-[14px] border-b-[8px] border-b-transparent ml-1"
            style={{ borderLeftColor: color }}
          />
        </span>
      </span>

      {/* Sound state */}
      <span
        className="absolute bottom-2.5 right-2.5 flex items-center gap-1.5 rounded-full bg-black/65 backdrop-blur-sm px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white"
        aria-hidden
      >
        {soundOn ? <Volume2 className="w-3.5 h-3.5" style={{ color }} /> : <VolumeX className="w-3.5 h-3.5" />}
        {!soundOn && playing && <span className="max-sm:hidden">Tap for sound</span>}
      </span>
    </button>
  );
};

/* ═══════════════════════════════════════════════
   Animated Counter
═══════════════════════════════════════════════ */
const Counter = ({
  value,
  suffix = "",
}: {
  value: number;
  suffix?: string;
  color: string;
}) => {
  const ref = useRef<HTMLSpanElement>(null);
  const isInView = useInView(ref, { once: true, margin: "-20px" });

  useEffect(() => {
    if (isInView && ref.current) {
      const controls = animate(0, value, {
        duration: 2.5,
        ease: "easeOut",
        onUpdate(v) {
          if (ref.current) {
            ref.current.textContent = Math.floor(v).toLocaleString() + suffix;
          }
        },
      });
      return () => controls.stop();
    }
  }, [value, suffix, isInView]);

  return <span ref={ref} />;
};

/* ═══════════════════════════════════════════════
   Vendor Image Slideshow
═══════════════════════════════════════════════ */
/** Home shows 8 vendors: pinned ones always (first), the rest picked at random (seeded). */
function pickHomeVendors(vendors: PublicVendor[], seed: number): PublicVendor[] {
  const pinned = vendors.filter((v) => v.pinned);
  const others = seededShuffle(vendors.filter((v) => !v.pinned), seed);
  return [...pinned, ...others].slice(0, 8);
}

function VendorImageSlideshow({
  images,
  alt,
  palette,
  eager = false,
}: {
  images: string[];
  alt: string;
  palette: { color: string; glow: string };
  /** Load the first slide immediately (cards in the first row); everything else loads lazily. */
  eager?: boolean;
}) {
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    if (images.length <= 1) return;
    const t = setInterval(() => setIdx((i) => (i + 1) % images.length), 3500);
    return () => clearInterval(t);
  }, [images.length]);

  return (
    <div className="relative h-[calc(13rem_+_2vh)] shrink-0 overflow-hidden">
      {images.length > 0 ? (
        images.map((src, i) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={src + i}
            src={src}
            alt={`${alt} ${i + 1}`}
            loading={eager && i === 0 ? "eager" : "lazy"}
            decoding="async"
            className="absolute inset-0 w-full h-full object-cover transition-opacity duration-700"
            style={{ opacity: i === idx ? 1 : 0 }}
          />
        ))
      ) : (
        <div
          className="w-full h-full"
          style={{
            background: `radial-gradient(ellipse at center, ${palette.color}15, #030303)`,
          }}
        />
      )}
      <div className="absolute inset-0 bg-black/60 group-hover:bg-black/40 transition-colors duration-500" />
      <span
        className="absolute top-0 left-0 w-6 h-6"
        style={{
          borderTop: `2px solid ${palette.color}`,
          borderLeft: `2px solid ${palette.color}`,
        }}
      />
      <span
        className="absolute bottom-0 right-0 w-6 h-6"
        style={{
          borderBottom: `2px solid ${palette.color}`,
          borderRight: `2px solid ${palette.color}`,
        }}
      />
      {images.length > 1 && (
        <div className="absolute bottom-2.5 left-1/2 -translate-x-1/2 flex gap-1.5 z-10">
          {images.map((_, i) => (
            <button
              key={i}
              onClick={(e) => {
                e.stopPropagation();
                setIdx(i);
              }}
              className="rounded-full transition-all duration-300"
              style={{
                width: i === idx ? "16px" : "6px",
                height: "6px",
                background:
                  i === idx ? palette.color : "rgba(255,255,255,0.35)",
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════════
   3D Tilt Card Wrapper
═══════════════════════════════════════════════ */
function TiltCard({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const onMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width - 0.5;
    const y = (e.clientY - rect.top) / rect.height - 0.5;
    el.style.transform = `perspective(900px) rotateX(${-y * 7}deg) rotateY(${x * 7}deg) scale3d(1.03,1.03,1.03)`;
    el.style.transition = "transform 0.12s ease";
  };
  const onLeave = () => {
    const el = ref.current;
    if (!el) return;
    el.style.transform = "";
    el.style.transition = "transform 0.4s ease";
  };
  return (
    <div ref={ref} onMouseMove={onMove} onMouseLeave={onLeave} className={`h-full ${className}`}>
      {children}
    </div>
  );
}

/* ═══════════════════════════════════════════════
   Data
═══════════════════════════════════════════════ */
const videos = [
  {
    src: "https://res.cloudinary.com/dhhvxjczm/video/upload/v1771177374/dine_at_nightV_z3tk7p.mp4",
    poster:
      "https://res.cloudinary.com/dhhvxjczm/video/upload/so_0.2/v1771177374/dine_at_nightV_z3tk7p.jpg",
    color: "#FFFF00",
    glow: "rgba(255,255,0,0.5)",
  },
  {
    src: "https://res.cloudinary.com/dhhvxjczm/video/upload/v1771179581/dine_at_nightV2_kfirxq.mp4",
    poster:
      "https://res.cloudinary.com/dhhvxjczm/video/upload/so_0.2/v1771179581/dine_at_nightV2_kfirxq.jpg",
    color: "#FF3333",
    glow: "rgba(255,51,51,0.5)",
  },
  {
    src: "https://res.cloudinary.com/dhhvxjczm/video/upload/v1773935129/WhatsApp_Video_2026-03-18_at_11.22.40_AM_bkaqhe.mp4",
    poster:
      "https://res.cloudinary.com/dhhvxjczm/video/upload/so_0.2/WhatsApp_Video_2026-03-18_at_11.22.40_AM_bkaqhe.jpg",
    color: "#00FF41",
    glow: "rgba(0,255,65,0.5)",
  },
];

// Accent palette for vendor cards
const VENDOR_PALETTE = [
  { color: "#FFFF00", glow: "rgba(255,255,0,0.5)" },
  { color: "#FF3333", glow: "rgba(255,51,51,0.5)" },
  { color: "#00FF41", glow: "rgba(0,255,65,0.5)" },
];

// Real stats from the first edition — all verified in the brief
const stats = [
  { label: "Tickets sold", value: 850, suffix: "+", color: "#FFFF00", glow: "rgba(255,255,0,0.45)" },
  { label: "Vendors would come back", value: 100, suffix: "%", color: "#00FF41", glow: "rgba(0,255,65,0.45)" },
  { label: "Vendors sold out", value: 90, suffix: "%", color: "#FF3333", glow: "rgba(255,51,51,0.45)" },
];

/* ═══════════════════════════════════════════════
   Stacked Gallery (mobile swipe)
═══════════════════════════════════════════════ */
/**
 * Curved gallery carousel: the middle photo faces you, the ones either side
 * turn in and dim, like the inside of a cylinder. Swipe/drag, tap a side photo,
 * or use the arrows. Tapping the middle photo opens that event's gallery.
 */
function CurvedGallery({ items }: { items: DanGalleryItem[] }) {
  // Unbounded, so it loops both ways; items[mod(k)] is shown at position k
  const [active, setActive] = useState(0);
  const panned = useRef(false);
  const n = items.length;
  if (n === 0) return null;
  const mod = (i: number) => ((i % n) + n) % n;
  const current = items[mod(active)];

  // Cards either side of the middle (fewer when there are only a few photos)
  const reach = Math.min(2, Math.floor((n - 1) / 2));
  const shown: number[] = [];
  for (let k = active - reach; k <= active + reach; k++) shown.push(k);

  return (
    <div className="pointer-events-auto">
      <motion.div
        className="relative mx-auto w-[60vw] max-w-[300px] aspect-[3/4] select-none"
        style={{ perspective: 1100, touchAction: "pan-y" }}
        onPanStart={() => (panned.current = true)}
        onPanEnd={(_, info) => {
          if (Math.abs(info.offset.x) > 40 || Math.abs(info.velocity.x) > 300) setActive((a) => a + (info.offset.x < 0 ? 1 : -1));
        }}
        onPointerDown={() => (panned.current = false)}
      >
        <AnimatePresence initial={false}>
          {shown.map((k) => {
            const offset = k - active;
            const item = items[mod(k)];
            const side = offset !== 0;
            return (
              <motion.div
                key={k}
                className="absolute inset-0 rounded-2xl overflow-hidden border"
                style={{
                  zIndex: 10 - Math.abs(offset),
                  borderColor: side ? "rgba(255,255,255,0.08)" : "#FFFF0055",
                  boxShadow: side ? "none" : "0 18px 50px rgba(0,0,0,0.6), 0 0 30px rgba(255,255,0,0.12)",
                  cursor: side ? "pointer" : "default",
                }}
                initial={{ opacity: 0, x: `${offset * 108}%`, rotateY: offset * -28, z: 60 * Math.abs(offset) }}
                animate={{
                  opacity: 1,
                  // Outer cards sit a bit closer (bigger) and turn in more: a concave curve
                  x: `${offset * 108 + Math.sign(offset) * (Math.abs(offset) - 1) * 8}%`,
                  rotateY: offset * -24,
                  z: 50 * Math.abs(offset),
                }}
                exit={{ opacity: 0 }}
                transition={{ type: "spring", stiffness: 260, damping: 30 }}
                onClick={() => {
                  if (side && !panned.current) setActive(k);
                }}
              >
                <Image
                  src={item.src}
                  loader={galleryLoader(item)}
                  alt={side ? "" : item.caption || item.eventTitle}
                  fill
                  sizes="(max-width: 640px) 60vw, 300px"
                  className="object-cover pointer-events-none"
                  draggable={false}
                />
                {/* Side cards dim the further out they are */}
                <motion.div
                  className="absolute inset-0 bg-black pointer-events-none"
                  animate={{ opacity: Math.min(0.7, Math.abs(offset) * 0.4) }}
                  transition={{ duration: 0.3 }}
                />
                {!side && (
                  <Link
                    href={`/gallery?event=${item.eventId}`}
                    aria-label={`Open the ${item.eventTitle} gallery`}
                    className="absolute inset-0"
                    onClickCapture={(e) => {
                      if (panned.current) e.preventDefault();
                    }}
                    draggable={false}
                  />
                )}
              </motion.div>
            );
          })}
        </AnimatePresence>
      </motion.div>

      {/* Caption, counter and arrows */}
      <div className="mt-8 flex items-center justify-between gap-4 max-w-md mx-auto">
        <button
          type="button"
          aria-label="Previous photo"
          onClick={() => setActive((a) => a - 1)}
          className="shrink-0 w-10 h-10 flex items-center justify-center rounded-full border border-[#FFFF00]/40 text-[#FFFF00] hover:bg-[#FFFF00]/10 transition-colors"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <div className="min-w-0 text-center" aria-live="polite">
          <p className="text-[10px] tracking-[0.4em] uppercase font-bold text-[#FFFF00] truncate" style={{ textShadow: "0 0 8px rgba(255,255,0,0.5)" }}>
            {current.eventTitle}
          </p>
          {current.caption && <p className="mt-1 text-sm text-white/70 line-clamp-1">{current.caption}</p>}
          <p className="mt-1 text-[11px] tracking-[0.3em] text-gray-500 tabular-nums">
            {String(mod(active) + 1).padStart(2, "0")} / {String(n).padStart(2, "0")}
          </p>
        </div>
        <button
          type="button"
          aria-label="Next photo"
          onClick={() => setActive((a) => a + 1)}
          className="shrink-0 w-10 h-10 flex items-center justify-center rounded-full border border-[#FFFF00]/40 text-[#FFFF00] hover:bg-[#FFFF00]/10 transition-colors"
        >
          <ChevronRight className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════
   Page Component
═══════════════════════════════════════════════ */
/**
 * Home page UI. Rendered by ./page.tsx (server, ISR) with events, vendors and
 * gallery already loaded. Random picks use `seed` (chosen on the server) so the
 * server HTML and the first client render match.
 */
export default function HomeClient({
  initialActive,
  initialPast,
  initialVendors,
  initialGallery,
  seed,
}: {
  /** Server-rendered data; null if that server read failed (the client loads it instead). */
  initialActive: SerializedEvent[] | null;
  initialPast: SerializedEvent[] | null;
  initialVendors: PublicVendor[] | null;
  initialGallery: SerializedGalleryItem[] | null;
  seed: number;
}) {
  const [isLoading, setIsLoading] = useState(true);
  // Which clip has its sound on (one at a time)
  const [soundIndex, setSoundIndex] = useState<number | null>(null);
  const [vendorModalOpen, setVendorModalOpen] = useState(false);
  const [activeEvents, setActiveEvents] = useState<DanEvent[]>(() => hydrateEvents(initialActive ?? []));
  const [pastEvents, setPastEvents] = useState<DanEvent[]>(() => hydrateEvents(initialPast ?? []));
  const [approvedVendors, setApprovedVendors] = useState<PublicVendor[]>(() =>
    initialVendors ? pickHomeVendors(initialVendors, seed) : [],
  );
  const [vendorsLoading, setVendorsLoading] = useState(initialVendors === null);
  const vendorRowRef = useRef<HTMLDivElement>(null);
  // All published vendors (every edition), for the Instagram-style stats; the section above shows only 3
  const [vendorCount, setVendorCount] = useState(initialVendors?.length ?? 0);
  const [vendorsError, setVendorsError] = useState(false);
  const [galleryItems, setGalleryItems] = useState<DanGalleryItem[]>(() => hydrateGallery(initialGallery ?? []));
  const [heroCarouselIdx, setHeroCarouselIdx] = useState(0);
  const { logo } = Images();
  const vendorsResolvedRef = useRef(false);

  // Parallax transforms — logo moves up slower than the page
  const { scrollY } = useScroll();
  const logoY = useTransform(scrollY, [0, 500], [0, -70]);
  const tagY = useTransform(scrollY, [0, 500], [0, -35]);

  useEffect(() => {
    const t = setTimeout(() => setIsLoading(false), 2000);
    return () => clearTimeout(t);
  }, []);

  // Events — serve cache instantly, subscribe for live updates
  useEffect(() => {
    const cached = initialActive === null ? getCache<DanEvent[]>("dan_active_events") : null;
    if (cached) setActiveEvents(cached);
    const unsubActive = subscribeActiveEvents((evs) => {
      setActiveEvents(evs);
      setCache("dan_active_events", evs);
    });
    const unsubPast = subscribePastEvents((evs) => setPastEvents(evs));

    return () => {
      unsubActive();
      unsubPast();
    };
  }, [initialActive]);

  // A fresh mix of vendors on every visit. The cached page always holds the same
  // pick (same seed for a day), so re-pick in the browser once it has loaded.
  // Pinned vendors stay first. The section is well below the fold, so the swap isn't seen.
  useEffect(() => {
    if (!initialVendors) return;
    const id = setTimeout(() => setApprovedVendors(pickHomeVendors(initialVendors, newSeed())), 0);
    return () => clearTimeout(id);
  }, [initialVendors]);

  // Vendors — delayed on mobile to avoid competing with hero paint
  useEffect(() => {
    if (initialVendors !== null) return; // server already rendered them
    let cancelled = false;
    const visitSeed = newSeed();
    const start = () => {
      vendorsResolvedRef.current = false;
      const cached = getCache<PublicVendor[]>("dan_approved_vendors");
      if (cached) {
        setApprovedVendors(pickHomeVendors(cached, visitSeed));
        setVendorCount(cached.length);
        setVendorsLoading(false);
        vendorsResolvedRef.current = true;
      }
      // Public fields only (no contact details) — see /api/vendors
      fetchApprovedVendors()
        .then((vendors) => {
          if (cancelled) return;
          setCache("dan_approved_vendors", vendors);
          setApprovedVendors(pickHomeVendors(vendors, visitSeed));
          setVendorCount(vendors.length);
          setVendorsError(false);
        })
        .catch(() => {
          if (!cancelled && !vendorsResolvedRef.current) setVendorsError(true);
        })
        .finally(() => {
          if (!cancelled && !vendorsResolvedRef.current) {
            setVendorsLoading(false);
            vendorsResolvedRef.current = true;
          }
        });
    };
    const delay = window.innerWidth < 768 ? 1000 : 0;
    const t = setTimeout(start, delay);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [initialVendors, seed]);

  // Gallery — delayed on mobile to avoid competing with hero paint
  useEffect(() => {
    if (initialGallery !== null) return; // server already rendered it
    let unsub: (() => void) | null = null;
    const start = () => {
      const cached = getCache<DanGalleryItem[]>("dan_gallery");
      if (cached) setGalleryItems(cached);
      unsub = subscribeGalleryItems((items) => {
        setGalleryItems(items);
        setCache("dan_gallery", items);
      });
    };
    const delay = window.innerWidth < 768 ? 1200 : 0;
    const t = setTimeout(start, delay);
    return () => {
      clearTimeout(t);
      unsub?.();
    };
  }, [initialGallery]);

  // TODO: Instagram followers — create /app/api/ig-followers/route.ts using the
  // Instagram Graph API (GET /me?fields=followers_count&access_token=...) and call
  // setFollowers(formatFollowers(data.followers)) here once a valid token is available.

  // Photos for the curved gallery carousel (up to 10)
  const mobileGalleryPhotos = useMemo(
    () =>
      seededShuffle(galleryItems.filter((item) => item.type === "photo"), seed + 101).slice(0, 10),
    [galleryItems, seed],
  );

  // 3 random photos for the Instagram-style grid (one row)
  const galleryIgPhotos = useMemo(
    () =>
      seededShuffle(galleryItems.filter((i) => i.type === "photo"), seed + 202).slice(0, 3),
    [galleryItems, seed],
  );

  // Auto-advance hero carousel
  useEffect(() => {
    const t = setInterval(
      () => setHeroCarouselIdx((i) => (i + 1) % heroCarouselImages.length),
      8000,
    );
    return () => clearInterval(t);
  }, []);

  if (isLoading) return <Loader duration={2000} />;

  return (
    <div className="relative w-full bg-black overflow-x-hidden overflow-y-hidden">
      {/* ──────────────────────────────────────────
          HERO — carousel is scoped to this section only.
         ────────────────────────────────────────── */}
      <section className={`relative overflow-hidden flex flex-col items-center justify-center min-h-[100svh] px-4 sm:px-6 pt-20 ${activeEvents.length > 0 ? "pb-36 sm:pb-40 lg:pb-24" : "pb-8"} text-center pointer-events-none`}>
        {/* Background carousel — absolute so it stays inside the hero */}
        <div className="absolute inset-0 z-0">
          <AnimatePresence mode="sync">
            <motion.div
              key={heroCarouselIdx}
              className="absolute inset-0"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 1.2, ease: "easeInOut" }}
            >
              <Image
                src={heroCarouselImages[heroCarouselIdx]}
                alt="DAN event photo"
                fill
                sizes="100vw"
                className="object-cover"
                priority
              />
            </motion.div>
          </AnimatePresence>
          {/* Dark overlay so text stays legible */}
          <div className="absolute inset-0 bg-black/65" />
        </div>
        {/* Logo — no hover effect, pure parallax display */}
        <motion.div
          className="relative z-10"
          style={{ y: logoY }}
          initial={{ opacity: 0, y: -30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.9, ease: "easeOut" }}
        >
          <motion.div variants={glowPulse} animate="animate">
            <Image
              src={logo}
              alt="Dine At Night Logo"
              width={280}
              height={280}
              className="w-28 h-28 sm:w-44 sm:h-44 md:w-60 md:h-60 lg:w-72 lg:h-72 lg:[@media(max-height:820px)]:w-48 lg:[@media(max-height:820px)]:h-48 object-contain select-none"
              priority
              draggable={false}
            />
          </motion.div>
        </motion.div>

        {/* Taglines — parallax at half the logo speed */}
        <motion.div
          style={{ y: tagY }}
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.9, delay: 0.3, ease: "easeOut" }}
          className="relative z-10 mt-4 sm:mt-8 space-y-2 sm:space-y-4 px-2"
        >
          <h1
            className="text-[26px] sm:text-3xl md:text-5xl lg:text-6xl font-bold tracking-wide uppercase leading-tight"
            style={{ color: "#1ea664" }}
          >
            Nigeria&apos;s First Night Food Market
          </h1>

          {/* Secondary — neon red for 3-colour contrast vs yellow + green particles */}
          <motion.p
            className="text-sm sm:text-xl md:text-2xl tracking-widest italic"
            style={{ color: "#FF3333" }}
            animate={{
              textShadow: [
                "0 0 12px rgba(255,51,51,0.6), 0 0 24px rgba(255,51,51,0.3)",
                "0 0 22px rgba(255,51,51,1),   0 0 45px rgba(255,51,51,0.5)",
                "0 0 12px rgba(255,51,51,0.6), 0 0 24px rgba(255,51,51,0.3)",
              ],
            }}
            transition={{
              duration: 2.5,
              repeat: Infinity,
              ease: "easeInOut",
              delay: 0.5,
            }}
          >
            For Those Who Dine After Dark
          </motion.p>
        </motion.div>

        {/* CTA Buttons — pointer-events-auto so they're tappable */}
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.9, delay: 0.65, ease: "easeOut" }}
          className="relative z-10 mt-7 sm:mt-14 grid grid-cols-2 sm:flex sm:flex-row gap-3 sm:gap-5 w-full sm:w-auto px-2 sm:px-0 pointer-events-auto"
        >
          <Link href="/event" className="col-span-2 w-full sm:w-auto">
            <NeonButton
              color="#FFFF00"
              glowColor="rgba(255,255,0,0.65)"
              delay={0}
            >
              Buy Tickets
            </NeonButton>
          </Link>

          {/* Opens vendor application modal */}
          <NeonButton
            color="#fff"
            glowColor="rgba(255,51,51,0.65)"
            delay={0.25}
            compact
            onClick={() => setVendorModalOpen(true)}
          >
            Become a Vendor
          </NeonButton>

          <Link href="/shop" className="w-full sm:w-auto">
            <NeonButton
              color="#00FF41"
              glowColor="rgba(0,255,65,0.65)"
              delay={0.5}
              compact
            >
              Buy Merch
            </NeonButton>
          </Link>
        </motion.div>

        {/* Countdown to the next event: centred at the bottom of the hero on phones, bottom-right corner from lg */}
        {activeEvents.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.9, delay: 0.85, ease: "easeOut" }}
            className="absolute z-10 inset-x-0 bottom-4 px-4 lg:inset-x-auto lg:px-0 lg:bottom-5 lg:right-8"
          >
            <BigCountdown event={activeEvents[0]} variant="hero" />
          </motion.div>
        )}
      </section>

      {/* Neon ticker after hero */}
      <div className="relative z-10">
        <NeonMarquee />
      </div>

      {/* ──────────────────────────────────────────
          WHAT IS DINE AT NIGHT?  (text + stats beside vertical clips)
          Phones: text, clips (swipe row), stats. md+: text and stats left, clips right.
         ────────────────────────────────────────── */}
      <SectionFadeIn>
        <section className="relative z-10 py-10 md:py-16 px-6 md:px-10 lg:px-16 bg-black/80">
          <div className="max-w-6xl mx-auto grid gap-7 md:gap-x-12 md:gap-y-8 md:grid-cols-[1fr_1.15fr] md:items-center [grid-template-areas:'text''reels''stats'] md:[grid-template-areas:'text_reels''stats_reels']">
            <div className="[grid-area:text] text-center md:text-left self-end">
              <p
                className="text-sm md:text-lg font-semibold italic mb-2 md:mb-3"
                style={{ color: "#FF3333", textShadow: "0 0 15px rgba(255,51,51,0.6)" }}
              >
                It&apos;s more than a food event. It&apos;s an experience.
              </p>
              <motion.h2
                className="text-4xl md:text-5xl lg:text-6xl uppercase tracking-wider"
                style={{
                  color: "transparent",
                  WebkitTextStroke: "2px #FFFF00",
                  textShadow: "0 0 20px rgba(255,255,0,0.5), 0 0 45px rgba(255,255,0,0.3)",
                }}
              >
                What Is Dine At Night?
              </motion.h2>
              <p className="mt-4 md:mt-6 text-base md:text-lg text-gray-300 leading-relaxed max-w-xl mx-auto md:mx-0">
                <span className="md:hidden">
                  Lagos after dark: the city&apos;s best chefs, street food, music and community under neon lights.
                </span>
                <span className="max-md:hidden">
                  Dine At Night is Lagos after dark, a vibrant nighttime food market where the city&apos;s best chefs,
                  street food vendors, music, and community come together under neon lights.
                </span>
              </p>
            </div>

            {/* Clips: swipe row on phones (next one peeks in); md+: three across, the middle one bigger */}
            <div className="[grid-area:reels] flex md:items-center md:justify-center gap-3 lg:gap-4 max-md:-mx-6 max-md:px-6 max-md:overflow-x-auto max-md:snap-x max-md:snap-mandatory max-md:scroll-px-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden pointer-events-auto">
              {videos.map((video, i) => (
                <ReelCard
                  key={video.src}
                  src={video.src}
                  poster={video.poster}
                  color={video.color}
                  glowColor={video.glow}
                  featured={i === 1}
                  soundOn={soundIndex === i}
                  onToggleSound={() => setSoundIndex((s) => (s === i ? null : i))}
                  className={`max-md:shrink-0 max-md:w-[52%] max-md:snap-start ${i === 1 ? "md:w-[36%]" : "md:w-[28%]"}`}
                />
              ))}
            </div>

            {/* Stats: one strip with dividers */}
            <ul className="[grid-area:stats] self-start grid grid-cols-3 divide-x divide-white/10 border-y border-white/10">
              {stats.map((item, i) => (
                <motion.li
                  key={item.label}
                  initial={{ opacity: 0, y: 14 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true }}
                  transition={{ delay: i * 0.12, duration: 0.5 }}
                  className="px-2 py-4 md:py-5 text-center md:text-left md:px-5 md:first:pl-0"
                >
                  <div
                    className="text-3xl md:text-4xl lg:text-5xl font-bold tabular-nums"
                    style={{ color: item.color, textShadow: `0 0 20px ${item.glow}` }}
                  >
                    <Counter value={item.value} suffix={item.suffix} color={item.color} />
                  </div>
                  <div className="mt-2 text-gray-400 text-[10px] md:text-xs tracking-widest uppercase leading-snug">
                    {item.label}
                  </div>
                </motion.li>
              ))}
            </ul>
          </div>
        </section>
      </SectionFadeIn>

      {/* ──────────────────────────────────────────
          UPCOMING EVENT HIGHLIGHT
         ────────────────────────────────────────── */}
      {activeEvents.length > 0 && (
        <SectionFadeIn>
          <section className="relative z-10 pt-10 pb-5 px-6 md:px-16 bg-black/85">
            <div className="max-w-5xl mx-auto">
              <motion.h2
                className="text-4xl md:text-6xl uppercase tracking-wider text-center mb-4"
                style={{
                  color: "transparent",
                  WebkitTextStroke: "2px #FFFF00",
                  textShadow:
                    "0 0 20px rgba(255,255,0,0.5), 0 0 45px rgba(255,255,0,0.3)",
                }}
              >
                Upcoming Events
              </motion.h2>
              <p className="text-gray-500 text-center text-xs sm:text-base tracking-widest uppercase mb-8 sm:mb-12">
                Secure your spot before it sells out
              </p>

              <div className="space-y-6">
                {activeEvents.map((ev) => (
                  <UpcomingEventCard
                    key={ev.id}
                    ev={ev}
                    onBuy={(e) => {
                      // Always use the site's own checkout (event page → TicketModal → Paystack).
                      // ev.externalTicketUrl is still saved from admin but intentionally not used here.
                      track("buy_tickets_click", { eventTitle: e.title, type: "modal" });
                      window.location.href = "/event";
                    }}
                  />
                ))}
              </div>
            </div>
          </section>
        </SectionFadeIn>
      )}

      {/* ──────────────────────────────────────────
          PAST EVENTS
         ────────────────────────────────────────── */}
      {pastEvents.length > 0 && (
        <SectionFadeIn>
          <section className="relative z-10 pt-10 pb-5 px-6 md:px-16 bg-black/85">
            <div className="max-w-5xl mx-auto">
              <motion.h2
                className="text-4xl md:text-6xl uppercase tracking-wider text-center mb-4"
                style={{
                  color: "transparent",
                  WebkitTextStroke: "2px #FF3333",
                  textShadow:
                    "0 0 20px rgba(255,51,51,0.5), 0 0 45px rgba(255,51,51,0.3)",
                }}
              >
                Past Events
              </motion.h2>

              <PastEventsGrid events={pastEvents} />
            </div>
          </section>
        </SectionFadeIn>
      )}

      {/* ──────────────────────────────────────────
          VENDORS PREVIEW
         ────────────────────────────────────────── */}
      <SectionFadeIn>
        <section className="relative z-10 pt-10 pb-5 px-6 md:px-16 bg-black/70 overflow-x-hidden">
          <div className="max-w-7xl mx-auto">
            <motion.h2
              className="text-4xl md:text-6xl uppercase tracking-wider text-center mb-12"
              style={{
                color: "transparent",
                WebkitTextStroke: "2px #FF3333",
                textShadow:
                  "0 0 20px rgba(255,51,51,0.5), 0 0 45px rgba(255,51,51,0.3)",
              }}
            >
              Our Vendors
            </motion.h2>

            {vendorsLoading ? (
              <div className="flex gap-4 sm:gap-6 overflow-hidden">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div
                    key={i}
                    className="shrink-0 w-[80%] sm:w-[calc(50%-12px)] lg:w-[calc(33.333%-16px)] rounded-2xl overflow-hidden border border-white/5 animate-pulse"
                  >
                    <div className="h-[calc(13rem_+_2vh)] bg-white/5" />
                    <div className="p-5 bg-[#070707] space-y-3">
                      <div className="h-5 w-2/3 bg-white/5 rounded" />
                      <div className="h-3 w-1/3 bg-white/5 rounded" />
                      <div className="h-4 w-full bg-white/5 rounded" />
                    </div>
                  </div>
                ))}
              </div>
            ) : vendorsError ? (
              <p className="text-gray-700 text-center text-sm tracking-widest uppercase py-16">
                Vendors couldn&apos;t load right now — please refresh the page
              </p>
            ) : approvedVendors.length === 0 ? (
              <p className="text-gray-700 text-center text-sm tracking-widest uppercase py-16">
                Vendor lineup dropping soon — stay tuned
              </p>
            ) : (
              // A sideways swipe row (cards snap; the next one peeks in). Arrows from sm.
              // The row bleeds past its column (negative margin + padding) so the hover glow isn't cut off in a box.
              <div className="relative">
              <div
                ref={vendorRowRef}
                className="flex gap-4 sm:gap-6 overflow-x-auto snap-x snap-mandatory -my-8 py-8 -mx-6 px-6 scroll-px-6 md:-mx-10 md:px-10 md:scroll-px-10 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden pointer-events-auto"
              >
                {approvedVendors.map((vendor, i) => {
                  const palette = VENDOR_PALETTE[i % VENDOR_PALETTE.length];
                  return (
                    <TiltCard
                      key={vendor.id ?? vendor.brandName}
                      className="!h-auto snap-start shrink-0 w-[80%] sm:w-[calc(50%-12px)] lg:w-[calc(33.333%-16px)]"
                    >
                      <motion.div
                        className="relative group rounded-2xl overflow-hidden border flex flex-col h-full"
                        style={{
                          borderColor: `${palette.color}25`,
                          boxShadow: `0 0 15px ${palette.glow}10`,
                        }}
                        initial={{ opacity: 0, y: 20 }}
                        whileInView={{ opacity: 1, y: 0 }}
                        viewport={{ once: true }}
                        transition={{ delay: i * 0.05, duration: 0.4 }}
                        whileHover={{
                          borderColor: palette.color,
                          boxShadow: `0 0 35px ${palette.glow}`,
                        }}
                      >
                        <VendorImageSlideshow
                          images={vendorDisplayImages(vendor)}
                          alt={vendor.brandName}
                          palette={palette}
                        />
                        <div className="p-5 bg-[#070707] flex-1">
                          <h3
                            className="text-xl font-bold uppercase tracking-wide"
                            style={{
                              color: palette.color,
                              textShadow: `0 0 12px ${palette.glow}`,
                            }}
                          >
                            {vendor.brandName}
                          </h3>
                          <div className="flex flex-wrap gap-1.5 mt-1.5 mb-3">
                            {getVendorCategories(vendor).map((cat) => (
                              <span
                                key={cat}
                                className="text-[9px] px-2 py-0.5 rounded-full border uppercase tracking-wide font-bold"
                                style={{
                                  borderColor: `${palette.color}35`,
                                  color: `${palette.color}90`,
                                }}
                              >
                                {cat}
                              </span>
                            ))}
                          </div>
                          <p className="text-gray-400 text-sm leading-relaxed line-clamp-2">
                            {vendor.description}
                          </p>
                        </div>
                      </motion.div>
                    </TiltCard>
                  );
                })}
              </div>
              {/* sm+: arrows over the row edges (phones swipe) */}
              {approvedVendors.length > 1 &&
                ([-1, 1] as const).map((dir) => (
                  <button
                    key={dir}
                    type="button"
                    aria-label={dir < 0 ? "Previous vendors" : "Next vendors"}
                    onClick={() => {
                      const row = vendorRowRef.current;
                      if (!row) return;
                      // Loops: past the last card goes back to the first, and before the first to the last
                      const max = row.scrollWidth - row.clientWidth;
                      const atEnd = row.scrollLeft >= max - 4;
                      const atStart = row.scrollLeft <= 4;
                      if (dir > 0 && atEnd) row.scrollTo({ left: 0, behavior: "smooth" });
                      else if (dir < 0 && atStart) row.scrollTo({ left: max, behavior: "smooth" });
                      else row.scrollBy({ left: dir * row.clientWidth * 0.9, behavior: "smooth" });
                    }}
                    className={`max-sm:hidden pointer-events-auto absolute top-1/2 -translate-y-1/2 z-20 w-11 h-11 rounded-full border border-[#FF3333]/50 bg-black/80 backdrop-blur-sm text-[#FF3333] flex items-center justify-center hover:bg-[#FF3333]/15 transition-colors ${dir < 0 ? "-left-4 lg:-left-6" : "-right-4 lg:-right-6"}`}
                  >
                    {dir < 0 ? <ChevronLeft className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
                  </button>
                ))}
              </div>
            )}

            <div className="flex justify-center mt-12 pointer-events-auto">
              <Link href="/vendors">
                <NeonButton color="#FF3333" glowColor="rgba(255,51,51,0.55)">
                  See All Vendors →
                </NeonButton>
              </Link>
            </div>
          </div>
        </section>
      </SectionFadeIn>

      {/* Neon ticker before gallery */}
      <div className="relative z-10">
        <NeonMarquee />
      </div>

      {/* ──────────────────────────────────────────
          GALLERY PREVIEW (curved carousel)
         ────────────────────────────────────────── */}
      {mobileGalleryPhotos.length > 0 && (
        <SectionFadeIn>
          <section className="relative z-10 pt-10 pb-2 px-6 md:px-16 bg-black/72 border-t border-white/5">
            <div className="max-w-6xl mx-auto">
              <div className="text-center mb-12">
                <p
                  className="text-[10px] tracking-[0.6em] uppercase mb-2"
                  style={{ color: "#FFFF00" }}
                >
                  The Moments
                </p>
                <motion.h2
                  className="text-4xl md:text-6xl uppercase tracking-wider"
                  style={{
                    color: "transparent",
                    WebkitTextStroke: "2px #FFFF00",
                    textShadow:
                      "0 0 20px rgba(255,255,0,0.5), 0 0 45px rgba(255,255,0,0.3)",
                  }}
                >
                  In The Gallery
                </motion.h2>
              </div>

              {/* Curved, swipeable photo carousel (up to 10 photos) */}
              {mobileGalleryPhotos.length > 0 && <CurvedGallery items={mobileGalleryPhotos} />}

              <div className="flex justify-center mt-10 pointer-events-auto">
                <Link href="/gallery">
                  <NeonButton color="#FFFF00" glowColor="rgba(255,255,0,0.55)">
                    See The Full Gallery →
                  </NeonButton>
                </Link>
              </div>
            </div>
          </section>
        </SectionFadeIn>
      )}

      {/* ──────────────────────────────────────────
          SPONSORS & PARTNERS
         ────────────────────────────────────────── */}
      {(() => {
        const allSponsors = [...activeEvents, ...pastEvents]
          .flatMap((ev) => ev.sponsors ?? [])
          .filter(
            (sp, idx, arr) => arr.findIndex((s) => s.name === sp.name) === idx,
          );
        if (allSponsors.length === 0) return null;
        return (
          <SectionFadeIn>
            <section className="relative z-10 py-14 px-6 md:px-16 bg-black/80 border-t border-white/5">
              <div className="max-w-5xl mx-auto text-center mb-10">
                <motion.h2
                  className="text-4xl md:text-6xl uppercase tracking-wider mb-4"
                  style={{
                    color: "transparent",
                    WebkitTextStroke: "2px #00FF41",
                    textShadow:
                      "0 0 20px rgba(0,255,65,0.5), 0 0 45px rgba(0,255,65,0.3)",
                  }}
                >
                  Sponsors & Partners
                </motion.h2>
                <p className="text-gray-500 text-sm tracking-widest uppercase">
                  Proudly supported by
                </p>
              </div>

              <SponsorStrip sponsors={allSponsors} />
            </section>
          </SectionFadeIn>
        );
      })()}

      {/* ──────────────────────────────────────────
          INSTAGRAM FEED
          ─────────────────────────────────────────
          TODO: To wire up a live Instagram feed:
          1. Add IG_ACCESS_TOKEN + IG_USER_ID to .env.local
          2. Create /app/api/ig-feed/route.ts calling
               GET /me/media?fields=id,media_type,media_url,permalink
               &access_token={token}
          3. Replace the placeholder grid below with real <Image> posts
          ────────────────────────────────────────── */}
      <SectionFadeIn>
        <section className="relative z-10 pt-10 pb-5 px-6 md:px-16 bg-black/75">
          <div className="max-w-6xl mx-auto text-center">
            <motion.h2
              className="text-4xl md:text-6xl uppercase tracking-wider mb-8 sm:mb-10"
              style={{
                color: "transparent",
                WebkitTextStroke: "2px #FFFF00",
                textShadow: "0 0 25px rgba(255,255,0,0.5)",
              }}
            >
              Follow The Night
            </motion.h2>

            <InstagramProfile
              logo={logo}
              photos={galleryIgPhotos}
              events={[...activeEvents, ...pastEvents]}
              nextEvent={activeEvents[0]}
              stats={[
                { value: String(activeEvents.length + pastEvents.length), label: "editions" },
                { value: String(vendorCount), label: "vendors" },
                { value: "850+", label: "tickets sold" },
              ]}
            />
          </div>
        </section>
      </SectionFadeIn>

      {/* ──────────────────────────────────────────
          TESTIMONIALS (live from Firestore)
         ────────────────────────────────────────── */}
      <SectionFadeIn>
        <section className="relative z-10 pt-10 pb-5 px-6 md:px-16 bg-black/82">
          <div className="max-w-5xl mx-auto pointer-events-auto">
            <TestimonialSection
              title="What People Say"
              accentColor="#00FF41"
              showForm={true}
            />
          </div>
        </section>
      </SectionFadeIn>

      {/* ──────────────────────────────────────────
          FOOTER
         ────────────────────────────────────────── */}

      <Footer />
      {/* Vendor Application Modal */}
      <VendorModal
        isOpen={vendorModalOpen}
        onClose={() => setVendorModalOpen(false)}
      />
      {/* Newsletter first-visit modal */}
      <NewsletterModal />
    </div>
  );
}
