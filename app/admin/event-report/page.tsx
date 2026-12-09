"use client";

import { useEffect, useState } from "react";
import { collection, getDocs, onSnapshot, query, where } from "firebase/firestore";
import { AlertCircle } from "lucide-react";
import { db } from "@/lib/firebase";
import type { DanEvent, DanTicket } from "@/lib/firestore";
import { toast } from "@/app/admin/_components/toastStore";
import EventReport from "../_components/EventReport";
import type { RosterEntry } from "@/lib/eventReport";
import type { ScannerSummary } from "@/lib/scanners";

/**
 * Tickets → Event Report: one event's report (ticket types online / at the
 * door, vendor staff passes, gate agents), live while the event is on and
 * final once it's over. Pick any event, past ones included.
 */
export default function EventReportPage() {
  const [events, setEvents] = useState<DanEvent[]>([]);
  const [selected, setSelected] = useState("");
  // Tickets with the event they were loaded for, so switching events shows loading until they arrive
  const [loaded, setLoaded] = useState<{ eventId: string; tickets: DanTicket[] } | null>(null);
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  // Every gate agent account, so the agents table lists them before they scan
  const [roster, setRoster] = useState<RosterEntry[] | null>(null);

  useEffect(() => {
    getDocs(collection(db, "events"))
      .then((snap) => {
        const evs = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as DanEvent);
        evs.sort((a, b) => (b.date?.seconds ?? 0) - (a.date?.seconds ?? 0));
        setEvents(evs);
        if (evs.length > 0) setSelected(evs[0].id!);
      })
      .catch((err) => {
        console.error("[event-report] couldn't load events:", err);
        setError("Couldn't load events. Refresh the page. If it keeps happening, contact the site developer.");
      })
      .finally(() => setLoadingEvents(false));
  }, []);

  // Live, so check-ins show up as they happen
  useEffect(() => {
    if (!selected) return;
    return onSnapshot(
      query(collection(db, "tickets"), where("eventId", "==", selected)),
      (snap) => {
        const tickets = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as DanTicket).filter((t) => t.status === "paid" || t.status === "confirmed");
        setLoaded({ eventId: selected, tickets });
      },
      (err) => {
        console.error("[event-report] couldn't load tickets:", err);
        setError("Couldn't load this event's tickets. Refresh the page to try again.");
        toast.error("Couldn't load the report", { description: "Refresh the page to try again." });
        setLoaded({ eventId: selected, tickets: [] });
      },
    );
  }, [selected]);

  // Gate agents: every 30 seconds and when you come back to the tab, so new agents and logins show up
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const res = await fetch("/api/admin/scanners", { cache: "no-store" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        if (!stopped) setRoster((data.scanners as ScannerSummary[]).map(({ id, name, kind, status }) => ({ id, name, kind, status })));
      } catch (err) {
        // The report still works from the tickets; only the zero rows are missing
        console.error("[event-report] couldn't load gate agents:", err);
      }
    };
    load();
    const timer = setInterval(load, 30_000);
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // Keeps "Live" / "Final" right if the page stays open past 6 AM
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const event = events.find((e) => e.id === selected);
  const loadingTickets = !!selected && loaded?.eventId !== selected;
  const tickets = loaded?.eventId === selected ? loaded.tickets : [];

  return (
    <div className="w-full space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-white uppercase tracking-widest">Event Report</h1>
        <p className="text-gray-600 text-sm mt-0.5">Who came, by ticket type and how they bought, and what each gate agent did</p>
      </div>

      {error && (
        <div className="flex items-start gap-3 rounded-xl border border-[#FF3333]/30 bg-[#FF3333]/5 p-4">
          <AlertCircle className="w-4 h-4 text-[#FF3333] shrink-0 mt-0.5" />
          <p className="text-gray-400 text-xs">{error}</p>
        </div>
      )}

      {/* Event selector — scroll-flip puts the scrollbar at top */}
      {loadingEvents ? (
        <div className="flex gap-2">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-9 w-32 rounded-lg bg-white/5 animate-pulse" />
          ))}
        </div>
      ) : events.length > 0 ? (
        <div className="scroll-flip overflow-x-auto -mx-4 sm:mx-0 px-4 sm:px-0">
          <div className="scroll-flip-inner inline-flex gap-1 p-1 rounded-xl border border-white/8 bg-[#0a0a0a] min-w-max">
            {events.map((ev) => {
              const on = selected === ev.id;
              return (
                <button
                  key={ev.id}
                  onClick={() => { setSelected(ev.id!); setError(""); }}
                  aria-pressed={on}
                  className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors ${on ? "bg-[#FFFF00] text-black" : "text-gray-400 hover:text-white hover:bg-white/5"}`}
                >
                  {ev.title}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <p className="text-gray-600 text-sm">No events yet.</p>
      )}

      {event &&
        (loadingTickets ? (
          <div className="rounded-xl border border-white/8 bg-[#0a0a0a] p-5 space-y-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-10 rounded bg-white/[0.03] animate-pulse" />
            ))}
          </div>
        ) : (
          <EventReport key={event.id} event={event} tickets={tickets} now={now} roster={roster} />
        ))}
    </div>
  );
}
