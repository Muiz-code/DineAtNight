"use client";

import Image, { type StaticImageData } from "next/image";
import Link from "next/link";
import { Clapperboard, Grid3x3, Instagram, Repeat2, SquareUser } from "lucide-react";
import { galleryLoader } from "@/lib/galleryImages";
import type { DanEvent, DanGalleryItem } from "@/lib/firestore";

export const IG_URL = "https://www.instagram.com/dineatnight.ng/";
const TIKTOK_URL = "https://tiktok.com/@dineatnight.ng";
const IG_HANDLE = "dineatnight.ng";
const IG_RING = "linear-gradient(45deg, #feda75, #fa7e1e, #d62976, #962fbf, #4f5bd5)";

const short = (d: Date) =>
  d.toLocaleString("en-GB", { timeZone: "Africa/Lagos", month: "short", year: "2-digit" }).replace(" ", " '").toUpperCase();

/**
 * "Follow the Night": laid out like the Instagram profile page (ring avatar,
 * stats, bio, buttons, highlights, tabs, 3-column grid). Numbers are the
 * site's own (editions, vendors, tickets), not live Instagram counts.
 * Everything links out to the real profile.
 */
export default function InstagramProfile({
  logo,
  photos,
  events,
  nextEvent,
  stats,
}: {
  logo: StaticImageData | string;
  /** Photos for the grid (one row of 3) */
  photos: DanGalleryItem[];
  /** Highlights: each event's poster (upcoming first) */
  events: DanEvent[];
  nextEvent?: DanEvent;
  stats: { value: string; label: string }[];
}) {
  const nextDate = nextEvent?.date?.toDate?.();
  const highlights = events.filter((e) => e.imageUrl).slice(0, 6);

  return (
    <div className="max-w-[760px] mx-auto text-left pointer-events-auto">
      {/* Header: avatar + name, stats, bio */}
      <div className="flex items-center gap-5 sm:gap-12 px-1 sm:px-8">
        <a href={IG_URL} target="_blank" rel="noopener noreferrer" aria-label="Dine At Night on Instagram" className="shrink-0">
          <span className="block rounded-full p-[3px]" style={{ background: IG_RING }}>
            <span className="block rounded-full p-[3px] bg-black">
              <Image
                src={logo}
                alt=""
                width={150}
                height={150}
                className="w-[76px] h-[76px] sm:w-[150px] sm:h-[150px] rounded-full object-contain bg-black p-2 sm:p-4"
              />
            </span>
          </span>
        </a>

        <div className="min-w-0 flex-1">
          <a href={IG_URL} target="_blank" rel="noopener noreferrer" className="text-lg sm:text-xl font-semibold text-white hover:underline">
            {IG_HANDLE}
          </a>
          <ul className="mt-2 sm:mt-4 flex gap-4 sm:gap-8 text-white">
            {stats.map((s) => (
              <li key={s.label} className="flex flex-col sm:flex-row sm:gap-1.5 leading-tight">
                <span className="font-semibold">{s.value}</span>
                <span className="text-sm text-gray-300">{s.label}</span>
              </li>
            ))}
          </ul>
          {/* Bio sits under the stats on wider screens */}
          <Bio className="hidden sm:block mt-4" nextEvent={nextEvent} nextDate={nextDate} />
        </div>
      </div>
      <Bio className="sm:hidden mt-3 px-1" nextEvent={nextEvent} nextDate={nextDate} />

      {/* Buttons */}
      <div className="mt-4 sm:mt-6 grid grid-cols-2 gap-2 sm:px-8">
        <a
          href={IG_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-lg bg-[#0095f6] hover:bg-[#1877f2] py-2 text-center text-sm font-semibold text-white transition-colors"
        >
          Follow
        </a>
        <a
          href={TIKTOK_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-lg bg-[#262626] hover:bg-[#363636] py-2 text-center text-sm font-semibold text-white transition-colors"
        >
          TikTok
        </a>
      </div>

      {/* Highlights: event posters */}
      {highlights.length > 0 && (
        <div className="mt-6 sm:mt-10 flex gap-4 sm:gap-10 overflow-x-auto px-1 sm:px-8 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {highlights.map((ev) => {
            const d = ev.date?.toDate?.();
            const upcoming = ev.status === "active";
            return (
              <Link
                key={ev.id}
                href={upcoming ? "/event" : `/gallery?event=${ev.id}`}
                className="shrink-0 flex flex-col items-center gap-1.5 group"
              >
                <span className="block rounded-full p-[2px]" style={{ background: upcoming ? IG_RING : "#3a3a3a" }}>
                  <span className="block rounded-full p-[2px] bg-black">
                    <span className="relative block w-14 h-14 sm:w-[77px] sm:h-[77px] rounded-full overflow-hidden">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={ev.imageUrl} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover transition-transform duration-300 group-hover:scale-110" />
                    </span>
                  </span>
                </span>
                <span className="text-[11px] sm:text-xs font-semibold text-white max-w-[72px] truncate">
                  {upcoming ? "NEXT UP" : d ? short(d) : ev.title}
                </span>
              </Link>
            );
          })}
        </div>
      )}

      {/* Tabs (the grid one is "selected") */}
      <div className="mt-6 sm:mt-10 border-t border-white/15 grid grid-cols-4 text-gray-500" aria-hidden>
        {[Grid3x3, Clapperboard, Repeat2, SquareUser].map((Icon, i) => (
          <span key={i} className={`flex justify-center py-3 ${i === 0 ? "text-white border-t border-white -mt-px" : ""}`}>
            <Icon className="w-5 h-5 sm:w-6 sm:h-6" strokeWidth={1.8} />
          </span>
        ))}
      </div>

      {/* Grid: edge to edge on phones, 3 across like Instagram */}
      <div className="grid grid-cols-3 gap-[2px] sm:gap-1 -mx-6 sm:mx-0">
        {photos.map((p) => (
          <a
            key={p.id}
            href={IG_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="See more on Instagram"
            className="relative aspect-[4/5] overflow-hidden bg-[#111] group"
          >
            <Image
              src={p.src}
              loader={galleryLoader(p)}
              alt=""
              fill
              sizes="(max-width: 640px) 33vw, 255px"
              className="object-cover"
            />
            <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/40 transition-colors">
              <Instagram className="w-7 h-7 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
            </span>
          </a>
        ))}
      </div>
    </div>
  );
}

function Bio({ className, nextEvent, nextDate }: { className: string; nextEvent?: DanEvent; nextDate?: Date }) {
  return (
    <div className={`text-sm text-white leading-snug ${className}`}>
      <p className="font-semibold">Dine At Night</p>
      <p>Nigeria&apos;s First Night Food Market 🌙</p>
      {nextEvent && nextDate && (
        <p>
          {nextEvent.title} ·{" "}
          {nextDate.toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "long", year: "numeric" })}
        </p>
      )}
      <Link href="/event" className="font-semibold text-[#e0f1ff] hover:underline">
        🎟️ Get tickets
      </Link>
    </div>
  );
}
