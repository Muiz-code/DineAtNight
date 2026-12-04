"use client";

/**
 * Dashboard card: what Paystack collected vs what the site recorded as paid,
 * payment by payment (GET /api/admin/paystack-check). Shows fees and payout,
 * and lists anything that doesn't match.
 */
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, Copy, Landmark, RefreshCw, Undo2 } from "lucide-react";
import { adminFetch } from "@/lib/adminSessionClient";
import { toast } from "@/app/admin/_components/toastStore";
import type { CheckIssue, PaystackCheck } from "@/lib/paystackCheck";

const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const when = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { timeZone: "Africa/Lagos", hour: "numeric", minute: "2-digit" });
const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) : "";

const ISSUE: Record<CheckIssue["kind"], { title: string; help: string }> = {
  not_marked_paid: {
    title: "Paid on Paystack, not marked paid on the site",
    help: "Paystack took the money but the site never issued the ticket or order. Check with the buyer and contact the developer.",
  },
  not_on_paystack: {
    title: "Marked paid on the site, but not a successful payment on Paystack",
    help: "These still count as sold and still scan at the gate. Refunds on Paystack cancel tickets automatically; anything left here needs a look.",
  },
  amount_differs: {
    title: "Amounts don't match",
    help: "Paystack charged a different price from what the site recorded (Paystack's own charge is already allowed for).",
  },
};

/** What Paystack said when asked about a payment it doesn't list as successful. */
const PAYSTACK_STATUS: Record<string, { label: string; color: string }> = {
  reversed: { label: "Refunded on Paystack", color: "#FF9F1C" },
  failed: { label: "Failed on Paystack", color: "#FF3333" },
  abandoned: { label: "Never completed on Paystack", color: "#FF3333" },
  "not found": { label: "Not on Paystack", color: "#FF3333" },
};

const dateOnly = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric" }) : "—";

/** What a Paystack payout's status means, in plain words. */
const PAYOUT_STATUS: Record<string, { label: string; color: string }> = {
  success: { label: "Paid to bank", color: "#00FF41" },
  processing: { label: "On its way", color: "#FFFF00" },
  pending: { label: "Waiting", color: "#FFFF00" },
  failed: { label: "Failed", color: "#FF3333" },
};

/** A "Show …" / "Hide …" toggle for a list. */
function Toggle({ open, onClick, children }: { open: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-expanded={open} className="flex items-center gap-1.5 text-xs font-bold text-gray-300 hover:text-white transition-colors">
      <ChevronDown className={`w-4 h-4 transition-transform ${open ? "rotate-180" : ""}`} />
      {children}
    </button>
  );
}

function Figure({ label, value, sub, tone = "text-white" }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-gray-500 text-[10px] uppercase tracking-widest">{label}</p>
      <p className={`text-lg font-bold tabular-nums leading-tight mt-1 ${tone}`}>{value}</p>
      {sub && <p className="text-gray-600 text-[11px] truncate">{sub}</p>}
    </div>
  );
}

export default function PaystackCheckCard() {
  const [check, setCheck] = useState<PaystackCheck | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [feesOpen, setFeesOpen] = useState(false);
  const [payoutsOpen, setPayoutsOpen] = useState(false);

  const load = useCallback(async (fresh = false) => {
    setLoading(true);
    setError("");
    try {
      const res = await adminFetch(`/api/admin/paystack-check${fresh ? "?fresh=1" : ""}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        console.error("[PaystackCheckCard] check failed:", res.status, data);
        setError(data?.error ?? "Couldn't check Paystack. Try again in a minute.");
        return;
      }
      setCheck(data);
    } catch (err) {
      console.error("[PaystackCheckCard] check failed:", err);
      setError("Network error. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const issues = check?.issues ?? [];
  const ok = !!check && issues.length === 0;
  const color = !check ? "#6B7280" : ok ? "#00FF41" : "#FF9F1C";

  return (
    <div className="rounded-2xl border bg-[#0a0a0a] p-5 sm:p-6" style={{ borderColor: `${color}33` }}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <p className="text-gray-500 text-[10px] uppercase tracking-widest">Paystack check</p>
          {loading && !check ? (
            <p className="text-gray-400 text-sm mt-1.5">Checking Paystack…</p>
          ) : check ? (
            <p className="flex items-center gap-2 mt-1.5 text-sm font-bold" style={{ color }}>
              {ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
              {ok
                ? `Matches: all ${check.matched.toLocaleString()} payments agree`
                : `${check.matched.toLocaleString()} payments agree · ${issues.length.toLocaleString()} need${issues.length === 1 ? "s" : ""} a look`}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {check && <span className="text-gray-600 text-[11px]">Checked {when(check.checkedAt)}</span>}
          <button
            type="button"
            onClick={() => load(true)}
            disabled={loading}
            className="flex items-center gap-1.5 h-8 px-3 rounded-lg border border-white/10 text-[10px] font-bold uppercase tracking-widest text-gray-300 hover:text-white hover:border-white/25 transition-colors disabled:opacity-40"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} /> Check again
          </button>
        </div>
      </div>

      {error && <p className="text-[#FF3333] text-xs mt-3">{error}</p>}

      {check && (
        <>
          <div className="mt-5 grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Figure label="Site recorded" value={naira(check.site.amount)} sub={`Ticket prices · ${check.site.count.toLocaleString()} payments`} tone="text-[#FFFF00]" />
            <Figure
              label="Buyers paid on Paystack"
              value={naira(check.paystack.amount)}
              sub={`Incl. ${naira(check.paystack.charges)} Paystack charges · ${check.paystack.count.toLocaleString()} payments`}
              tone="text-[#00BFFF]"
            />
            <Figure label="Paystack fees" value={naira(check.paystack.fees)} sub="Kept by Paystack" />
            <Figure label="Your payout" value={naira(check.paystack.amount - check.paystack.fees)} sub="Paid minus fees" tone="text-[#00FF41]" />
          </div>

          {/* Payouts to the bank */}
          {check.payouts ? (
            <div className="mt-4 rounded-lg border border-white/8 bg-white/[0.02] px-3 py-3 space-y-3">
              <p className="flex items-center gap-1.5 text-[10px] text-gray-500 uppercase tracking-widest">
                <Landmark className="w-3.5 h-3.5" /> Paystack payouts to your bank
              </p>
              <div className="grid grid-cols-2 gap-4">
                <Figure
                  label="Paid to your bank"
                  value={naira(check.payouts.paidOut.amount)}
                  sub={`${check.payouts.paidOut.count.toLocaleString()} payments${check.payouts.paidOut.lastDate ? ` · last ${dateOnly(check.payouts.paidOut.lastDate)}` : ""}`}
                  tone="text-[#00FF41]"
                />
                <Figure
                  label="Waiting for payout"
                  value={naira(check.payouts.waiting.amount)}
                  sub={`${check.payouts.waiting.count.toLocaleString()} payments still with Paystack`}
                  tone="text-[#FFFF00]"
                />
              </div>
              {check.payouts.items.length > 0 && (
                <>
                  <Toggle open={payoutsOpen} onClick={() => setPayoutsOpen((o) => !o)}>
                    {payoutsOpen ? "Hide" : "Show"} payouts ({check.payouts.items.length})
                  </Toggle>
                  {payoutsOpen && (
                    <ul className="divide-y divide-white/5 rounded-lg border border-white/8">
                      {check.payouts.items.map((p) => {
                        const st = PAYOUT_STATUS[p.status] ?? { label: p.status, color: "#9CA3AF" };
                        return (
                          <li key={p.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                            <span className="text-gray-200 w-28 shrink-0">{dateOnly(p.date)}</span>
                            <span className="text-[10px] font-bold uppercase tracking-widest shrink-0" style={{ color: st.color }}>{st.label}</span>
                            <span className="text-gray-600 flex-1 truncate">{p.payments} payment{p.payments === 1 ? "" : "s"} · fees {naira(p.fees)}</span>
                            <span className="text-white font-bold tabular-nums shrink-0">{naira(p.amount)}</span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </>
              )}
              <p className="text-gray-600 text-[11px]">
                Payouts are shown for information and never count as a mismatch. A payout can include payments that aren&apos;t from the site.
              </p>
            </div>
          ) : (
            <p className="mt-4 text-gray-600 text-[11px]">Paystack&apos;s payouts couldn&apos;t be read this time. Press Check again to retry.</p>
          )}

          {/* Fees that came out of the price */}
          {check.feesFromPrice.count > 0 && (
            <div className="mt-4 rounded-lg border border-white/8 bg-white/[0.02] px-3 py-3 space-y-3">
              <p className="text-xs text-gray-400 leading-relaxed">
                <span className="text-white font-bold">{naira(check.feesFromPrice.amount)}</span> of Paystack fees came out of your ticket prices on{" "}
                {check.feesFromPrice.count} payment{check.feesFromPrice.count === 1 ? "" : "s"}, where the buyer didn&apos;t pay
                Paystack&apos;s charge. That&apos;s why your payout is below Site recorded.
              </p>
              <Toggle open={feesOpen} onClick={() => setFeesOpen((o) => !o)}>
                {feesOpen ? "Hide" : "Show"} which payments ({check.feesFromPrice.count})
              </Toggle>
              {feesOpen && (
                <ul className="divide-y divide-white/5 rounded-lg border border-white/8">
                  {check.feesFromPrice.items.map((i) => (
                    <li key={i.reference} className="flex items-center gap-3 px-3 py-2 text-xs">
                      <div className="min-w-0 flex-1">
                        <p className="text-gray-200 truncate">
                          {i.name || "No name"} <span className="text-gray-500">· {i.what}</span>
                        </p>
                        <p className="text-gray-600 font-mono text-[10px] truncate">
                          {i.reference}
                          {i.paidAt ? ` · paid ${day(i.paidAt)}` : ""}
                          {i.paidOutOn ? ` · paid out ${dateOnly(i.paidOutOn)}` : ""}
                        </p>
                      </div>
                      <span className="text-right tabular-nums shrink-0">
                        <span className="text-gray-400">{naira(i.price)}</span>
                        <span className="text-[#FF9F1C] block text-[11px]">−{naira(i.fee)} fee</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {check.cancelled.length > 0 && (
            <div className="mt-4 rounded-lg border border-[#FF9F1C]/30 bg-[#FF9F1C]/5 px-3 py-2.5 text-xs">
              <p className="flex items-center gap-1.5 text-[#FF9F1C] font-bold">
                <Undo2 className="w-3.5 h-3.5" /> Refunded on Paystack, cancelled automatically ({check.cancelled.length})
              </p>
              <ul className="mt-1.5 space-y-0.5 text-gray-400">
                {check.cancelled.map((c) => (
                  <li key={c.reference} className="truncate">
                    {c.name || "No name"} · {c.what} · {naira(c.amount)} <span className="text-gray-600 font-mono text-[10px]">{c.reference}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-gray-600 text-[11px] mt-4 leading-relaxed">
            All time: tickets, staff passes and shop orders. Buyers pay Paystack&apos;s charge on top of the price, so a payment matches
            when Paystack&apos;s amount minus its fee equals the price. Free coupon tickets aren&apos;t included. When Paystack refunds a
            payment in full, its tickets are cancelled automatically.
            {check.deletedTests.count > 0 &&
              ` ${check.deletedTests.count} payments (${naira(check.deletedTests.amount)}) from deleted events were never on Paystack (old test sales) and are left out.`}
            {check.other.count > 0 &&
              ` ${check.other.count} other Paystack payment${check.other.count === 1 ? "" : "s"} (${naira(check.other.amount)}) didn't come from a site checkout and aren't counted.`}
            {check.truncated && " Paystack has more payments than we could read at once, so only the newest are compared."}
          </p>

          {issues.length > 0 && (
            <div className="mt-4 border-t border-white/8 pt-4">
              <button
                type="button"
                onClick={() => setOpen((o) => !o)}
                className="flex items-center gap-1.5 text-xs font-bold text-[#FF9F1C] hover:text-white transition-colors"
                aria-expanded={open}
              >
                <ChevronDown className={`w-4 h-4 transition-transform ${open ? "rotate-180" : ""}`} />
                {open ? "Hide" : "Show"} what doesn&apos;t match
              </button>
              {open && (
                <div className="mt-3 space-y-4">
                  {(Object.keys(ISSUE) as CheckIssue["kind"][]).map((kind) => {
                    const list = issues.filter((i) => i.kind === kind);
                    if (!list.length) return null;
                    return (
                      <div key={kind}>
                        <p className="text-white text-xs font-bold">
                          {ISSUE[kind].title} <span className="text-gray-500 font-normal">({list.length})</span>
                        </p>
                        <p className="text-gray-500 text-[11px] mt-0.5">{ISSUE[kind].help}</p>
                        <ul className="mt-2 divide-y divide-white/5 rounded-lg border border-white/8">
                          {list.map((i) => (
                            <li key={i.reference} className="flex items-center gap-3 px-3 py-2 text-xs">
                              <div className="min-w-0 flex-1">
                                <p className="text-gray-200 truncate">
                                  {i.name || "No name"} <span className="text-gray-500">· {i.what}</span>
                                </p>
                                <p className="text-gray-600 font-mono text-[10px] truncate">
                                  {i.reference}
                                  {i.kind === "not_marked_paid" && i.paidAt ? ` · paid ${day(i.paidAt)}` : ""}
                                  {i.kind === "not_marked_paid" && i.email ? ` · ${i.email}` : ""}
                                </p>
                                {i.kind === "not_on_paystack" && i.paystackStatus && (
                                  <p className="text-[10px] font-bold mt-0.5" style={{ color: PAYSTACK_STATUS[i.paystackStatus]?.color ?? "#9CA3AF" }}>
                                    {PAYSTACK_STATUS[i.paystackStatus]?.label ?? `Paystack says: ${i.paystackStatus}`}
                                  </p>
                                )}
                              </div>
                              <span className="text-right tabular-nums shrink-0">
                                {i.kind === "amount_differs" ? (
                                  <>
                                    <span className="text-[#00BFFF]">{naira(i.paystackAmount)}</span>
                                    <span className="text-gray-600"> vs </span>
                                    <span className="text-[#FFFF00]">{naira(i.siteAmount)}</span>
                                  </>
                                ) : (
                                  <span className="text-gray-200">{naira(i.kind === "not_marked_paid" ? i.paystackAmount : i.siteAmount)}</span>
                                )}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  navigator.clipboard
                                    ?.writeText(i.reference)
                                    .then(() => toast.success("Reference copied"))
                                    .catch((err) => {
                                      console.error("[PaystackCheckCard] copy failed:", err);
                                      toast.error("Couldn't copy the reference");
                                    })
                                }
                                className="text-gray-600 hover:text-white shrink-0"
                                aria-label={`Copy reference ${i.reference}`}
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
