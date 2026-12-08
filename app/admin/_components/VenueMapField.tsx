"use client";

/**
 * Event form: the venue's full address and its map. Paste a Google Maps link
 * (or the numbers copied from Google Maps), or look the address up on
 * OpenStreetMap. The server makes the map picture once (POST /api/admin/venue-map);
 * it's saved with the event when the form is saved.
 */

import { useState } from "react";
import { MapPin, Search, Trash2 } from "lucide-react";
import type { VenueLocation } from "@/lib/venueMap";

const inputCls =
  "w-full px-4 py-2.5 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700";

export default function VenueMapField({
  venue,
  address,
  onAddress,
  location,
  onLocation,
}: {
  venue: string;
  address: string;
  onAddress: (v: string) => void;
  location: VenueLocation | null;
  onLocation: (v: VenueLocation | null) => void;
}) {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState<"link" | "address" | null>(null);
  const [error, setError] = useState("");
  const [changing, setChanging] = useState(false);

  const lookup = async (body: { link: string } | { address: string }, kind: "link" | "address") => {
    setBusy(kind);
    setError("");
    try {
      const res = await fetch("/api/admin/venue-map", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Something went wrong. Please try again.");
        return;
      }
      onLocation(data as VenueLocation);
      setLink("");
      setChanging(false);
    } catch (err) {
      console.error("[VenueMapField] lookup failed:", err);
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  };

  const searchText = [venue, address].map((s) => s.trim()).filter(Boolean).join(", ");
  const showInput = !location || changing;

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="ev-venue-address" className="block text-[11px] text-gray-500 uppercase tracking-widest mb-1.5">
          Full address
        </label>
        <input
          id="ev-venue-address"
          value={address}
          onChange={(e) => onAddress(e.target.value)}
          placeholder="6-8 Ahmadu Bello Way, Victoria Island, Lagos"
          maxLength={200}
          className={inputCls}
        />
        <p className="text-[11px] text-gray-600 mt-1">Shown under the map on the event page. Leave empty to show the venue name.</p>
      </div>

      <div className="rounded-xl border border-white/10 p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[11px] text-gray-500 uppercase tracking-widest flex items-center gap-1.5">
            <MapPin className="w-3.5 h-3.5" /> Venue map
          </p>
          {location && !changing && (
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setChanging(true)} className="text-[11px] font-bold uppercase tracking-widest text-[#FFFF00]">
                Change
              </button>
              <button
                type="button"
                onClick={() => onLocation(null)}
                className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-widest text-gray-500 hover:text-[#FF3333]"
              >
                <Trash2 className="w-3.5 h-3.5" /> Remove
              </button>
            </div>
          )}
        </div>

        {location && (
          <div className="relative aspect-[2/1] rounded-lg overflow-hidden bg-[#111]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={location.mapUrl} alt="Venue map" className="absolute inset-0 w-full h-full object-cover" />
            <svg width="28" height="36" viewBox="0 0 40 52" className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-full" aria-hidden>
              <path d="M20 51C20 51 38 31.5 38 19.5C38 9.3 29.9 1.5 20 1.5S2 9.3 2 19.5C2 31.5 20 51 20 51Z" fill="#FFFF00" stroke="#000" strokeWidth="2" />
              <circle cx="20" cy="19.5" r="7" fill="#000" />
            </svg>
            <a
              href={`https://www.openstreetmap.org/?mlat=${location.lat}&mlon=${location.lng}#map=18/${location.lat}/${location.lng}`}
              target="_blank"
              rel="noopener noreferrer"
              className="absolute bottom-1.5 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-gray-300 hover:text-white"
            >
              {location.lat}, {location.lng} · check on the map ↗
            </a>
          </div>
        )}

        {!location && !changing && (
          <p className="text-xs text-gray-500">No map yet. Add one so guests can see where the venue is and get directions.</p>
        )}

        {showInput && (
          <div className="space-y-2">
            <div className="flex gap-2">
              <input
                value={link}
                onChange={(e) => setLink(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (link.trim()) lookup({ link }, "link");
                  }
                }}
                placeholder="Paste a Google Maps link, or 6.4253, 3.4219"
                className={inputCls}
              />
              <button
                type="button"
                disabled={!link.trim() || busy !== null}
                onClick={() => lookup({ link }, "link")}
                className="shrink-0 px-4 rounded-lg text-xs font-bold uppercase tracking-widest text-black disabled:opacity-40"
                style={{ background: "#FFFF00" }}
              >
                {busy === "link" ? "Setting…" : "Set map"}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <button
                type="button"
                disabled={!searchText || busy !== null}
                onClick={() => lookup({ address: searchText }, "address")}
                className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-gray-300 hover:text-white disabled:opacity-40"
              >
                <Search className="w-3.5 h-3.5" />
                {busy === "address" ? "Looking up…" : "Find from the address"}
              </button>
              {changing && (
                <button type="button" onClick={() => { setChanging(false); setError(""); }} className="text-[11px] text-gray-500 hover:text-white">
                  Cancel
                </button>
              )}
            </div>
            <p className="text-[11px] text-gray-600 leading-relaxed">
              In Google Maps, find the venue and tap <strong className="text-gray-400">Share</strong> to copy its link. Or right-click the
              venue&apos;s pin and click the numbers at the top to copy them. Check the pin on the preview before saving.
            </p>
          </div>
        )}

        {error && <p className="text-xs text-[#FF3333]">{error}</p>}
      </div>
    </div>
  );
}
