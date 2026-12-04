"use client";

import { Suspense, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { motion } from "framer-motion";
import { Plus, Trash2 } from "lucide-react";
import LordIcon from "@/app/_components/LordIcon";
import { TICKET_TERMS_URL } from "@/lib/constants";
import { naira, type StaffPassPublicView } from "@/lib/staffPassRules";

/**
 * A vendor's private staff-pass link (Admin → Vendors → Staff passes). No login.
 * Vendor pays: one payment for every staff member listed, each gets their own
 * pass by email. Each staff member pays: one pass for the person filling it in.
 * Paystack brings the payer back here with ?reference=… to confirm.
 */

const inputCls =
  "w-full px-4 py-3 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-600";
const labelCls = "block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5";

const eventDate = (ms: number | null) =>
  ms
    ? new Date(ms).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "long", year: "numeric" })
    : "";

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-black px-4 pt-28 pb-16 flex justify-center">
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ background: "radial-gradient(ellipse 70% 50% at 50% 30%, rgba(255,255,0,0.04) 0%, transparent 70%)" }}
      />
      <motion.div className="relative w-full max-w-lg" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        {children}
      </motion.div>
    </div>
  );
}

function Message({ icon, title, text, color = "#FFFF00" }: { icon: string; title: string; text: string; color?: string }) {
  return (
    <Shell>
      <div className="flex flex-col items-center text-center gap-4 pt-10">
        <div className="text-5xl">{icon}</div>
        <h1 className="text-2xl font-bold uppercase tracking-wide" style={{ color }}>{title}</h1>
        <p className="text-gray-400 text-sm max-w-sm leading-relaxed">{text}</p>
        <Link href="/" className="mt-2 text-gray-600 hover:text-gray-400 text-xs uppercase tracking-widest">
          ← Dine At Night
        </Link>
      </div>
    </Shell>
  );
}

function Spinner({ label }: { label: string }) {
  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-black gap-6">
      <div className="w-12 h-12 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
      <p className="text-gray-400 text-sm tracking-widest uppercase">{label}</p>
    </div>
  );
}

/* ── After Paystack: confirm the payment and list the passes ─────────────── */

type VerifyResult = {
  brandName: string;
  eventTitle: string;
  payer: "vendor" | "staff";
  passes: { name: string; email: string; reference: string }[];
};

function Confirm({ reference }: { reference: string }) {
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [error, setError] = useState<{ text: string; review: boolean } | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`/api/staff-pass/verify?reference=${encodeURIComponent(reference)}`);
        const data = await res.json().catch(() => null);
        if (res.ok && data?.ok) setResult(data);
        else setError({ text: data?.error ?? "We couldn't confirm your payment. Please refresh in a moment.", review: !!data?.paymentReview });
      } catch (err) {
        console.error("[staff-pass] verify failed:", err);
        setError({ text: "Network error. Check your connection and refresh the page.", review: false });
      }
    })();
  }, [reference]);

  if (error) {
    return (
      <Shell>
        <div className="flex flex-col items-center text-center gap-4 pt-10">
          <div className="text-5xl">{error.review ? "⏳" : "❌"}</div>
          <h1 className="text-2xl font-bold uppercase tracking-wide text-white">
            {error.review ? "Payment awaiting review" : "Couldn't confirm"}
          </h1>
          <p className="text-gray-400 text-sm max-w-sm leading-relaxed">{error.text}</p>
          <div className="rounded-lg border border-white/10 bg-white/5 px-5 py-3 w-full max-w-sm text-left">
            <p className="text-gray-600 text-[10px] uppercase tracking-widest">Payment reference</p>
            <p className="text-gray-400 text-xs font-mono break-all">{reference}</p>
          </div>
          <p className="text-gray-600 text-xs max-w-sm">
            Screenshot this page and email contact@dineatnight.com if your payment was taken.
          </p>
        </div>
      </Shell>
    );
  }
  if (!result) return <Spinner label="Confirming payment…" />;

  const many = result.passes.length > 1;
  return (
    <Shell>
      <div className="text-center space-y-2">
        <div className="flex justify-center">
          <LordIcon size={110} colors="primary:#00FF41,secondary:#00FF41" trigger="in" />
        </div>
        <h1 className="text-2xl font-bold uppercase tracking-wide text-[#00FF41]" style={{ textShadow: "0 0 18px rgba(0,255,65,0.5)" }}>
          {many ? `${result.passes.length} staff passes issued` : "Staff pass issued"}
        </h1>
        <p className="text-gray-400 text-sm">
          {result.brandName} · {result.eventTitle}
        </p>
      </div>
      <div className="mt-8 rounded-2xl border border-[#00FF41]/25 bg-[#0a0a0a] divide-y divide-white/5">
        {result.passes.map((p) => (
          <div key={p.reference} className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-white text-sm font-semibold">{p.name}</p>
              <p className="text-gray-500 text-xs break-all">Emailed to {p.email}</p>
            </div>
            {p.reference && (
              <Link
                href={`/tickets/${p.reference}`}
                className="text-[10px] font-bold uppercase tracking-widest px-3 py-2 rounded-full border border-[#00FF41]/40 text-[#00FF41] hover:bg-[#00FF41] hover:text-black transition-all"
              >
                View pass
              </Link>
            )}
          </div>
        ))}
      </div>
      <p className="mt-6 text-gray-500 text-xs text-center leading-relaxed">
        {many ? "Each person has their own QR code. " : ""}Names are checked against ID at the gate. Staff passes have no entry time.
        <br />
        Don&apos;t see an email? Check Promotions or Spam.
      </p>
    </Shell>
  );
}

/* ── The form ───────────────────────────────────────────────────────────── */

type Row = { name: string; email: string };

function Buy({ token }: { token: string }) {
  const [view, setView] = useState<StaffPassPublicView | null>(null);
  const [loadError, setLoadError] = useState<{ text: string; invalid: boolean } | null>(null);
  const [rows, setRows] = useState<Row[]>([{ name: "", email: "" }]);
  const [payerName, setPayerName] = useState("");
  const [payerEmail, setPayerEmail] = useState("");
  const [terms, setTerms] = useState(false);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`/api/staff-pass/${encodeURIComponent(token)}`, { cache: "no-store" });
        const data = await res.json().catch(() => null);
        if (res.ok && data?.state) setView(data);
        else setLoadError({ text: data?.error ?? "Couldn't load this page. Please refresh in a moment.", invalid: res.status === 404 });
      } catch (err) {
        console.error("[staff-pass] load failed:", err);
        setLoadError({ text: "Network error. Check your connection and refresh the page.", invalid: false });
      }
    })();
  }, [token]);

  if (loadError) {
    return loadError.invalid ? (
      <Message icon="🔒" title="Link not valid" text={loadError.text} color="#FF3333" />
    ) : (
      <Message icon="⚠️" title="Something went wrong" text={loadError.text} color="#FF3333" />
    );
  }
  if (!view) return <Spinner label="Loading…" />;

  const vendorPays = view.payer === "vendor";
  const count = vendorPays ? rows.length : 1;
  const total = view.priceNaira * count;
  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const pay = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!terms) return setError("Please agree to the Ticket Terms to continue.");
    setPaying(true);
    try {
      const res = await fetch(`/api/staff-pass/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          staff: vendorPays ? rows : rows.slice(0, 1),
          ...(vendorPays ? { payerName, payerEmail } : {}),
          termsAccepted: true,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.authorization_url) {
        setError(data?.error ?? "Couldn't start the payment. Please try again.");
        setPaying(false);
        return;
      }
      window.location.href = data.authorization_url;
    } catch (err) {
      console.error("[staff-pass] checkout failed:", err);
      setError("Network error. Check your connection and try again.");
      setPaying(false);
    }
  };

  const header = (
    <div className="text-center space-y-3">
      {view.logoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={view.logoUrl} alt="" className="w-20 h-20 mx-auto rounded-full object-cover border border-white/10" />
      )}
      <p className="text-[10px] tracking-[0.35em] uppercase text-[#FFFF00]">Vendor staff passes</p>
      <h1 className="text-3xl font-bold uppercase tracking-wide text-white">{view.brandName}</h1>
      <p className="text-gray-400 text-sm">
        {view.eventTitle}
        {view.eventDateMs ? ` · ${eventDate(view.eventDateMs)}` : ""}
        {view.venue ? ` · ${view.venue}` : ""}
      </p>
    </div>
  );

  if (view.state !== "open") {
    const text = {
      paused: "This link isn't available right now. Please contact Dine At Night.",
      closed: "Staff passes for this event are closed.",
      sold_out: `All of ${view.brandName}'s staff passes have been bought.`,
    }[view.state];
    return (
      <Shell>
        {header}
        <div className="mt-10 rounded-2xl border border-[#FF9F1C]/30 bg-[#0a0a0a] p-6 text-center">
          <p className="text-[#FF9F1C] text-sm font-bold uppercase tracking-widest">
            {view.state === "sold_out" ? "Sold out" : view.state === "closed" ? "Closed" : "Not available"}
          </p>
          <p className="text-gray-400 text-sm mt-2">{text}</p>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      {header}

      <div className="mt-8 grid grid-cols-2 gap-3">
        <div className="rounded-xl border border-[#FFFF00]/20 bg-[#0a0a0a] p-4">
          <p className="text-[10px] text-gray-500 uppercase tracking-widest">Price per pass</p>
          <p className="text-xl font-bold text-[#FFFF00] mt-1">{naira(view.priceNaira)}</p>
        </div>
        <div className="rounded-xl border border-[#00FF41]/20 bg-[#0a0a0a] p-4">
          <p className="text-[10px] text-gray-500 uppercase tracking-widest">Passes left</p>
          <p className="text-xl font-bold text-[#00FF41] mt-1">{view.left}</p>
        </div>
      </div>

      <ul className="mt-4 space-y-1 text-xs text-gray-500 leading-relaxed">
        <li>• One pass per person, with their name on it. Security checks ID at the gate, so use real names.</li>
        <li>• Staff passes have no entry time.</li>
        <li>• {vendorPays ? "You pay once for everyone listed; each person gets their own pass by email." : "Fill in your own details and pay for your pass."}</li>
      </ul>

      <form onSubmit={pay} className="mt-6 rounded-2xl border border-white/10 bg-[#0a0a0a] p-5 space-y-5">
        <div className="space-y-4">
          <p className="text-xs font-bold text-white uppercase tracking-widest">{vendorPays ? "Staff members" : "Your details"}</p>
          {(vendorPays ? rows : rows.slice(0, 1)).map((r, i) => (
            <div key={i} className={vendorPays ? "rounded-xl border border-white/8 p-3 space-y-3" : "space-y-3"}>
              {vendorPays && (
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-gray-500 uppercase tracking-widest">Staff member {i + 1}</span>
                  {rows.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                      className="text-gray-600 hover:text-[#FF3333] p-1"
                      aria-label={`Remove staff member ${i + 1}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              )}
              <div>
                <label className={labelCls} htmlFor={`name-${i}`}>Full name (as on their ID)</label>
                <input
                  id={`name-${i}`}
                  className={inputCls}
                  value={r.name}
                  onChange={(e) => setRow(i, { name: e.target.value })}
                  autoComplete={vendorPays ? "off" : "name"}
                  required
                  minLength={2}
                  maxLength={100}
                />
              </div>
              <div>
                <label className={labelCls} htmlFor={`email-${i}`}>Email (the pass is sent here)</label>
                <input
                  id={`email-${i}`}
                  type="email"
                  inputMode="email"
                  className={inputCls}
                  value={r.email}
                  onChange={(e) => setRow(i, { email: e.target.value })}
                  autoComplete={vendorPays ? "off" : "email"}
                  required
                  maxLength={200}
                />
              </div>
            </div>
          ))}
          {vendorPays && rows.length < view.maxPerOrder && (
            <button
              type="button"
              onClick={() => setRows((rs) => [...rs, { name: "", email: "" }])}
              className="w-full flex items-center justify-center gap-2 py-3 rounded-xl border border-dashed border-white/15 text-gray-400 hover:text-[#FFFF00] hover:border-[#FFFF00]/40 text-xs font-bold uppercase tracking-widest transition-all"
            >
              <Plus className="w-4 h-4" /> Add staff member
            </button>
          )}
          {vendorPays && rows.length >= view.maxPerOrder && view.left > view.maxPerOrder && (
            <p className="text-xs text-gray-500">You can pay for up to {view.maxPerOrder} at a time. Come back to this link for more.</p>
          )}
        </div>

        {vendorPays && (
          <div className="space-y-3 border-t border-white/5 pt-5">
            <p className="text-xs font-bold text-white uppercase tracking-widest">Who&apos;s paying</p>
            <div>
              <label className={labelCls} htmlFor="payer-name">Your name</label>
              <input id="payer-name" className={inputCls} value={payerName} onChange={(e) => setPayerName(e.target.value)} autoComplete="name" required minLength={2} maxLength={100} />
            </div>
            <div>
              <label className={labelCls} htmlFor="payer-email">Your email (for the receipt)</label>
              <input id="payer-email" type="email" inputMode="email" className={inputCls} value={payerEmail} onChange={(e) => setPayerEmail(e.target.value)} autoComplete="email" required maxLength={200} />
            </div>
          </div>
        )}

        <label className="flex items-start gap-3 text-xs text-gray-400 leading-relaxed cursor-pointer">
          <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} className="mt-0.5 accent-[#FFFF00]" />
          <span>
            I agree to the{" "}
            <Link href={TICKET_TERMS_URL} target="_blank" className="text-[#FFFF00] underline">
              Ticket Terms and Refund Policy
            </Link>
            .
          </span>
        </label>

        {error && <p className="text-sm text-[#FF3333]" role="alert">{error}</p>}

        <div className="flex items-center justify-between gap-4 border-t border-white/5 pt-5">
          <div>
            <p className="text-[10px] text-gray-500 uppercase tracking-widest">Total</p>
            <p className="text-lg font-bold text-white">
              {naira(total)} <span className="text-xs text-gray-500 font-normal">({count} pass{count === 1 ? "" : "es"})</span>
            </p>
          </div>
          <button
            type="submit"
            disabled={paying || count > view.left}
            className="px-6 py-3 rounded-full bg-[#FFFF00] text-black text-xs font-black uppercase tracking-widest disabled:opacity-40 transition-all hover:shadow-[0_0_20px_rgba(255,255,0,0.5)]"
          >
            {paying ? "Opening Paystack…" : "Pay"}
          </button>
        </div>
        {count > view.left && <p className="text-xs text-[#FF9F1C]">Only {view.left} pass{view.left === 1 ? "" : "es"} left. Remove {count - view.left}.</p>}
      </form>
    </Shell>
  );
}

function StaffPassContent() {
  const { token } = useParams<{ token: string }>();
  const searchParams = useSearchParams();
  const reference = searchParams.get("reference") ?? searchParams.get("trxref");
  return reference ? <Confirm reference={reference} /> : <Buy token={token} />;
}

export default function StaffPassPage() {
  return (
    <Suspense fallback={<Spinner label="Loading…" />}>
      <StaffPassContent />
    </Suspense>
  );
}
