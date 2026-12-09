"use client";
import { useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Mail } from "lucide-react";
import type { DanTicket } from "@/lib/firestore";
import { groupTicketOrders, orderKind, TICKET_KINDS, type TicketKind } from "@/lib/ticketInventory";
import { isStaffPass, staffPassLabel } from "@/lib/staffPassRules";
import { entryOverrideNote } from "@/lib/entryWindow";
import { couponDiscountLabel } from "@/lib/coupons";

const PAGE = 10;
const money = (n: number) => "₦" + (n / 100).toLocaleString("en-NG");
const when = (ts?: { seconds: number } | null) => {
  if (!ts) return "";
  const d = new Date(ts.seconds * 1000);
  return `${d.toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short" })}, ${d.toLocaleTimeString("en-US", { timeZone: "Africa/Lagos", hour: "numeric", minute: "2-digit" })}`;
};

/** Paid orders for one event, each with the people (QR codes) it covers. */
export default function TicketOrders({ tickets, onResend }: { tickets: DanTicket[]; onResend: (t: DanTicket) => void }) {
  const [page, setPage] = useState(0);
  const [kindFilter, setKindFilter] = useState<TicketKind | "all">("all");
  const allOrders = groupTicketOrders(tickets).sort((a, b) => (b.purchasedAt?.seconds ?? 0) - (a.purchasedAt?.seconds ?? 0));
  // Orders sent to several people start open, so every ticket holder is in view
  const [open, setOpen] = useState<Set<string>>(() => new Set(allOrders.filter((o) => o.holders.length > 1).map((o) => o.reference)));
  const orders = kindFilter === "all" ? allOrders : allOrders.filter((o) => orderKind(o) === kindFilter);
  const shownTickets = orders.flatMap((o) => o.holders);
  const pickKind = (k: TicketKind | "all") => { setKindFilter(k); setPage(0); };
  const pages = Math.max(1, Math.ceil(orders.length / PAGE));
  const current = Math.min(page, pages - 1);
  const toggle = (ref: string) => setOpen((s) => { const n = new Set(s); if (n.has(ref)) n.delete(ref); else n.add(ref); return n; });

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {([{ key: "all" as const, label: "All types", hint: "" }, ...TICKET_KINDS]).map(({ key, label, hint }) => {
          const on = kindFilter === key;
          const count = key === "all" ? allOrders.length : allOrders.filter((o) => orderKind(o) === key).length;
          if (key !== "all" && count === 0 && !on) return null;
          return (
            <button
              key={key}
              type="button"
              onClick={() => pickKind(key)}
              title={hint}
              aria-pressed={on}
              className={`rounded-full border px-3 py-1.5 text-[11px] transition-colors ${on ? "border-[#FFFF00]/60 text-[#FFFF00] bg-[#FFFF00]/5" : "border-white/10 text-gray-400 hover:border-white/25"}`}
            >
              {label} <span className="opacity-60 tabular-nums">{count}</span>
            </button>
          );
        })}
        {kindFilter !== "all" && <span className="ml-auto text-xs text-gray-600 tabular-nums">
          {orders.length} orders · {shownTickets.length} QR codes · {shownTickets.reduce((n, t) => n + t.quantity, 0)} admissions
        </span>}
      </div>

      {!orders.length ? (
        <p className="py-12 text-center text-gray-600 text-sm">{kindFilter === "all" ? "No paid orders for this event yet." : "No orders of this type."}</p>
      ) : (
        <ul className="rounded-xl border border-white/8 divide-y divide-white/5 overflow-hidden">
          {orders.slice(current * PAGE, current * PAGE + PAGE).map((order) => {
            const first = order.holders[0];
            const isOpen = open.has(order.reference);
            const type = isStaffPass(first) ? staffPassLabel(first.brandName) : first?.ticketType ?? "General admission";
            const allIn = order.checkedIn === order.quantity;
            return (
              <li key={order.reference}>
                <button
                  type="button"
                  onClick={() => toggle(order.reference)}
                  aria-expanded={isOpen}
                  className="w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-white/[0.02] transition-colors"
                >
                  <ChevronDown className={`w-4 h-4 text-gray-600 shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`} />
                  <div className="min-w-0 flex-1">
                    <p className="text-white text-sm font-medium truncate">{order.buyer?.name ?? first?.purchasedBy ?? "Buyer unavailable"}</p>
                    <p className="text-gray-500 text-[11px] truncate">
                      {order.quantity}× {type}
                      {order.holders.length > 1 ? ` · ${order.holders.length} QR codes` : order.quantity > 1 ? " · 1 group QR" : ""}
                      {order.purchasedAt ? ` · ${when(order.purchasedAt)}` : ""}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-white text-sm font-bold tabular-nums">{money(order.amount)}</p>
                    <p className={`text-[11px] tabular-nums ${allIn ? "text-[#00FF41]" : "text-gray-500"}`}>{order.checkedIn}/{order.quantity} in</p>
                  </div>
                </button>

                {isOpen && (
                  <div className="bg-white/[0.015] border-t border-white/5 px-4 pb-3">
                    {order.buyer?.coupon && (
                      <p className="pt-3 text-[11px] text-[#00FF41] break-all">
                        Code {order.buyer.coupon.code} (#{order.buyer.coupon.codeNumber} of {order.buyer.coupon.codeCount}, {order.buyer.coupon.campaignName}) · {couponDiscountLabel(order.buyer.coupon)} · −{money(order.buyer.coupon.discountKobo)}
                        {order.amount === 0 ? " · Free, no Paystack payment" : ""}
                      </p>
                    )}
                    {isStaffPass(first) && <p className="pt-3 text-[11px] text-gray-500">{first.paidByVendor ? "Paid by the vendor" : "Paid by the staff member"}</p>}
                    <ul className="divide-y divide-white/5">
                      {order.holders.map((t) => (
                        <li key={t.reference} className="py-2.5 sm:pl-7 flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm text-white">
                              {t.name} <span className="text-gray-600 text-[11px]">{t.parentReference ? "Guest" : "Buyer"}{t.quantity > 1 ? ` · admits ${t.quantity}` : ""}</span>
                            </p>
                            <p className="text-[11px] text-gray-500 break-all">{t.email} · <span className="font-mono text-gray-600">{t.reference}</span></p>
                            {t.entryOverride && <p className="text-[10px] text-[#FF9F1C]">{entryOverrideNote(t.entryOverride)}</p>}
                          </div>
                          <div className="flex items-center gap-3">
                            <span className={`text-[11px] ${t.status === "confirmed" ? "text-[#00FF41]" : "text-[#FFFF00]"}`}>
                              {t.status === "confirmed"
                                ? `Checked in${t.confirmedAt ? ` · ${when(t.confirmedAt)}` : ""}${t.confirmedBy?.name ? ` · ${t.confirmedBy.name}` : ""}`
                                : "Awaiting check-in"}
                            </span>
                            <button
                              onClick={() => onResend(t)}
                              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[11px] border border-white/10 text-gray-400 hover:text-white hover:border-white/25 transition-colors"
                            >
                              <Mail className="w-3.5 h-3.5" /> Resend
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-end gap-1">
          <button
            disabled={current === 0}
            onClick={() => setPage(current - 1)}
            aria-label="Previous page"
            className="w-8 h-8 rounded-lg border border-white/10 text-gray-400 flex items-center justify-center hover:border-white/25 hover:text-white transition-colors disabled:opacity-25"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-gray-500 text-xs px-2 tabular-nums">{current + 1} / {pages}</span>
          <button
            disabled={current === pages - 1}
            onClick={() => setPage(current + 1)}
            aria-label="Next page"
            className="w-8 h-8 rounded-lg border border-white/10 text-gray-400 flex items-center justify-center hover:border-white/25 hover:text-white transition-colors disabled:opacity-25"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </section>
  );
}
