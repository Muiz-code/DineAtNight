"use client";

import { useEffect, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import { Mail, Monitor, Paperclip, Smartphone, X } from "lucide-react";
import { formatBytes, type EmailAttachment } from "@/lib/emailAttachments";

export interface BroadcastPreviewInput {
  subject: string;
  bodyHtml?: string;
  body?: string;
  linkUrl?: string;
  linkLabel?: string;
  audience: "subscribers" | "vendors" | "checkouts" | "typed";
}

/**
 * Shows an admin-written email exactly as it will be sent: the server renders
 * it (/api/admin/newsletter/preview — same sanitizing and layout as a real
 * send) and it's shown in a sandboxed frame, at desktop or phone width.
 * `details` (e.g. a sent email's date, recipients and actions) shows beside
 * it on wide screens, and behind an Email / Details switch on phones.
 */
export default function EmailPreviewModal({
  email,
  attachments,
  onClose,
  details,
  label,
}: {
  email: BroadcastPreviewInput;
  attachments: EmailAttachment[];
  onClose: () => void;
  details?: ReactNode;
  /** Small heading above the subject (default "Preview") */
  label?: string;
}) {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [phone, setPhone] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/admin/newsletter/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(email),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !data?.html) {
          console.error("[EmailPreviewModal] preview failed:", res.status, data);
          setError("The preview couldn't be loaded. Please try again.");
        } else {
          setHtml(data.html);
        }
      })
      .catch(() => !cancelled && setError("Network error — please try again."));
    return () => {
      cancelled = true;
    };
  }, [email]);

  return (
    <motion.div className="fixed inset-0 z-[400] flex items-center justify-center p-2 sm:p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/85 backdrop-blur-sm" onClick={onClose} />
      <motion.div
        className={`relative w-full ${details ? "max-w-6xl" : "max-w-3xl"} h-[92vh] flex flex-col bg-[#050505] border border-[#FFFF00]/25 rounded-2xl overflow-hidden`}
        initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }}
      >
        <div className="flex items-center gap-3 px-5 py-3 border-b border-white/8 shrink-0">
          <div className="min-w-0 flex-1">
            <p className="text-[10px] text-gray-600 uppercase tracking-widest">{label ?? "Preview"}{email.audience === "vendors" ? " — approved vendors" : ""}</p>
            <p className="text-white text-sm mt-0.5 truncate">
              <Mail className="w-3.5 h-3.5 inline mr-1.5 text-gray-500" />
              {email.subject.trim() || "(No subject yet)"}
            </p>
          </div>
          {details && (
            <div className="lg:hidden flex rounded-lg border border-white/10 overflow-hidden shrink-0 text-[11px] font-bold uppercase tracking-wider">
              {([[false, "Email"], [true, "Details"]] as const).map(([isDetails, text]) => (
                <button
                  key={text}
                  type="button"
                  onClick={() => setShowDetails(isDetails)}
                  className="px-2.5 h-8 transition-colors"
                  style={{ color: showDetails === isDetails ? "#FFFF00" : "rgba(255,255,255,0.4)", background: showDetails === isDetails ? "rgba(255,255,0,0.08)" : "transparent" }}
                >
                  {text}
                </button>
              ))}
            </div>
          )}
          <div className={`${details && showDetails ? "hidden lg:flex" : "flex"} rounded-lg border border-white/10 overflow-hidden shrink-0`}>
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
          <button onClick={onClose} className="w-8 h-8 rounded-full border border-white/10 flex items-center justify-center text-gray-400 hover:text-white transition-all shrink-0" aria-label="Close preview">
            <X className="w-4 h-4" />
          </button>
        </div>

        {attachments.length > 0 && !details && (
          <div className="flex flex-wrap gap-2 px-5 py-2 border-b border-white/8 shrink-0">
            {attachments.map((a) => (
              <span key={a.path} className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/5 text-[11px] text-gray-300">
                <Paperclip className="w-3 h-3 text-[#FFFF00]" />{a.filename} <span className="text-gray-600">{formatBytes(a.size)}</span>
              </span>
            ))}
          </div>
        )}

        <div className="flex-1 min-h-0 flex">
          <div className={`${details && showDetails ? "hidden lg:flex" : "flex"} flex-1 min-w-0 bg-black justify-center overflow-hidden`}>
            {error ? (
              <p className="p-6 text-[#FF3333] text-sm self-center">{error}</p>
            ) : html ? (
              // sandbox="": no scripts, no forms, links can't navigate this page
              <iframe title="Email preview" srcDoc={html} sandbox="" className="h-full bg-black transition-all" style={{ width: phone ? 375 : "100%" }} />
            ) : (
              <div className="self-center w-6 h-6 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
            )}
          </div>
          {details && (
            <aside className={`${showDetails ? "block" : "hidden"} lg:block w-full lg:w-[22rem] shrink-0 lg:border-l border-white/8 overflow-y-auto`}>
              {details}
            </aside>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
