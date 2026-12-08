"use client";

/**
 * The "Location" block in an upcoming event card's details (EventCards.tsx):
 * the venue map picture (made once from OpenStreetMap when an admin set the
 * position, lib/venueMapServer.ts), "Explore map" for a zoomable map, the
 * address, copy and directions. Shown only when the event has a map.
 *
 * "How far am I?" asks for the visitor's location only when tapped. The
 * distance (straight line) is worked out on their device; their location is
 * never sent anywhere.
 */

import { useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { Check, Copy, Expand, Navigation, Route, X } from "lucide-react";
import type { DanEvent } from "@/lib/firestore";
import { directionsUrl, distanceKm, formatDistance, isAppleDevice, type LatLng } from "@/lib/venueMap";

const YELLOW = "#FFFF00";

// The zoomable map (Leaflet + live tiles) loads only when "Explore map" is tapped
const LiveVenueMap = dynamic(() => import("./LiveVenueMap"), {
  ssr: false,
  loading: () => (
    <div className="absolute inset-0 flex items-center justify-center bg-black/50">
      <span className="w-6 h-6 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
    </div>
  ),
});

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
  const [live, setLive] = useState(false);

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
    <div data-venue-location aria-label={`Location: ${address}`} className="space-y-2.5">
      <p className="text-gray-600 text-[10px] uppercase tracking-widest">Location</p>

      {/* Map. Tap for directions; the venue is the exact centre. */}
      <div
        className={`relative overflow-hidden rounded-xl border bg-[#111] transition-[aspect-ratio] ${live ? "aspect-[4/3]" : "aspect-[2/1]"}`}
        style={{ borderColor: "rgba(255,255,0,0.18)" }}
      >
        <a href={directions ?? undefined} target="_blank" rel="noopener noreferrer" className="absolute inset-0 group/map" aria-label={`Directions to ${ev.venue}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={loc.mapUrl}
            alt={`Map of the area around ${ev.venue}`}
            loading="lazy"
            decoding="async"
            className="absolute inset-0 w-full h-full object-cover transition-transform duration-700 group-hover/map:scale-[1.04]"
          />
          <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-full pointer-events-none">
            <span
              className="absolute left-1/2 bottom-0 -translate-x-1/2 translate-y-1/2 w-6 h-6 rounded-full animate-ping"
              style={{ background: "rgba(255,255,0,0.35)" }}
            />
            <svg width="30" height="39" viewBox="0 0 40 52" className="relative dan-pin-bounce drop-shadow-[0_0_12px_rgba(255,255,0,0.6)]" aria-hidden>
              <path d="M20 51C20 51 38 31.5 38 19.5C38 9.3 29.9 1.5 20 1.5S2 9.3 2 19.5C2 31.5 20 51 20 51Z" fill={YELLOW} stroke="#000" strokeWidth="2" />
              <circle cx="20" cy="19.5" r="7" fill="#000" />
            </svg>
          </span>
        </a>

        {live && <LiveVenueMap pos={loc} label={ev.venue || address} />}

        {/* Chips sit outside the link, so tapping them doesn't open directions */}
        <button
          type="button"
          onClick={findDistance}
          disabled={distance.kind === "finding"}
          className="absolute top-2.5 left-2.5 z-[500] flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold backdrop-blur-md"
          style={{ background: "rgba(0,0,0,0.7)", border: "1px solid rgba(255,255,0,0.35)", color: "#fff" }}
        >
          <Route className="w-3.5 h-3.5" style={{ color: YELLOW }} />
          {distance.kind === "done"
            ? `${formatDistance(distance.km)} away`
            : distance.kind === "finding"
              ? "Finding you…"
              : "How far am I?"}
        </button>
        <button
          type="button"
          onClick={() => setLive((v) => !v)}
          aria-pressed={live}
          className="absolute top-2.5 right-2.5 z-[500] flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold backdrop-blur-md"
          style={{ background: "rgba(0,0,0,0.7)", border: "1px solid rgba(255,255,0,0.35)", color: "#fff" }}
        >
          {live ? <X className="w-3.5 h-3.5" style={{ color: YELLOW }} /> : <Expand className="w-3.5 h-3.5" style={{ color: YELLOW }} />}
          {live ? "Close map" : "Explore map"}
        </button>

        {/* The live map shows its own credit */}
        {!live && (
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noopener noreferrer"
            className="absolute bottom-1 right-1.5 z-10 rounded px-1.5 py-0.5 text-[9px] text-gray-300 bg-black/60 hover:text-white"
          >
            © OpenStreetMap contributors
          </a>
        )}
      </div>

      {/* Address + actions */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {address !== ev.venue && <p className="basis-full sm:basis-auto sm:flex-1 min-w-0 text-gray-400 text-xs leading-relaxed">{address}</p>}
        <div className={`flex gap-2 ${address !== ev.venue ? "" : "flex-1"}`}>
          {directions && (
            <a
              href={directions}
              target="_blank"
              rel="noopener noreferrer"
              // Colours as classes (not inline) so the hover colours can take over
              className="whitespace-nowrap flex items-center justify-center gap-1.5 rounded-full border border-[#FFFF00] text-[#FFFF00] px-3.5 py-1.5 text-[11px] font-bold uppercase tracking-widest transition-colors hover:bg-[#FFFF00] hover:text-black"
            >
              <Navigation className="w-3.5 h-3.5" />
              Directions
            </a>
          )}
          <button
            type="button"
            onClick={copy}
            aria-label="Copy address"
            className="whitespace-nowrap flex items-center justify-center gap-1.5 rounded-full border border-white/15 px-3.5 py-1.5 text-[11px] font-bold uppercase tracking-widest text-gray-300 hover:text-white hover:border-white/30 transition-colors"
          >
            {copied === "done" ? <Check className="w-3.5 h-3.5 text-[#00FF41]" /> : <Copy className="w-3.5 h-3.5" />}
            {copied === "done" ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
      {distance.kind === "error" && <p className="text-[#FF9F1C] text-xs">{distance.message}</p>}
      {copied === "failed" && <p className="text-[#FF9F1C] text-xs">Couldn&apos;t copy. Press and hold the address to copy it.</p>}
    </div>
  );
}
