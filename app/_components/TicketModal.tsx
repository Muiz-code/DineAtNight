"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowLeft, ArrowUpRight, CreditCard, Globe, Mail, Minus, Plus, Users, X } from "lucide-react";
import { useScrollLock } from "@/lib/useScrollLock";
import { type DanEvent } from "@/lib/firestore";
import type { TicketAvailability } from "@/lib/ticketInventory";
import { track } from "@vercel/analytics";
import { trackMetaEvent } from "@/lib/metaPixel";
import { couponDiscountKobo, couponDiscountLabel } from "@/lib/coupons";
import { entryLabel } from "@/lib/entryWindow";
import { ageConfirmText, ageLimitLabel, allowedAgeRanges, hasAgeLimit } from "@/lib/ageLimits";
import { MAX_TICKET_QUANTITY, PRIVACY_NOTICE_URL, TICKET_TERMS_URL, YOUSEND_SIGNUP_CODE, YOUSEND_URL } from "@/lib/constants";

const inputCls =
  "w-full px-4 py-3 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700";
const labelCls = "block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5";

/**
 * Checkout in short steps so it never feels like one long form:
 *   Tickets → Your details → Guests (only for 2+ tickets) → Review & pay.
 * Only the current step's fields are rendered, so the browser's own
 * `required` checks validate one step at a time.
 */
type Step = "tickets" | "details" | "guests" | "review";
const STEP_LABELS: Record<Step, string> = {
  tickets: "Tickets",
  details: "Your details",
  guests: "Guests",
  review: "Review & pay",
};

export default function TicketModal({
  initialEvent,
  events,
  onClose,
  doorCode,
  initialPayMethod = "paystack",
}: {
  initialEvent: DanEvent;
  events: DanEvent[];
  onClose: () => void;
  /** From the venue's door QR (lib/doorSales.ts): door prices apply while the event's door sales are on */
  doorCode?: string;
  /** "yousend" when opened from the Yousend popup */
  initialPayMethod?: "paystack" | "yousend";
}) {
  useScrollLock(true);
  // Meta Pixel: opening the ticket form is the start of checkout (never for a hidden test event)
  useEffect(() => {
    if (initialEvent.hidden) return;
    trackMetaEvent("InitiateCheckout", { content_name: initialEvent.title, content_type: "product", currency: "NGN" });
  }, [initialEvent.title, initialEvent.hidden]);
  const [selectedId, setSelectedId] = useState(initialEvent.id ?? "");
  const event = events.find((e) => e.id === selectedId) ?? initialEvent;
  const [availability, setAvailability] = useState<{ eventId: string; data: TicketAvailability } | null>(null);
  const [availabilityError, setAvailabilityError] = useState("");
  useEffect(() => {
    let active = true;
    const update = async () => {
      try {
        const res = await fetch("/api/tickets/availability?eventId=" + encodeURIComponent(selectedId), { cache: "no-store" });
        if (!res.ok) throw new Error();
        const data: TicketAvailability = await res.json();
        if (active) { setAvailability({ eventId: selectedId, data }); setAvailabilityError(""); }
      } catch { if (active) { setAvailability(null); setAvailabilityError("Could not check ticket availability. Retrying shortly."); } }
    };
    void update(); const timer = setInterval(update, 15000);
    return () => { active = false; clearInterval(timer); };
  }, [selectedId]);
  const inventory = availability?.eventId === selectedId ? availability.data : null;
  const soldCount = inventory?.sold ?? event.soldTickets ?? 0;
  const remaining = inventory ? (inventory.available ?? MAX_TICKET_QUANTITY) : 0;
  const pct = event.totalTickets > 0 ? Math.round((soldCount / event.totalTickets) * 100) : 0;
  const router = useRouter();

  const hasTiers = (event.ticketTypes?.length ?? 0) > 0;
  const defaultTier = hasTiers ? event.ticketTypes![0].name : "";
  // The type the buyer tapped; until then the first one still on sale
  const [chosenTier, setTicketType] = useState("");
  const tierInfo = (name?: string) => inventory?.tiers.find((t) => t.name === name);
  const onSale = (name: string) => {
    const info = tierInfo(name);
    return !info || (!info.entryClosed && info.available !== 0);
  };
  const ticketType = chosenTier || (event.ticketTypes?.find((t) => onSale(t.name))?.name ?? defaultTier);

  const selectedTier = hasTiers
    ? (event.ticketTypes!.find((t) => t.name === ticketType) ??
      event.ticketTypes![0])
    : null;
  // Door QR + door sales on: each type at its door price (the server checks the code and charges the same)
  const atGate = !!doorCode && event.gateSalesOpen === true;
  const priceOf = (t: { price: number; gatePrice?: number }) => (atGate && t.gatePrice && t.gatePrice > 0 ? t.gatePrice : t.price);
  const activePrice = selectedTier ? priceOf(selectedTier) : event.ticketPrice;

  const selectedClosed = !!tierInfo(selectedTier?.name)?.entryClosed;
  const tierRemaining = selectedClosed ? 0 : (tierInfo(selectedTier?.name)?.available ?? remaining);

  const [form, setForm] = useState({
    name: "",
    email: "",
    phone: "",
    ageRange: "",
    quantity: 1,
  });
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);
  // "Send tickets to different emails": one guest per ticket after the buyer's own
  const [splitTickets, setSplitTickets] = useState(false);
  const [guests, setGuests] = useState<{ name: string; email: string }[]>([]);
  const updateGuest = (i: number, field: "name" | "email", value: string) =>
    setGuests((prev) => {
      const next = [...prev];
      next[i] = { ...(next[i] ?? { name: "", email: "" }), [field]: value };
      return next;
    });

  // The event's age limit (if any) narrows the age ranges and must be confirmed
  const limited = hasAgeLimit(event);
  const ageRanges = allowedAgeRanges(event);
  const ageRange = ageRanges.includes(form.ageRange as (typeof ageRanges)[number]) ? form.ageRange : "";
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Paying from abroad: Yousend, then the same Paystack checkout (recorded on the ticket)
  const [payMethod, setPayMethod] = useState<"paystack" | "yousend">(initialPayMethod);

  // ── Steps ──
  const steps: Step[] = ["tickets", "details", ...(form.quantity > 1 ? (["guests"] as Step[]) : []), "review"];
  const [step, setStep] = useState<Step>("tickets");
  const stepIndex = Math.max(0, steps.indexOf(step));
  const isLast = step === "review";
  const scrollRef = useRef<HTMLDivElement>(null);
  const goTo = (next: Step) => {
    setError("");
    setStep(next);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  // Coupon code (checked by /api/tickets/coupon): its % comes off ONE ticket. Kept only
  // for the event + ticket type it was checked against — changing either drops it.
  const [couponInput, setCouponInput] = useState("");
  // `upgradeFrom`/`discountOn`: the code is for a cheaper type and its value goes towards this one
  const [coupon, setCoupon] = useState<{ code: string; percentOff: number; eventId: string; ticketType: string; upgradeFrom?: string; discountOn?: number } | undefined>(undefined);
  const [couponError, setCouponError] = useState("");
  // Code is for another ticket type: the types it works on (offered as a one-tap switch)
  const [couponSwitch, setCouponSwitch] = useState<string[]>([]);
  const [couponChecking, setCouponChecking] = useState(false);
  const appliedCoupon = coupon && coupon.eventId === selectedId && coupon.ticketType === ticketType ? coupon : undefined;
  const discount = appliedCoupon && form.quantity > 0 ? couponDiscountKobo(Math.min(appliedCoupon.discountOn ?? activePrice, activePrice), appliedCoupon.percentOff) / 100 : 0;
  const fullTotal = activePrice * form.quantity;
  const total = fullTotal - discount;
  const isFree = !!appliedCoupon && form.quantity > 0 && total === 0;
  const viaYousend = payMethod === "yousend" && !isFree;

  // `tier`/`qty`: apply against a ticket type being switched to in the same tap
  const applyCoupon = async (tier?: string, qty?: number) => {
    const code = couponInput.trim();
    if (!code || couponChecking) return;
    setCouponChecking(true);
    setCouponError("");
    setCouponSwitch([]);
    try {
      const res = await fetch("/api/tickets/coupon", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: event.id, ticketType: hasTiers ? (tier ?? selectedTier?.name ?? "") : undefined, quantity: qty ?? form.quantity, code, ...(doorCode ? { doorCode } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setCoupon({
          code: data.code,
          percentOff: data.percentOff,
          eventId: selectedId,
          ticketType: tier ?? ticketType,
          ...(typeof data.upgradeFrom === "string" && typeof data.discountOnNaira === "number" ? { upgradeFrom: data.upgradeFrom, discountOn: data.discountOnNaira } : {}),
        });
        setCouponInput(data.code);
      } else {
        setCoupon(undefined);
        setCouponError(data.error ?? "We couldn't check that code. Please try again.");
        setCouponSwitch(Array.isArray(data.switchTo) ? data.switchTo.filter((t: unknown) => typeof t === "string") : []);
      }
    } catch {
      setCouponError("Network error. Please check your connection and try again.");
    } finally {
      setCouponChecking(false);
    }
  };
  // "Switch to VIP and apply": change the ticket type and apply the code in one tap.
  // Keeps the quantity unless that type has fewer left.
  const tierLeft = (name: string) => (tierInfo(name)?.entryClosed ? 0 : (tierInfo(name)?.available ?? remaining));
  const switchTierAndApply = (name: string) => {
    const qty = Math.max(1, Math.min(form.quantity, tierLeft(name), MAX_TICKET_QUANTITY));
    setTicketType(name);
    setForm((p) => ({ ...p, quantity: qty }));
    void applyCoupon(name, qty);
  };
  const switchOptions = couponSwitch.flatMap((name) => {
    const tier = event.ticketTypes?.find((t) => t.name === name);
    return tier && name !== ticketType ? [tier] : [];
  });

  const guestList = splitTickets && form.quantity > 1
    ? Array.from({ length: form.quantity - 1 }, (_, i) => guests[i] ?? { name: "", email: "" })
    : [];

  // Typed quantity: whole numbers from 0 (box cleared while typing) up to the per-order max or what's left
  const maxQty = Math.max(0, Math.min(MAX_TICKET_QUANTITY, tierRemaining));
  const soldOut = !!inventory && maxQty === 0;
  const quantityDisabled = !inventory || soldOut;
  const checkoutDisabled = loading || quantityDisabled || form.quantity < 1 || form.quantity > maxQty;
  // Pay / Claim stays off until the ticket terms are agreed (sponsor sharing is optional)
  const payBlocked = step === "review" && !termsAccepted;
  const setQuantity = (n: number) => {
    if (quantityDisabled) return;
    setForm((p) => ({ ...p, quantity: Math.max(0, Math.min(maxQty, Math.floor(n) || 0)) }));
  };

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>,
  ) => setForm((p) => ({ ...p, [e.target.name]: e.target.value }));

  const pay = async () => {
    if (quantityDisabled || form.quantity < 1 || form.quantity > tierRemaining) { setError("Please check ticket availability and quantity."); return; }
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/paystack/initialize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: event.id,
          eventTitle: event.title,
          ...form,
          ageRange,
          ageConfirmed: limited ? ageConfirmed : undefined,
          termsAccepted,
          marketingConsent,
          ...(guestList.length ? { splitTickets: true, guests: guestList } : {}),
          ...(appliedCoupon ? { couponCode: appliedCoupon.code } : {}),
          ...(doorCode ? { doorCode } : {}),
          ...(viaYousend ? { payVia: "yousend" } : {}),
          ticketPrice: activePrice,
          ticketType: hasTiers ? (selectedTier?.name ?? "") : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.free && data.reference) {
        // Free with a code: issued without Paystack — straight to the ticket
        track("ticket_claim_free", { eventTitle: event.title, ticketType: hasTiers ? (selectedTier?.name ?? "general") : "general" });
        router.push(`/tickets/${encodeURIComponent(data.reference)}`);
      } else if (data.authorization_url) {
        track("ticket_purchase", {
          eventTitle: event.title,
          ticketType: hasTiers ? (selectedTier?.name ?? "general") : "general",
          quantity: form.quantity,
          totalNaira: total,
          via: viaYousend ? "yousend" : "paystack",
        });
        if (!event.hidden) trackMetaEvent("AddPaymentInfo", {
          content_name: event.title,
          content_type: "product",
          num_items: form.quantity,
          value: total,
          currency: "NGN",
        });
        router.push(data.authorization_url);
      } else {
        setError(data.error ?? "We couldn't start the payment. Please try again.");
        setLoading(false);
      }
    } catch {
      setError("Network error. Please check your connection and try again.");
      setLoading(false);
    }
  };

  // The form's submit = "Continue" (the browser checks this step's required fields first)
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (checkoutDisabled || payBlocked) return;
    if (step === "tickets") {
      if (!inventory) return setError(availabilityError || "Checking ticket availability. Please wait.");
      if (form.quantity < 1) return setError("Enter how many tickets you want.");
      if (tierRemaining < form.quantity) return setError("Not enough tickets remaining for this ticket type.");
    }
    if (isLast) {
      pay();
      return;
    }
    goTo(steps[stepIndex + 1]);
  };

  const dateLabel = event.date?.toDate?.()?.toLocaleDateString("en-NG", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  return (
    <motion.div
      className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/85 backdrop-blur-sm" />
      <motion.div
        className="relative w-full sm:max-w-md bg-[#050505] border border-[#FFFF00]/25 sm:rounded-2xl rounded-t-3xl flex flex-col max-h-[93svh]"
        style={{ boxShadow: "0 0 60px rgba(255,255,0,0.1)" }}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ type: "spring", damping: 28, stiffness: 260 }}
        onClick={(e) => e.stopPropagation()}
      >
        <span
          className="absolute top-0 left-0 w-8 h-8 hidden sm:block pointer-events-none z-10"
          style={{ borderTop: "2px solid #FFFF00", borderLeft: "2px solid #FFFF00" }}
        />
        <span
          className="absolute bottom-0 right-0 w-8 h-8 hidden sm:block pointer-events-none z-10"
          style={{ borderBottom: "2px solid #FFFF00", borderRight: "2px solid #FFFF00" }}
        />

        <form onSubmit={handleSubmit} className="flex flex-col min-h-0 flex-1">
          {/* ── Header + progress ── */}
          <div className="flex-shrink-0 px-6 sm:px-8 pt-4 sm:pt-8 pb-4">
            <div className="sm:hidden flex justify-center pb-3">
              <div className="w-10 h-1 bg-white/20 rounded-full" />
            </div>
            <div className="flex items-start justify-between">
              <div className="min-w-0">
                <h2
                  className="text-2xl font-bold uppercase tracking-wide"
                  style={{ color: "#FFFF00", textShadow: "0 0 20px rgba(255,255,0,0.6)" }}
                >
                  Buy Tickets
                </h2>
                <p className="text-gray-500 text-xs mt-1 truncate">
                  {dateLabel} · {event.venue}
                </p>
                {pct >= 95 && (
                  <p className="text-[#FF3333] text-xs mt-0.5 font-semibold">Almost sold out</p>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="w-9 h-9 rounded-full border border-white/10 flex items-center justify-center text-gray-400 hover:text-white transition-all flex-shrink-0 ml-4"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-5">
              <div className="flex gap-1.5">
                {steps.map((s, i) => (
                  <div
                    key={s}
                    className="h-1 flex-1 rounded-full transition-colors duration-300"
                    style={{ background: i <= stepIndex ? "#FFFF00" : "rgba(255,255,255,0.1)" }}
                  />
                ))}
              </div>
              <p className="mt-2 text-[10px] uppercase tracking-widest text-gray-500">
                Step {stepIndex + 1} of {steps.length} ·{" "}
                <span className="text-[#FFFF00]">{STEP_LABELS[step]}</span>
              </p>
            </div>
          </div>

          {/* ── Current step ── */}
          <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto scrollbar-hide px-6 sm:px-8 pb-4">
            <AnimatePresence mode="wait">
              <motion.div
                key={step}
                initial={{ opacity: 0, x: 16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -16 }}
                transition={{ duration: 0.18 }}
                className="space-y-4"
              >
                {step === "tickets" && (
                  <>
                    {atGate && (
                      <p className="rounded-lg border border-[#FFFF00]/25 bg-[#FFFF00]/[0.05] px-3 py-2 text-xs text-[#FFFF00]">
                        Buying at the door. Pay on your phone and your ticket is emailed straight away. Show it at the gate.
                      </p>
                    )}
                    {events.length > 1 && (
                      <div>
                        <label className={labelCls}>Select Event</label>
                        <select
                          value={selectedId}
                          onChange={(e) => {
                            setSelectedId(e.target.value);
                            setForm((p) => ({ ...p, quantity: 1 }));
                            setAgeConfirmed(false); // each event's limit is confirmed separately
                            setError("");
                          }}
                          className="w-full px-4 py-3 bg-[#0a0a0a] border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all cursor-pointer"
                        >
                          {events.map((ev) => (
                            <option key={ev.id} value={ev.id} className="bg-[#0a0a0a]">
                              {ev.title}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {!inventory && <p role="status" className="text-xs text-gray-400">{availabilityError || "Checking ticket availability..."}</p>}
                    {hasTiers && (
                      <div>
                        <p id="ticket-type-label" className={labelCls}>Ticket Type</p>
                        {/* One row per ticket type, price large on the right so it's obvious */}
                        <div role="radiogroup" aria-labelledby="ticket-type-label" className="space-y-2">
                          {event.ticketTypes!.map((tier, tierIdx) => {
                            const active = ticketType === tier.name;
                            const closed = !!tierInfo(tier.name)?.entryClosed;
                            const left = closed ? 0 : tierInfo(tier.name)?.available;
                            const off = left === 0;
                            const offLabel = closed ? "Entry closed" : "Sold out";
                            return (
                              <button
                                key={`${tier.name}-${tierIdx}`}
                                type="button"
                                role="radio"
                                aria-checked={active}
                                disabled={!inventory || off}
                                aria-label={`${tier.name}, ₦${priceOf(tier).toLocaleString()}${off ? `, ${offLabel.toLowerCase()}` : ""}`}
                                onClick={() => { setTicketType(tier.name); setForm(p => ({ ...p, quantity: 1 })); }}
                                className={`w-full flex items-center gap-3 rounded-xl border px-4 py-3 text-left transition-all duration-200 ${
                                  off ? "cursor-not-allowed" : "cursor-pointer hover:border-white/25"
                                }`}
                                style={{
                                  borderColor: active ? "#FFFF00" : "rgba(255,255,255,0.1)",
                                  background: active ? "rgba(255,255,0,0.07)" : "rgba(255,255,255,0.02)",
                                  boxShadow: active ? "0 0 14px rgba(255,255,0,0.15)" : "none",
                                }}
                              >
                                {/* Radio dot */}
                                <span
                                  aria-hidden
                                  className="shrink-0 w-[18px] h-[18px] rounded-full border-2 flex items-center justify-center"
                                  style={{ borderColor: active ? "#FFFF00" : off ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.3)" }}
                                >
                                  {active && <span className="w-2 h-2 rounded-full bg-[#FFFF00]" />}
                                </span>
                                <span className="flex-1 min-w-0">
                                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                    <span
                                      className="text-sm font-bold uppercase tracking-wider leading-tight"
                                      style={{ color: off ? "rgba(255,255,255,0.3)" : active ? "#FFFF00" : "#fff" }}
                                    >
                                      {tier.name}
                                    </span>
                                    {off && (
                                      <span className="rounded-full border border-[#FF3333]/40 px-2 py-px text-[9px] font-bold uppercase tracking-widest text-[#FF3333]/80">
                                        {offLabel}
                                      </span>
                                    )}
                                  </span>
                                  {entryLabel(tier) && (
                                    <span className="block text-[11px] mt-0.5" style={{ color: off ? "rgba(255,255,255,0.2)" : "rgba(255,255,255,0.45)" }}>
                                      Entry {entryLabel(tier)}
                                    </span>
                                  )}
                                </span>
                                <span
                                  className={`shrink-0 text-lg font-black tabular-nums ${off ? "line-through" : ""}`}
                                  style={{ color: off ? "rgba(255,255,255,0.25)" : active ? "#FFFF00" : "#fff" }}
                                >
                                  ₦{priceOf(tier).toLocaleString()}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        {entryLabel(selectedTier) && (
                          <p className="mt-3 text-xs text-gray-400">
                            <span className="font-bold text-[#FFFF00]">Entry {entryLabel(selectedTier)}.</span>{" "}
                            You can only get in during this time. Arrivals before or after it will be turned away at the gate.
                          </p>
                        )}
                        {selectedTier?.description && (
                          <ul className="mt-3 rounded-lg border border-[#FFFF00]/15 bg-[#FFFF00]/[0.03] px-4 py-3 space-y-1.5">
                            <li className="text-[10px] font-bold uppercase tracking-widest text-[#FFFF00] list-none">
                              {selectedTier.name} includes
                            </li>
                            {selectedTier.description
                              .split("\n")
                              .map((line) => line.replace(/^[-•*]\s*/, "").trim())
                              .filter(Boolean)
                              .map((line, i) => (
                                <li key={i} className="flex gap-2 text-xs text-gray-300 leading-relaxed">
                                  <span className="text-[#FFFF00]">•</span>
                                  {line}
                                </li>
                              ))}
                          </ul>
                        )}
                      </div>
                    )}

                    <div>
                      <label className={labelCls}>How many tickets?</label>
                      <fieldset disabled={quantityDisabled} aria-label="Ticket quantity" className="flex min-w-0 items-stretch gap-2">
                        <button
                          type="button"
                          onClick={() => setQuantity(form.quantity - 1)}
                          disabled={quantityDisabled || form.quantity <= 1}
                          aria-label="One fewer ticket"
                          className="w-12 flex items-center justify-center rounded-lg border border-white/10 text-white hover:border-[#FFFF00] transition-all disabled:opacity-30"
                        >
                          <Minus className="w-4 h-4" />
                        </button>
                        <input
                          name="quantity"
                          type="number"
                          inputMode="numeric"
                          disabled={quantityDisabled}
                          min={quantityDisabled ? 0 : 1}
                          max={maxQty}
                          // Empty while the buyer clears the box to type a new number
                          value={quantityDisabled ? 0 : form.quantity || ""}
                          onChange={(e) => setQuantity(e.target.value === "" ? 0 : Number(e.target.value))}
                          onBlur={() => form.quantity < 1 && setQuantity(1)}
                          required
                          aria-label="Number of tickets"
                          className="flex-1 min-w-0 px-4 py-3 bg-[#0a0a0a] border border-white/10 rounded-lg text-white text-center text-base font-bold disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:border-[#FFFF00] transition-all [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                        />
                        <button
                          type="button"
                          onClick={() => setQuantity(form.quantity + 1)}
                          disabled={quantityDisabled || form.quantity >= maxQty}
                          aria-label="One more ticket"
                          className="w-12 flex items-center justify-center rounded-lg border border-white/10 text-white hover:border-[#FFFF00] transition-all disabled:opacity-30"
                        >
                          <Plus className="w-4 h-4" />
                        </button>
                      </fieldset>
                      <p role="status" className="text-gray-500 text-[11px] mt-1.5">{soldOut ? (selectedClosed ? "Entry for this ticket type has closed, so it's no longer on sale. Please choose another one." : "This ticket type is sold out. Please choose another available ticket type.") : !inventory ? "Checking availability..." : `Up to ${maxQty} per order`}</p>
                    </div>

                    {limited && (
                      <p className="text-xs text-[#FFFF00]/80">
                        This event has an age limit: {ageLimitLabel(event)}.
                      </p>
                    )}
                  </>
                )}

                {step === "details" && (
                  <>
                    <div>
                      <label className={labelCls}>Full Name *</label>
                      <input
                        name="name"
                        value={form.name}
                        onChange={handleChange}
                        required
                        autoComplete="name"
                        placeholder="Your full name"
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Email Address *</label>
                      <input
                        name="email"
                        type="email"
                        value={form.email}
                        onChange={handleChange}
                        required
                        autoComplete="email"
                        placeholder="you@example.com"
                        className={inputCls}
                      />
                      <p className="text-gray-600 text-[11px] mt-1.5">Your ticket is sent here.</p>
                    </div>
                    <div>
                      <label className={labelCls}>
                        WhatsApp Number <span className="normal-case text-gray-700">(optional)</span>
                      </label>
                      <input
                        name="phone"
                        type="tel"
                        value={form.phone}
                        onChange={handleChange}
                        autoComplete="tel"
                        placeholder="+234 800 000 0000"
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Age Range *</label>
                      <select
                        name="ageRange"
                        value={ageRange}
                        onChange={handleChange}
                        required
                        className="w-full px-4 py-3 bg-[#0a0a0a] border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all cursor-pointer invalid:text-gray-600"
                      >
                        <option value="" disabled className="bg-[#0a0a0a]">
                          Select your age range
                        </option>
                        {ageRanges.map((range) => (
                          <option key={range} value={range} className="bg-[#0a0a0a] text-white">
                            {range}
                          </option>
                        ))}
                      </select>
                    </div>
                    {limited && (
                      <div className="rounded-lg border border-[#FFFF00]/25 bg-[#FFFF00]/[0.04] p-4 space-y-3">
                        <p className="text-xs font-bold uppercase tracking-widest text-[#FFFF00]">
                          Age limit: {ageLimitLabel(event)}
                        </p>
                        <label className="flex items-start gap-3 text-sm text-gray-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={ageConfirmed}
                            onChange={(e) => setAgeConfirmed(e.target.checked)}
                            required
                            className="mt-0.5 w-4 h-4 accent-[#FFFF00] cursor-pointer flex-shrink-0"
                          />
                          <span>{ageConfirmText(event)}. ID may be checked at the entrance.</span>
                        </label>
                      </div>
                    )}
                  </>
                )}

                {step === "guests" && (
                  <>
                    <p className="text-sm text-gray-300">
                      You&apos;re buying {form.quantity} tickets. Where should they go?
                    </p>
                    <div className="grid gap-2">
                      {[
                        {
                          split: false,
                          icon: Mail,
                          title: "Send all tickets to me",
                          sub: `One ticket for ${form.quantity} people, emailed to ${form.email || "you"}.`,
                        },
                        {
                          split: true,
                          icon: Users,
                          title: "Send each ticket to a different email",
                          sub: "Every guest gets their own ticket and QR code.",
                        },
                      ].map((o) => {
                        const active = splitTickets === o.split;
                        const Icon = o.icon;
                        return (
                          <button
                            key={String(o.split)}
                            type="button"
                            onClick={() => setSplitTickets(o.split)}
                            aria-pressed={active}
                            className="flex items-start gap-3 p-4 rounded-xl border text-left transition-all"
                            style={{
                              borderColor: active ? "#FFFF00" : "rgba(255,255,255,0.1)",
                              background: active ? "rgba(255,255,0,0.06)" : "transparent",
                            }}
                          >
                            <Icon className="w-4 h-4 mt-0.5 flex-shrink-0" style={{ color: active ? "#FFFF00" : "#888" }} />
                            <span>
                              <span className="block text-sm font-bold" style={{ color: active ? "#FFFF00" : "#ddd" }}>
                                {o.title}
                              </span>
                              <span className="block text-xs text-gray-500 mt-0.5">{o.sub}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {splitTickets && (
                      <div className="space-y-4 pt-1">
                        <p className="text-[11px] text-gray-500">
                          Ticket 1 is yours{form.name.trim() ? ` (${form.name.trim()})` : ""}.
                        </p>
                        {Array.from({ length: form.quantity - 1 }, (_, i) => (
                          <div key={i} className="space-y-2">
                            <p className="text-[10px] text-gray-500 uppercase tracking-widest">Ticket {i + 2}</p>
                            <input
                              value={guests[i]?.name ?? ""}
                              onChange={(e) => updateGuest(i, "name", e.target.value)}
                              required
                              placeholder="Guest's full name"
                              aria-label={`Ticket ${i + 2} name`}
                              className={inputCls}
                            />
                            <input
                              type="email"
                              value={guests[i]?.email ?? ""}
                              onChange={(e) => updateGuest(i, "email", e.target.value)}
                              required
                              placeholder="guest@example.com"
                              aria-label={`Ticket ${i + 2} email`}
                              className={inputCls}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}

                {step === "review" && (
                  <>
                    {/* Order summary */}
                    <div className="rounded-lg border border-[#FFFF00]/15 p-4 space-y-2">
                      <p className="text-[10px] text-gray-500 uppercase tracking-widest">{event.title}</p>
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-400">
                          {form.quantity}× {hasTiers ? selectedTier?.name : "ticket"} @ ₦{activePrice.toLocaleString()}
                        </span>
                        <span className="text-gray-300">₦{fullTotal.toLocaleString()}</span>
                      </div>
                      {appliedCoupon && (
                        <div className="flex justify-between text-sm">
                          <span className="text-[#00FF41]">
                            Code {appliedCoupon.code} · {couponDiscountLabel(appliedCoupon)}
                          </span>
                          <span className="text-[#00FF41]">−₦{discount.toLocaleString()}</span>
                        </div>
                      )}
                      <div className="flex justify-between font-bold border-t border-white/8 pt-2">
                        <span className="text-gray-300">Total</span>
                        <span style={{ color: "#FFFF00", textShadow: "0 0 10px rgba(255,255,0,0.5)" }}>
                          {isFree ? "Free" : `₦${total.toLocaleString()}`}
                        </span>
                      </div>
                    </div>

                    {/* Coupon code — inside the checkout form, so Enter applies it instead of submitting */}
                    <div className="rounded-lg border border-white/10 p-4 space-y-2">
                      <label htmlFor="coupon-code" className={labelCls}>Have a code?</label>
                      <div className="flex gap-2">
                        <input
                          id="coupon-code"
                          value={couponInput}
                          onChange={(e) => { setCouponInput(e.target.value); setCouponError(""); setCouponSwitch([]); }}
                          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyCoupon(); } }}
                          readOnly={!!appliedCoupon}
                          placeholder="e.g. DAN-7KQ2X9"
                          autoComplete="off"
                          className={`${inputCls} uppercase font-mono`}
                        />
                        {appliedCoupon ? (
                          <button
                            type="button"
                            onClick={() => { setCoupon(undefined); setCouponInput(""); setCouponError(""); setCouponSwitch([]); }}
                            className="px-4 rounded-lg border border-white/15 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-white/30"
                          >
                            Remove
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => applyCoupon()}
                            disabled={!couponInput.trim() || couponChecking}
                            className="px-4 rounded-lg border border-[#FFFF00]/40 text-[#FFFF00] text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00] disabled:opacity-40"
                          >
                            {couponChecking ? "Checking…" : "Apply"}
                          </button>
                        )}
                      </div>
                      {couponError && <p className="text-[#FF3333] text-xs">{couponError}</p>}
                      {appliedCoupon?.upgradeFrom && (
                        <div className="space-y-2">
                          <p className="text-[#00FF41] text-xs">
                            This code is for {appliedCoupon.upgradeFrom} tickets. Its ₦{discount.toLocaleString()} value goes towards your {ticketType} ticket.
                          </p>
                          {tierLeft(appliedCoupon.upgradeFrom) > 0 && (
                            <button
                              type="button"
                              onClick={() => switchTierAndApply(appliedCoupon.upgradeFrom!)}
                              disabled={couponChecking}
                              className="w-full rounded-lg border border-white/15 px-4 py-2.5 text-xs font-bold uppercase tracking-widest text-gray-300 hover:border-white/30 disabled:opacity-40"
                            >
                              Switch to {appliedCoupon.upgradeFrom} instead
                            </button>
                          )}
                        </div>
                      )}
                      {!appliedCoupon && switchOptions.map((tier) =>
                        tierLeft(tier.name) > 0 ? (
                          <button
                            key={tier.name}
                            type="button"
                            onClick={() => switchTierAndApply(tier.name)}
                            disabled={couponChecking}
                            className="w-full rounded-lg border border-[#FFFF00]/40 bg-[#FFFF00]/[0.06] px-4 py-2.5 text-xs font-bold uppercase tracking-widest text-[#FFFF00] hover:border-[#FFFF00] disabled:opacity-40"
                          >
                            Switch to {tier.name} (₦{priceOf(tier).toLocaleString()}) and apply
                          </button>
                        ) : (
                          <p key={tier.name} className="text-gray-400 text-xs">
                            {tier.name} tickets are sold out, so this code can&apos;t be used right now.
                          </p>
                        ),
                      )}
                      {appliedCoupon && form.quantity > 1 && (
                        <p className="text-gray-500 text-xs">
                          A code takes its discount off one ticket. You pay for the other {form.quantity - 1}.
                        </p>
                      )}
                    </div>

                    {/* How to pay: Paystack in Naira, or Yousend from abroad (then Paystack) */}
                    {!isFree && (
                      <div className="space-y-2">
                        <p id="pay-method-label" className={labelCls}>How do you want to pay?</p>
                        <div role="radiogroup" aria-labelledby="pay-method-label" className="grid gap-2">
                          {([
                            { id: "paystack", icon: CreditCard, title: "Pay in Naira", sub: "Card, bank transfer or USSD on Paystack.", color: "#FFFF00" },
                            { id: "yousend", icon: Globe, title: "Paying from abroad? Pay with Yousend", sub: "Fund Yousend in pounds, dollars or euros, then pay by transfer or with your Yousend card.", color: "#00C2FF" },
                          ] as const).map((o) => {
                            const active = payMethod === o.id;
                            const Icon = o.icon;
                            return (
                              <button
                                key={o.id}
                                type="button"
                                role="radio"
                                aria-checked={active}
                                onClick={() => setPayMethod(o.id)}
                                className="flex items-start gap-3 p-4 rounded-xl border text-left transition-all"
                                style={{
                                  borderColor: active ? o.color : "rgba(255,255,255,0.1)",
                                  background: active ? `${o.color}0f` : "transparent",
                                }}
                              >
                                <Icon className="w-4 h-4 mt-0.5 flex-shrink-0" style={{ color: active ? o.color : "#888" }} />
                                <span>
                                  <span className="block text-sm font-bold" style={{ color: active ? o.color : "#ddd" }}>{o.title}</span>
                                  <span className="block text-xs text-gray-500 mt-0.5">{o.sub}</span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        {viaYousend && (
                          <div className="rounded-xl border border-[#00C2FF]/30 bg-[#00C2FF]/[0.05] p-4 space-y-3">
                            <p className="text-[10px] font-bold uppercase tracking-widest text-[#00C2FF]">How to pay with Yousend</p>
                            <ol className="space-y-2 text-xs text-gray-300 leading-relaxed">
                              {[
                                <>Download Yousend and create an account.</>,
                                <>Sign up with code <span className="font-mono font-bold text-white">{YOUSEND_SIGNUP_CODE}</span>.</>,
                                <>Get verified and fund your wallet.</>,
                                <>Tap <span className="font-bold text-white">Continue to pay</span> below and choose <span className="font-bold text-white">Transfer</span>. Paystack shows you an account number and the exact amount to send.</>,
                                <>In the Yousend app, send that exact amount to that account. We email your tickets as soon as it arrives.</>,
                              ].map((text, i) => (
                                <li key={i} className="flex gap-2.5">
                                  <span className="shrink-0 w-5 h-5 rounded-full bg-[#00C2FF]/15 text-[#00C2FF] text-[10px] font-bold flex items-center justify-center">{i + 1}</span>
                                  <span>{text}</span>
                                </li>
                              ))}
                            </ol>
                            <p className="text-[11px] text-gray-500">
                              Already have your Yousend Naira card? Choose Card on Paystack instead. Finish steps 1 to 3 before you tap Continue to pay, then pay straight away, because your tickets are held for 15 minutes.
                            </p>
                            {YOUSEND_URL && (
                              <a
                                href={YOUSEND_URL}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() => track("yousend_click", { from: "checkout" })}
                                className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold text-[#04161c] bg-[#00C2FF]"
                              >
                                Get Yousend <ArrowUpRight className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* What they entered, with quick edit links */}
                    <div className="rounded-lg border border-white/10 p-4 space-y-2 text-sm">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-white font-medium truncate">{form.name}</p>
                          <p className="text-gray-500 text-xs truncate">
                            {form.email}
                            {form.phone ? ` · ${form.phone}` : ""} · {ageRange}
                          </p>
                        </div>
                        <EditLink onClick={() => goTo("details")} />
                      </div>
                      {guestList.length > 0 && (
                        <div className="flex items-start justify-between gap-3 border-t border-white/5 pt-2">
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-[10px] text-gray-500 uppercase tracking-widest">Tickets sent to guests</p>
                            {guestList.map((g, i) => (
                              <p key={i} className="text-gray-400 text-xs truncate">
                                {g.name} · {g.email}
                              </p>
                            ))}
                          </div>
                          <EditLink onClick={() => goTo("guests")} />
                        </div>
                      )}
                    </div>

                    <p className="text-xs text-gray-400">Your tickets will be reserved for 15 minutes when you continue to payment.</p>
                    {/* Before you check out — T&Cs required, sponsor sharing optional */}
                    <div className="rounded-lg border border-white/10 p-4 space-y-3">
                      <p className="text-[10px] text-gray-500 uppercase tracking-widest">Before you check out</p>
                      <label className="flex items-start gap-3 text-xs text-gray-300 leading-relaxed cursor-pointer">
                        <input
                          type="checkbox"
                          checked={termsAccepted}
                          onChange={(e) => setTermsAccepted(e.target.checked)}
                          required
                          className="mt-0.5 w-4 h-4 accent-[#FFFF00] cursor-pointer flex-shrink-0"
                        />
                        <span>
                          I have read and agree to the{" "}
                          <LegalLink href={TICKET_TERMS_URL}>Dine at Night Ticket Terms and Refund Policy</LegalLink>{" "}
                          and acknowledge the <LegalLink href={PRIVACY_NOTICE_URL}>Privacy Notice</LegalLink>. *
                        </span>
                      </label>
                      <div className="border-t border-white/5" />
                      <label className="flex items-start gap-3 text-xs text-gray-300 leading-relaxed cursor-pointer">
                        <input
                          type="checkbox"
                          checked={marketingConsent}
                          onChange={(e) => setMarketingConsent(e.target.checked)}
                          className="mt-0.5 w-4 h-4 accent-[#FFFF00] cursor-pointer flex-shrink-0"
                        />
                        <span>
                          I consent to Dine At Night sharing my email address and phone number with selected sponsors
                          and partners for marketing and promotional communications.
                        </span>
                      </label>
                    </div>
                  </>
                )}
              </motion.div>
            </AnimatePresence>
          </div>

          {/* ── Footer: Back / Continue / Pay ── */}
          <div className="flex-shrink-0 px-6 sm:px-8 pt-3 pb-6 sm:pb-8 border-t border-white/5 space-y-2">
            {error && <p className="text-[#FF3333] text-xs text-center">{error}</p>}
            <div className="flex gap-2">
              {stepIndex > 0 && (
                <button
                  type="button"
                  onClick={() => goTo(steps[stepIndex - 1])}
                  disabled={loading}
                  aria-label="Back"
                  className="w-14 flex-shrink-0 flex items-center justify-center rounded-full border border-white/15 text-gray-300 hover:text-white hover:border-white/30 transition-all disabled:opacity-30"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}
              <motion.button
                type="submit"
                disabled={checkoutDisabled || payBlocked}
                className="flex-1 py-4 rounded-full font-bold uppercase tracking-widest text-sm disabled:opacity-40 disabled:cursor-not-allowed"
                style={{
                  background: quantityDisabled ? "#1a1a1a" : loading ? "transparent" : "#FFFF00",
                  color: quantityDisabled ? "#888" : loading ? "#FFFF00" : "#000",
                  border: quantityDisabled ? "2px solid #333" : "2px solid #FFFF00",
                  boxShadow: quantityDisabled || payBlocked ? "none" : loading ? "0 0 15px rgba(255,255,0,0.2)" : "0 0 30px rgba(255,255,0,0.5)",
                }}
                whileHover={!checkoutDisabled && !payBlocked ? { scale: 1.02 } : {}}
                whileTap={!checkoutDisabled && !payBlocked ? { scale: 0.97 } : {}}
              >
                {loading ? (
                  <span className="flex items-center justify-center gap-3">
                    <span className="w-4 h-4 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
                    {isFree ? "Issuing your ticket…" : "Redirecting to Paystack…"}
                  </span>
                ) : soldOut ? (
                  selectedClosed ? "Entry closed" : "Sold out"
                ) : !inventory ? (
                  "Checking availability..."
                ) : isLast && isFree ? (
                  "Claim free ticket →"
                ) : isLast && viaYousend ? (
                  `Continue to pay ₦${total.toLocaleString()} →`
                ) : isLast ? (
                  `Pay ₦${total.toLocaleString()} via Paystack →`
                ) : (
                  `Continue · ₦${total.toLocaleString()}`
                )}
              </motion.button>
            </div>
            {isLast && (
              <p className="text-gray-700 text-xs text-center">
                {payBlocked
                  ? "Tick the box above to agree to the ticket terms."
                  : isFree
                    ? "No payment needed. Your ticket is emailed straight away."
                    : viaYousend
                      ? "You'll pay by transfer from your Yousend app, or with your Yousend Naira card. Your ticket is emailed after payment."
                      : "Secured by Paystack. Your ticket is emailed after payment."}
              </p>
            )}
          </div>
        </form>
      </motion.div>
    </motion.div>
  );
}

function EditLink({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-[10px] font-bold uppercase tracking-widest text-[#FFFF00] hover:opacity-70 flex-shrink-0"
    >
      Edit
    </button>
  );
}

/** Opens the document in a new tab; plain text until a URL is set in lib/constants.ts. */
function LegalLink({ href, children }: { href: string; children: React.ReactNode }) {
  if (!href) return <span className="text-white">{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-[#FFFF00] underline underline-offset-2">
      {children}
    </a>
  );
}
