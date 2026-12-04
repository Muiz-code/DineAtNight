"use client";

/**
 * Gate entry times for the next event, for whoever holds override (admins and
 * the one gate agent an admin gave it to). Each ticket type with an entry time
 * can open earlier or stay open later for everyone holding it, in 15-minute
 * steps. One person outside their time is "Admit anyway" on the scan instead.
 * Used by /scan and /admin/confirm. Talks to /api/scan/gate.
 */
import { useCallback, useEffect, useState } from "react";
import { Clock, Minus, Plus, RotateCcw } from "lucide-react";
import type { GateControls as Controls, GateTier } from "@/lib/scanners";

const STEP = 15;
const MAX = 240;

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-US", { timeZone: "Africa/Lagos", hour: "numeric", minute: "2-digit", hour12: true });

const mins = (n: number) => (n >= 60 && n % 60 === 0 ? `${n / 60} hr` : n > 60 ? `${Math.floor(n / 60)} hr ${n % 60} min` : `${n} min`);

function Stepper({
  label,
  value,
  busy,
  onChange,
}: {
  label: string;
  value: number;
  busy: boolean;
  onChange: (v: number) => void;
}) {
  const btn =
    "w-8 h-8 rounded-lg border border-white/10 flex items-center justify-center text-gray-300 hover:text-[#FFFF00] hover:border-[#FFFF00]/40 transition-colors disabled:opacity-30 disabled:hover:text-gray-300 disabled:hover:border-white/10";
  return (
    <div className="flex-1 min-w-0">
      <p className="text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">{label}</p>
      <div className="flex items-center gap-2">
        <button type="button" className={btn} disabled={busy || value <= 0} onClick={() => onChange(Math.max(0, value - STEP))} aria-label={`${label}: ${STEP} minutes less`}>
          <Minus className="w-3.5 h-3.5" />
        </button>
        <span className={`flex-1 text-center text-sm font-bold tabular-nums ${value ? "text-[#FFFF00]" : "text-gray-500"}`}>
          {value ? `+${mins(value)}` : "None"}
        </span>
        <button type="button" className={btn} disabled={busy || value >= MAX} onClick={() => onChange(Math.min(MAX, value + STEP))} aria-label={`${label}: ${STEP} minutes more`}>
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

export default function GateControls() {
  const [controls, setControls] = useState<Controls | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null); // tier name, or "all"
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/scan/gate", { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.error ?? `status ${res.status}`);
      setControls(data.controls);
      setError("");
    } catch (err) {
      console.error("[GateControls] couldn't load entry times:", err);
      setError("Couldn't load the entry times. It tries again every minute.");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    load();
    // Another override holder may change them too
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  const save = async (tier: string, earlyMinutes: number, lateMinutes: number) => {
    if (!controls) return;
    setBusy(tier);
    setError("");
    setSaved("");
    try {
      const res = await fetch("/api/scan/gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: controls.eventId, tier, earlyMinutes, lateMinutes }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        console.error("[GateControls] save failed:", res.status, data);
        setError(data?.error ?? "Couldn't change the entry time. Try again.");
        return;
      }
      const next: Controls = data.controls;
      setControls(next);
      const t = next.tiers.find((x) => x.name === tier);
      setSaved(
        tier === "all"
          ? "Every ticket type is back to its printed entry time."
          : t && (t.earlyMinutes || t.lateMinutes)
            ? `${t.name}: now admitting ${clock(t.opensMs)} – ${clock(t.endMs)}.`
            : `${tier}: back to the printed entry time.`,
      );
    } catch (err) {
      console.error("[GateControls] save failed:", err);
      setError("Network error. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  };

  const change = (t: GateTier, early: number, late: number) => save(t.name, early, late);

  if (!loaded) return null;
  if (!controls || !controls.tiers.length) {
    // Nothing to control: no upcoming event, or no ticket type has an entry time
    return error ? <p className="text-[#FF3333] text-xs text-center">{error}</p> : null;
  }
  const anyExtended = controls.tiers.some((t) => t.earlyMinutes || t.lateMinutes);

  return (
    <div className="rounded-xl border border-[#FF9F1C]/25 bg-[#0a0a0a] p-5 space-y-4">
      <div>
        <div className="flex items-center gap-2 text-[#FF9F1C]">
          <Clock className="w-4 h-4" />
          <span className="text-sm font-bold uppercase tracking-widest">Gate entry times</span>
        </div>
        <p className="text-gray-500 text-xs mt-1.5 leading-relaxed">
          {controls.eventTitle}. Changes apply to <strong className="text-gray-300">everyone</strong> with that ticket type, on
          every scanner, straight away. For one person, use <strong className="text-gray-300">Admit anyway</strong> on their scan.
          {controls.graceMinutes > 0 && ` Early arrivals already get ${controls.graceMinutes} min.`}
        </p>
      </div>

      <div className="space-y-3">
        {controls.tiers.map((t) => {
          const extended = t.earlyMinutes > 0 || t.lateMinutes > 0;
          return (
            <div key={t.name} className={`rounded-lg border p-3 space-y-3 ${extended ? "border-[#FFFF00]/30 bg-[#FFFF00]/[0.03]" : "border-white/8"}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-white text-sm font-bold truncate">{t.name}</p>
                  <p className="text-gray-500 text-[11px] mt-0.5">Ticket says {t.label}</p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-[10px] text-gray-500 uppercase tracking-widest">Admitting</p>
                  <p className={`text-sm font-bold tabular-nums ${extended ? "text-[#FFFF00]" : "text-gray-200"}`}>
                    {clock(t.opensMs)} – {clock(t.endMs)}
                  </p>
                </div>
              </div>
              <div className="flex gap-4">
                <Stepper label="Open earlier" value={t.earlyMinutes} busy={busy !== null} onChange={(v) => change(t, v, t.lateMinutes)} />
                <Stepper label="Close later" value={t.lateMinutes} busy={busy !== null} onChange={(v) => change(t, t.earlyMinutes, v)} />
              </div>
              {extended && (
                <div className="flex items-center justify-between gap-3 text-[11px]">
                  <span className="text-gray-600 truncate">{t.by ? `Changed by ${t.by}` : ""}</span>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => change(t, 0, 0)}
                    className="flex items-center gap-1 text-gray-400 hover:text-white transition-colors disabled:opacity-40 shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" /> Printed time
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {anyExtended && controls.tiers.length > 1 && (
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => {
            if (window.confirm("Put every ticket type back to its printed entry time?")) save("all", 0, 0);
          }}
          className="w-full flex items-center justify-center gap-1.5 h-9 rounded-lg border border-white/10 text-[11px] font-bold uppercase tracking-wider text-gray-300 hover:text-white hover:border-white/25 transition-colors disabled:opacity-40"
        >
          <RotateCcw className="w-3.5 h-3.5" /> Reset all to printed times
        </button>
      )}

      {busy && <p className="text-gray-500 text-xs text-center">Saving…</p>}
      {!busy && saved && <p className="text-[#00FF41] text-xs text-center">{saved}</p>}
      {error && <p className="text-[#FF3333] text-xs text-center">{error}</p>}
    </div>
  );
}
