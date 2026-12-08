"use client";

/**
 * "Location" block for an event: the venue's map picture (made once from
 * OpenStreetMap when an admin set the position, lib/venueMapServer.ts), a pin
 * at the centre, the address with a copy button, and directions.
 *
 * "How far am I?" asks for the visitor's location only when tapped. The
 * distance (straight line) is worked out on their device; their location is
 * never sent anywhere.
 */

import { useState, useSyncExternalStore } from "react";
import { Check, Copy, Navigation, Route } from "lucide-react";
import type { DanEvent } from "@/lib/firestore";
import { directionsUrl, distanceKm, formatDistance, isAppleDevice, type LatLng } from "@/lib/venueMap";

const YELLOW = "#FFFF00";

const noSubscribe = () => () => {};

/** Directions link for this device (Apple Maps on iPhone/iPad, Google Maps elsewhere). */
export function useDirectionsUrl(pos: LatLng | null | undefined, label: string) {
  // false on the server and first paint, then the real answer in the browser
  const apple = useSyncExternalStore(noSubscribe, isAppleDevice, () => false);
  return pos ? directionsUrl(pos, label, apple) : null;
}

type DistanceState = { kind: "idle" } | { kind: "finding" } | { kind: "done"; km: number } | { kind: "error"; message: string };

export default function VenueLocation({ ev }: { ev: DanEvent }) {
  const loc = ev.venueLocation;
  const address = ev.venueAddress?.trim() || ev.venue;
  const directions = useDirectionsUrl(loc, ev.venue || address);
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const [distance, setDistance] = useState<DistanceState>({ kind: "idle" });

  if (!loc?.mapUrl) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied("done");
    } catch (err) {
      console.error("[VenueLocation] copy failed:", err);
      setCopied("failed");
    }
    setTimeout(() => setCopied("idle"), 2500);
  };

  const findDistance = () => {
    if (!("geolocation" in navigator)) {
      setDistance({ kind: "error", message: "Your browser can't share your location." });
      return;
    }
    setDistance({ kind: "finding" });
    navigator.geolocation.getCurrentPosition(
      (p) => setDistance({ kind: "done", km: distanceKm({ lat: p.coords.latitude, lng: p.coords.longitude }, loc) }),
      (err) => {
        console.error("[VenueLocation] geolocation failed:", err.code, err.message);
        setDistance({
          kind: "error",
          message:
            err.code === err.PERMISSION_DENIED
              ? "Location is off for this site. Allow it in your browser to see how far you are."
              : "We couldn't find your location just now. Please try again.",
        });
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 },
    );
  };

  return (
    <section
      data-venue-location
      aria-label={`Location: ${address}`}
      className="w-full max-w-5xl mx-auto rounded-2xl border overflow-hidden"
      style={{ borderColor: "rgba(255,255,0,0.18)", background: "linear-gradient(135deg, #0b0b0b, #050505)" }}
    >
      <div className="flex items-center justify-between gap-3 px-5 py-4">
        <h3 className="text-sm font-bold uppercase tracking-[0.25em]" style={{ color: YELLOW }}>
          Location
        </h3>
        <button
          type="button"
          onClick={copy}
          className="flex items-center gap-1.5 rounded-full border border-white/10 px-3 py-1.5 text-[11px] font-bold uppercase tracking-widest text-gray-300 hover:text-white hover:border-white/25 transition-colors"
          aria-label="Copy the address"
        >
          {copied === "done" ? <Check className="w-3.5 h-3.5 text-[#00FF41]" /> : <Copy className="w-3.5 h-3.5" />}
          {copied === "done" ? "Copied" : "Copy address"}
        </button>
      </div>

      {/* Map: tap for directions. The venue is the exact centre of the picture. */}
      <div className="relative aspect-[16/10] sm:aspect-[5/2] overflow-hidden bg-[#111]">
        <a href={directions ?? undefined} target="_blank" rel="noopener noreferrer" className="absolute inset-0 group" aria-label={`Directions to ${ev.venue}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={loc.mapUrl}
            alt={`Map of the area around ${ev.venue}`}
            loading="lazy"
            decoding="async"
            className="absolute inset-0 w-full h-full object-cover transition-transform duration-700 group-hover:scale-[1.04]"
          />
          {/* Pin */}
          <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-full pointer-events-none">
            <span
              className="absolute left-1/2 bottom-0 -translate-x-1/2 translate-y-1/2 w-6 h-6 rounded-full animate-ping"
              style={{ background: "rgba(255,255,0,0.35)" }}
            />
            <svg width="40" height="52" viewBox="0 0 40 52" className="relative drop-shadow-[0_0_12px_rgba(255,255,0,0.6)]" aria-hidden>
              <path d="M20 51C20 51 38 31.5 38 19.5C38 9.3 29.9 1.5 20 1.5S2 9.3 2 19.5C2 31.5 20 51 20 51Z" fill={YELLOW} stroke="#000" strokeWidth="2" />
              <circle cx="20" cy="19.5" r="7" fill="#000" />
            </svg>
          </span>
        </a>

        {/* Distance chip (outside the link, so tapping it doesn't open directions) */}
        <button
          type="button"
          onClick={findDistance}
          disabled={distance.kind === "finding"}
          className="absolute top-3 left-3 z-10 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold backdrop-blur-md transition-colors"
          style={{ background: "rgba(0,0,0,0.7)", border: "1px solid rgba(255,255,0,0.35)", color: "#fff" }}
        >
          <Route className="w-3.5 h-3.5" style={{ color: YELLOW }} />
          {distance.kind === "done"
            ? `${formatDistance(distance.km)} away`
            : distance.kind === "finding"
              ? "Finding you…"
              : "How far am I?"}
        </button>

        <a
          href="https://www.openstreetmap.org/copyright"
          target="_blank"
          rel="noopener noreferrer"
          className="absolute bottom-1.5 right-2 z-10 rounded px-1.5 py-0.5 text-[10px] text-gray-300 bg-black/60 hover:text-white"
        >
          © OpenStreetMap contributors
        </a>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6 px-5 py-4">
        <div className="flex-1 min-w-0">
          <p className="text-gray-200 text-sm leading-relaxed">{address}</p>
          {distance.kind === "error" && <p className="text-[#FF9F1C] text-xs mt-1">{distance.message}</p>}
          {copied === "failed" && <p className="text-[#FF9F1C] text-xs mt-1">Couldn&apos;t copy. Press and hold the address to copy it.</p>}
        </div>
        {directions && (
          <a
            href={directions}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 flex items-center justify-center gap-2 rounded-full border-2 px-6 py-2.5 text-xs font-bold uppercase tracking-widest transition-colors hover:bg-[#FFFF00] hover:text-black"
            style={{ borderColor: YELLOW, color: YELLOW }}
          >
            <Navigation className="w-4 h-4" />
            Get directions
          </a>
        )}
      </div>
    </section>
  );
}
