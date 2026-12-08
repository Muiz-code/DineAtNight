"use client";

/**
 * The public event cards, shared by the home page and /event so both always
 * look and size the same:
 *  - UpcomingEventCard: poster, date badge, countdown, prices and Buy button
 *  - PastEventsGrid / PastEventCard: compact poster cards linking to the gallery
 *
 * Posters sit in a fixed 4:5 frame (the flyer shape) on a blurred copy of
 * themselves, so a poster of any shape is shown whole and every card is the
 * same height.
 */

import { useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Calendar, Camera, ChevronDown, MapPin } from "lucide-react";
import VenueLocation, { useDirectionsUrl } from "./VenueLocation";
import type { DanEvent } from "@/lib/firestore";

const YELLOW = "#FFFF00";
const RED = "#FF3333";
const TZ = "Africa/Lagos";

function dateParts(ev: DanEvent) {
  const d = ev.date?.toDate?.();
  if (!d) return null;
  const f = (o: Intl.DateTimeFormatOptions) => d.toLocaleString("en-GB", { timeZone: TZ, ...o });
  return {
    date: d,
    day: f({ day: "numeric" }),
    month: f({ month: "short" }).toUpperCase(),
    weekday: f({ weekday: "short" }).toUpperCase(),
    long: f({ weekday: "long", day: "numeric", month: "long", year: "numeric" }),
    monthYear: f({ month: "short", year: "numeric" }).toUpperCase(),
    time: f({ hour: "numeric", minute: "2-digit", hour12: true }).replace(":00", "").toUpperCase(),
  };
}

/** One half's outline: the card edge, in the card's yellow, brighter on hover. */
const OUTLINE =
  "pointer-events-none absolute inset-0 z-10 border border-[#FFFF00]/25 group-hover:border-[#FFFF00]/50 transition-colors duration-300";

/** The outline around a tear-line bite: a ring just outside the 14px hole, so each half draws its own half of it. */
const RING =
  "pointer-events-none absolute z-10 w-[30px] h-[30px] rounded-full border border-[#FFFF00]/25 group-hover:border-[#FFFF00]/50 transition-colors duration-300";

const naira = (n: number) => `₦${n.toLocaleString("en-NG")}`;

/**
 * A poster filling its frame. `fill`: cover the frame (may trim the edges
 * a little when the frame is taller than the poster). Otherwise the whole
 * poster shows, on a blurred copy of itself.
 */
function Poster({ src, alt, accent, fill = false }: { src?: string; alt: string; accent: string; fill?: boolean }) {
  if (!src) {
    return (
      <div
        className="absolute inset-0"
        style={{ background: `radial-gradient(ellipse at center, ${accent}22, #030303)` }}
      />
    );
  }
  if (fill) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={alt}
        decoding="async"
        className="absolute inset-0 w-full h-full object-cover object-center transition-transform duration-500 group-hover:scale-[1.03]"
      />
    );
  }
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" aria-hidden className="absolute inset-0 w-full h-full object-cover scale-110 blur-2xl opacity-60" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        className="absolute inset-0 w-full h-full object-contain transition-transform duration-500 group-hover:scale-[1.03]"
      />
    </>
  );
}

function Corners({ color }: { color: string }) {
  return (
    <>
      <span className="pointer-events-none absolute top-0 left-0 w-8 h-8 z-20" style={{ borderTop: `2px solid ${color}`, borderLeft: `2px solid ${color}` }} />
      <span className="pointer-events-none absolute bottom-0 right-0 w-8 h-8 z-20" style={{ borderBottom: `2px solid ${color}`, borderRight: `2px solid ${color}` }} />
    </>
  );
}

/* ── Upcoming ──────────────────────────────────────────────────────────── */

export function UpcomingEventCard({ ev, onBuy }: { ev: DanEvent; onBuy: (ev: DanEvent) => void }) {
  const [open, setOpen] = useState(false);
  // Desktop: description starts at 3 lines so the poster beside it isn't cropped much
  const [more, setMore] = useState(false);
  const longDescription = (ev.description?.length ?? 0) > 220;
  const when = dateParts(ev);
  // Venue opens directions once an admin has set its map position
  const directions = useDirectionsUrl(ev.venueLocation?.mapUrl ? ev.venueLocation : null, ev.venue);
  const soldOut = ev.totalTickets - (ev.soldTickets ?? 0) <= 0;
  const tiers = ev.ticketTypes ?? [];
  const fromPrice = tiers.length ? Math.min(...tiers.map((t) => t.price)) : ev.ticketPrice;
  const status = soldOut
    ? { label: "Sold out", color: RED }
    : ev.gateSalesOpen
      ? { label: "Door sales open", color: "#00FF41" }
      : null;
  const hasDetails = !!ev.description || ev.highlights?.length > 0 || tiers.length > 0;

  return (
    <motion.article
      data-event-card
      className="relative w-full max-w-5xl mx-auto rounded-2xl overflow-hidden grid md:grid-cols-2 group"
      // drop-shadow (not box-shadow) so the glow follows the tear-line bites instead of a straight edge over them
      style={{ filter: "drop-shadow(0 0 15px rgba(255,255,0,0.08))" }}
      whileHover={{ filter: "drop-shadow(0 0 20px rgba(255,255,0,0.16))" }}
    >
      <Corners color={YELLOW} />

      {/* Poster. The spacer gives the 4:5 height; on desktop the column can grow taller with the text. */}
      {/* Each half has its own outline (not the tear side) and see-through bites (.dan-stub-a/-b in globals.css) */}
      <div className="dan-stub-a relative overflow-hidden bg-black">
        <span aria-hidden className={`${OUTLINE} rounded-t-2xl border-b-0 md:rounded-none md:rounded-l-2xl md:border-b md:border-r-0`} />
        {/* Bite outlines: phones bottom-left/right; desktop top-right/bottom-right */}
        <span aria-hidden className={`${RING} -left-[15px] -bottom-[15px] md:left-auto md:bottom-auto md:-right-[15px] md:-top-[15px]`} />
        <span aria-hidden className={`${RING} -right-[15px] -bottom-[15px]`} />
        <div className="aspect-[4/5]" />
        <Poster src={ev.imageUrl} alt={ev.title} accent={YELLOW} fill />
        <div className="absolute inset-x-0 bottom-0 h-20 md:hidden" style={{ background: "linear-gradient(to bottom, transparent, #0b0b0b)" }} />

        {when && (
          <div
            className="absolute top-4 left-4 z-10 rounded-xl px-3 py-2 text-center leading-none backdrop-blur-md"
            style={{ background: "rgba(0,0,0,0.65)", border: "1px solid rgba(255,255,0,0.4)" }}
          >
            <p className="text-[10px] font-bold tracking-[0.2em] text-gray-300">{when.weekday}</p>
            <p className="text-3xl font-black text-white mt-1">{when.day}</p>
            <p className="text-[11px] font-bold tracking-[0.2em] mt-1" style={{ color: YELLOW }}>{when.month}</p>
          </div>
        )}
        {status && (
          <span
            className="absolute top-4 right-4 z-10 rounded-full px-3 py-1 text-[10px] font-bold uppercase tracking-widest backdrop-blur-md"
            style={{ background: "rgba(0,0,0,0.65)", color: status.color, border: `1px solid ${status.color}66` }}
          >
            {status.label}
          </span>
        )}
      </div>

      {/* Details, behind a ticket-stub tear line: across on phones, down the middle on desktop */}
      <div
        className="dan-stub-b relative flex flex-col gap-5 p-5 sm:p-6 md:p-8 min-w-0 border-t-[3px] md:border-t-0 md:border-l-[3px] border-dashed"
        style={{ borderColor: "rgba(255,255,0,0.45)", background: "linear-gradient(135deg, #0b0b0b, #040404)" }}
      >
        <span aria-hidden className={`${OUTLINE} rounded-b-2xl border-t-0 md:rounded-none md:rounded-r-2xl md:border-t md:border-l-0`} />
        {/* Bite outlines (offset 3px for the dashed tear border): phones top-left/right; desktop top-left/bottom-left */}
        <span aria-hidden className={`${RING} -top-[18px] -left-[15px] md:-top-[15px] md:-left-[18px]`} />
        <span aria-hidden className={`${RING} -top-[18px] -right-[15px] md:top-auto md:right-auto md:-bottom-[15px] md:-left-[18px]`} />
        <div className="space-y-2">
          <h3
            className="text-2xl md:text-4xl font-bold uppercase tracking-wide leading-tight break-words"
            style={{ color: YELLOW, textShadow: "0 0 20px rgba(255,255,0,0.45)" }}
          >
            {ev.title}
          </h3>
          {when && (
            <p className="text-gray-300 text-sm flex items-center gap-2">
              <Calendar className="w-4 h-4 shrink-0 text-gray-500" />
              <span>
                {when.long} · {when.time}
              </span>
            </p>
          )}
          {ev.venue && (
            <p className="text-gray-400 text-sm flex items-center gap-2">
              <MapPin className="w-4 h-4 shrink-0 text-gray-500" />
              {directions ? (
                <a
                  href={directions}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline decoration-white/20 underline-offset-4 hover:text-white hover:decoration-[#FFFF00]"
                >
                  {ev.venue}
                </a>
              ) : (
                <span>{ev.venue}</span>
              )}
            </p>
          )}
        </div>

        {/* One block, so the folded details leave no gap on phones */}
        <div>
        {hasDetails && (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="flex md:hidden items-center justify-between w-full py-2 border-t text-xs font-bold uppercase tracking-widest"
            style={{ borderColor: "rgba(255,255,0,0.12)", color: open ? "rgba(255,255,0,0.9)" : "rgba(255,255,0,0.6)" }}
          >
            {open ? "Hide details" : "Tickets & details"}
            <ChevronDown className="w-4 h-4 transition-transform duration-300" style={{ transform: open ? "rotate(180deg)" : "none" }} />
          </button>
        )}

        {/* Always open on desktop; folds away on phones */}
        <div
          className={`grid transition-all duration-300 ease-in-out md:grid-rows-[1fr] md:opacity-100 ${
            open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
          }`}
        >
          <div className="overflow-hidden min-h-0 flex flex-col gap-4 pt-3 md:pt-0">
            {tiers.length > 0 && (
              <div>
                <p className="text-gray-600 text-[10px] uppercase tracking-widest mb-2">Tickets</p>
                {/* A price list: name left, price right; two columns on wider screens */}
                <ul
                  className="grid sm:grid-cols-2 gap-x-6 rounded-xl border px-4 py-1"
                  style={{ borderColor: "rgba(255,255,0,0.18)", background: "rgba(255,255,0,0.03)" }}
                >
                  {tiers.map((tier, i) => (
                    <li
                      key={`${tier.name}-${i}`}
                      className="flex items-baseline justify-between gap-3 py-2.5 border-b border-white/[0.06] last:border-b-0 sm:[&:nth-last-child(2):nth-child(odd)]:border-b-0"
                    >
                      <span className="text-[11px] font-bold uppercase tracking-widest text-gray-200 leading-snug min-w-0">{tier.name}</span>
                      <span className="text-sm font-bold tabular-nums shrink-0" style={{ color: YELLOW }}>
                        {naira(tier.price)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {ev.description && (
              <div>
                <p className={`text-gray-400 text-sm leading-relaxed ${longDescription && !more ? "md:line-clamp-3" : ""}`}>{ev.description}</p>
                {longDescription && (
                  <button
                    type="button"
                    onClick={() => setMore((m) => !m)}
                    aria-expanded={more}
                    className="hidden md:inline mt-1 text-xs font-bold uppercase tracking-widest text-[#FFFF00]/80 hover:text-[#FFFF00]"
                  >
                    {more ? "Show less" : "Read more"}
                  </button>
                )}
              </div>
            )}
            {ev.highlights?.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {ev.highlights.map((h) => (
                  <span
                    key={h}
                    className="text-xs px-3 py-1 rounded-full border"
                    style={{ borderColor: "rgba(255,255,0,0.2)", color: "rgba(255,255,0,0.7)" }}
                  >
                    {h}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
        </div>

        {/* Venue map, when the admin has set it */}
        <VenueLocation ev={ev} />

        {/* Price + Buy, always at the bottom */}
        <div className="mt-auto pt-4 border-t flex items-center gap-4" style={{ borderColor: "rgba(255,255,255,0.08)" }}>
          <div className="shrink-0 leading-tight">
            <p className="text-[10px] uppercase tracking-widest text-gray-500">{tiers.length > 1 ? "From" : "Price"}</p>
            <p className="text-xl font-bold text-white">{naira(fromPrice)}</p>
          </div>
          {/* Ticket-shaped button (styles: .dan-ticket in globals.css) */}
          <motion.button
            type="button"
            disabled={soldOut}
            onClick={() => !soldOut && onBuy(ev)}
            className="dan-ticket-glow flex-1 md:flex-none md:ml-auto disabled:cursor-not-allowed"
            whileHover={!soldOut ? { scale: 1.04, rotate: -1.5 } : {}}
            whileTap={!soldOut ? { scale: 0.97 } : {}}
          >
            <span data-off={soldOut || undefined} className="dan-ticket w-full text-sm font-black uppercase tracking-widest">
              {soldOut ? "Sold out" : "Buy tickets"}
            </span>
          </motion.button>
        </div>
      </div>

    </motion.article>
  );
}

/* ── Past ──────────────────────────────────────────────────────────────── */

export function PastEventCard({ ev }: { ev: DanEvent }) {
  const when = dateParts(ev);
  return (
    <Link
      href={`/gallery?event=${ev.id}`}
      data-past-event-card
      className="relative flex flex-row sm:flex-col rounded-2xl border overflow-hidden group transition-all duration-300 hover:-translate-y-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#FF3333]"
      style={{ borderColor: "rgba(255,51,51,0.25)", background: "linear-gradient(160deg, #0b0b0b, #040404)" }}
    >
      <Corners color={RED} />

      {/* Phones: poster down the left, full card height (a compact row). Larger screens: poster on top. */}
      <div className="relative overflow-hidden bg-black w-[104px] shrink-0 sm:w-auto">
        <div className="aspect-[4/5]" />
        <Poster src={ev.imageUrl} alt={ev.title} accent={RED} fill />
        <div className="hidden sm:block absolute inset-x-0 bottom-0 h-16" style={{ background: "linear-gradient(to bottom, transparent, #0b0b0b)" }} />
        <span
          className="hidden sm:inline-block absolute top-4 left-4 z-10 rounded-full px-3 py-1 text-[10px] font-bold uppercase tracking-widest backdrop-blur-md"
          style={{ background: "rgba(0,0,0,0.65)", color: RED, border: "1px solid rgba(255,51,51,0.45)" }}
        >
          {when ? when.monthYear : "Past event"}
        </span>
      </div>

      <div className="flex-1 min-w-0 flex flex-col gap-1.5 sm:gap-3 p-3.5 sm:p-5 sm:pt-3">
        <p className="sm:hidden text-[10px] font-bold uppercase tracking-widest" style={{ color: RED }}>
          {when ? when.monthYear : "Past event"}
        </p>
        <h3
          className="text-base sm:text-xl md:text-2xl font-bold uppercase tracking-wide leading-tight max-sm:line-clamp-2"
          style={{ color: RED, textShadow: "0 0 18px rgba(255,51,51,0.45)" }}
        >
          {ev.title}
        </h3>
        <p className="text-gray-400 text-xs flex flex-wrap items-center gap-x-3 gap-y-1">
          {/* Phones already show the month tag above, so the full date is sm+ only */}
          {when && (
            <span className="max-sm:hidden flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-gray-600" />
              {when.day} {when.month.charAt(0) + when.month.slice(1).toLowerCase()} {when.date.getFullYear()}
            </span>
          )}
          {ev.venue && (
            <span className="flex items-center gap-1.5 min-w-0">
              <MapPin className="w-3.5 h-3.5 shrink-0 text-gray-600" />
              <span className="truncate">{ev.venue}</span>
            </span>
          )}
        </p>
        {ev.description && <p className="max-sm:hidden text-gray-500 text-sm leading-relaxed line-clamp-2">{ev.description}</p>}
        <p
          className="mt-auto max-sm:self-start max-sm:mt-2 max-sm:rounded-full max-sm:border max-sm:px-3 max-sm:py-1.5 sm:pt-3 sm:border-t flex items-center gap-2 text-[10px] sm:text-xs font-bold uppercase tracking-widest"
          style={{ borderColor: "rgba(255,51,51,0.3)", color: RED }}
        >
          <Camera className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          View gallery
          <span className="sm:ml-auto transition-transform duration-300 group-hover:translate-x-1">→</span>
        </p>
      </div>
    </Link>
  );
}

/** Past events, centred so one or two cards don't sit off to one side. */
export function PastEventsGrid({ events }: { events: DanEvent[] }) {
  return (
    <div className="max-w-5xl mx-auto flex flex-wrap justify-center gap-6">
      {events.map((ev) => (
        <div key={ev.id} className="w-full sm:w-[calc(50%-12px)] lg:w-[calc(33.333%-16px)] flex">
          <div className="w-full flex flex-col [&>a]:flex-1">
            <PastEventCard ev={ev} />
          </div>
        </div>
      ))}
    </div>
  );
}
