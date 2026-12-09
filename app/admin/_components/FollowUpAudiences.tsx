"use client";

/**
 * Email List → "Didn't Finish Paying" and "Type Emails": who a send goes to
 * when it isn't the newsletter list or the vendors. The page owns the state;
 * these only show it.
 */

import { AlertTriangle, Check, CreditCard, MousePointerClick, X } from "lucide-react";
import { motion } from "framer-motion";

/** One person who didn't finish paying (GET /api/admin/newsletter/checkouts) */
export type UnpaidRow = {
  email: string;
  refs: string[];
  name: string;
  eventId: string;
  eventTitle: string;
  ticketType?: string;
  quantity: number;
  /** Paystack declined their payment; null = Paystack couldn't be asked */
  failed: boolean | null;
  amount: number; // kobo
  startedAt: number | null;
  reminderSentAt: number | null;
};

export type UnpaidFilter = "all" | "failed" | "abandoned";

const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short" });
const naira = (kobo: number) => `₦${Math.round(kobo / 100).toLocaleString("en-NG")}`;

export const matchesUnpaidFilter = (r: UnpaidRow, f: UnpaidFilter) => (f === "all" ? true : f === "failed" ? r.failed === true : r.failed !== true);

export function UnpaidCheckoutsPanel({
  rows,
  shown,
  paystackChecked,
  loading,
  error,
  onRetry,
  selected,
  onToggle,
  onSelectMany,
  filter,
  onFilter,
}: {
  rows: UnpaidRow[];
  /** After the filter and search */
  shown: UnpaidRow[];
  paystackChecked: boolean;
  loading: boolean;
  error: string;
  onRetry: () => void;
  /** lower-cased emails */
  selected: Set<string>;
  onToggle: (email: string) => void;
  onSelectMany: (emails: string[], on: boolean) => void;
  filter: UnpaidFilter;
  onFilter: (f: UnpaidFilter) => void;
}) {
  if (loading) {
    return (
      <div className="flex flex-col items-center gap-3 py-16">
        <div className="w-8 h-8 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
        <p className="text-gray-600 text-xs">Checking with Paystack…</p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="text-center py-16 space-y-3">
        <p className="text-gray-500 text-sm">{error}</p>
        <button onClick={onRetry} className="px-4 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all">
          Try again
        </button>
      </div>
    );
  }
  if (rows.length === 0) {
    return <div className="text-center py-16 text-gray-600 text-sm">Everyone who started a checkout has paid. Nobody to follow up.</div>;
  }

  const counts = {
    all: rows.length,
    failed: rows.filter((r) => r.failed === true).length,
    abandoned: rows.filter((r) => r.failed !== true).length,
  };
  const shownEmails = shown.map((r) => r.email.toLowerCase());
  const allShownOn = shownEmails.length > 0 && shownEmails.every((e) => selected.has(e));

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex gap-1 p-1 rounded-xl border border-white/8 bg-white/[0.02]">
          {(
            [
              { key: "all", label: "All", color: "#FFFF00" },
              { key: "failed", label: "Payment failed", color: "#FF3333" },
              { key: "abandoned", label: "Abandoned", color: "#9CA3AF" },
            ] as const
          ).map((t) => {
            const on = filter === t.key;
            return (
              <button
                key={t.key}
                onClick={() => onFilter(t.key)}
                disabled={!paystackChecked && t.key !== "all"}
                className="flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-bold uppercase tracking-widest transition-all disabled:opacity-30"
                style={{ color: on ? t.color : "rgba(255,255,255,0.35)", background: on ? `${t.color}14` : "transparent" }}
              >
                {t.label}
                <span className="text-[10px] px-1.5 py-0.5 rounded-full" style={{ background: on ? `${t.color}25` : "rgba(255,255,255,0.06)" }}>
                  {counts[t.key]}
                </span>
              </button>
            );
          })}
        </div>
        <p className="text-gray-500 text-xs ml-auto">
          <span className="text-white font-bold">{selected.size}</span> of {rows.length} picked
        </p>
      </div>

      {!paystackChecked && (
        <p className="flex items-center gap-2 text-xs text-[#FF9F1C]">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          Paystack couldn&apos;t be asked which payments failed, so everyone shows as not finished. Refresh to try again.
        </p>
      )}

      <div className="rounded-xl border border-white/8 overflow-hidden">
        <label className="flex items-center gap-3 px-5 py-2.5 border-b border-white/8 text-[10px] uppercase tracking-widest text-gray-500 cursor-pointer select-none">
          <input type="checkbox" checked={allShownOn} onChange={(e) => onSelectMany(shownEmails, e.target.checked)} className="w-4 h-4 accent-[#FFFF00]" />
          {allShownOn ? "Untick everyone shown" : "Tick everyone shown"}
          <span className="ml-auto normal-case tracking-normal text-gray-600">People already emailed start unticked</span>
        </label>
        {shown.length === 0 ? (
          <p className="px-5 py-8 text-center text-gray-600 text-sm">No one here.</p>
        ) : (
          shown.map((r) => {
            const key = r.email.toLowerCase();
            const on = selected.has(key);
            return (
              <label
                key={key}
                className="flex items-center gap-3 sm:gap-4 px-5 py-3 border-b last:border-b-0 hover:bg-white/[0.02] transition-colors cursor-pointer"
                style={{ borderColor: "rgba(255,255,255,0.05)" }}
              >
                <input type="checkbox" checked={on} onChange={() => onToggle(key)} className="w-4 h-4 accent-[#FFFF00] shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-gray-200 text-sm truncate">
                    {r.name !== "there" ? <span className="text-white font-medium">{r.name}</span> : null}
                    {r.name !== "there" ? <span className="text-gray-600"> · </span> : null}
                    {r.email}
                  </p>
                  <p className="text-gray-500 text-xs truncate mt-0.5">
                    {r.quantity}× {r.ticketType || "Ticket"} · {naira(r.amount)} · {r.eventTitle}
                    {r.startedAt ? ` · ${day(r.startedAt)}` : ""}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  {r.failed === true ? (
                    <span className="flex items-center gap-1 text-[10px] uppercase font-bold tracking-widest px-2 py-0.5 rounded-full" style={{ color: "#FF3333", background: "#FF333322" }}>
                      <CreditCard className="w-3 h-3" /> Payment failed
                    </span>
                  ) : r.failed === false ? (
                    <span className="flex items-center gap-1 text-[10px] uppercase font-bold tracking-widest px-2 py-0.5 rounded-full" style={{ color: "#9CA3AF", background: "#9CA3AF22" }}>
                      <MousePointerClick className="w-3 h-3" /> Abandoned
                    </span>
                  ) : null}
                  {r.reminderSentAt && <span className="text-[10px] text-gray-600">Emailed {day(r.reminderSentAt)}</span>}
                </div>
              </label>
            );
          })
        )}
      </div>
      <p className="text-gray-600 text-xs">
        <span className="text-gray-400">Payment failed</span>: Paystack declined their card or transfer. <span className="text-gray-400">Abandoned</span>: they left the payment page without paying. People who bought a ticket since are left out, and anyone who pays before their email goes is skipped.
      </p>
    </motion.div>
  );
}

// ── Typed emails ─────────────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/;

export type TypedEmails = { valid: string[]; invalid: string[]; duplicates: number; unsubscribed: string[] };

/** Splits pasted text (commas, spaces, new lines, "Name <email>") into addresses. */
export function parseTypedEmails(text: string, suppressed: Set<string>): TypedEmails {
  const parts = text
    .split(/[\s,;]+/)
    .map((p) => p.replace(/^[<("']+|[>)"'.]+$/g, "").trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const out: TypedEmails = { valid: [], invalid: [], duplicates: 0, unsubscribed: [] };
  for (const p of parts) {
    if (!p.includes("@")) continue; // names and other words around the addresses
    const key = p.toLowerCase();
    if (seen.has(key)) {
      out.duplicates++;
      continue;
    }
    seen.add(key);
    if (!EMAIL_RE.test(p)) out.invalid.push(p);
    else if (suppressed.has(key)) out.unsubscribed.push(p);
    else out.valid.push(p);
  }
  return out;
}

export function TypedEmailsPanel({ text, onText, parsed }: { text: string; onText: (t: string) => void; parsed: TypedEmails }) {
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-3">
      <div>
        <label htmlFor="typed-emails" className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
          Email addresses
        </label>
        <textarea
          id="typed-emails"
          value={text}
          onChange={(e) => onText(e.target.value)}
          rows={8}
          placeholder={"Paste or type addresses, one per line or separated by commas.\nada@example.com, tolu@example.com\nCopying a column from a Paystack export works too."}
          className="w-full px-4 py-3 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700 font-mono"
        />
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
        <span className="flex items-center gap-1.5 text-[#00FF41]">
          <Check className="w-3.5 h-3.5" /> {parsed.valid.length} valid email{parsed.valid.length === 1 ? "" : "s"}
        </span>
        {parsed.duplicates > 0 && <span className="text-gray-500">{parsed.duplicates} duplicate{parsed.duplicates === 1 ? "" : "s"} removed</span>}
        {parsed.unsubscribed.length > 0 && (
          <span className="text-gray-500" title={parsed.unsubscribed.join(", ")}>
            {parsed.unsubscribed.length} unsubscribed, left out
          </span>
        )}
      </div>
      {parsed.invalid.length > 0 && (
        <div className="rounded-lg border border-[#FF3333]/25 bg-[#FF3333]/5 px-3 py-2.5 space-y-1">
          <p className="flex items-center gap-1.5 text-xs font-bold text-[#FF3333]">
            <X className="w-3.5 h-3.5" /> {parsed.invalid.length} {parsed.invalid.length === 1 ? "doesn't look" : "don't look"} like an email, so {parsed.invalid.length === 1 ? "it's" : "they're"} left out
          </p>
          <p className="text-xs text-gray-400 break-all">{parsed.invalid.slice(0, 20).join(", ")}{parsed.invalid.length > 20 ? ` +${parsed.invalid.length - 20} more` : ""}</p>
        </div>
      )}
      <p className="text-gray-600 text-xs">
        Use this for small lists from your own records, like a Paystack export. Emailing lots of people who never signed up can get our emails marked as spam. Everyone gets an unsubscribe link.
      </p>
    </motion.div>
  );
}
