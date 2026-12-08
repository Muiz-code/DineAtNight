"use client";

/**
 * Events → QR: a printable poster for the venue door. The QR opens the event
 * page with checkout already open for this event (/event?buy=<id>&door=<code>,
 * handled in app/event/EventClient.tsx), so walk-up buyers pay on their phone
 * and get the usual emailed ticket.
 *
 * Door prices (a ticket type's gatePrice) only apply through this QR and only
 * while "Door sales" is switched on here (event.gateSalesOpen). The code in the
 * link comes from the server (lib/doorSales.ts) and is never stored.
 */
import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Download, Printer, QrCode, X } from "lucide-react";
import { toast } from "@/app/admin/_components/toastStore";
import { updateEvent, type DanEvent } from "@/lib/firestore";
import { logAdminAction } from "@/lib/adminLog";
import { adminFetch } from "@/lib/adminSessionClient";
import { entryLabel } from "@/lib/entryWindow";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function eventDateLabel(ev: DanEvent): string {
  const d = ev.date?.toDate?.();
  if (!d) return "";
  return d.toLocaleString("en-GB", { timeZone: "Africa/Lagos", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
}

/** Ticket types with the price charged at the door (door price, else the online price). */
function tiersOf(ev: DanEvent) {
  return ev.ticketTypes?.length
    ? ev.ticketTypes.map((t) => ({
        name: t.name,
        price: t.gatePrice && t.gatePrice > 0 ? t.gatePrice : t.price,
        online: t.price,
        entry: entryLabel(t),
      }))
    : [{ name: "Ticket", price: ev.ticketPrice, online: ev.ticketPrice, entry: null as string | null }];
}

const hasDoorPrices = (ev: DanEvent) => !!ev.ticketTypes?.some((t) => t.gatePrice && t.gatePrice > 0 && t.gatePrice !== t.price);

/** The A4 poster, printed from its own window (white paper, black ink). */
function posterHtml(ev: DanEvent, qr: string, url: string, doorOn: boolean): string {
  const rows = tiersOf(ev)
    .map(
      (t) => `<tr><td><b>${esc(t.name)}</b>${t.entry ? `<br><span class="entry">Entry ${esc(t.entry)}</span>` : ""}</td><td class="price">₦${(doorOn ? t.price : t.online).toLocaleString("en-NG")}</td></tr>`,
    )
    .join("");
  const shortUrl = url.replace(/^https?:\/\/(www\.)?/, "").replace(/\?.*$/, "");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(ev.title)} – door QR</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "Helvetica Neue", Arial, sans-serif; color: #000; text-align: center; }
  .brand { font-weight: 900; letter-spacing: .3em; font-size: 15pt; }
  .bar { height: 3mm; background: #000; margin: 5mm auto 7mm; width: 40mm; }
  h1 { font-size: 30pt; margin: 0 0 3mm; line-height: 1.1; }
  .meta { font-size: 13pt; margin: 0; color: #222; }
  .cta { font-size: 24pt; font-weight: 900; letter-spacing: .08em; margin: 9mm 0 4mm; text-transform: uppercase; }
  .qr { width: 105mm; height: 105mm; border: 1.5mm solid #000; border-radius: 4mm; padding: 3mm; }
  .hint { font-size: 12pt; margin: 4mm 0 0; }
  table { margin: 8mm auto 0; border-collapse: collapse; min-width: 110mm; font-size: 13pt; }
  td { border-top: .3mm solid #bbb; padding: 2.5mm 3mm; text-align: left; vertical-align: top; }
  td.price { text-align: right; font-weight: 700; white-space: nowrap; }
  .entry { font-size: 10pt; color: #444; }
  .foot { font-size: 11pt; color: #333; margin-top: 8mm; line-height: 1.5; }
</style></head><body>
  <div class="brand">DINE AT NIGHT</div>
  <div class="bar"></div>
  <h1>${esc(ev.title)}</h1>
  <p class="meta">${esc(eventDateLabel(ev))}${ev.venue ? ` · ${esc(ev.venue)}` : ""}</p>
  <div class="cta">Scan to buy your ticket</div>
  <img class="qr" src="${qr}" alt="QR code">
  <p class="hint">Open your phone camera and point it at the code.</p>
  <table>${rows}</table>
  <p class="foot">Pay by card or bank transfer. Your ticket is emailed to you straight away.<br>Show its QR code at the gate. Or visit <b>${esc(shortUrl)}</b></p>
</body></html>`;
}

export default function EventQrModal({
  event,
  onClose,
  onChange,
}: {
  event: DanEvent;
  onClose: () => void;
  /** Called with the updated event after door sales are switched on or off. */
  onChange?: (ev: DanEvent) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [doorOn, setDoorOn] = useState(event.gateSalesOpen === true);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    let cancelled = false;
    adminFetch(`/api/admin/events/door-link?eventId=${encodeURIComponent(event.id!)}`, { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok || typeof data.url !== "string") throw new Error(data.error || `HTTP ${res.status}`);
        if (!cancelled) setUrl(data.url);
      })
      .catch((err) => {
        console.error("[events] door link failed:", err);
        if (!cancelled) setError("The QR code couldn't be made. Please close this and try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [event.id]);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    import("qrcode")
      .then(({ toDataURL }) => toDataURL(url, { width: 1200, margin: 2, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } }))
      .then((data) => !cancelled && setQr(data))
      .catch((err) => {
        console.error("[events] QR code failed:", err);
        if (!cancelled) setError("The QR code couldn't be made. Please try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const printPoster = () => {
    if (!qr) return;
    const w = window.open("", "_blank");
    if (!w) {
      setError("Your browser blocked the print window. Allow pop-ups for this site and try again.");
      return;
    }
    w.document.write(posterHtml(event, qr, url!, doorOn));
    w.document.close();
    setTimeout(() => {
      w.focus();
      w.print();
    }, 400);
  };

  const downloadQr = () => {
    if (!qr) return;
    const a = document.createElement("a");
    a.href = qr;
    a.download = `${event.title.replace(/[^\w]+/g, "-").replace(/^-|-$/g, "") || "event"}-door-qr.png`;
    a.click();
  };

  const toggleDoor = async () => {
    if (switching || !event.id) return;
    const next = !doorOn;
    setSwitching(true);
    try {
      await updateEvent(event.id, { gateSalesOpen: next });
      await logAdminAction(
        "UPDATE_EVENT",
        `${next ? "Opened" : "Closed"} door sales for "${event.title}"`,
        { type: "event", id: event.id, name: event.title },
        [{ field: "Door sales", before: next ? "Off" : "On", after: next ? "On" : "Off" }],
      );
      setDoorOn(next);
      onChange?.({ ...event, gateSalesOpen: next });
      toast.success(next ? "Door sales are on" : "Door sales are off", { description: event.title });
    } catch (err) {
      console.error("[events] door sales switch failed:", err);
      toast.error("Couldn't change door sales. Please try again.");
    } finally {
      setSwitching(false);
    }
  };

  const notOnSale = event.status !== "active" || event.isPast;
  const doorPrices = hasDoorPrices(event);

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      role="dialog"
      aria-modal="true"
      aria-label="Door QR poster"
    >
      <div className="absolute inset-0 bg-black/85 backdrop-blur-sm" onClick={onClose} />
      <motion.div
        className="relative w-full sm:max-w-md bg-[#070707] border border-[#FFFF00]/20 sm:rounded-2xl rounded-t-3xl p-6 sm:p-7 space-y-5 max-h-[93svh] overflow-y-auto"
        initial={{ y: 30, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 30, opacity: 0 }}
      >
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#FFFF00]/10 text-[#FFFF00] flex items-center justify-center flex-shrink-0">
            <QrCode className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-white font-bold">Door QR poster</h2>
            <p className="text-gray-500 text-xs mt-0.5 truncate">{event.title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-9 h-9 rounded-full border border-white/10 flex items-center justify-center text-gray-400 hover:text-white transition-all flex-shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-gray-400 text-xs leading-relaxed">
          Print it and put it up at the venue. People scan it, checkout for this event opens on their phone, and their ticket
          is emailed straight away.
        </p>

        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-white text-sm font-semibold">Door sales</p>
              <p className="text-gray-500 text-[11px] mt-0.5">
                {doorOn ? "On. Scanning the QR charges door prices." : "Off. Scanning the QR charges online prices."}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={doorOn}
              aria-label="Door sales"
              onClick={toggleDoor}
              disabled={switching}
              className={`relative w-12 h-7 rounded-full transition-colors flex-shrink-0 disabled:opacity-50 ${doorOn ? "bg-[#FFFF00]" : "bg-white/15"}`}
            >
              <span
                className={`absolute top-1 left-1 w-5 h-5 rounded-full transition-transform ${doorOn ? "translate-x-5 bg-black" : "bg-white"}`}
              />
            </button>
          </div>
          <ul className="space-y-1.5 border-t border-white/5 pt-3">
            {tiersOf(event).map((t) => (
              <li key={t.name} className="flex items-baseline justify-between gap-3 text-xs">
                <span className="text-gray-300 truncate">{t.name}</span>
                <span className="text-white font-semibold whitespace-nowrap">
                  ₦{(doorOn ? t.price : t.online).toLocaleString()}
                  {doorOn && t.price !== t.online && (
                    <span className="ml-1.5 text-gray-600 line-through font-normal">₦{t.online.toLocaleString()}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-gray-500 leading-relaxed">
            {doorPrices
              ? "Door prices never show on the site. They only apply to people who scan this QR while door sales are on."
              : "No door prices are set, so the door costs the same as online. Set them in Edit → Gate entry."}{" "}
            Switch it on on the day, before you put the poster up.
          </p>
        </div>

        <div className="rounded-2xl bg-white p-4 flex items-center justify-center aspect-square">
          {qr ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={qr} alt={`QR code for ${event.title}`} className="w-full h-full object-contain" />
          ) : error ? (
            <p className="text-[#c00] text-sm text-center">{error}</p>
          ) : (
            <span className="w-6 h-6 border-2 border-black border-t-transparent rounded-full animate-spin" />
          )}
        </div>


        {notOnSale && (
          <p className="rounded-lg border border-[#FF9F1C]/30 bg-[#FF9F1C]/5 px-3 py-2 text-xs text-[#FF9F1C]">
            This event isn&apos;t on sale right now ({event.isPast ? "it's marked as past" : `status: ${event.status}`}). The QR
            will only open checkout once it&apos;s Active.
          </p>
        )}
        {error && qr && <p className="text-[#FF3333] text-xs">{error}</p>}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={downloadQr}
            disabled={!qr}
            className="flex items-center justify-center gap-2 py-3 rounded-full border border-white/15 text-gray-300 text-xs font-bold uppercase tracking-widest hover:text-white hover:border-white/30 transition-all disabled:opacity-40"
          >
            <Download className="w-4 h-4" /> QR image
          </button>
          <button
            type="button"
            onClick={printPoster}
            disabled={!qr}
            className="flex items-center justify-center gap-2 py-3 rounded-full bg-[#FFFF00] text-black text-xs font-bold uppercase tracking-widest disabled:opacity-40"
          >
            <Printer className="w-4 h-4" /> Print poster
          </button>
        </div>
        <p className="text-[11px] text-gray-600 text-center">
          The poster is A4 with the ticket types and the prices shown above, so print it after setting door sales. To keep a
          copy, choose &ldquo;Save as PDF&rdquo; in the print window.
        </p>
      </motion.div>
    </motion.div>
  );
}
