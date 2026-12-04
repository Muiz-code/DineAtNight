"use client";

import { Suspense, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  Calendar,
  Clock,
  ExternalLink,
  IdCard,
  Lock,
  Mail,
  MapPin,
  PauseCircle,
  Plus,
  Ticket,
  X,
} from "lucide-react";
import LordIcon from "@/app/_components/LordIcon";
import { TICKET_TERMS_URL } from "@/lib/constants";
import { STAFF_PASS_HELP_EMAIL, moreStaffPassesMailto, naira, type StaffPassPublicView } from "@/lib/staffPassRules";

/**
 * A vendor's private staff-pass link (Admin → Vendors → Staff passes). No login.
 * Vendor pays: one payment for every staff member listed, each gets their own
 * pass by email. Each staff member pays: one pass for the person filling it in.
 * Paystack brings the payer back here with ?reference=… to confirm.
 */

const inputCls =
  "w-full h-11 px-3.5 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] focus:bg-white/[0.07] transition-colors placeholder:text-gray-600";
const sectionTitle = "text-[11px] font-bold text-gray-300 uppercase tracking-widest";

const eventDate = (ms: number | null) =>
  ms
    ? new Date(ms).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "long", year: "numeric" })
    : "";
const eventTime = (ms: number | null) =>
  ms ? new Date(ms).toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos", hour: "numeric", minute: "2-digit", hour12: true }) : "";

/** Google Maps search for the venue text (events store the venue as plain text). */
const mapsUrl = (venue: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(venue)}`;

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

function Shell({ children, bottomSpace = false }: { children: React.ReactNode; bottomSpace?: boolean }) {
  return (
    <div className={`relative min-h-screen bg-black px-4 pt-24 sm:pt-28 flex justify-center ${bottomSpace ? "pb-36 sm:pb-16" : "pb-16"}`}>
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ background: "radial-gradient(ellipse 70% 45% at 50% 20%, rgba(255,255,0,0.05) 0%, transparent 70%)" }}
      />
      <motion.div className="relative w-full max-w-xl" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
        {children}
      </motion.div>
    </div>
  );
}

function Spinner({ label }: { label: string }) {
  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-black gap-6">
      <div className="w-10 h-10 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
      <p className="text-gray-400 text-xs tracking-widest uppercase">{label}</p>
    </div>
  );
}

/** A full-page notice (bad link, network error). */
function Notice({ icon, title, text, color }: { icon: React.ReactNode; title: string; text: string; color: string }) {
  return (
    <Shell>
      <div className="rounded-2xl border border-white/10 bg-[#0a0a0a] px-6 py-10 flex flex-col items-center text-center gap-3 mt-6">
        <div className="w-14 h-14 rounded-full flex items-center justify-center" style={{ background: `${color}14`, color }}>
          {icon}
        </div>
        <h1 className="text-xl font-bold text-white">{title}</h1>
        <p className="text-gray-400 text-sm max-w-sm leading-relaxed">{text}</p>
        <p className="text-gray-600 text-xs mt-2">
          Questions? Email{" "}
          <a href="mailto:contact@dineatnight.com" className="text-gray-400 underline">
            contact@dineatnight.com
          </a>
        </p>
      </div>
    </Shell>
  );
}

/* ── The pass-style header: who it's for, which event, where ──────────────── */

function PassHeader({ view }: { view: StaffPassPublicView }) {
  const date = eventDate(view.eventDateMs);
  const time = eventTime(view.eventDateMs);
  return (
    <div className="rounded-2xl border border-white/10 bg-[#0a0a0a] overflow-hidden">
      <div className="p-5 flex items-center gap-4">
        <div className="w-16 h-16 rounded-xl overflow-hidden shrink-0 bg-[#FFFF00]/10 border border-white/10 flex items-center justify-center">
          {view.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={view.logoUrl} alt="" className="w-full h-full object-cover" />
          ) : (
            <span className="text-xl font-black text-[#FFFF00]">{initials(view.brandName)}</span>
          )}
        </div>
        <div className="min-w-0">
          <p className="text-[10px] tracking-[0.3em] uppercase text-[#FFFF00]">Staff passes</p>
          <h1 className="text-2xl sm:text-3xl font-bold uppercase tracking-wide text-white leading-tight truncate">{view.brandName}</h1>
        </div>
      </div>

      {/* Ticket-style tear line */}
      <div className="relative h-px mx-5 border-t border-dashed border-white/15">
        <span className="absolute -left-8 -top-3 w-6 h-6 rounded-full bg-black border border-white/10" />
        <span className="absolute -right-8 -top-3 w-6 h-6 rounded-full bg-black border border-white/10" />
      </div>

      <div className="p-5 space-y-3">
        <div className="flex items-start gap-3">
          <Calendar className="w-4 h-4 text-gray-500 mt-0.5 shrink-0" />
          <div className="min-w-0">
            <p className="text-white text-sm font-semibold">{view.eventTitle}</p>
            {date && (
              <p className="text-gray-400 text-xs mt-0.5">
                {date}
                {time ? ` · ${time}` : ""}
              </p>
            )}
          </div>
        </div>
        {view.venue && (
          <a
            href={mapsUrl(view.venue)}
            target="_blank"
            rel="noopener noreferrer"
            className="group flex items-start gap-3 -mx-2 px-2 py-1.5 rounded-lg hover:bg-white/5 transition-colors"
          >
            <MapPin className="w-4 h-4 text-[#FFFF00] mt-0.5 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block text-white text-sm group-hover:text-[#FFFF00] transition-colors">{view.venue}</span>
              <span className="flex items-center gap-1 text-[11px] text-gray-500 mt-0.5">
                Open in Google Maps <ExternalLink className="w-3 h-3" />
              </span>
            </span>
          </a>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          <span className="text-xs font-bold px-2.5 py-1 rounded-md bg-[#FFFF00]/10 text-[#FFFF00]">{naira(view.priceNaira)} per pass</span>
          {view.state === "open" && (
            <span className="text-xs font-bold px-2.5 py-1 rounded-md bg-[#00FF41]/10 text-[#00FF41]">
              {view.left} pass{view.left === 1 ? "" : "es"} left
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function Rules({ vendorPays }: { vendorPays: boolean }) {
  const rules = [
    { icon: <IdCard className="w-4 h-4" />, text: "Names are checked against ID at the gate, so use real names." },
    { icon: <Clock className="w-4 h-4" />, text: "Staff passes have no set entry time." },
    {
      icon: <Mail className="w-4 h-4" />,
      text: vendorPays ? "You pay once; each person gets their own pass by email." : "Your pass is emailed to you after paying.",
    },
  ];
  return (
    <ul className="grid gap-2 sm:grid-cols-3 mt-4">
      {rules.map((r) => (
        <li key={r.text} className="flex sm:flex-col items-start gap-2.5 sm:gap-2 rounded-xl border border-white/8 bg-white/[0.02] px-3.5 py-3">
          <span className="text-[#FFFF00] shrink-0">{r.icon}</span>
          <span className="text-xs text-gray-400 leading-snug">{r.text}</span>
        </li>
      ))}
    </ul>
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
        <div className="rounded-2xl border border-white/10 bg-[#0a0a0a] px-6 py-10 flex flex-col items-center text-center gap-3 mt-6">
          <div
            className="w-14 h-14 rounded-full flex items-center justify-center"
            style={{ background: error.review ? "#FF9F1C14" : "#FF333314", color: error.review ? "#FF9F1C" : "#FF3333" }}
          >
            {error.review ? <Clock className="w-6 h-6" /> : <AlertTriangle className="w-6 h-6" />}
          </div>
          <h1 className="text-xl font-bold text-white">{error.review ? "Payment awaiting review" : "Couldn't confirm your payment"}</h1>
          <p className="text-gray-400 text-sm max-w-sm leading-relaxed">{error.text}</p>
          <div className="rounded-lg border border-white/10 bg-white/5 px-4 py-2.5 w-full max-w-sm text-left mt-2">
            <p className="text-gray-600 text-[10px] uppercase tracking-widest">Payment reference</p>
            <p className="text-gray-300 text-xs font-mono break-all">{reference}</p>
          </div>
          <p className="text-gray-600 text-xs max-w-sm">
            If money left your account, screenshot this and email{" "}
            <a href="mailto:contact@dineatnight.com" className="text-gray-400 underline">contact@dineatnight.com</a>.
          </p>
        </div>
      </Shell>
    );
  }
  if (!result) return <Spinner label="Confirming payment…" />;

  const many = result.passes.length > 1;
  return (
    <Shell>
      <div className="text-center">
        <div className="flex justify-center">
          <LordIcon size={96} colors="primary:#00FF41,secondary:#00FF41" trigger="in" />
        </div>
        <h1 className="text-2xl font-bold uppercase tracking-wide text-[#00FF41] mt-1" style={{ textShadow: "0 0 18px rgba(0,255,65,0.45)" }}>
          {many ? `${result.passes.length} staff passes issued` : "Staff pass issued"}
        </h1>
        <p className="text-gray-400 text-sm mt-1">
          {result.brandName} · {result.eventTitle}
        </p>
      </div>

      <div className="mt-7 space-y-2.5">
        {result.passes.map((p, i) => (
          <div key={p.reference || i} className="relative rounded-xl border border-[#00FF41]/20 bg-[#0a0a0a] flex items-stretch overflow-hidden">
            <div className="w-1.5 bg-[#00FF41]/70 shrink-0" />
            <div className="flex-1 min-w-0 px-4 py-3.5">
              <p className="flex items-center gap-2 text-white text-sm font-semibold">
                <Ticket className="w-4 h-4 text-[#00FF41] shrink-0" />
                <span className="truncate">{p.name}</span>
              </p>
              <p className="text-gray-500 text-xs truncate mt-0.5">Emailed to {p.email}</p>
            </div>
            {p.reference && (
              <Link
                href={`/tickets/${p.reference}`}
                className="self-center mr-3 shrink-0 text-[10px] font-bold uppercase tracking-widest px-3 py-2 rounded-full border border-[#00FF41]/40 text-[#00FF41] hover:bg-[#00FF41] hover:text-black transition-colors"
              >
                View pass
              </Link>
            )}
          </div>
        ))}
      </div>

      <p className="mt-6 text-gray-500 text-xs text-center leading-relaxed">
        {many ? "Each person has their own QR code. " : ""}Names are checked against ID at the gate.
        <br />
        Don&apos;t see the email? Check Promotions or Spam.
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
      <Notice icon={<Lock className="w-6 h-6" />} title="This link isn't valid" text={loadError.text} color="#FF3333" />
    ) : (
      <Notice icon={<AlertTriangle className="w-6 h-6" />} title="Something went wrong" text={loadError.text} color="#FF9F1C" />
    );
  }
  if (!view) return <Spinner label="Loading…" />;

  const vendorPays = view.payer === "vendor";
  const list = vendorPays ? rows : rows.slice(0, 1);
  const count = list.length;
  const total = view.priceNaira * count;
  const tooMany = count > view.left;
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
          staff: list,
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

  if (view.state !== "open") {
    const s = {
      paused: { title: "Not available right now", text: "This link has been paused. Please contact Dine At Night.", color: "#9CA3AF", icon: <PauseCircle className="w-5 h-5" /> },
      closed: { title: "Closed", text: "Staff passes for this event are closed.", color: "#FF9F1C", icon: <Lock className="w-5 h-5" /> },
      sold_out: { title: "All passes bought", text: `All of ${view.brandName}'s staff passes for this event have been bought.`, color: "#FF9F1C", icon: <Ticket className="w-5 h-5" /> },
    }[view.state];
    return (
      <Shell>
        <PassHeader view={view} />
        <div className="mt-4 rounded-2xl border bg-[#0a0a0a] p-5 flex items-start gap-3.5" style={{ borderColor: `${s.color}40` }}>
          <span className="w-10 h-10 rounded-full flex items-center justify-center shrink-0" style={{ background: `${s.color}14`, color: s.color }}>
            {s.icon}
          </span>
          <div>
            <p className="text-sm font-bold" style={{ color: s.color }}>{s.title}</p>
            <p className="text-gray-400 text-sm mt-1 leading-relaxed">{s.text}</p>
            {view.state === "sold_out" ? (
              <p className="text-gray-500 text-xs mt-3 leading-relaxed">
                Need more passes? Email{" "}
                <a href={moreStaffPassesMailto(view.brandName, view.eventTitle)} className="text-[#FFFF00] underline">
                  {STAFF_PASS_HELP_EMAIL}
                </a>{" "}
                to request more. Tell us how many and who they&apos;re for, and we&apos;ll review it and get back to you.
              </p>
            ) : (
              <p className="text-gray-600 text-xs mt-3">
                Questions? Email{" "}
                <a href="mailto:contact@dineatnight.com" className="text-gray-400 underline">contact@dineatnight.com</a>
              </p>
            )}
          </div>
        </div>
      </Shell>
    );
  }

  return (
    <Shell bottomSpace>
      <PassHeader view={view} />
      <Rules vendorPays={vendorPays} />

      <form onSubmit={pay} className="mt-6 space-y-6" noValidate={false}>
        {vendorPays && (
          <section className="space-y-3">
            <div>
              <h2 className={sectionTitle}>Your details</h2>
              <p className="text-xs text-gray-500 mt-1">For the Paystack receipt. You don&apos;t need a pass yourself unless you add yourself below.</p>
            </div>
            <div className="grid sm:grid-cols-2 gap-2.5">
              <input
                aria-label="Your name"
                placeholder="Your name"
                className={inputCls}
                value={payerName}
                onChange={(e) => setPayerName(e.target.value)}
                autoComplete="name"
                required
                minLength={2}
                maxLength={100}
              />
              <input
                aria-label="Your email"
                placeholder="Your email"
                type="email"
                inputMode="email"
                className={inputCls}
                value={payerEmail}
                onChange={(e) => setPayerEmail(e.target.value)}
                autoComplete="email"
                required
                maxLength={200}
              />
            </div>
          </section>
        )}

        <section className="space-y-3">
          <div className="flex items-end justify-between gap-3">
            <div>
              <h2 className={sectionTitle}>{vendorPays ? "Staff" : "Your pass"}</h2>
              <p className="text-xs text-gray-500 mt-1">
                {vendorPays ? "Full name as on their ID, and the email their pass goes to." : "Your full name as on your ID, and the email your pass goes to."}
              </p>
            </div>
            {vendorPays && (
              <span className={`text-[11px] shrink-0 ${tooMany ? "text-[#FF9F1C]" : "text-gray-500"}`}>
                {count} of {view.left} left
              </span>
            )}
          </div>

          <div className="space-y-2.5">
            {list.map((r, i) => (
              <div key={i} className="rounded-xl border border-white/8 bg-white/[0.02] p-2.5 flex items-start gap-2.5">
                {vendorPays && (
                  <span className="w-7 h-7 mt-2 rounded-full bg-white/5 text-gray-400 text-xs font-bold flex items-center justify-center shrink-0">
                    {i + 1}
                  </span>
                )}
                <div className="flex-1 min-w-0 grid sm:grid-cols-2 gap-2">
                  <input
                    aria-label={vendorPays ? `Staff member ${i + 1} full name` : "Your full name"}
                    placeholder="Full name (as on ID)"
                    className={inputCls}
                    value={r.name}
                    onChange={(e) => setRow(i, { name: e.target.value })}
                    autoComplete={vendorPays ? "off" : "name"}
                    required
                    minLength={2}
                    maxLength={100}
                  />
                  <input
                    aria-label={vendorPays ? `Staff member ${i + 1} email` : "Your email"}
                    placeholder="Email"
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
                {vendorPays && rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                    className="w-8 h-8 mt-1.5 rounded-lg flex items-center justify-center text-gray-600 hover:text-[#FF3333] hover:bg-[#FF3333]/10 transition-colors shrink-0"
                    aria-label={`Remove staff member ${i + 1}`}
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>

          {vendorPays && rows.length < Math.min(view.maxPerOrder, view.left) && (
            <button
              type="button"
              onClick={() => setRows((rs) => [...rs, { name: "", email: "" }])}
              className="w-full flex items-center justify-center gap-2 h-11 rounded-xl border border-dashed border-white/15 text-gray-400 hover:text-[#FFFF00] hover:border-[#FFFF00]/40 text-xs font-bold uppercase tracking-widest transition-colors"
            >
              <Plus className="w-4 h-4" /> Add staff member
            </button>
          )}
          {vendorPays && rows.length >= view.maxPerOrder && view.left > view.maxPerOrder && (
            <p className="text-xs text-gray-500">You can pay for up to {view.maxPerOrder} at a time. Come back to this link for more.</p>
          )}
          {vendorPays && !tooMany && rows.length >= view.left && (
            <p className="text-xs text-gray-500">
              That&apos;s every pass left. To request more, email{" "}
              <a href={moreStaffPassesMailto(view.brandName, view.eventTitle)} className="text-[#FFFF00] underline">
                {STAFF_PASS_HELP_EMAIL}
              </a>
              .
            </p>
          )}
          {tooMany && (
            <p className="text-xs text-[#FF9F1C]">
              Only {view.left} pass{view.left === 1 ? "" : "es"} left. Remove {count - view.left}.
            </p>
          )}
        </section>

        <label className="flex items-start gap-3 text-xs text-gray-400 leading-relaxed cursor-pointer">
          <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} className="mt-0.5 w-4 h-4 accent-[#FFFF00] shrink-0" />
          <span>
            I agree to the{" "}
            <Link href={TICKET_TERMS_URL} target="_blank" className="text-[#FFFF00] underline">
              Ticket Terms and Refund Policy
            </Link>
            .
          </span>
        </label>

        {error && (
          <p className="text-sm text-[#FF3333]" role="alert">
            {error}
          </p>
        )}

        {/* Total and Pay: pinned to the bottom of the screen on phones */}
        <div className="fixed sm:static inset-x-0 bottom-0 z-40 border-t sm:border border-white/10 bg-[#0a0a0a]/95 sm:bg-[#0a0a0a] backdrop-blur sm:rounded-2xl px-4 py-3 sm:p-4 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="max-w-xl mx-auto flex items-center gap-4">
            <div className="min-w-0">
              <p className="text-[10px] text-gray-500 uppercase tracking-widest">Total</p>
              <p className="text-lg font-bold text-white leading-tight">
                {naira(total)} <span className="text-xs text-gray-500 font-normal">· {count} pass{count === 1 ? "" : "es"}</span>
              </p>
            </div>
            <button
              type="submit"
              disabled={paying || tooMany}
              className="ml-auto h-12 px-6 rounded-full bg-[#FFFF00] text-black text-xs font-black uppercase tracking-widest disabled:opacity-40 transition-shadow hover:shadow-[0_0_20px_rgba(255,255,0,0.45)] whitespace-nowrap"
            >
              {paying ? "Opening Paystack…" : `Pay ${naira(total)}`}
            </button>
          </div>
        </div>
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
