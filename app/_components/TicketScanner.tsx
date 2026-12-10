"use client";

import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { QrCode, Search, Camera } from "lucide-react";
import dynamicImport from "next/dynamic";
import LordIcon from "@/app/_components/LordIcon";
import type { GateTicket, ScanResult } from "@/lib/scanners";
import { formatLagosDate, formatLagosMoment } from "@/lib/entryWindow";
import { staffPassLabel } from "@/lib/staffPassRules";

const CameraScanner = dynamicImport(() => import("@/app/_components/CameraScanner"), { ssr: false });

type ScanState = "idle" | "loading" | "success" | "already" | "early" | "late" | "wrong_event" | "disputed" | "error";

function TicketResult({
  ticket,
  state,
  note,
}: {
  ticket: GateTicket | null;
  state: ScanState;
  note?: string;
}) {
  if (!ticket) return null;

  const colors: Record<ScanState, string> = {
    idle: "#888", loading: "#888", success: "#00FF41", already: "#FFFF00", early: "#FF9F1C", late: "#FF3333", wrong_event: "#FF3333", disputed: "#FF3333", error: "#FF3333",
  };
  const labels: Record<ScanState, string> = {
    idle: "", loading: "", success: "Admitted!", already: "⚠️ Already Scanned", early: "⏳ Too Early", late: "⛔ Entry Closed", wrong_event: "⛔ Not Valid Today", disputed: "⛔ Payment Disputed", error: "❌ Not Valid",
  };
  const color = colors[state];

  return (
    <motion.div
      className="rounded-xl border p-6 space-y-3"
      style={{ borderColor: `${color}30`, background: "#0a0a0a", boxShadow: `0 0 25px ${color}15` }}
      initial={{ opacity: 0, y: 15 }}
      animate={{ opacity: 1, y: 0 }}
    >
      {state === "success" && (
        <div className="flex justify-center">
          <LordIcon size={80} colors="primary:#00FF41,secondary:#00FF41" trigger="in" />
        </div>
      )}
      <div className="flex items-center justify-between">
        <p
          className="text-sm font-bold uppercase tracking-widest"
          style={{ color, textShadow: `0 0 12px ${color}70` }}
        >
          {labels[state]}
        </p>
        <span
          className="text-[10px] uppercase font-bold tracking-widest px-2.5 py-1 rounded-full"
          style={{ background: `${color}15`, color }}
        >
          {ticket.status}
        </span>
      </div>
      {note && <p className="text-xs" style={{ color }}>{note}</p>}

      {/* Vendor staff pass: who it's for, big enough for security to check against ID */}
      {ticket.staffPass && (
        <div className="rounded-xl border-2 border-[#22D3EE]/60 bg-[#22D3EE]/[0.07] px-4 py-4 text-center space-y-1">
          <p className="text-[11px] font-black uppercase tracking-[0.2em] text-[#22D3EE]">{staffPassLabel(ticket.staffPass.brandName)}</p>
          <p className="text-2xl font-bold text-white break-words leading-tight">{ticket.name}</p>
          <p className="text-[11px] text-gray-400 uppercase tracking-widest">Check ID matches this name</p>
        </div>
      )}

      {/* Ticket type, big enough to read at a glance (e.g. send VIPs to their area) */}
      {ticket.ticketType && !ticket.staffPass && (
        <div className="rounded-xl border-2 px-4 py-3 text-center" style={{ borderColor: `${color}55`, background: `${color}0d` }}>
          <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-gray-400">Ticket type</p>
          <p className="text-2xl font-black text-white uppercase tracking-wide break-words leading-tight mt-0.5">{ticket.ticketType}</p>
          <p className="text-xs font-bold mt-1" style={{ color }}>
            Admits {ticket.quantity} {ticket.quantity === 1 ? "person" : "people"}
          </p>
          {ticket.boughtAtDoor && (
            <span className="inline-block mt-2 text-[10px] font-black uppercase tracking-[0.2em] px-2.5 py-1 rounded-full bg-[#FF9F1C]/15 text-[#FF9F1C]">
              Bought at the door
            </span>
          )}
        </div>
      )}

      <div className="border-t border-white/5 pt-4 space-y-2">
        {[
          { label: "Name", value: ticket.name },
          ...(ticket.staffPass ? [{ label: "Pass", value: staffPassLabel(ticket.staffPass.brandName) }] : []),
          ...(!ticket.staffPass ? [{ label: "Bought", value: ticket.boughtAtDoor ? "At the door" : "Online" }] : []),
          { label: "Admits", value: `${ticket.quantity} ${ticket.quantity === 1 ? "person" : "people"}` },
          { label: "Event", value: ticket.eventTitle },
          { label: "Reference", value: ticket.reference },
        ].map((row) => (
          <div key={row.label} className="flex justify-between text-sm">
            <span className="text-gray-600 text-xs uppercase tracking-widest">{row.label}</span>
            <span className="text-gray-200 text-xs text-right ml-4 truncate max-w-[60%]">{row.value}</span>
          </div>
        ))}
      </div>
    </motion.div>
  );
}

const timeOf = (ms: number | null) =>
  ms
    ? new Date(ms).toLocaleString("en-NG", { hour: "numeric", minute: "2-digit", day: "numeric", month: "short" })
    : "";

/**
 * Scan (camera / USB scanner) or type a ticket reference to admit the attendee.
 * Confirms through POST /api/scan/confirm, which credits the scan to whoever
 * is signed in. Used by /admin/confirm and /scan.
 */
export default function TicketScanner({
  prefillRef = "",
  onAdmitted,
  onSessionEnded,
  onNeedsRules,
  onChecked,
}: {
  prefillRef?: string;
  onAdmitted?: (ticket: GateTicket) => void;
  onSessionEnded?: () => void;
  /** The agent hasn't accepted the gate rules since logging in */
  onNeedsRules?: () => void;
  /** Every reference the gate looked up (the Report form offers the last one) */
  onChecked?: (reference: string) => void;
}) {
  const [reference, setReference] = useState(prefillRef);
  const [state, setState] = useState<ScanState>(prefillRef ? "loading" : "idle");
  const [ticket, setTicket] = useState<GateTicket | null>(null);
  const [note, setNote] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [showCamera, setShowCamera] = useState(false);
  const ranPrefill = useRef(false);

  // A ticket refused for its entry time, day or a disputed payment that this person may admit anyway (they hold override)
  const [overrideRef, setOverrideRef] = useState<string | null>(null);
  // The ticket whose disputed payment was already accepted, so a later time/day override keeps that
  const disputeAck = useRef<string | null>(null);

  const handleConfirm = async (ref?: string, flags: { override?: boolean; overrideDispute?: boolean } = {}) => {
    const r = (ref ?? reference).trim();
    if (!r) return;
    if (flags.overrideDispute) disputeAck.current = r;
    else if (disputeAck.current !== r) disputeAck.current = null;
    const override = flags.override === true;
    const overrideDispute = disputeAck.current === r;
    setState("loading");
    setTicket(null);
    setNote("");
    setErrorMsg("");
    setOverrideRef(null);

    try {
      const res = await fetch("/api/scan/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reference: r, ...(override ? { override: true } : {}), ...(overrideDispute ? { overrideDispute: true } : {}) }),
      });
      if (res.status === 401) {
        setState("error");
        setErrorMsg("Your session has ended. Log in again.");
        onSessionEnded?.();
        return;
      }
      const data = (await res.json()) as ScanResult & { error?: string; needsRules?: boolean };
      if (res.status === 403 && data.needsRules) {
        setState("error");
        setErrorMsg(data.error ?? "Read and accept the gate rules before scanning.");
        onNeedsRules?.();
        return;
      }
      if (!res.ok || data.error) {
        setState("error");
        setErrorMsg(data.error ?? "Could not check the ticket.");
        return;
      }
      onChecked?.(r);
      if (data.result === "not_found") {
        setState("error");
        setErrorMsg("Ticket not found. Check the reference and try again.");
        return;
      }
      setTicket(data.ticket);
      // Tickets bought together and sent to different emails: "Ada's order: 2 of 3 checked in."
      const order = "order" in data ? data.order : undefined;
      const orderNote = order ? `${order.buyer}'s order: ${order.scanned} of ${order.total} checked in.` : "";
      if (data.result === "confirmed") {
        setState("success");
        const overrideNote =
          data.overridden === "wrong_event"
            ? `Admitted although the ticket isn't for today's event (${data.ticket.eventTitle}). Override recorded.`
            : data.overridden
              ? `Admitted outside its entry time (${data.overridden}). Override recorded.`
              : "";
        const disputeNote = data.disputeOverridden ? "Admitted although the payment is disputed with the bank. Override recorded." : "";
        setNote([disputeNote, overrideNote, orderNote].filter(Boolean).join(" "));
        onAdmitted?.(data.ticket);
      } else if (data.result === "too_early" || data.result === "too_late") {
        const early = data.result === "too_early";
        setState(early ? "early" : "late");
        const who = data.canOverride ? "" : " Only an admin or the gate agent with override can let them in.";
        setNote(
          (early
            ? `Too early. This ticket's entry is ${data.entry.label}. Entry opens ${formatLagosMoment(data.entry.opensMs)}. Do not admit yet.`
            : `Entry closed. This ticket's entry was ${data.entry.label} and closed ${formatLagosMoment(data.entry.endMs)}. Do not admit.`) + who,
        );
        if (data.canOverride) setOverrideRef(r);
      } else if (data.result === "wrong_event") {
        setState("wrong_event");
        const on = data.eventDateMs ? ` on ${formatLagosDate(data.eventDateMs)}` : "";
        setNote(
          (data.issue === "missing"
            ? `This ticket is for ${data.ticket.eventTitle}, which no longer exists. Do not admit.`
            : data.issue === "upcoming"
              ? `This ticket is for ${data.ticket.eventTitle}${on}, not today. Do not admit.`
              : `This ticket was for ${data.ticket.eventTitle}${on}. That event is over. Do not admit.`) +
            (data.canOverride ? "" : " Only an admin or the gate agent with override can let them in."),
        );
        if (data.canOverride) setOverrideRef(r);
      } else if (data.result === "disputed") {
        setState("disputed");
        setNote(
          (data.dispute === "lost"
            ? "The buyer's bank took this payment back. Do not admit."
            : "The buyer has disputed this payment with their bank. Do not admit.") +
            " Send them to whoever is handling problems at the gate." +
            (data.canOverride ? "" : " Only an admin or the gate agent with override can let them in."),
        );
        if (data.canOverride) setOverrideRef(r);
      } else if (data.result === "already") {
        setState("already");
        setNote(
          `Already scanned${data.confirmedBy ? ` by ${data.confirmedBy}` : ""}${data.confirmedAt ? ` at ${timeOf(data.confirmedAt)}` : ""}. Do not admit again.${orderNote ? ` ${orderNote}` : ""}`,
        );
      } else {
        setState("error");
        setNote("Payment not verified. This ticket has not been paid for.");
      }
    } catch {
      setState("error");
      setErrorMsg("Network error. Check your connection and try again.");
    }
  };

  const handleCameraScan = (scannedRef: string) => {
    setShowCamera(false);
    setReference(scannedRef);
    handleConfirm(scannedRef);
  };

  // Auto-check if the page was opened from a ticket's QR link (?ref=…)
  useEffect(() => {
    if (prefillRef && !ranPrefill.current) {
      ranPrefill.current = true;
      handleConfirm(prefillRef);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillRef]);

  return (
    <div className="space-y-6">
      {/* Input */}
      <div className="rounded-xl border p-6 space-y-4" style={{ borderColor: "rgba(255,255,0,0.15)", background: "#0a0a0a" }}>
        <div className="flex items-center gap-3 text-[#FFFF00] mb-2">
          <QrCode className="w-5 h-5" />
          <span className="text-sm font-bold uppercase tracking-widest">Scan or Enter Reference</span>
        </div>

        <p className="text-gray-600 text-xs leading-relaxed">
          Use your camera, a USB QR scanner, or type the reference manually to verify and admit the attendee.
        </p>

        <motion.button
          onClick={() => setShowCamera(true)}
          className="w-full flex items-center justify-center gap-3 py-4 rounded-xl border-2 border-dashed font-bold text-sm uppercase tracking-widest transition-all"
          style={{ borderColor: "rgba(255,255,0,0.3)", color: "#FFFF00" }}
          whileHover={{ borderColor: "rgba(255,255,0,0.7)", backgroundColor: "rgba(255,255,0,0.05)" }}
          whileTap={{ scale: 0.98 }}
        >
          <Camera className="w-5 h-5" />
          Scan with Camera
        </motion.button>

        <div className="flex items-center gap-3">
          <div className="flex-1 h-px bg-white/5" />
          <span className="text-gray-700 text-xs uppercase tracking-widest">or enter manually</span>
          <div className="flex-1 h-px bg-white/5" />
        </div>

        <div className="flex gap-2">
          <input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") handleConfirm(); }}
            placeholder="e.g. paystack_ref_abc123"
            className="flex-1 min-w-0 px-4 py-3 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700 font-mono"
            autoFocus
          />
          <motion.button
            onClick={() => handleConfirm()}
            disabled={state === "loading" || !reference.trim()}
            className="px-5 py-3 rounded-lg font-bold text-sm text-black flex items-center gap-2"
            style={{
              background: state === "loading" || !reference.trim() ? "rgba(255,255,0,0.3)" : "#FFFF00",
              boxShadow: state === "loading" || !reference.trim() ? "none" : "0 0 20px rgba(255,255,0,0.4)",
            }}
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.97 }}
            aria-label="Check ticket"
          >
            {state === "loading" ? (
              <span className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" />
            ) : (
              <Search className="w-4 h-4" />
            )}
          </motion.button>
        </div>
      </div>

      {/* Result */}
      <AnimatePresence mode="wait">
        {state !== "idle" && state !== "loading" && (
          <TicketResult key="ticket-result" ticket={ticket} state={state} note={note} />
        )}
        {(state === "early" || state === "late" || state === "wrong_event" || state === "disputed") && overrideRef && (
          <motion.div key="override" className="text-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <button
              onClick={() => {
                const question =
                  state === "disputed"
                    ? "Admit this ticket even though its payment is disputed with the bank? This is recorded against your name."
                    : state === "wrong_event"
                    ? "Admit this ticket even though it isn't for today's event? This is recorded against your name."
                    : "Admit this ticket outside its entry time? This is recorded against your name.";
                if (window.confirm(question)) {
                  handleConfirm(overrideRef, state === "disputed" ? { overrideDispute: true } : { override: true });
                }
              }}
              className="px-5 py-2.5 rounded-full border-2 border-[#FF9F1C] text-[#FF9F1C] text-xs font-bold uppercase tracking-widest hover:bg-[#FF9F1C] hover:text-black transition-all"
            >
              Admit anyway
            </button>
          </motion.div>
        )}
        {state === "error" && errorMsg && (
          <motion.p key="error-msg" className="text-center text-[#FF3333] text-xs" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            {errorMsg}
          </motion.p>
        )}
        {state !== "idle" && state !== "loading" && (
          <motion.div key="scan-another" className="text-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <button
              onClick={() => { setState("idle"); setTicket(null); setReference(""); setErrorMsg(""); setNote(""); setOverrideRef(null); }}
              className="text-gray-600 hover:text-gray-400 text-xs uppercase tracking-widest transition-colors"
            >
              Scan Another Ticket →
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {showCamera && (
        <CameraScanner onScan={handleCameraScan} onClose={() => setShowCamera(false)} />
      )}
    </div>
  );
}
