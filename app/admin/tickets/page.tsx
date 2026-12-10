"use client";

import { useEffect, useState } from "react";
import { collection, getDocs, onSnapshot, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import type { DanEvent, DanTicket } from "@/lib/firestore";
import { motion, AnimatePresence } from "framer-motion";
import { AlertCircle, Download, ChevronLeft, ChevronRight, X, Mail, IdCardLanyard, Search, Send } from "lucide-react";
import { logAdminAction } from "@/lib/adminLog";
import { toast } from "@/app/admin/_components/toastStore";
import { ticketAvailability, ticketKind, TICKET_KINDS, type TicketKind } from "@/lib/ticketInventory";
import TicketOrders from "../_components/TicketOrders";
import CheckoutReminderDialog from "../_components/CheckoutReminderDialog";
import { isStaffPass, staffPassLabel } from "@/lib/staffPassRules";
import { entryOverrideNote } from "@/lib/entryWindow";
import * as XLSX from "xlsx";

type TicketTab = "all" | "unscanned" | "scanned" | "disputed" | "pending";

/** A card dispute on the ticket's payment (lib/disputes.ts), in plain words. */
function disputeNote(t: DanTicket): { text: string; color: string } | null {
  const d = t.dispute;
  if (!d) return null;
  const text =
    d.status === "open"
      ? "Payment disputed with the bank: refused at the gate"
      : d.status === "lost"
        ? "Bank took the payment back: refused at the gate"
        : "Dispute won: the ticket works again";
  return { text, color: d.status === "won" ? "#00FF41" : "#FF3333" };
}

function DisputeLine({ t }: { t: DanTicket }) {
  const note = disputeNote(t);
  if (!note) return null;
  return (
    <>
      <p className="text-[10px] font-bold" style={{ color: note.color }}>{note.text}</p>
      {t.disputeOverride && <p className="text-[#FF9F1C] text-[10px]">Let in anyway by {t.disputeOverride.by}</p>}
    </>
  );
}

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

const fmt = (kobo: number) => "₦" + (kobo / 100).toLocaleString("en-NG");

function ProgressBar({ value, max, color }: { value: number; max: number; color: string }) {
  const pct = max > 0 ? Math.min((value / max) * 100, 100) : 0;
  return (
    <div className="w-full h-2 bg-white/8 rounded-full overflow-hidden">
      <motion.div
        className="h-full rounded-full"
        style={{ background: color }}
        initial={{ width: 0 }}
        animate={{ width: `${pct}%` }}
        transition={{ duration: 0.7, ease: "easeOut" }}
      />
    </div>
  );
}

type PreviewState = { rows: DanTicket[]; label: string; suffix: string };

/** "4 Dec, 2:22 PM" in Lagos time. */
const when = (ts?: { seconds: number } | null) => {
  if (!ts) return "—";
  const d = new Date(ts.seconds * 1000);
  return `${d.toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short" })}, ${d.toLocaleTimeString("en-US", { timeZone: "Africa/Lagos", hour: "numeric", minute: "2-digit" })}`;
};

function StatTile({ label, value, sub, bar, tone }: {
  label: string; value: string; sub: string; bar?: { value: number; max: number; color: string }; tone?: string;
}) {
  return (
    <div className="rounded-xl border border-white/8 bg-[#0a0a0a] p-4 flex flex-col gap-2 min-w-0">
      <p className="text-gray-500 text-[10px] uppercase tracking-widest">{label}</p>
      <p className="text-2xl font-bold tabular-nums leading-none truncate" style={{ color: tone ?? "#fff" }}>{value}</p>
      <div className="mt-auto space-y-1.5">
        {bar && <ProgressBar value={bar.value} max={bar.max} color={bar.color} />}
        <p className="text-gray-600 text-[11px] truncate">{sub}</p>
      </div>
    </div>
  );
}

function TypeBadge({ t, atDoor, yousend }: { t: DanTicket; atDoor?: boolean; yousend?: boolean }) {
  if (isStaffPass(t)) {
    return <span className="inline-block text-[10px] font-bold px-2 py-1 rounded-md bg-[#22D3EE]/10 text-[#22D3EE] whitespace-nowrap">{staffPassLabel(t.brandName)}</span>;
  }
  const door = (
    <>
      {atDoor && <span className="block mt-1 text-[10px] font-bold text-[#FF9F1C] whitespace-nowrap">Bought at the door</span>}
      {yousend && <span className="block mt-1 text-[10px] font-bold text-[#00C2FF] whitespace-nowrap">Chose Yousend</span>}
    </>
  );
  if (!t.ticketType) return <span className="text-gray-700 text-xs">—{door}</span>;
  return (
    <span className="inline-block">
      <span className="inline-block text-[10px] font-bold px-2 py-1 rounded-md bg-white/5 text-gray-200 whitespace-nowrap">{t.ticketType}</span>
      {door}
    </span>
  );
}

function StatusCell({ t, bought, paidLater, now }: { t: DanTicket; bought?: { seconds: number } | null; paidLater: boolean; now: number }) {
  const badge = (text: string, color: string) => (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold whitespace-nowrap" style={{ color }}>
      <span className="w-1.5 h-1.5 rounded-full" style={{ background: color }} />
      {text}
    </span>
  );
  if (t.status === "confirmed") {
    return (
      <div>
        {badge("Checked in", "#00FF41")}
        <p className="text-gray-600 text-[11px] mt-0.5 whitespace-nowrap">{when(t.confirmedAt)}{t.confirmedBy?.name ? ` · ${t.confirmedBy.name}` : ""}</p>
        {t.entryOverride && <p className="text-[#FF9F1C] text-[10px]">{entryOverrideNote(t.entryOverride)}</p>}
        <DisputeLine t={t} />
      </div>
    );
  }
  if (t.status === "pending") {
    const holding = (t.reservationExpiresAt ?? 0) > now;
    return (
      <div>
        {holding ? badge("In checkout now", "#FFFF00") : badge("Not paid", "#9CA3AF")}
        <p className="text-gray-600 text-[11px] mt-0.5 whitespace-nowrap">Started {when(t.purchasedAt)}</p>
        {paidLater && <p className="text-[#00FF41] text-[10px]">Paid on another try</p>}
      </div>
    );
  }
  return (
    <div>
      {badge("Awaiting check-in", "#FFFF00")}
      <p className="text-gray-600 text-[11px] mt-0.5 whitespace-nowrap">Bought {when(bought)}</p>
      <DisputeLine t={t} />
    </div>
  );
}

export default function AdminTicketsPage() {
  const [events, setEvents] = useState<DanEvent[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<string>("");
  const [tickets, setTickets] = useState<DanTicket[]>([]);
  const [allTickets, setAllTickets] = useState<DanTicket[]>([]);
  const [view, setView] = useState<"tickets" | "orders">("tickets");
  const [now, setNow] = useState(() => Date.now());
  const [resendTarget, setResendTarget] = useState<DanTicket | null>(null);
  const [remindTarget, setRemindTarget] = useState<DanTicket | null>(null);
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [error, setError] = useState("");
  const [ticketTab, setTicketTab] = useState<TicketTab>("all");
  // Single / group QR / sent to guests — see ticketKind
  const [kindFilter, setKindFilter] = useState<TicketKind | "all">("all");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(10);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [search, setSearch] = useState("");

  // Load events once
  useEffect(() => {
    const load = async () => {
      try {
        const snap = await getDocs(collection(db, "events"));
        const evs = snap.docs.map((d) => ({ id: d.id, ...d.data() } as DanEvent));
        evs.sort((a, b) => (b.date?.seconds ?? 0) - (a.date?.seconds ?? 0));
        setEvents(evs);
        // Links from Gate Reports open a ticket: ?event=<id>&search=<reference>
        const params = new URLSearchParams(window.location.search);
        const wanted = params.get("event");
        const linked = wanted ? evs.find((e) => e.id === wanted) : undefined;
        if (linked) setSelectedEvent(linked.id!);
        else if (evs.length > 0) setSelectedEvent(evs[0].id!);
        const searchFor = params.get("search");
        if (searchFor) setSearch(searchFor.slice(0, 100));
      } catch (err) {
        console.error(err);
        setError("Couldn't load events. Refresh the page — if it keeps happening, contact the site developer.");
        toast.error("Couldn't load events", { description: "Refresh the page. If it keeps happening, contact the site developer." });
      } finally {
        setLoadingEvents(false);
      }
    };
    load();
  }, []);

  // Live updates keep payments and gate confirmations in sync without refreshing.
  useEffect(() => {
    if (!selectedEvent) return;
    setLoadingTickets(true); setTickets([]); setAllTickets([]); setError("");
    return onSnapshot(query(collection(db, "tickets"), where("eventId", "==", selectedEvent)), snap => {
      const rows = snap.docs.map(d => ({ id: d.id, ...d.data() } as DanTicket));
      rows.sort((a,b) => (b.purchasedAt?.seconds ?? 0)-(a.purchasedAt?.seconds ?? 0));
      setAllTickets(rows);
      setTickets(rows.filter(t => t.status === "paid" || t.status === "confirmed"));
      setLoadingTickets(false);
    }, err => { console.error(err); setError("Could not load tickets."); toast.error("Could not load tickets.", { description: "Refresh the page to try again." }); setLoadingTickets(false); });
  }, [selectedEvent]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 10000); return () => clearInterval(timer); }, []);

  // Reset page on event or tab change
  useEffect(() => { setPage(0); }, [selectedEvent, ticketTab, kindFilter, search]);

  const activeEvent = events.find((e) => e.id === selectedEvent);
  // Vendor staff passes don't use up the event's capacity, so "sold" counts public tickets only;
  // they're still admissions at the gate and part of the revenue.
  const staffPasses = tickets.filter(isStaffPass);
  const staffCount = staffPasses.length;
  const staffRevenue = staffPasses.reduce((s, t) => s + t.amount, 0);
  const soldCount = tickets.filter((t) => !isStaffPass(t)).reduce((s, t) => s + t.quantity, 0);
  const admissionsCount = soldCount + staffCount;
  // Staff passes per vendor, most revenue first
  const staffByVendor = [...staffPasses.reduce((m, t) => {
    const key = t.brandName || "Vendor";
    const v = m.get(key) ?? { brand: key, passes: 0, checkedIn: 0, revenue: 0, vendorPaid: 0 };
    v.passes += 1;
    v.revenue += t.amount;
    if (t.status === "confirmed") v.checkedIn += 1;
    if (t.paidByVendor) v.vendorPaid += 1;
    return m.set(key, v);
  }, new Map<string, { brand: string; passes: number; checkedIn: number; revenue: number; vendorPaid: number }>()).values()]
    .sort((a, b) => b.revenue - a.revenue || a.brand.localeCompare(b.brand));
  const staffCheckedIn = staffPasses.filter((t) => t.status === "confirmed").length;
  const confirmedCount = tickets.filter((t) => t.status === "confirmed").reduce((s, t) => s + t.quantity, 0);
  const revenue = tickets.filter((t) => t.status !== "pending").reduce((s, t) => s + t.amount, 0) / 100;
  const inventory = activeEvent ? ticketAvailability(activeEvent, allTickets, now) : null;
  const remaining = inventory?.available ?? 0;
  const reviewPayments = allTickets.filter(t => t.paymentReview);
  // Card disputes on this event's tickets, still open or lost first
  const disputedTickets = tickets
    .filter((t) => t.dispute)
    .sort((a, b) => Number(a.dispute!.status === "won") - Number(b.dispute!.status === "won") || b.dispute!.at - a.dispute!.at);
  const paidOrders = tickets.filter(t => !t.parentReference).length;
  const buyerOf = (t: DanTicket) => tickets.find(b => b.reference === (t.parentReference ?? t.reference));
  // Bought through the door QR (a guest's ticket goes by the buyer's)
  const boughtAtDoor = (t: DanTicket) => (buyerOf(t) ?? t).soldAtGate === true;
  const choseYousend = (t: DanTicket) => (buyerOf(t) ?? t).payVia === "yousend";

  // Orders sent to different emails: buyer's reference → { buyer, scanned, total }
  const orders = new Map<string, { buyer: string; scanned: number; total: number }>();
  for (const t of tickets) {
    const key = t.parentReference ?? (t.guestReferences?.length ? t.reference : null);
    if (!key) continue;
    const o = orders.get(key) ?? { buyer: "", scanned: 0, total: 0 };
    if (!t.parentReference) o.buyer = t.name;
    o.total += 1;
    if (t.status === "confirmed") o.scanned += 1;
    orders.set(key, o);
  }
  const orderOf = (t: DanTicket) => orders.get(t.parentReference ?? t.reference);

  // Checkouts that were started but never paid. Payments held for review have their own section.
  const pendingTickets = allTickets.filter((t) => t.status === "pending" && !t.paymentReview);
  // Latest paid purchase per email, to spot people who paid on another try
  const lastPaidByEmail = new Map<string, number>();
  for (const t of tickets) {
    const key = t.email?.trim().toLowerCase();
    const at = (buyerOf(t)?.purchasedAt ?? t.purchasedAt)?.seconds ?? 0;
    if (key && at > (lastPaidByEmail.get(key) ?? -1)) lastPaidByEmail.set(key, at);
  }
  // Has a paid ticket for this event under the same email (no reminder then)
  const hasPaidTicket = (t: DanTicket) => lastPaidByEmail.has(t.email?.trim().toLowerCase() ?? "");
  const paidOnAnotherTry = (t: DanTicket) => (lastPaidByEmail.get(t.email?.trim().toLowerCase() ?? "") ?? -1) >= (t.purchasedAt?.seconds ?? 0);

  // Derived display + pagination
  const inTab = (t: DanTicket) =>
    ticketTab === "all" || (ticketTab === "disputed" ? !!t.dispute : ticketTab === "scanned" ? t.status === "confirmed" : t.status === "paid");
  const q = search.trim().toLowerCase();
  const matches = (t: DanTicket) =>
    !q || [t.name, t.email, t.reference, t.ticketType, t.brandName, t.purchasedBy].some((v) => v?.toLowerCase().includes(q));
  const tabRows = (ticketTab === "pending" ? pendingTickets : tickets.filter(inTab)).filter(matches);
  const displayTickets = tabRows.filter((t) => kindFilter === "all" || ticketKind(t) === kindFilter);
  const tabLabel = { all: "All tickets", unscanned: "Awaiting check-in", scanned: "Checked in", disputed: "Disputed payments", pending: "Pending checkouts" }[ticketTab];
  const kindLabel = kindFilter === "all" ? "" : ` · ${TICKET_KINDS.find((k) => k.key === kindFilter)?.label}`;
  const kindSuffix = kindFilter === "all" ? "" : `-${kindFilter}`;
  const totalPages = Math.ceil(displayTickets.length / pageSize);
  const pageTickets = displayTickets.slice(page * pageSize, (page + 1) * pageSize);
  const fromRow = displayTickets.length > 0 ? page * pageSize + 1 : 0;
  const toRow = Math.min((page + 1) * pageSize, displayTickets.length);

  const exportXlsx = (rows: DanTicket[], suffix: string) => {
    const data = rows.map((t) => ({
      Name: t.name,
      Email: t.email,
      Phone: (t as DanTicket & { phone?: string }).phone ?? "",
      "Age Range": t.ageRange ?? "—",
      // Only the buyer gave consent — guests' emails were entered by the buyer
      "Sponsor Marketing Consent": t.parentReference ? "—" : t.marketingConsent === undefined ? "—" : t.marketingConsent ? "Yes" : "No",
      "Order (buyer)": t.purchasedBy ?? (t.guestReferences?.length ? t.name : ""),
      "Order Ref": t.parentReference ?? (t.guestReferences?.length ? t.reference : ""),
      Reference: t.reference,
      "Ticket Type": isStaffPass(t) ? staffPassLabel(t.brandName) : t.ticketType ?? "—",
      Bought: isStaffPass(t) ? "Vendor staff pass" : boughtAtDoor(t) ? "At the door" : "Online",
      "Pay with Yousend": choseYousend(t) ? "Yes" : "",
      "Staff Pass Vendor": isStaffPass(t) ? t.brandName ?? "" : "",
      "Staff Pass Paid By": isStaffPass(t) ? (t.paidByVendor ? "Vendor" : "Staff member") : "",
      Quantity: t.quantity,
      "Order payment (NGN; recorded once on buyer)": t.parentReference ? "Included in order" : t.amount / 100,
      "Coupon Code": t.coupon?.code ?? "",
      "Coupon #": t.coupon ? `${t.coupon.codeNumber} of ${t.coupon.codeCount}` : "",
      "Coupon Campaign": t.coupon?.campaignName ?? "",
      "Coupon % Off (1 ticket)": t.coupon?.percentOff ?? "",
      "Coupon Discount (NGN)": t.coupon ? t.coupon.discountKobo / 100 : "",
      "Full Price Before Coupon (NGN)": t.coupon ? t.coupon.fullAmountKobo / 100 : "",
      "Entry Override": t.entryOverride ? entryOverrideNote(t.entryOverride) : "",
      "Payment Dispute": (disputeNote(t)?.text ?? "") + (t.disputeOverride ? ` (let in anyway by ${t.disputeOverride.by})` : ""),
      Status: t.status === "pending" ? (paidOnAnotherTry(t) ? "not paid (paid on another try)" : "not paid") : t.status,
      Purchased: (buyerOf(t)?.purchasedAt ?? t.purchasedAt)
        ? new Date(((buyerOf(t)?.purchasedAt ?? t.purchasedAt) as { seconds: number }).seconds * 1000).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" })
        : "—",
      "Scanned At": t.confirmedAt
        ? new Date((t.confirmedAt as { seconds: number }).seconds * 1000).toLocaleString("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
        : "—",
      "Scanned By": t.confirmedBy?.name ?? (t.status === "confirmed" ? "—" : ""),
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Tickets");
    const safeName = (activeEvent?.title ?? "event").replace(/[^a-z0-9]/gi, "_").toLowerCase();
    try {
      XLSX.writeFile(wb, `${safeName}_tickets_${suffix}.xlsx`);
      toast.success("Spreadsheet downloaded", { description: `${data.length} ticket${data.length === 1 ? "" : "s"}.` });
    } catch (err) {
      console.error("[tickets] export failed:", err);
      toast.error("Couldn't create the spreadsheet. Please try again.");
    }
  };

  const showStaffCard = loadingTickets || staffCount > 0;
  const soldPct = activeEvent && activeEvent.totalTickets > 0 ? Math.round((soldCount / activeEvent.totalTickets) * 100) : 0;
  const checkedPct = admissionsCount > 0 ? Math.round((confirmedCount / admissionsCount) * 100) : 0;
  const statusTabs: { key: TicketTab; label: string; count: number; color: string }[] = [
    { key: "all", label: "All", count: tickets.length, color: "#FFFFFF" },
    { key: "unscanned", label: "Awaiting check-in", count: tickets.filter((t) => t.status === "paid").length, color: "#FFFF00" },
    { key: "scanned", label: "Checked in", count: tickets.filter((t) => t.status === "confirmed").length, color: "#00FF41" },
    // Only when there are any, so the tabs stay short
    ...(disputedTickets.length || ticketTab === "disputed" ? [{ key: "disputed" as const, label: "Disputed", count: disputedTickets.length, color: "#FF3333" }] : []),
    { key: "pending", label: "Pending", count: pendingTickets.length, color: "#9CA3AF" },
  ];

  return (
    <div className="w-full space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-white uppercase tracking-widest">Tickets</h1>
        <p className="text-gray-600 text-sm mt-0.5">Sales, check-ins and every ticket, per event</p>
      </div>

      {error && (
        <div className="flex items-start gap-3 rounded-xl border border-[#FF3333]/30 bg-[#FF3333]/05 p-4">
          <AlertCircle className="w-4 h-4 text-[#FF3333] shrink-0 mt-0.5" />
          <div>
            <p className="text-[#FF3333] text-sm font-medium">Error</p>
            <p className="text-gray-500 text-xs mt-0.5">{error}</p>
          </div>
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
              const on = selectedEvent === ev.id;
              return (
                <button
                  key={ev.id}
                  onClick={() => { setSelectedEvent(ev.id!); setTicketTab("all"); setKindFilter("all"); setSearch(""); }}
                  className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors ${on ? "bg-[#FFFF00] text-black" : "text-gray-400 hover:text-white hover:bg-white/5"}`}
                >
                  {ev.title}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {activeEvent && (
        <>
          {/* Key numbers */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <StatTile
              label="Sold"
              value={loadingTickets ? "…" : soldCount.toLocaleString()}
              sub={`of ${activeEvent.totalTickets.toLocaleString()} · ${soldPct}%`}
              bar={{ value: soldCount, max: activeEvent.totalTickets, color: "#FFFF00" }}
            />
            <StatTile
              label="Checked in"
              value={loadingTickets ? "…" : confirmedCount.toLocaleString()}
              sub={`of ${admissionsCount.toLocaleString()} admissions · ${checkedPct}%`}
              bar={{ value: confirmedCount, max: admissionsCount, color: "#00FF41" }}
            />
            <StatTile
              label="Available to buy"
              value={loadingTickets ? "…" : inventory?.available == null ? "No cap" : remaining.toLocaleString()}
              sub={inventory?.reserved ? `${inventory.reserved} held in checkouts now` : "None held in checkouts"}
              tone={inventory?.available != null && remaining < 50 ? "#FF3333" : undefined}
            />
            <StatTile
              label="Revenue"
              value={loadingTickets ? "…" : `₦${revenue.toLocaleString("en-NG")}`}
              sub={staffCount > 0 ? `${paidOrders} orders · incl. ${staffCount} staff pass${staffCount === 1 ? "" : "es"}` : `${paidOrders} paid order${paidOrders === 1 ? "" : "s"}`}
            />
          </div>

          <div className={`grid grid-cols-1 ${showStaffCard ? "lg:grid-cols-2" : ""} gap-3 sm:gap-4 items-stretch`}>
            {/* Ticket types */}
            <section className="rounded-xl border border-white/8 bg-[#0a0a0a] p-4 sm:p-5">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="text-[10px] text-gray-500 uppercase tracking-widest">Ticket types</h3>
                <span className="text-[10px] text-gray-600">Sold · in checkout · left</span>
              </div>
              {loadingTickets ? (
                <div className="mt-4 space-y-4">{[1, 2, 3].map((i) => <div key={i} className="h-8 rounded bg-white/[0.03] animate-pulse" />)}</div>
              ) : !inventory?.tiers.length ? (
                <p className="mt-4 text-gray-600 text-sm">One price for this event — no ticket types.</p>
              ) : (
                <ul className="mt-4 space-y-4">
                  {inventory.tiers.map((t) => {
                    const cap = t.limit ?? Math.max(t.sold + t.reserved, 1);
                    return (
                      <li key={t.name}>
                        <div className="flex items-baseline justify-between gap-3">
                          <p className="text-white text-sm truncate">{t.name}</p>
                          <p className="text-xs shrink-0 tabular-nums">
                            <span className="text-white font-bold">{t.sold}</span>
                            <span className="text-gray-600"> / {t.limit ?? "no cap"}</span>
                          </p>
                        </div>
                        <div className="mt-1.5 h-2 rounded-full bg-white/8 overflow-hidden flex">
                          <div className="h-full bg-[#FFFF00]" style={{ width: `${Math.min(100, (t.sold / cap) * 100)}%` }} />
                          {t.reserved > 0 && <div className="h-full bg-[#FFFF00]/35" style={{ width: `${Math.min(100, (t.reserved / cap) * 100)}%` }} />}
                        </div>
                        <p className="text-gray-600 text-[11px] mt-1">
                          {t.reserved > 0 && `${t.reserved} in checkout · `}
                          {t.available == null ? "No cap" : t.available === 0 ? "Sold out" : `${t.available} left`}
                          {t.overAllocation > 0 && <span className="text-[#FF9F1C]"> · {t.overAllocation} sold over the limit (still valid)</span>}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="text-gray-600 text-[11px] mt-4">Checkouts hold tickets for 15 minutes.</p>
            </section>

            {/* Vendor staff passes (a one-line note below when there are none) */}
            {showStaffCard && (
            <section className="rounded-xl border border-white/8 bg-[#0a0a0a] p-4 sm:p-5">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-[10px] text-gray-500 uppercase tracking-widest flex items-center gap-1.5">
                  <IdCardLanyard className="w-3.5 h-3.5 text-[#22D3EE]" /> Vendor staff passes
                </h3>
                <span className="text-[10px] text-gray-600">Not counted in capacity</span>
              </div>
              <div className="mt-4 grid grid-cols-3 gap-3">
                {[
                  { label: "Passes", value: loadingTickets ? "…" : staffCount },
                  { label: "Checked in", value: loadingTickets ? "…" : `${staffCheckedIn} / ${staffCount}` },
                  { label: "Revenue", value: loadingTickets ? "…" : fmt(staffRevenue) },
                ].map((s) => (
                  <div key={s.label}>
                    <p className="text-gray-600 text-[10px] uppercase tracking-widest">{s.label}</p>
                    <p className="text-white text-lg font-bold mt-0.5 tabular-nums">{s.value}</p>
                  </div>
                ))}
              </div>
              {!loadingTickets && (staffByVendor.length === 0 ? (
                <p className="mt-4 text-gray-600 text-xs">None yet. Create them from Vendors → Approved → Staff passes.</p>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-gray-600 text-[10px] uppercase tracking-widest">
                        <th className="text-left font-normal py-2">Vendor</th>
                        <th className="text-right font-normal py-2 px-2">Passes</th>
                        <th className="text-right font-normal py-2 px-2">In</th>
                        <th className="text-left font-normal py-2 px-2 hidden sm:table-cell">Paid by</th>
                        <th className="text-right font-normal py-2">Revenue</th>
                      </tr>
                    </thead>
                    <tbody className="tabular-nums">
                      {staffByVendor.map((v) => (
                        <tr key={v.brand} className="border-t border-white/5 text-gray-300">
                          <td className="py-2 text-white">{v.brand}</td>
                          <td className="py-2 px-2 text-right">{v.passes}</td>
                          <td className="py-2 px-2 text-right">{v.checkedIn}</td>
                          <td className="py-2 px-2 text-gray-500 hidden sm:table-cell">
                            {v.vendorPaid === v.passes ? "Vendor" : v.vendorPaid === 0 ? "Staff" : `Vendor ${v.vendorPaid} · Staff ${v.passes - v.vendorPaid}`}
                          </td>
                          <td className="py-2 text-right text-white font-bold">{fmt(v.revenue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </section>
            )}
          </div>
          {!showStaffCard && (
            <p className="flex items-center gap-2 rounded-xl border border-white/8 bg-[#0a0a0a] px-4 py-3 text-xs text-gray-500">
              <IdCardLanyard className="w-3.5 h-3.5 text-[#22D3EE] shrink-0" />
              No vendor staff passes for this event yet. Create them from Vendors → Approved → Staff passes.
            </p>
          )}

          {reviewPayments.length > 0 && (
            <section className="rounded-xl border border-[#FF3333]/35 bg-[#FF3333]/[0.03] p-4 sm:p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#FF3333] flex items-center gap-2">
                <AlertCircle className="w-4 h-4" /> Payments to review or refund ({reviewPayments.length})
              </h3>
              <p className="text-xs text-gray-400">
                Paid after their checkout expired, when no tickets were left. No ticket or QR code was issued. Check each one and refund it in Paystack.
              </p>
              <ul className="divide-y divide-white/5 rounded-lg border border-white/8">
                {reviewPayments.map((t) => (
                  <li key={t.reference} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="text-white text-sm">{t.name} <span className="text-gray-500 text-xs">· {t.quantity}× {t.ticketType}</span></p>
                      <p className="text-gray-600 text-[11px] break-all">{t.email} · <span className="font-mono">{t.reference}</span></p>
                    </div>
                    <span className="text-white text-sm font-bold tabular-nums">{fmt(t.amount)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {disputedTickets.length > 0 && (
            <section className="rounded-xl border border-[#FF3333]/35 bg-[#FF3333]/[0.03] p-4 sm:p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#FF3333] flex items-center gap-2">
                <AlertCircle className="w-4 h-4" /> Payment disputes ({disputedTickets.length})
              </h3>
              <p className="text-xs text-gray-400">
                The buyer asked their bank to reverse the card payment. While it&apos;s open, or if the bank took the money back, the gate refuses
                these tickets; an admin or the override agent can still let them in. Check each one in Paystack under Disputes.
              </p>
              <ul className="divide-y divide-white/5 rounded-lg border border-white/8">
                {disputedTickets.map((t) => {
                  const note = disputeNote(t)!;
                  return (
                    <li key={t.reference} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                      <div className="min-w-0">
                        <p className="text-white text-sm">
                          {t.name} <span className="text-gray-500 text-xs">· {t.quantity}× {isStaffPass(t) ? staffPassLabel(t.brandName) : t.ticketType ?? "Ticket"}</span>
                        </p>
                        <p className="text-gray-600 text-[11px] break-all">{t.email} · <span className="font-mono">{t.reference}</span></p>
                        <p className="text-[11px] font-bold mt-0.5" style={{ color: note.color }}>
                          {note.text}
                          {t.status === "confirmed" ? <span className="text-gray-500 font-normal"> · already checked in{t.disputeOverride ? ` (let in anyway by ${t.disputeOverride.by})` : ""}</span> : null}
                        </p>
                      </div>
                      <span className="text-white text-sm font-bold tabular-nums">{t.parentReference ? "Guest ticket" : fmt(t.amount)}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* Every ticket */}
          <section className="rounded-xl border border-white/8 bg-[#0a0a0a]">
            <div className="flex items-center justify-between gap-3 flex-wrap px-4 sm:px-5 pt-4 sm:pt-5">
              <div>
                <h3 className="text-sm font-bold text-white uppercase tracking-widest">
                  {view === "tickets" ? "Ticket list" : "Paid orders"}
                  {loadingTickets && <span className="ml-2 inline-block w-3 h-3 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin align-middle" />}
                </h3>
                {!loadingTickets && (
                  <p className="text-gray-600 text-xs mt-0.5">
                    {paidOrders} paid orders · {tickets.length} QR codes · {admissionsCount} admissions
                  </p>
                )}
              </div>
              <div className="flex rounded-lg border border-white/10 p-0.5" role="group" aria-label="View">
                {(["tickets", "orders"] as const).map((v) => (
                  <button
                    key={v}
                    onClick={() => setView(v)}
                    aria-pressed={view === v}
                    className={`px-3 py-1.5 rounded-md text-xs transition-colors ${view === v ? "bg-white/10 text-white" : "text-gray-500 hover:text-gray-300"}`}
                  >
                    {v === "tickets" ? "Tickets" : "Orders"}
                  </button>
                ))}
              </div>
            </div>

            {view === "orders" ? (
              <div className="p-4 sm:p-5">
                {!loadingTickets && <TicketOrders key={selectedEvent} tickets={tickets} onResend={setResendTarget} />}
              </div>
            ) : (
              <>
                {/* Status */}
                <div className="px-4 sm:px-5 mt-4 overflow-x-auto">
                  <div className="flex gap-1 border-b border-white/8 min-w-max">
                    {statusTabs.map(({ key, label, count, color }) => {
                      const on = ticketTab === key;
                      return (
                        <button
                          key={key}
                          onClick={() => setTicketTab(key)}
                          aria-pressed={on}
                          className={`relative flex items-center gap-2 px-3 py-2.5 text-xs font-bold transition-colors ${on ? "text-white" : "text-gray-500 hover:text-gray-300"}`}
                        >
                          {label}
                          <span className={`text-[10px] px-1.5 py-0.5 rounded-full tabular-nums ${on ? "bg-white/10 text-white" : "bg-white/5 text-gray-500"}`}>{count}</span>
                          {on && <motion.span layoutId="ticket-status-tab" className="absolute -bottom-px left-2 right-2 h-0.5 rounded-full" style={{ background: color }} />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {ticketTab === "pending" && (
                  <p className="mx-4 sm:mx-5 mt-3 rounded-lg border border-white/8 bg-white/[0.02] px-3 py-2 text-xs text-gray-400">
                    Checkouts that were started but never paid. No money came in and no ticket was issued — the 15-minute hold has passed and the tickets went back on sale.
                    {" "}<span className="text-[#00FF41]">Paid on another try</span> means the same email bought a ticket afterwards.
                  </p>
                )}

                {/* Search, type and export */}
                <div className="px-4 sm:px-5 mt-3 flex flex-wrap items-center gap-2">
                  <label className="relative flex-1 min-w-[200px] max-w-xs">
                    <Search className="w-3.5 h-3.5 text-gray-600 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search name, email or reference"
                      className="w-full pl-8 pr-3 py-2 bg-black border border-white/10 rounded-lg text-xs text-white placeholder:text-gray-600 focus:outline-none focus:border-[#FFFF00]/50"
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {([{ key: "all" as const, label: "All types", hint: "" }, ...TICKET_KINDS]).map(({ key, label, hint }) => {
                      const on = kindFilter === key;
                      const count = tabRows.filter((t) => key === "all" || ticketKind(t) === key).length;
                      if (key !== "all" && count === 0 && !on) return null;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setKindFilter(key)}
                          title={hint}
                          aria-pressed={on}
                          className={`rounded-full border px-3 py-1.5 text-[11px] transition-colors ${on ? "border-[#FFFF00]/60 text-[#FFFF00] bg-[#FFFF00]/5" : "border-white/10 text-gray-400 hover:border-white/25"}`}
                        >
                          {label} <span className="opacity-60 tabular-nums">{count}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-center gap-1.5 ml-auto">
                    <button
                      onClick={() => setPreview({ rows: pageTickets, label: `Page ${page + 1} — ${tabLabel}${kindLabel}`, suffix: `${ticketTab}-page${page + 1}${kindSuffix}` })}
                      disabled={pageTickets.length === 0}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[11px] font-bold border border-white/10 text-gray-300 hover:text-white hover:border-white/25 transition-colors disabled:opacity-30"
                    >
                      <Download className="w-3 h-3" /> This page
                    </button>
                    <button
                      onClick={() => setPreview({ rows: displayTickets, label: tabLabel + kindLabel, suffix: `${ticketTab}${kindSuffix}` })}
                      disabled={displayTickets.length === 0}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[11px] font-bold border border-[#FFFF00]/30 text-[#FFFF00] bg-[#FFFF00]/5 hover:bg-[#FFFF00]/10 transition-colors disabled:opacity-30"
                    >
                      <Download className="w-3 h-3" /> All {displayTickets.length}
                    </button>
                  </div>
                </div>

                {/* Table */}
                <div className="mt-4 border-t border-white/8">
                  {loadingTickets ? (
                    <div className="divide-y divide-white/5">
                      {Array.from({ length: 5 }).map((_, i) => (
                        <div key={i} className="px-5 py-4 flex items-center gap-4">
                          <div className="flex-1 space-y-1.5"><div className="h-3 w-36 bg-white/5 rounded animate-pulse" /><div className="h-2.5 w-48 bg-white/5 rounded animate-pulse" /></div>
                          <div className="h-5 w-20 bg-white/5 rounded-full animate-pulse" />
                        </div>
                      ))}
                    </div>
                  ) : displayTickets.length === 0 ? (
                    <p className="py-14 text-center text-gray-600 text-sm">
                      {q ? `Nothing matches “${search.trim()}”.`
                        : ticketTab === "pending" ? "No unfinished checkouts."
                        : tickets.length === 0 ? "No tickets sold for this event yet."
                        : ticketTab === "scanned" ? "No one has been checked in yet."
                        : ticketTab === "unscanned" ? "Everyone has been checked in."
                        : "No tickets of this type."}
                    </p>
                  ) : (
                    <AnimatePresence mode="wait">
                      <motion.div
                        key={`${ticketTab}-${kindFilter}-${page}`}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.15 }}
                        className="overflow-x-auto"
                      >
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="bg-white/[0.02] text-gray-500 text-[10px] uppercase tracking-widest">
                              <th className="text-left font-normal px-4 sm:px-5 py-2.5">Ticket holder</th>
                              <th className="text-left font-normal px-3 py-2.5 hidden md:table-cell">Type</th>
                              <th className="text-right font-normal px-3 py-2.5 hidden sm:table-cell">Admits</th>
                              <th className="text-right font-normal px-3 py-2.5 hidden lg:table-cell">Payment</th>
                              <th className="text-left font-normal px-3 py-2.5">Status</th>
                              <th className="px-4 sm:px-5 py-2.5"><span className="sr-only">Actions</span></th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/5">
                            {pageTickets.map((t) => {
                              const order = orderOf(t);
                              const bought = buyerOf(t)?.purchasedAt ?? t.purchasedAt;
                              return (
                                <tr key={t.id} className="hover:bg-white/[0.02] transition-colors align-top">
                                  <td className="px-4 sm:px-5 py-3 max-w-[280px]">
                                    <p className="text-white font-medium truncate">{t.name}</p>
                                    <p className="text-gray-500 text-xs truncate">
                                      {t.email}
                                      {t.ageRange && <span className="text-gray-600"> · {t.ageRange}</span>}
                                    </p>
                                    <p className="md:hidden text-gray-500 text-[11px] mt-0.5">{t.quantity}× {isStaffPass(t) ? staffPassLabel(t.brandName) : t.ticketType ?? "Ticket"}</p>
                                    {order && (
                                      <p className="text-[#C084FC] text-[11px] mt-0.5 truncate">
                                        {order.buyer || t.purchasedBy}&apos;s order · {order.scanned}/{order.total} in
                                      </p>
                                    )}
                                    <p className="hidden lg:block text-gray-700 text-[10px] font-mono mt-0.5 truncate">{t.reference}</p>
                                  </td>
                                  <td className="px-3 py-3 hidden md:table-cell">
                                    <TypeBadge t={t} atDoor={boughtAtDoor(t)} yousend={choseYousend(t)} />
                                  </td>
                                  <td className="px-3 py-3 text-right text-gray-300 tabular-nums hidden sm:table-cell">{t.quantity}</td>
                                  <td className="px-3 py-3 text-right hidden lg:table-cell whitespace-nowrap">
                                    {t.parentReference ? (
                                      <span className="text-gray-600 text-xs">In the order</span>
                                    ) : (
                                      <>
                                        <span className="text-white tabular-nums">{fmt(t.amount)}</span>
                                        {isStaffPass(t) && <span className="block text-gray-600 text-[10px]">{t.paidByVendor ? "Paid by vendor" : "Staff paid"}</span>}
                                        {t.coupon && <span className="block text-[#00FF41] text-[10px]">Code {t.coupon.code}</span>}
                                      </>
                                    )}
                                  </td>
                                  <td className="px-3 py-3">
                                    <StatusCell t={t} bought={bought} paidLater={t.status === "pending" && paidOnAnotherTry(t)} now={now} />
                                  </td>
                                  <td className="px-4 sm:px-5 py-3 text-right">
                                    {t.status === "pending" && !hasPaidTicket(t) && (t.reservationExpiresAt ?? 0) <= now && (
                                      <div className="inline-flex flex-col items-end gap-1">
                                        <button
                                          onClick={() => setRemindTarget(t)}
                                          title="Email them a reminder to finish buying (you see the email first)"
                                          aria-label={`Remind ${t.name} to finish buying`}
                                          className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[11px] border border-[#FFFF00]/30 text-[#FFFF00] bg-[#FFFF00]/5 hover:bg-[#FFFF00]/10 transition-colors"
                                        >
                                          <Send className="w-3.5 h-3.5" /> <span className="hidden sm:inline">{t.reminderSentAt ? "Remind again" : "Remind"}</span>
                                        </button>
                                        {t.reminderSentAt && (
                                          <span className="text-[10px] text-gray-500 whitespace-nowrap">
                                            Reminded {new Date(t.reminderSentAt).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short" })}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                    {t.status !== "pending" && (
                                      <button
                                        onClick={() => setResendTarget(t)}
                                        title="Resend this ticket's email (same ticket and QR code)"
                                        aria-label={`Resend ${t.name}'s ticket`}
                                        className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[11px] border border-white/10 text-gray-400 hover:text-white hover:border-white/25 transition-colors"
                                      >
                                        <Mail className="w-3.5 h-3.5" /> <span className="hidden xl:inline">Resend</span>
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </motion.div>
                    </AnimatePresence>
                  )}
                </div>

                {/* Pages */}
                {!loadingTickets && displayTickets.length > 0 && (
                  <div className="flex items-center justify-between gap-3 flex-wrap px-4 sm:px-5 py-3 border-t border-white/8">
                    <div className="flex items-center gap-3">
                      <select
                        value={pageSize}
                        onChange={(e) => { setPageSize(Number(e.target.value)); setPage(0); }}
                        aria-label="Rows per page"
                        className="px-2.5 py-1.5 bg-black border border-white/10 rounded-lg text-xs text-white focus:outline-none focus:border-[#FFFF00]/50 cursor-pointer"
                      >
                        {PAGE_SIZE_OPTIONS.map((n) => <option key={n} value={n}>{n} per page</option>)}
                      </select>
                      <span className="text-gray-600 text-xs tabular-nums">{fromRow}–{toRow} of {displayTickets.length}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => setPage((p) => p - 1)}
                        disabled={page === 0}
                        aria-label="Previous page"
                        className="w-8 h-8 rounded-lg border border-white/10 text-gray-400 flex items-center justify-center hover:border-white/25 hover:text-white transition-colors disabled:opacity-25"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <span className="text-gray-500 text-xs px-2 tabular-nums">{page + 1} / {totalPages || 1}</span>
                      <button
                        onClick={() => setPage((p) => p + 1)}
                        disabled={page >= totalPages - 1}
                        aria-label="Next page"
                        className="w-8 h-8 rounded-lg border border-white/10 text-gray-400 flex items-center justify-center hover:border-white/25 hover:text-white transition-colors disabled:opacity-25"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </>
      )}

      {!loadingEvents && events.length === 0 && !error && (
        <div className="rounded-xl border border-dashed py-16 text-center" style={{ borderColor: "rgba(255,255,255,0.1)" }}>
          <p className="text-gray-600 text-sm">No events created yet.</p>
        </div>
      )}

      {/* ── Download preview modal ───────────────────────────────── */}
      <AnimatePresence>
        {preview && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ background: "rgba(0,0,0,0.88)" }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={(e) => { if (e.target === e.currentTarget) setPreview(null); }}
          >
            <motion.div
              className="w-full max-w-3xl flex flex-col rounded-2xl border overflow-hidden"
              style={{
                borderColor: "rgba(255,255,0,0.2)",
                background: "#0a0a0a",
                maxHeight: "80vh",
                boxShadow: "0 0 60px rgba(255,255,0,0.08)",
              }}
              initial={{ opacity: 0, scale: 0.94, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 16 }}
              transition={{ type: "spring", damping: 22, stiffness: 300 }}
            >
              {/* Header */}
              <div className="flex items-start justify-between px-6 py-4 border-b flex-shrink-0" style={{ borderColor: "rgba(255,255,255,0.06)" }}>
                <div>
                  <p className="text-[9px] text-gray-600 uppercase tracking-[0.25em] mb-1">Export Preview</p>
                  <h3 className="text-white font-bold uppercase tracking-widest text-sm">{preview.label}</h3>
                  <p className="text-gray-500 text-xs mt-0.5">
                    {preview.rows.length} row{preview.rows.length !== 1 ? "s" : ""} · {activeEvent?.title}
                  </p>
                </div>
                <button
                  onClick={() => setPreview(null)}
                  className="text-gray-600 hover:text-white transition-colors mt-0.5"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Scrollable table preview */}
              <div className="admin-scroll overflow-auto flex-1 min-h-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs min-w-[680px]">
                    <thead>
                      <tr
                        className="text-gray-600 text-[9px] uppercase tracking-widest border-b sticky top-0"
                        style={{ borderColor: "rgba(255,255,255,0.06)", background: "#0d0d0d" }}
                      >
                        {["#", "Name", "Email", "Age", "Reference", "Type", "Qty", "Amount", "Status", "Purchased"].map((col) => (
                          <th key={col} className="text-left px-4 py-2.5 whitespace-nowrap font-bold">{col}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((t, i) => {
                        const statusColor = t.status === "confirmed" ? "#00FF41" : t.status === "pending" ? "#9CA3AF" : "#FFFF00";
                        return (
                          <tr
                            key={t.id}
                            className="border-b hover:bg-white/[0.02] transition-colors"
                            style={{ borderColor: "rgba(255,255,255,0.04)" }}
                          >
                            <td className="px-4 py-2.5 text-gray-600">{i + 1}</td>
                            <td className="px-4 py-2.5 text-white font-medium whitespace-nowrap">{t.name}</td>
                            <td className="px-4 py-2.5 text-gray-500 whitespace-nowrap">{t.email}</td>
                            <td className="px-4 py-2.5 text-gray-400 whitespace-nowrap">{t.ageRange ?? "—"}</td>
                            <td className="px-4 py-2.5 font-mono text-gray-500 text-[10px] whitespace-nowrap">{t.reference}</td>
                            <td className="px-4 py-2.5 text-gray-400 whitespace-nowrap">{t.ticketType ?? "—"}</td>
                            <td className="px-4 py-2.5 text-gray-300">{t.quantity}x</td>
                            <td className="px-4 py-2.5 text-gray-300 whitespace-nowrap">{t.parentReference ? "Included in order" : fmt(t.amount) + " (order total)"}</td>
                            <td className="px-4 py-2.5">
                              <span
                                className="px-1.5 py-0.5 rounded-full font-bold uppercase tracking-widest text-[9px]"
                                style={{ background: `${statusColor}15`, color: statusColor }}
                              >
                                {t.status === "pending" ? "not paid" : t.status}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 text-gray-500 whitespace-nowrap">
                              {(buyerOf(t)?.purchasedAt ?? t.purchasedAt)
                                ? new Date(((buyerOf(t)?.purchasedAt ?? t.purchasedAt) as { seconds: number }).seconds * 1000).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" })
                                : "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-end gap-3 px-6 py-4 border-t flex-shrink-0" style={{ borderColor: "rgba(255,255,255,0.06)" }}>
                <button
                  onClick={() => setPreview(null)}
                  className="px-5 py-2 rounded-full text-xs font-bold uppercase tracking-widest border border-white/10 text-gray-500 hover:text-white transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={() => { exportXlsx(preview.rows, preview.suffix); setPreview(null); }}
                  className="flex items-center gap-2 px-5 py-2 rounded-full text-xs font-bold uppercase tracking-widest"
                  style={{ background: "#FFFF00", color: "#000", boxShadow: "0 0 20px rgba(255,255,0,0.25)" }}
                >
                  <Download className="w-3 h-3" /> Download XLSX
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {resendTarget && <ResendTicketDialog ticket={resendTarget} onClose={() => setResendTarget(null)} />}
        {remindTarget && <CheckoutReminderDialog ticket={remindTarget} onClose={() => setRemindTarget(null)} />}
      </AnimatePresence>
    </div>
  );
}

/** Re-sends an existing ticket's email — same reference and QR code, never a new ticket. */
function ResendTicketDialog({ ticket, onClose }: { ticket: DanTicket; onClose: () => void }) {
  const [useOther, setUseOther] = useState(false);
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending">("idle");
  // The typed address was rejected: shown under the field
  const [emailError, setEmailError] = useState("");

  const send = async () => {
    setState("sending");
    setEmailError("");
    try {
      const res = await fetch("/api/admin/tickets/resend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reference: ticket.reference, ...(useOther ? { email } : {}) }),
      });
      // A crashed route replies with an HTML page, not JSON
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        if (!data) console.error("[tickets] resend returned no JSON, status", res.status);
        const message = data?.error ?? "Could not resend. Please try again.";
        if (useOther && res.status === 400) setEmailError(message);
        else toast.error("Ticket email not sent", { description: message });
        setState("idle");
        return;
      }
      toast.success("Ticket email sent", { description: `Sent to ${data.sentTo}. Ask them to check spam if it doesn't arrive.` });
      onClose();
      await logAdminAction(
        "RESEND_TICKET_EMAIL",
        `Resent ticket ${ticket.reference} for "${ticket.name}" to ${data.sentTo}`,
        { type: "ticket", id: ticket.reference, name: ticket.name },
      );
    } catch {
      toast.error("Network error — please try again.");
      setState("idle");
    }
  };

  return (
    <motion.div
      className="fixed inset-0 z-[400] flex items-end sm:items-center justify-center p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      role="dialog"
      aria-modal="true"
    >
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={state === "sending" ? undefined : onClose} />
      <motion.div
        className="relative w-full max-w-sm rounded-2xl border border-white/10 bg-[#0a0a0a] p-6 space-y-4"
        initial={{ scale: 0.94, y: 16 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.94, y: 16 }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold uppercase tracking-widest text-[#FFFF00]">Resend ticket</h2>
            <p className="text-gray-500 text-xs mt-1">
              {ticket.name} · <span className="font-mono">{ticket.reference}</span>
            </p>
          </div>
          <button onClick={onClose} disabled={state === "sending"} className="text-gray-600 hover:text-white" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

          <p className="text-gray-400 text-sm leading-relaxed">
            Sends the same ticket and QR code again — no new ticket is created.
            {ticket.parentReference ? " This is a guest ticket, so it goes out as their guest copy." : ""}
          </p>
          <div className="space-y-2 text-sm">
            <label className="flex items-center gap-2 text-gray-300 cursor-pointer">
              <input type="radio" checked={!useOther} onChange={() => setUseOther(false)} className="accent-[#FFFF00]" />
              <span className="truncate">To {ticket.email}</span>
            </label>
            <label className="flex items-center gap-2 text-gray-300 cursor-pointer">
              <input type="radio" checked={useOther} onChange={() => setUseOther(true)} className="accent-[#FFFF00]" />
              To a different email
            </label>
            {useOther && (
              <input
                type="email"
                value={email}
                onChange={(e) => { setEmail(e.target.value); setEmailError(""); }}
                placeholder="correct@example.com"
                autoFocus
                className="w-full px-3 py-2.5 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] placeholder:text-gray-700"
              />
            )}
          </div>
          {emailError && <p className="text-[#FF3333] text-xs">{emailError}</p>}
          <div className="flex gap-3">
            <button
              onClick={onClose}
              disabled={state === "sending"}
              className="flex-1 py-2.5 rounded-full text-xs font-bold uppercase tracking-widest border border-white/12 text-gray-400 hover:text-white"
            >
              Cancel
            </button>
            <button
              onClick={send}
              disabled={state === "sending" || (useOther && !email.trim())}
              className="flex-1 py-2.5 rounded-full text-xs font-bold uppercase tracking-widest bg-[#FFFF00] text-black disabled:opacity-40 flex items-center justify-center gap-2"
            >
              {state === "sending" && <span className="w-3.5 h-3.5 border-2 border-black border-t-transparent rounded-full animate-spin" />}
              Send
            </button>
          </div>
      </motion.div>
    </motion.div>
  );
}
