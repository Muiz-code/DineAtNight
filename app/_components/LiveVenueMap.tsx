"use client";

/**
 * The zoomable venue map, shown when a visitor taps "Explore map" on an event
 * card (VenueLocation.tsx). Loaded only then (next/dynamic), so Leaflet and
 * the OpenStreetMap tiles cost nothing for everyone else. Tiles are darkened
 * with a CSS filter to match the stored map picture.
 */

import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { LatLng } from "@/lib/venueMap";

const PIN = `<svg class="dan-pin-bounce" width="34" height="44" viewBox="0 0 40 52" style="filter:drop-shadow(0 0 10px rgba(255,255,0,.6))"><path d="M20 51C20 51 38 31.5 38 19.5C38 9.3 29.9 1.5 20 1.5S2 9.3 2 19.5C2 31.5 20 51 20 51Z" fill="#FFFF00" stroke="#000" stroke-width="2"/><circle cx="20" cy="19.5" r="7" fill="#000"/></svg>`;

export default function LiveVenueMap({ pos, label }: { pos: LatLng; label: string }) {
  const el = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!el.current) return;
    const map = L.map(el.current, {
      center: [pos.lat, pos.lng],
      zoom: 16,
      minZoom: 11,
      maxZoom: 19,
      zoomControl: false,
      attributionControl: true,
    });
    map.attributionControl.setPrefix(false);
    // Bottom-left: the top corners hold the distance chip and the Close button
    L.control.zoom({ position: "bottomleft" }).addTo(map);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    }).addTo(map);
    L.marker([pos.lat, pos.lng], {
      title: label,
      alt: label,
      icon: L.divIcon({ html: PIN, className: "", iconSize: [34, 44], iconAnchor: [17, 44] }),
    }).addTo(map);
    return () => {
      map.remove();
    };
  }, [pos.lat, pos.lng, label]);

  return <div ref={el} className="dan-live-map absolute inset-0 z-0" aria-label={`Map of ${label}. Drag to move, pinch or use + and − to zoom.`} />;
}
