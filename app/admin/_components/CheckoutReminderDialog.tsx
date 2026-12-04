"use client";

/**
 * Tickets → Pending → Remind: shows the reminder email exactly as it will go
 * out (rendered by /api/admin/tickets/remind with the saved wording), then
 * sends it. The wording is edited on /admin/email-templates.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Mail, Monitor, PencilLine, Send, Smartphone, X } from "lucide-react";
import type { DanTicket } from "@/lib/firestore";
import { logAdminAction } from "@/lib/adminLog";
import { toast } from "@/app/admin/_components/toastStore";

type Preview = { to: string; subject: string; html: string; reminderSentAt: number | null };

const day = (ms: number) =>
  new Date(ms).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short" });

export default function CheckoutReminderDialog({
  ticket,
  onClose,
  onSent,
}: {
  ticket: DanTicket;
  onClose: () => void;
  onSent?: (sentAt: number) => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [phone, setPhone] = useState(false);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/admin/tickets/remind?reference=${encodeURIComponent(ticket.reference)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !data?.html) {
          if (!data) console.error("[remind] preview returned no JSON, status", res.status);
          setError(data?.error ?? "The preview couldn't be loaded. Please try again.");
        } else setPreview(data);
      })
      .catch(() => !cancelled && setError("Network error — please try again."));
    return () => { cancelled = true; };
  }, [ticket.reference]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !sending && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, sending]);

  const send = async () => {
    setSending(true);
    try {
      const res = await fetch("/api/admin/tickets/remind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reference: ticket.reference }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        if (!data) console.error("[remind] send returned no JSON, status", res.status);
        toast.error("Reminder not sent", { description: data?.error ?? "Please try again." });
        setSending(false);
        return;
      }
      toast.success("Reminder sent", { description: `Sent to ${data.sentTo}.` });
      onSent?.(data.sentAt);
      onClose();
      await logAdminAction(
        "SEND_CHECKOUT_REMINDER",
        `Reminded ${ticket.name} (${data.sentTo}) to finish buying ${ticket.orderQuantity ?? ticket.quantity}× ${ticket.ticketType ?? "Ticket"} — checkout ${ticket.reference}`,
        { type: "ticket", id: ticket.reference, name: ticket.name },
      );
    } catch {
      toast.error("Network error — please try again.");
      setSending(false);
    }
  };

  return (
    <motion.div
      className="fixed inset-0 z-[400] flex items-center justify-center p-2 sm:p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      role="dialog"
      aria-modal="true"
      aria-label="Send a reminder"
    >
      <div className="absolute inset-0 bg-black/85 backdrop-blur-sm" onClick={sending ? undefined : onClose} />
      <motion.div
        className="relative w-full max-w-3xl h-[92vh] flex flex-col bg-[#050505] border border-white/10 rounded-2xl overflow-hidden"
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 20, opacity: 0 }}
      >
        <div className="flex items-center gap-3 px-5 py-3 border-b border-white/8 shrink-0">
          <div className="w-9 h-9 rounded-lg bg-[#FFFF00]/10 text-[#FFFF00] flex items-center justify-center shrink-0">
            <Mail className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-white text-sm font-bold truncate">Remind {ticket.name} to finish buying</p>
            <p className="text-gray-500 text-xs truncate">
              To {preview?.to ?? ticket.email}
              {preview?.subject && <> · <span className="text-gray-400">{preview.subject}</span></>}
            </p>
          </div>
          <div className="flex rounded-lg border border-white/10 overflow-hidden shrink-0">
            {([[false, Monitor, "Desktop"], [true, Smartphone, "Phone"]] as const).map(([isPhone, Icon, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => setPhone(isPhone)}
                aria-label={label}
                title={label}
                className="w-8 h-8 flex items-center justify-center transition-colors"
                style={{ color: phone === isPhone ? "#FFFF00" : "rgba(255,255,255,0.4)", background: phone === isPhone ? "rgba(255,255,0,0.08)" : "transparent" }}
              >
                <Icon className="w-4 h-4" />
              </button>
            ))}
          </div>
          <button
            onClick={onClose}
            disabled={sending}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-500 hover:text-white hover:bg-white/5 transition-colors shrink-0"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 bg-black flex justify-center overflow-hidden">
          {error ? (
            <p className="p-6 text-[#FF3333] text-sm self-center text-center max-w-sm">{error}</p>
          ) : preview ? (
            // sandbox="": no scripts, no forms, links can't navigate this page
            <iframe title="Reminder email preview" srcDoc={preview.html} sandbox="" className="h-full bg-black transition-all" style={{ width: phone ? 375 : "100%" }} />
          ) : (
            <div className="self-center w-6 h-6 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
          )}
        </div>

        <div className="flex items-center gap-3 flex-wrap px-5 py-3 border-t border-white/8 shrink-0">
          <Link
            href="/admin/email-templates?email=ticket_checkout_reminder"
            className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-white transition-colors"
          >
            <PencilLine className="w-3.5 h-3.5" /> Edit the wording
          </Link>
          {preview?.reminderSentAt && (
            <span className="text-xs text-[#FF9F1C]">Already reminded on {day(preview.reminderSentAt)}</span>
          )}
          <div className="flex gap-2 ml-auto">
            <button
              onClick={onClose}
              disabled={sending}
              className="px-4 py-2 rounded-full text-xs font-bold uppercase tracking-widest border border-white/12 text-gray-400 hover:text-white transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={send}
              disabled={!preview || sending}
              className="flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold uppercase tracking-widest bg-[#FFFF00] text-black disabled:opacity-40"
            >
              {sending ? <span className="w-3.5 h-3.5 border-2 border-black border-t-transparent rounded-full animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              {preview?.reminderSentAt ? "Send again" : "Send reminder"}
            </button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
