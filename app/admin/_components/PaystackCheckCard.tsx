"use client";

/**
 * Dashboard card: what Paystack collected vs what the site recorded as paid,
 * payment by payment (GET /api/admin/paystack-check). Shows fees and payout,
 * and lists anything that doesn't match.
 */
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, Copy, RefreshCw, Undo2 } from "lucide-react";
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
  // What reaches the bank: buyers' payments minus every Paystack fee = ticket sales minus fees taken from them
  const receive = check ? check.paystack.amount - check.paystack.fees : 0;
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
          {/* Sales → what you receive */}
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6">
            <Figure label="Ticket sales" value={naira(check.site.amount)} sub={`${check.site.count.toLocaleString()} payments`} tone="text-[#FFFF00]" />
            <Figure
              label="Fees taken from your sales"
              value={check.feesFromPrice.amount ? `−${naira(check.feesFromPrice.amount)}` : naira(0)}
              sub={check.feesFromPrice.count ? `${check.feesFromPrice.count} early payments` : "None"}
              tone="text-[#FF9F1C]"
            />
            <Figure label="You receive" value={naira(receive)} sub="Sales minus fees" tone="text-[#00FF41]" />
          </div>

          {/* How much of it has reached the bank */}
          {check.payouts ? (
            <div className="mt-5">
              <div className="h-2 rounded-full bg-white/6 overflow-hidden flex" aria-hidden>
                <div className="h-full bg-[#00FF41]" style={{ width: `${receive > 0 ? (check.payouts.paidOut.amount / receive) * 100 : 0}%` }} />
                <div className="h-full bg-[#FFFF00]/70" style={{ width: `${receive > 0 ? (check.payouts.waiting.amount / receive) * 100 : 0}%` }} />
              </div>
              <div className="mt-2 flex flex-wrap items-start justify-between gap-x-6 gap-y-1 text-xs">
                <p className="text-gray-500">
                  <span className="text-[#00FF41] font-bold">{naira(check.payouts.paidOut.amount)}</span> paid to your bank
                  {check.payouts.paidOut.lastDate ? ` · last payout ${dateOnly(check.payouts.paidOut.lastDate)}` : ""}
                </p>
                <p className="text-gray-500">
                  <span className="text-[#FFFF00] font-bold">{naira(check.payouts.waiting.amount)}</span> waiting for payout
                  {check.payouts.waiting.count ? ` · ${check.payouts.waiting.count} payment${check.payouts.waiting.count === 1 ? "" : "s"}` : ""}
                </p>
              </div>
            </div>
          ) : (
            <p className="mt-4 text-gray-600 text-[11px]">Paystack&apos;s payouts couldn&apos;t be read this time. Press Check again to retry.</p>
          )}

          {/* Details, on request */}
          {!!check.payouts?.items.length && (
            <div className="mt-4">
              <Toggle open={payoutsOpen} onClick={() => setPayoutsOpen((o) => !o)}>
                {payoutsOpen ? "Hide" : "Show"} payouts ({check.payouts.items.length})
              </Toggle>
            </div>
          )}

          {payoutsOpen && check.payouts && (
            <ul className="mt-3 divide-y divide-white/5 rounded-lg border border-white/8">
              {check.payouts.items.map((p) => {
                const st = PAYOUT_STATUS[p.status] ?? { label: p.status, color: "#9CA3AF" };
                return (
                  <li key={p.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                    <span className="text-gray-200 w-28 shrink-0">{dateOnly(p.date)}</span>
                    <span className="text-[10px] font-bold uppercase tracking-widest shrink-0" style={{ color: st.color }}>{st.label}</span>
                    <span className="text-gray-600 flex-1 truncate">{p.payments} payment{p.payments === 1 ? "" : "s"}</span>
                    <span className="text-white font-bold tabular-nums shrink-0">{naira(p.amount)}</span>
                  </li>
                );
              })}
            </ul>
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
            Matched with Paystack, payment by payment. Refunds cancel tickets automatically.
            {check.deletedTests.count > 0 && ` ${check.deletedTests.count} old test sales left out.`}
            {check.other.count > 0 && ` ${check.other.count} Paystack payment${check.other.count === 1 ? "" : "s"} (${naira(check.other.amount)}) not from the site.`}
            {check.truncated && " Only the newest Paystack payments were compared."}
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
