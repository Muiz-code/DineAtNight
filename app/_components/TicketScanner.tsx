"use client";

import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { QrCode, Search, Camera, Clock, OctagonX, TriangleAlert, Users, X } from "lucide-react";
import dynamicImport from "next/dynamic";
import LordIcon from "@/app/_components/LordIcon";
import type { GateTicket, ScanResult } from "@/lib/scanners";
import { formatLagosDate, formatLagosMoment } from "@/lib/entryWindow";
import { staffPassLabel } from "@/lib/staffPassRules";
import { useScrollLock } from "@/lib/useScrollLock";
import { useVisibleViewport } from "@/lib/useVisibleViewport";

const CameraScanner = dynamicImport(() => import("@/app/_components/CameraScanner"), { ssr: false });

type ScanState = "idle" | "loading" | "success" | "already" | "early" | "late" | "wrong_event" | "disputed" | "error";
type Overridable = "early" | "late" | "wrong_event" | "disputed";

const COLORS: Record<ScanState, string> = {
  idle: "#888", loading: "#888", success: "#00FF41", already: "#FFFF00", early: "#FF9F1C", late: "#FF3333", wrong_event: "#FF3333", disputed: "#FF3333", error: "#FF3333",
};
/** The big word at the top of the result: what the agent does. */
const VERDICT: Record<ScanState, string> = {
  idle: "", loading: "", success: "Admit", already: "Already scanned", early: "Too early", late: "Entry closed", wrong_event: "Not valid today", disputed: "Payment disputed", error: "Not valid",
};
const OVERRIDE_QUESTION: Record<Overridable, string> = {
  disputed: "Admit even though the payment is disputed with the bank?",
  wrong_event: "Admit even though this ticket isn't for today's event?",
  early: "Admit before this ticket's entry time?",
  late: "Admit after this ticket's entry time closed?",
};

const timeOf = (ms: number | null) =>
  ms
    ? new Date(ms).toLocaleString("en-NG", { hour: "numeric", minute: "2-digit", day: "numeric", month: "short" })
    : "";

/** A short buzz for "admit", a long double buzz for anything else (Android; iPhones ignore it). */
function buzz(ok: boolean) {
  try {
    navigator.vibrate?.(ok ? 80 : [220, 90, 220]);
  } catch {}
}

/**
 * The scan result, full screen so it can't be missed or scrolled past: a big
 * ADMIT / DO NOT ADMIT, how many people to count in, then Done.
 */
function ResultSheet({
  state,
  headline,
  ticket,
  note,
  orderNote,
  errorMsg,
  canOverride,
  onOverride,
  onDone,
  onScanNext,
  onTyping,
}: {
  state: ScanState;
  /** Replaces the usual word for this state (e.g. "Not found", "Couldn't check") */
  headline: string;
  ticket: GateTicket | null;
  note: string;
  orderNote: string;
  errorMsg: string;
  canOverride: boolean;
  onOverride: () => void;
  onDone: () => void;
  onScanNext: () => void;
  /** A USB scanner started typing the next reference while this is open */
  onTyping: (firstKey: string) => void;
}) {
  // Which result the "Admit anyway?" question was opened on, so it never carries over to the next
  const [askingOn, setAskingOn] = useState<ScanState | null>(null);
  const asking = askingOn === state;
  const doneRef = useRef<HTMLButtonElement>(null);
  const loading = state === "loading";
  const color = COLORS[state];
  const ok = state === "success";
  const refused = !ok && !loading;
  const people = ticket?.quantity ?? 1;

  // The page behind stays put; the sheet fits the visible screen
  useScrollLock(true);
  const visible = useVisibleViewport();

  // Esc = Done; a USB scanner's next ticket takes over (laptops at the gate)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !loading) onDone();
      // The next ticket from a USB scanner: hand the keys back to the reference box
      else if (!loading && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && /[A-Za-z0-9._-]/.test(e.key)) {
        e.preventDefault();
        onTyping(e.key);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [loading, onDone, onTyping]);

  useEffect(() => {
    // Computers (Enter = Done); on phones a focused button just shows a ring
    if (!loading && window.matchMedia?.("(pointer: fine)").matches) doneRef.current?.focus();
  }, [loading, state]);

  const Icon = state === "early" ? Clock : state === "already" ? TriangleAlert : OctagonX;
  const verdict = headline || VERDICT[state];
  const subline = ok
    ? people > 1
      ? `Count heads: let in ${people} people`
      : "Let in 1 person"
    : state === "early"
      ? "Do not admit yet"
      : headline === "Couldn't check"
        ? "Do not admit until it's checked"
        : "Do not admit";

  return (
    <motion.div
      className="fixed inset-x-0 z-[100] flex flex-col overflow-hidden bg-black/95 backdrop-blur-sm"
      style={visible}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      role="dialog"
      aria-modal="true"
      aria-label={loading ? "Checking ticket" : verdict}
    >
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain" data-lenis-prevent>
        <div className="mx-auto w-full max-w-md px-5 pt-[max(env(safe-area-inset-top),1.25rem)] pb-6">
          {!loading && (
            <div className="flex justify-end">
              <button onClick={onDone} aria-label="Close" className="p-2 -mr-2 rounded-full text-gray-500 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center text-center py-40">
              <span className="w-12 h-12 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
              <p className="mt-5 text-sm font-bold uppercase tracking-[0.25em] text-gray-400">Checking ticket…</p>
            </div>
          ) : (
            <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className="space-y-4">
              {/* The verdict: pops in, so a change of answer is noticed */}
              <motion.div
                key={state}
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ type: "spring", damping: 18, stiffness: 320 }}
                className="rounded-2xl border-2 px-5 py-6 text-center"
                style={{ borderColor: `${color}80`, background: `${color}14`, boxShadow: `0 0 40px ${color}22` }}
              >
                <div className="flex justify-center">
                  {ok ? (
                    <LordIcon size={88} colors="primary:#00FF41,secondary:#00FF41" trigger="in" />
                  ) : (
                    <Icon className="w-16 h-16" style={{ color }} strokeWidth={2.2} />
                  )}
                </div>
                <p className="mt-2 text-4xl font-black uppercase tracking-wide leading-none" style={{ color, textShadow: `0 0 18px ${color}66` }}>
                  {verdict}
                </p>
                <p className="mt-2 text-sm font-bold uppercase tracking-[0.2em]" style={{ color: refused ? color : "#d1fae5" }}>
                  {subline}
                </p>
              </motion.div>

              {/* Group ticket: the number to count, as big as the verdict */}
              {ok && people > 1 && (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.12 }}
                  className="flex items-center justify-center gap-3 rounded-2xl border border-[#00FF41]/30 bg-[#00FF41]/[0.06] py-4"
                >
                  <Users className="w-8 h-8 text-[#00FF41]" />
                  <span className="text-5xl font-black text-white tabular-nums leading-none">{people}</span>
                  <span className="text-sm font-bold uppercase tracking-widest text-[#00FF41]">people</span>
                </motion.div>
              )}

              {(note || errorMsg) && (
                <p className="text-sm leading-relaxed text-center" style={{ color: ok ? "#a7f3d0" : color }}>
                  {note || errorMsg}
                </p>
              )}
              {orderNote && (
                <p className="text-center">
                  <span className="inline-block rounded-full bg-white/[0.06] px-3 py-1.5 text-xs font-semibold text-gray-300">{orderNote}</span>
                </p>
              )}

              {ticket && (
                <div className="rounded-2xl border border-white/10 bg-[#0a0a0a] p-4 space-y-3">
                  {/* Vendor staff pass: who it's for, big enough for security to check against ID */}
                  {ticket.staffPass ? (
                    <div className="rounded-xl border-2 border-[#22D3EE]/60 bg-[#22D3EE]/[0.07] px-4 py-4 text-center space-y-1">
                      <p className="text-[11px] font-black uppercase tracking-[0.2em] text-[#22D3EE]">{staffPassLabel(ticket.staffPass.brandName)}</p>
                      <p className="text-2xl font-bold text-white break-words leading-tight">{ticket.name}</p>
                      <p className="text-[11px] text-gray-400 uppercase tracking-widest">Check ID matches this name</p>
                    </div>
                  ) : (
                    ticket.ticketType && (
                      // Ticket type, big enough to read at a glance (e.g. send VIPs to their area)
                      <div className="text-center">
                        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-gray-500">Ticket type</p>
                        <p className="text-2xl font-black text-white uppercase tracking-wide break-words leading-tight mt-0.5">{ticket.ticketType}</p>
                        {ticket.boughtAtDoor && (
                          <span className="inline-block mt-2 text-[10px] font-black uppercase tracking-[0.2em] px-2.5 py-1 rounded-full bg-[#FF9F1C]/15 text-[#FF9F1C]">
                            Bought at the door
                          </span>
                        )}
                      </div>
                    )
                  )}
                  <div className="border-t border-white/5 pt-3 space-y-2">
                    {[
                      { label: "Name", value: ticket.name },
                      { label: "Admits", value: `${people} ${people === 1 ? "person" : "people"}` },
                      ...(!ticket.staffPass ? [{ label: "Bought", value: ticket.boughtAtDoor ? "At the door" : "Online" }] : []),
                      { label: "Event", value: ticket.eventTitle },
                      { label: "Reference", value: ticket.reference },
                    ].map((row) => (
                      <div key={row.label} className="flex justify-between gap-4">
                        <span className="text-gray-600 text-xs uppercase tracking-widest flex-shrink-0">{row.label}</span>
                        <span className="text-gray-200 text-xs text-right truncate">{row.value}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </motion.div>
          )}
        </div>
      </div>

      {/* Actions, always in reach of the thumb */}
      {!loading && (
        <motion.div
          initial={{ y: 30, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ type: "spring", damping: 28, stiffness: 340, delay: 0.05 }}
          className="flex-shrink-0 border-t border-white/10 bg-black px-5 pt-3 pb-[max(env(safe-area-inset-bottom),1rem)]"
        >
          <div className="mx-auto w-full max-w-md space-y-2.5">
            {canOverride &&
              (asking ? (
                <div className="rounded-xl border border-[#FF9F1C]/50 bg-[#FF9F1C]/[0.08] p-3 space-y-2.5">
                  <p className="text-sm text-[#FFC680] text-center">
                    {OVERRIDE_QUESTION[state as Overridable]} It&apos;s recorded against your name.
                  </p>
                  <div className="flex gap-2">
                    <button onClick={() => setAskingOn(null)} className="flex-1 py-3 rounded-xl border border-white/15 text-sm font-bold text-gray-300">
                      Cancel
                    </button>
                    <button onClick={onOverride} className="flex-1 py-3 rounded-xl bg-[#FF9F1C] text-sm font-black uppercase tracking-widest text-black">
                      Yes, admit
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => setAskingOn(state)}
                  className="w-full py-3 rounded-xl border-2 border-[#FF9F1C] text-[#FF9F1C] text-xs font-bold uppercase tracking-widest"
                >
                  Admit anyway
                </button>
              ))}
            <div className="flex gap-2.5">
              <button
                onClick={onScanNext}
                className="flex items-center justify-center gap-2 px-4 py-4 rounded-xl border border-white/15 text-sm font-bold uppercase tracking-widest text-white"
              >
                <Camera className="w-5 h-5" />
                <span>Scan next</span>
              </button>
              <button
                ref={doneRef}
                onClick={onDone}
                className="flex-1 py-4 rounded-xl text-base font-black uppercase tracking-[0.2em] text-black"
                style={{ background: ok ? "#00FF41" : "#FFFF00" }}
              >
                Done
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </motion.div>
  );
}

/**
 * Scan (camera / USB scanner) or type a ticket reference to admit the attendee.
 * Confirms through POST /api/scan/confirm, which credits the scan to whoever
 * is signed in. The result opens full screen (ResultSheet) until Done.
 * Used by /admin/confirm and /scan.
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
  const [orderNote, setOrderNote] = useState("");
  const [headline, setHeadline] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [showCamera, setShowCamera] = useState(false);
  const ranPrefill = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // A ticket refused for its entry time, day or a disputed payment that this person may admit anyway (they hold override)
  const [overrideRef, setOverrideRef] = useState<string | null>(null);
  // The ticket whose disputed payment was already accepted, so a later time/day override keeps that
  const disputeAck = useRef<string | null>(null);

  const reset = () => {
    setState("idle");
    setTicket(null);
    setReference("");
    setErrorMsg("");
    setNote("");
    setOrderNote("");
    setHeadline("");
    setOverrideRef(null);
    // Laptop / USB scanner at the gate: ready for the next one. Phones keep the keyboard away.
    if (window.matchMedia?.("(pointer: fine)").matches) inputRef.current?.focus();
  };

  const handleConfirm = async (ref?: string, flags: { override?: boolean; overrideDispute?: boolean } = {}) => {
    const r = (ref ?? reference).trim();
    if (!r) return;
    if (flags.overrideDispute) disputeAck.current = r;
    else if (disputeAck.current !== r) disputeAck.current = null;
    const override = flags.override === true;
    const overrideDispute = disputeAck.current === r;
    inputRef.current?.blur(); // put the phone keyboard away so the result is in full view
    setState("loading");
    setTicket(null);
    setNote("");
    setOrderNote("");
    setHeadline("");
    setErrorMsg("");
    setOverrideRef(null);

    const refuse = (next: ScanState) => {
      setState(next);
      buzz(false);
    };

    try {
      const res = await fetch("/api/scan/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reference: r, ...(override ? { override: true } : {}), ...(overrideDispute ? { overrideDispute: true } : {}) }),
      });
      if (res.status === 401) {
        setState("idle");
        onSessionEnded?.();
        return;
      }
      const data = (await res.json()) as ScanResult & { error?: string; needsRules?: boolean };
      if (res.status === 403 && data.needsRules) {
        setState("idle");
        onNeedsRules?.();
        return;
      }
      if (!res.ok || data.error) {
        setHeadline("Couldn't check");
        setErrorMsg(data.error ?? "Could not check the ticket. Try again.");
        refuse("error");
        return;
      }
      onChecked?.(r);
      if (data.result === "not_found") {
        setHeadline("Not found");
        setErrorMsg(`No ticket with the reference ${r}. Check it and try again. Don't accept screenshots or receipts instead.`);
        refuse("error");
        return;
      }
      setTicket(data.ticket);
      // Tickets bought together and sent to different emails: "Ada's order: 2 of 3 checked in."
      const order = "order" in data ? data.order : undefined;
      setOrderNote(order ? `${order.buyer}'s order: ${order.scanned} of ${order.total} checked in` : "");
      const onlyOverride = " Only an admin or the gate agent with override can let them in.";
      if (data.result === "confirmed") {
        setState("success");
        buzz(true);
        const overrideNote =
          data.overridden === "wrong_event"
            ? `Admitted although the ticket isn't for today's event (${data.ticket.eventTitle}). Override recorded.`
            : data.overridden
              ? `Admitted outside its entry time (${data.overridden}). Override recorded.`
              : "";
        const disputeNote = data.disputeOverridden ? "Admitted although the payment is disputed with the bank. Override recorded." : "";
        setNote([disputeNote, overrideNote].filter(Boolean).join(" "));
        onAdmitted?.(data.ticket);
      } else if (data.result === "too_early" || data.result === "too_late") {
        const early = data.result === "too_early";
        setNote(
          (early
            ? `This ticket's entry is ${data.entry.label}. Entry opens ${formatLagosMoment(data.entry.opensMs)}.`
            : `This ticket's entry was ${data.entry.label} and closed ${formatLagosMoment(data.entry.endMs)}.`) + (data.canOverride ? "" : onlyOverride),
        );
        if (data.canOverride) setOverrideRef(r);
        refuse(early ? "early" : "late");
      } else if (data.result === "wrong_event") {
        const on = data.eventDateMs ? ` on ${formatLagosDate(data.eventDateMs)}` : "";
        setNote(
          (data.issue === "missing"
            ? `This ticket is for ${data.ticket.eventTitle}, which no longer exists.`
            : data.issue === "upcoming"
              ? `This ticket is for ${data.ticket.eventTitle}${on}, not today.`
              : `This ticket was for ${data.ticket.eventTitle}${on}. That event is over.`) + (data.canOverride ? "" : onlyOverride),
        );
        if (data.canOverride) setOverrideRef(r);
        refuse("wrong_event");
      } else if (data.result === "disputed") {
        setNote(
          (data.dispute === "lost" ? "The buyer's bank took this payment back." : "The buyer has disputed this payment with their bank.") +
            " Send them to whoever is handling problems at the gate." +
            (data.canOverride ? "" : onlyOverride),
        );
        if (data.canOverride) setOverrideRef(r);
        refuse("disputed");
      } else if (data.result === "already") {
        setNote(
          `Scanned${data.confirmedBy ? ` by ${data.confirmedBy}` : ""}${data.confirmedAt ? ` at ${timeOf(data.confirmedAt)}` : ""}. Send them to whoever is handling problems at the gate.`,
        );
        refuse("already");
      } else {
        setHeadline("Not paid");
        setNote("Payment not verified. This ticket hasn't been paid for.");
        refuse("error");
      }
    } catch (err) {
      console.error("[scanner] check failed", err);
      setHeadline("Couldn't check");
      setErrorMsg("Network error. Check your connection and try again.");
      refuse("error");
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

  const sheetOpen = state !== "idle";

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
          className="w-full flex items-center justify-center gap-3 py-5 rounded-xl border-2 border-dashed font-bold text-sm uppercase tracking-widest transition-all"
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

        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            handleConfirm();
          }}
        >
          <input
            ref={inputRef}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="Ticket reference"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            autoFocus
            className="flex-1 min-w-0 px-4 py-3 bg-white/5 border border-white/10 rounded-lg text-white text-base focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700 font-mono"
          />
          <motion.button
            type="submit"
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
            <Search className="w-4 h-4" />
          </motion.button>
        </form>
      </div>

      <AnimatePresence>
        {sheetOpen && (
          <ResultSheet
            key="result"
            state={state}
            headline={headline}
            ticket={ticket}
            note={note}
            orderNote={orderNote}
            errorMsg={errorMsg}
            canOverride={overrideRef !== null && (state === "early" || state === "late" || state === "wrong_event" || state === "disputed")}
            onOverride={() => overrideRef && handleConfirm(overrideRef, state === "disputed" ? { overrideDispute: true } : { override: true })}
            onDone={reset}
            onScanNext={() => {
              reset();
              setShowCamera(true);
            }}
            onTyping={(key) => {
              reset();
              setReference(key);
              inputRef.current?.focus();
            }}
          />
        )}
      </AnimatePresence>

      {showCamera && <CameraScanner onScan={handleCameraScan} onClose={() => setShowCamera(false)} />}
    </div>
  );
}
