/* eslint-disable react-hooks/set-state-in-effect */
"use client";

import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import SectionFadeIn from "../_components/SectionFadeIn";
import Link from "next/link";
import TicketModal from "../_components/TicketModal";
import Toast from "../_components/Toast";
import Footer from "../_components/Footer";
import Carousel from "../_components/Carousel";
import HeroCarousel from "../_components/HeroCarousel";
import TestimonialSection from "../_components/TestimonialSection";
import { LiveBadge, useCountdown } from "../_components/CardCountdown";
import NeonMarquee from "../_components/NeonMarquee";
import { PastEventsGrid, UpcomingEventCard } from "@/app/_components/EventCards";
import VenueLocation from "@/app/_components/VenueLocation";
import SponsorStrip from "@/app/_components/SponsorStrip";
import {
  subscribeActiveEvents,
  subscribePastEvents,
  getAllGalleryItems,
  hydrateEvents,
  type DanEvent,
} from "@/lib/firestore";
import type { SerializedEvent } from "@/lib/publicData";
import { getCache, setCache } from "@/lib/cache";
import { track } from "@vercel/analytics";
import {
  Utensils,
  Music2,
  Camera,
  Wine,
  Moon,
} from "lucide-react";

const NeonButton = ({
  children,
  color = "#fff",
  glowColor,
  onClick,
  href,
}: {
  children: React.ReactNode;
  color?: string;
  glowColor: string;
  onClick?: () => void;
  href?: string;
}) => {
  const cls =
    "relative w-full sm:w-auto px-8 py-4 sm:py-3 text-sm font-bold bg-transparent rounded-full uppercase tracking-widest cursor-pointer overflow-hidden group";
  const style = {
    border: `2px solid ${glowColor}`,
    color,
    textShadow: `0 0 10px ${glowColor}`,
    boxShadow: `0 0 15px ${glowColor}, inset 0 0 15px ${glowColor}20`,
  };
  const btn = (
    <motion.button
      onClick={onClick}
      className={cls}
      style={style}
      whileHover={{ boxShadow: `0 0 35px ${glowColor}`, scale: 1.03 }}
      whileTap={{ scale: 0.97 }}
    >
      <span
        className="absolute inset-0 opacity-0 group-hover:opacity-20 transition-opacity"
        style={{ backgroundColor: glowColor }}
      />
      <span className="relative z-10">{children}</span>
    </motion.button>
  );
  return href ? (
    <Link href={href} className="w-full sm:w-auto">
      {btn}
    </Link>
  ) : (
    btn
  );
};

/* ── CountdownUnit (hero display only) ── */
const CountdownUnit = ({
  value,
  label,
  color,
}: {
  value: number;
  label: string;
  color: string;
}) => (
  <div className="flex flex-col items-center">
    <div
      className="w-14 h-14 sm:w-20 sm:h-20 md:w-28 md:h-28 rounded-xl flex items-center justify-center text-xl sm:text-3xl md:text-5xl font-bold border"
      style={{
        borderColor: color,
        color,
        textShadow: `0 0 20px ${color}`,
        boxShadow: `0 0 20px ${color}40, inset 0 0 20px ${color}10`,
        background: "rgba(0,0,0,0.6)",
      }}
    >
      {String(value).padStart(2, "0")}
    </div>
    <span className="mt-1.5 text-[9px] sm:text-[10px] tracking-[0.3em] text-gray-500 uppercase">
      {label}
    </span>
  </div>
);

/* ── FAQ Data ── */
const faqs = [
  {
    q: "What can I expect at Dine at Night?",
    a: "Expect a curated lineup of food vendors, great music, and a vibrant atmosphere. Come ready to eat, explore, and experience the energy of Lagos at night.",
  },
  {
    q: "When is the next event?",
    a: "Our main event takes place annually in December, with special editions throughout the year. Follow us on Instagram or join our mailing list to be the first to know when tickets drop.",
  },
  {
    q: "How do I get tickets?",
    a: "Tickets are released online ahead of each event and are available until sold out. We recommend purchasing early as tickets are limited and previous editions have sold out.",
  },
  {
    q: "Is there an age limit?",
    a: "Yes, Dine at Night is strictly a 16+ event.",
  },
  {
    q: "How do I become a vendor?",
    a: "Vendors are selected through a curation process. You can apply through our vendor form, and our team reviews each application based on quality, originality, and fit. We’ll reach out if selected.",
  },
  {
    q: "What do you look for in vendors?",
    a: "We prioritise quality, originality, and strong food concepts. We’re looking for vendors who understand the experience and can deliver consistently within a high-energy environment.",
  },
  {
    q: "Is there a fee to vend?",
    a: "Yes. Selected vendors are required to pay a participation fee. Full details are shared with vendors upon acceptance.",
  },
  {
    q: "How do I become a sponsor? ",
    a: "For sponsorship enquiries, please email contact@dineatnight.com with your brand details and the type of partnership you have in mind. Our team will be in touch if there’s a fit.",
  },
];

/* ── Static carousel data ── */
const highlights = [
  {
    id: 1,
    icon: <Utensils className="w-12 h-12 mx-auto" />,
    title: "Curated Vendors",
    desc: "Handpicked food vendors serving the best bites in Lagos.",
    color: "#FFFF00",
    imageUrl:
      "https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800&q=80",
  },
  {
    id: 2,
    icon: <Music2 className="w-12 h-12 mx-auto" />,
    title: "Music & DJs",
    desc: "A curated soundtrack that keeps the energy high all night.",
    color: "#FF3333",
    imageUrl:
      "https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=800&q=80",
  },
  {
    id: 3,
    icon: <Camera className="w-12 h-12 mx-auto" />,
    title: "Content Corners",
    desc: "Instagrammable setups designed for the perfect shot.",
    color: "#00FF41",
    imageUrl:
      "https://images.unsplash.com/photo-1492691527719-9d1e07e534b4?w=800&q=80",
  },
  {
    id: 4,
    icon: <Wine className="w-12 h-12 mx-auto" />,
    title: "Bar Activations",
    desc: "Signature cocktails and drinks from top brands.",
    color: "#FFFF00",
    imageUrl:
      "https://images.unsplash.com/photo-1514362545857-3bc16c4c7d1b?w=800&q=80",
  },
  {
    id: 5,
    icon: <Moon className="w-12 h-12 mx-auto" />,
    title: "Open Air Neon Market",
    desc: "An immersive night market unlike anything in Lagos.",
    color: "#FF3333",
    imageUrl:
      "https://images.unsplash.com/photo-1533174072545-7a4b6ad7a6c3?w=800&q=80",
  },
];

/* ── Page ── */
/**
 * /event page UI. Rendered by app/event/page.tsx (server, ISR) with events
 * already loaded; live Firestore subscriptions then keep them up to date.
 */
export default function EventClient({
  initialActive,
  initialPast,
}: {
  /** Server-rendered events; null if the server read failed (client loads instead). */
  initialActive: SerializedEvent[] | null;
  initialPast: SerializedEvent[] | null;
}) {
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  const [ticketEvent, setTicketEvent] = useState<DanEvent | null>(null);
  // Door QR at the venue (lib/doorSales.ts): /event?buy=<eventId>&door=<code> opens checkout for that event
  const [doorCode, setDoorCode] = useState<string | undefined>(undefined);
  const buyLinkHandled = useRef(false);
  const [activeEvents, setActiveEvents] = useState<DanEvent[]>(() => hydrateEvents(initialActive ?? []));
  const [pastEvents, setPastEvents] = useState<DanEvent[]>(() => hydrateEvents(initialPast ?? []));
  const [loading, setLoading] = useState(initialPast === null);
  const [galleryPhotoUrls, setGalleryPhotoUrls] = useState<string[]>([]);
  const [toast, setToast] = useState<{
    message: string;
    type: "info" | "error" | "success";
  } | null>(null);
  const pastResolvedRef = useRef(initialPast !== null);

  useEffect(() => {
    // Browser cache only matters when the server render had no data
    if (initialActive !== null) return;
    const cachedActive = getCache<DanEvent[]>("dan_active_events");
    if (cachedActive) setActiveEvents(cachedActive);

    const cachedPast = getCache<DanEvent[]>("dan_past_events");
    if (cachedPast) {
      setPastEvents(cachedPast);
      setLoading(false);
      pastResolvedRef.current = true;
    }
  }, [initialActive]);

  useEffect(() => {
    if (buyLinkHandled.current) return;
    const params = new URLSearchParams(window.location.search);
    const buyId = params.get("buy");
    if (!buyId) return;
    const ev = activeEvents.find((e) => e.id === buyId);
    if (!ev) return; // not loaded yet (or not on sale): the page shows the events as usual
    buyLinkHandled.current = true;
    const door = params.get("door") ?? undefined;
    // Off the address bar, so a refresh or shared link doesn't reopen checkout
    window.history.replaceState(null, "", window.location.pathname);
    setDoorCode(door);
    setTicketEvent(ev);
  }, [activeEvents]);

  useEffect(() => {
    getAllGalleryItems()
      .then((items) => {
        const photos = items
          .filter((i) => i.type === "photo")
          .map((i) => i.src as string);
        // Shuffle and pick up to 6
        const shuffled = [...photos]
          .sort(() => Math.random() - 0.5)
          .slice(0, 6);
        setGalleryPhotoUrls(shuffled);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const unsubActive = subscribeActiveEvents((evs) => {
      setActiveEvents(evs);
      setCache("dan_active_events", evs);
    });
    const unsubPast = subscribePastEvents((evs) => {
      setPastEvents(evs);
      setCache("dan_past_events", evs);
      if (!pastResolvedRef.current) {
        setLoading(false);
        pastResolvedRef.current = true;
      }
    });

    return () => {
      unsubActive();
      unsubPast();
    };
  }, []);

  const nextEventDate =
    activeEvents.length > 0 ? (activeEvents[0].date?.toDate?.() ?? null) : null;
  const countdown = useCountdown(nextEventDate);

  return (
    <div className="relative w-full min-h-screen bg-black overflow-x-hidden">
      {/* ── HERO ── */}
      <section className="relative flex flex-col items-center justify-center h-[50vh] px-6 text-center pt-24 pb-16 overflow-hidden">
        <HeroCarousel accent="#00FF41" />

        {/* Neon radial glow on top */}
        <div
          className="absolute inset-0 pointer-events-none z-[1]"
          style={{
            background:
              "radial-gradient(ellipse 80% 60% at 50% 0%, rgba(255,255,0,0.06) 0%, transparent 70%)",
          }}
        />

        {/* Text content */}
        <motion.h1
          className="relative z-10 text-5xl sm:text-7xl md:text-8xl uppercase tracking-tight leading-none"
          style={{
            color: "transparent",
            WebkitTextStroke: "2px #FFFF00",
            textShadow: "0 0 40px rgba(255,255,0,0.4)",
          }}
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, delay: 0.1 }}
        >
          Events
        </motion.h1>
        <motion.p
          className="relative z-10 mt-4 text-lg sm:text-2xl tracking-widest italic"
          style={{
            color: "#FF3333",
            textShadow: "0 0 15px rgba(255,51,51,0.6)",
          }}
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, delay: 0.25 }}
        >
          For those who dine after dark
        </motion.p>
        <motion.div
          className="relative z-10 mt-10 flex flex-col sm:flex-row gap-4 w-full sm:w-auto px-4 sm:px-0"
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, delay: 0.55 }}
        >
          <NeonButton
            color="#FFFF00"
            glowColor="rgba(255,255,0,0.65)"
            onClick={() => {
              if (activeEvents.length > 0) {
                const ev = activeEvents[0];
                // Always use the site's own checkout; externalTicketUrl is kept in admin but not used.
                track("buy_tickets_click", { eventTitle: ev.title, type: "modal" });
                setTicketEvent(ev);
              } else {
                setToast({
                  message: "No upcoming events available for ticket purchase.",
                  type: "info",
                });
              }
            }}
          >
            Buy Tickets
          </NeonButton>
        </motion.div>
      </section>

      {!loading && activeEvents.length > 0 && <NeonMarquee />}

      {/* ── COUNTDOWN ── */}
      {!loading && activeEvents.length > 0 && (
        <SectionFadeIn>
          <section className="relative z-10 pt-10 pb-5 px-6 bg-black/80 border-y border-white/5">
            <div className="max-w-3xl mx-auto text-center">
              {nextEventDate ? (
                <>
                  <p className="text-xs tracking-[0.4em] uppercase text-gray-500 mb-8">
                    {countdown.live ? activeEvents[0]?.title ?? "Next Edition" : `Countdown to ${activeEvents[0]?.title ?? "Next Edition"}`}
                  </p>
                  {countdown.live ? (
                    <LiveBadge large />
                  ) : (
                    <div className="flex items-start justify-center gap-2 sm:gap-4 md:gap-8">
                      <CountdownUnit
                        value={countdown.days}
                        label="Days"
                        color="#FFFF00"
                      />
                      <span className="text-xl sm:text-3xl md:text-5xl font-bold text-gray-700 mt-2 sm:mt-3 md:mt-4">
                        :
                      </span>
                      <CountdownUnit
                        value={countdown.hours}
                        label="Hours"
                        color="#FF3333"
                      />
                      <span className="text-xl sm:text-3xl md:text-5xl font-bold text-gray-700 mt-2 sm:mt-3 md:mt-4">
                        :
                      </span>
                      <CountdownUnit
                        value={countdown.minutes}
                        label="Minutes"
                        color="#00FF41"
                      />
                      <span className="text-xl sm:text-3xl md:text-5xl font-bold text-gray-700 mt-2 sm:mt-3 md:mt-4">
                        :
                      </span>
                      <CountdownUnit
                        value={countdown.seconds}
                        label="Seconds"
                        color="#FFFF00"
                      />
                    </div>
                  )}
                  <p className="mt-8 text-gray-600 text-sm tracking-widest uppercase">
                    {nextEventDate.toLocaleDateString("en-NG", {
                      weekday: "long",
                      day: "numeric",
                      month: "long",
                      year: "numeric",
                    })}{" "}
                    · {activeEvents[0]?.venue}
                  </p>
                </>
              ) : (
                <p className="text-gray-600 text-sm tracking-widest uppercase">
                  No upcoming events scheduled. Subscribe below to be first to
                  know.
                </p>
              )}
            </div>
          </section>
        </SectionFadeIn>
      )}

      {/* ── ACTIVE EVENTS ── */}
      {!loading && activeEvents.length > 0 && (
        <SectionFadeIn>
          <section className="relative z-10 pt-10 pb-5 px-6 md:px-16 bg-black/75">
            <div className="max-w-5xl mx-auto">
              <h2
                className="text-4xl md:text-5xl uppercase tracking-wider text-center mb-12"
                style={{
                  color: "transparent",
                  WebkitTextStroke: "2px #FFFF00",
                  textShadow: "0 0 20px rgba(255,255,0,0.3)",
                }}
              >
                Upcoming Events
              </h2>
              <div className="space-y-6">
                {activeEvents.map((ev) => (
                  <div key={ev.id} className="space-y-4">
                    <UpcomingEventCard
                      ev={ev}
                      onBuy={(e) => {
                        // Always use the site's own checkout; externalTicketUrl is kept in admin but not used.
                        track("buy_tickets_click", { eventTitle: e.title, type: "modal" });
                        setTicketEvent(e);
                      }}
                    />
                    {/* Venue map, when the admin has set the venue's position */}
                    <VenueLocation ev={ev} />
                  </div>
                ))}
              </div>
            </div>
          </section>
        </SectionFadeIn>
      )}

      {!loading && activeEvents.length > 0 && <NeonMarquee />}
      {/* ── SPONSORS (under the event poster) ── */}
      {(() => {
        const allSponsors = [...activeEvents, ...pastEvents]
          .flatMap((ev) => ev.sponsors ?? [])
          .filter(
            (sp, idx, arr) => arr.findIndex((s) => s.name === sp.name) === idx,
          );
        if (loading || allSponsors.length === 0) return null;
        return (
          <SectionFadeIn>
            <section className="relative z-10 py-14 px-6 md:px-16 bg-black/80 border-t border-white/5">
              <div className="text-center mb-8">
                <p className="text-xs tracking-[0.4em] uppercase text-gray-600">
                  Proudly Supported By
                </p>
              </div>
              <SponsorStrip sponsors={allSponsors} />
            </section>
          </SectionFadeIn>
        );
      })()}

      {/* ── WHAT TO EXPECT Carousel ── */}
      {/* ── PAST EDITIONS Carousel (from Firebase) ── */}
      {!loading && pastEvents.length > 0 && (
        <SectionFadeIn>
          <section className="relative z-10 py-20 px-6 md:px-16 bg-black/85 border-t border-white/5">
            <div className="max-w-5xl mx-auto">
              <h2
                className="text-4xl md:text-5xl uppercase tracking-wider text-center mb-12"
                style={{
                  color: "transparent",
                  WebkitTextStroke: "2px #FF3333",
                  textShadow: "0 0 20px rgba(255,51,51,0.3)",
                }}
              >
                Past Events
              </h2>
              <PastEventsGrid events={pastEvents} />
            </div>
          </section>
        </SectionFadeIn>
      )}
      <NeonMarquee />

      <SectionFadeIn>
        <section className="relative z-10 pt-10 pb-5 px-6 md:px-16 bg-black/75">
          <div className="max-w-3xl mx-auto">
            <Carousel
              title="What to Expect"
              accentColor="#00FF41"
              glowColor="rgba(0,255,65,0.4)"
              autoPlayInterval={4000}
              items={highlights.map((h, idx) => ({
                id: h.id,
                content: (
                  <div
                    className="rounded-xl border overflow-hidden relative mx-2 h-[30vh]"
                    style={{ borderColor: `${h.color}30` }}
                  >
                    {/* Background image — use real gallery photo when available */}
                    <div className="absolute inset-0">
                      <img
                        src={galleryPhotoUrls[idx] ?? h.imageUrl}
                        alt={h.title}
                        className="w-full h-full object-cover"
                      />
                      <div
                        className="absolute inset-0"
                        style={{
                          background: `linear-gradient(to bottom, rgba(0,0,0,0.55) 0%, rgba(0,0,0,0.82) 60%, rgba(0,0,0,0.95) 100%)`,
                        }}
                      />
                      {/* Neon color tint overlay */}
                      <div
                        className="absolute inset-0"
                        style={{ background: `${h.color}0a` }}
                      />
                    </div>

                    {/* Content */}
                    <div className="relative z-10 p-8 text-center">
                      <div
                        className="mb-4"
                        style={{
                          color: h.color,
                          filter: `drop-shadow(0 0 12px ${h.color}cc)`,
                        }}
                      >
                        {h.icon}
                      </div>
                      <h3
                        className="text-2xl font-bold uppercase tracking-wide mb-3"
                        style={{
                          color: h.color,
                          textShadow: `0 0 20px ${h.color}80`,
                        }}
                      >
                        {h.title}
                      </h3>
                      <p className="text-gray-300 text-base leading-relaxed max-w-sm mx-auto">
                        {h.desc}
                      </p>
                    </div>
                  </div>
                ),
              }))}
            />
          </div>
        </section>
      </SectionFadeIn>
      <NeonMarquee />

      {/* ── TESTIMONIALS (live from Firestore) ── */}
      <SectionFadeIn>
        <section className="relative z-10 pt-10 pb-5 px-6 md:px-16 bg-black/75 border-t border-white/5">
          <div className="max-w-5xl mx-auto">
            <TestimonialSection
              title="What They Say"
              accentColor="#00FF41"
              showForm={true}
            />
          </div>
        </section>
      </SectionFadeIn>
      <NeonMarquee />

      {/* ── FAQ ── */}
      <SectionFadeIn>
        <section className="relative z-10 pt-10 pb-5 px-6 md:px-16 bg-black/75">
          <div className="max-w-3xl mx-auto">
            <h2
              className="text-4xl md:text-5xl uppercase tracking-wider text-center mb-14"
              style={{
                color: "transparent",
                WebkitTextStroke: "2px #FFFF00",
                textShadow: "0 0 20px rgba(255,255,0,0.4)",
              }}
            >
              FAQ
            </h2>
            <div className="space-y-3">
              {faqs.map((faq, i) => (
                <motion.div
                  key={i}
                  className="rounded-xl border overflow-hidden"
                  style={{
                    borderColor:
                      openFaq === i ? "#FFFF00" : "rgba(255,255,255,0.07)",
                    boxShadow:
                      openFaq === i ? "0 0 20px rgba(255,255,0,0.15)" : "none",
                  }}
                >
                  <button
                    className="w-full flex items-center justify-between px-5 py-4 text-left"
                    onClick={() => setOpenFaq(openFaq === i ? null : i)}
                  >
                    <span className="text-gray-200 text-sm sm:text-base font-medium pr-4">
                      {faq.q}
                    </span>
                    <span
                      className="text-xl flex-shrink-0 transition-transform duration-300"
                      style={{
                        color: "#FFFF00",
                        transform:
                          openFaq === i ? "rotate(45deg)" : "rotate(0deg)",
                      }}
                    >
                      +
                    </span>
                  </button>
                  {openFaq === i && (
                    <motion.div
                      className="px-5 pb-5"
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      transition={{ duration: 0.3 }}
                    >
                      <p className="text-gray-500 text-sm leading-relaxed">
                        {faq.a}
                      </p>
                    </motion.div>
                  )}
                </motion.div>
              ))}
            </div>
          </div>
        </section>
      </SectionFadeIn>

      {/* ── SUBSCRIBE CTA ── */}
      <SectionFadeIn>
        <section className="relative z-10 pt-10 pb-5 px-6 text-center bg-black/90 border-t border-white/5">
          <div className="max-w-2xl mx-auto space-y-6">
            <h2
              className="text-3xl sm:text-5xl font-bold uppercase tracking-wider"
              style={{
                color: "#FFFF00",
                textShadow: "0 0 30px rgba(255,255,0,0.5)",
              }}
            >
              Don&apos;t Miss {activeEvents[0]?.title ?? "The Next Edition"}
            </h2>
            <p className="text-gray-400 text-base">
              Subscribe for early-bird access, vendor reveals, and exclusive
              updates.
            </p>
            <div className="flex flex-col sm:flex-row gap-4 justify-center items-center">
              <input
                type="email"
                placeholder="Enter your email"
                className="px-6 py-3 bg-white/5 border border-white/15 rounded-full text-white focus:outline-none focus:border-[#FFFF00] transition-all w-full sm:w-80 placeholder:text-gray-700"
              />
              <NeonButton color="#FFFF00" glowColor="rgba(255,255,0,0.65)">
                Notify Me
              </NeonButton>
            </div>
          </div>
        </section>
      </SectionFadeIn>
      <NeonMarquee />

      <Footer />

      {/* Modals */}
      <AnimatePresence>
        {ticketEvent && (
          <TicketModal
            initialEvent={ticketEvent}
            // From the door QR: just this event, with its door code
            events={doorCode ? [activeEvents.find((e) => e.id === ticketEvent.id) ?? ticketEvent] : activeEvents}
            doorCode={doorCode}
            onClose={() => {
              setTicketEvent(null);
              setDoorCode(undefined);
            }}
          />
        )}
        {toast && (
          <Toast
            message={toast.message}
            type={toast.type}
            onClose={() => setToast(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
