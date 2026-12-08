"use client";

/**
 * Sponsor logos on the public pages (home and events). Every logo sits on the
 * same size tile; a sponsor set to a light background in the admin (dark
 * logos, or logos uploaded on a white box) gets a light tile so it reads.
 * More than four sponsors scroll slowly (paused on hover, still for people
 * who turn motion off); four or fewer sit in a centred row.
 */
import type { CSSProperties } from "react";
import type { DanSponsor } from "@/lib/firestore";

const TILE_W = 208; // px, md and up (w-52)
const GAP = 20;
const SPEED = 36; // px per second

/** Logo size as set in the admin logo editor (50–150%, default 100). */
export const logoScaleOf = (sp: Pick<DanSponsor, "logoScale">) =>
  Math.min(150, Math.max(50, Number(sp.logoScale) || 100)) / 100;

/** One sponsor tile, exactly as the site shows it (also the admin logo editor's preview). */
export function SponsorTile({ sp, hidden }: { sp: DanSponsor; hidden?: boolean }) {
  const light = sp.logoBg === "light";
  const scale = logoScaleOf(sp);
  return (
    <div
      className={`group/tile relative w-40 h-24 md:w-52 md:h-28 shrink-0 rounded-2xl flex items-center justify-center px-5 border transition-all duration-300 hover:-translate-y-0.5 ${
        light
          ? "bg-[#f4f4ef] border-white/80 hover:shadow-[0_0_28px_rgba(255,255,0,0.25)]"
          : "bg-[#0d0d0d] border-white/[0.08] hover:border-[#FFFF00]/40 hover:shadow-[0_0_28px_rgba(255,255,0,0.15)]"
      }`}
      title={sp.name || undefined}
      aria-hidden={hidden || undefined}
    >
      {sp.logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={sp.logoUrl}
          alt={hidden ? "" : sp.name || "Sponsor"}
          loading="lazy"
          draggable={false}
          className="object-contain select-none"
          style={{ maxHeight: `${Math.min(96, 58 * scale)}%`, maxWidth: `${Math.min(100, 85 * scale)}%` }}
        />
      ) : (
        <span className={`text-sm md:text-base font-bold uppercase tracking-wider text-center leading-tight ${light ? "text-black" : "text-white"}`}>
          {sp.name}
        </span>
      )}
    </div>
  );
}

export default function SponsorStrip({ sponsors }: { sponsors: DanSponsor[] }) {
  if (!sponsors.length) return null;

  if (sponsors.length <= 4) {
    return (
      <div className="flex flex-wrap items-center justify-center gap-4 md:gap-5">
        {sponsors.map((sp) => (
          <SponsorTile key={sp.name || sp.logoUrl} sp={sp} />
        ))}
      </div>
    );
  }

  // Two copies → moving by -50% lands exactly on the start: a seamless loop
  const duration = Math.round((sponsors.length * (TILE_W + GAP)) / SPEED);
  return (
    <div
      className="dan-sponsors relative overflow-hidden -mx-6 md:-mx-16 py-2"
      style={{
        maskImage: "linear-gradient(to right, transparent, #000 8%, #000 92%, transparent)",
        WebkitMaskImage: "linear-gradient(to right, transparent, #000 8%, #000 92%, transparent)",
      }}
    >
      <style>{`
        @keyframes dan-sponsors-scroll { from { transform: translateX(0); } to { transform: translateX(-50%); } }
        .dan-sponsors-track { animation: dan-sponsors-scroll var(--dan-sponsors-duration) linear infinite; will-change: transform; }
        .dan-sponsors:hover .dan-sponsors-track, .dan-sponsors:focus-within .dan-sponsors-track { animation-play-state: paused; }
        @media (prefers-reduced-motion: reduce) {
          .dan-sponsors { overflow-x: auto; }
          .dan-sponsors-track { animation: none; }
          .dan-sponsors-copy { display: none; }
        }
      `}</style>
      <ul
        className="dan-sponsors-track flex w-max"
        style={{ "--dan-sponsors-duration": `${duration}s` } as CSSProperties}
        aria-label="Sponsors"
      >
        {[0, 1].map((copy) =>
          sponsors.map((sp, i) => (
            <li
              key={`${copy}-${i}`}
              className={copy ? "dan-sponsors-copy" : undefined}
              style={{ paddingRight: GAP }}
              aria-hidden={copy ? true : undefined}
            >
              <SponsorTile sp={sp} hidden={copy === 1} />
            </li>
          )),
        )}
      </ul>
    </div>
  );
}
