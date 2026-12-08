"use client";

import type { DanEvent } from "@/lib/firestore";
import { LiveBadge, useCountdown } from "./CardCountdown";

const UNITS = [
  { key: "days", label: "Days", color: "#FFFF00" },
  { key: "hours", label: "Hours", color: "#FF3333" },
  { key: "minutes", label: "Minutes", color: "#00FF41" },
  { key: "seconds", label: "Seconds", color: "#FFFF00" },
] as const;

const SIZES = {
  band: {
    box: "w-14 h-14 sm:w-20 sm:h-20 md:w-28 md:h-28 text-xl sm:text-3xl md:text-5xl",
    colon: "text-xl sm:text-3xl md:text-5xl mt-2 sm:mt-3 md:mt-4",
    gap: "gap-2 sm:gap-4 md:gap-8",
  },
  hero: {
    box: "w-12 h-12 sm:w-16 sm:h-16 lg:w-[72px] lg:h-[72px] text-lg sm:text-2xl lg:text-3xl",
    colon: "text-lg sm:text-2xl lg:text-3xl mt-2 sm:mt-3 lg:mt-3.5",
    gap: "gap-1.5 sm:gap-2.5 lg:gap-3",
  },
};

type Variant = keyof typeof SIZES;

function CountdownUnit({ value, label, color, box }: { value: number; label: string; color: string; box: string }) {
  return (
    <div className="flex flex-col items-center">
      <div
        className={`${box} rounded-xl flex items-center justify-center font-bold border tabular-nums`}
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
      <span className="mt-1.5 text-[9px] sm:text-[10px] tracking-[0.3em] text-gray-400 uppercase">{label}</span>
    </div>
  );
}

/**
 * Countdown to the next event; "Happening now" once doors open.
 * - band: its own full-width section (event page)
 * - hero: compact, sits under the home hero buttons; hidden until mounted and once the event is over
 */
export default function BigCountdown({ event, variant = "band" }: { event: DanEvent; variant?: Variant }) {
  const date = event.date?.toDate?.() ?? null;
  const countdown = useCountdown(date);
  const title = event.title || "Next Edition";
  const size = SIZES[variant];

  // Lagos time on server and browser alike, so the page hydrates cleanly
  const when = date?.toLocaleDateString("en-NG", {
    timeZone: "Africa/Lagos",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  const timer = date && (
    <>
      <p className={`text-[10px] sm:text-xs uppercase ${variant === "hero" ? "tracking-[0.2em] sm:tracking-[0.4em] text-gray-300 mb-3 sm:mb-4" : "tracking-[0.4em] text-gray-500 mb-8"}`}>
        {countdown.live ? title : `Countdown to ${title}`}
      </p>
      {countdown.live ? (
        <LiveBadge large />
      ) : (
        <div className={`flex items-start justify-center ${variant === "hero" ? "lg:justify-end" : ""} ${size.gap}`}>
          {UNITS.map((u, i) => (
            <div key={u.key} className="contents">
              {i > 0 && <span className={`${size.colon} font-bold text-gray-600`}>:</span>}
              <CountdownUnit value={countdown[u.key]} label={u.label} color={u.color} box={size.box} />
            </div>
          ))}
        </div>
      )}
      {/* Date and venue: band only (the hero keeps just the timer) */}
      {variant === "band" && (
        <p className="mt-8 text-xs sm:text-sm tracking-widest uppercase text-gray-600">
          {when}
          {event.venue ? ` · ${event.venue}` : ""}
        </p>
      )}
    </>
  );

  if (variant === "hero") {
    if (!date || countdown.ended === null || (countdown.ended && !countdown.live)) return null;
    return <div className="text-center lg:text-right">{timer}</div>;
  }

  return (
    <section className="relative z-10 pt-10 pb-5 px-6 bg-black/80 border-y border-white/5">
      <div className="max-w-3xl mx-auto text-center">
        {timer ?? (
          <p className="text-gray-600 text-sm tracking-widest uppercase">
            No upcoming events scheduled. Subscribe below to be first to know.
          </p>
        )}
      </div>
    </section>
  );
}
