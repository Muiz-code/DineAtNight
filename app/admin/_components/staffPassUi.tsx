"use client";

/**
 * Pieces shared by the one-vendor Staff passes window (StaffPassModal) and
 * Bulk staff passes (BulkStaffPassModal): the settings fields and the email
 * preview frame.
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { Monitor, Smartphone, X } from "lucide-react";
import { PAYER_LABELS, naira, type StaffPassPayer } from "@/lib/staffPassRules";

export const inputCls =
  "w-full h-10 px-3 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-colors placeholder:text-gray-700";
export const labelCls = "block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5";
export const btnCls =
  "flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-[11px] font-bold uppercase tracking-wider border transition-colors disabled:opacity-40";
export const primaryBtn = `${btnCls} border-[#FFFF00] bg-[#FFFF00] text-black hover:bg-[#FFFF00]/90`;
export const ghostBtn = `${btnCls} border-white/10 text-gray-300 hover:text-white hover:border-white/25`;

/** What each "who pays" choice means, shown under it. */
export const PAYER_HINTS: Record<StaffPassPayer, string> = {
  vendor: "The vendor enters each staff member's name and email, and pays once.",
  staff: "Share the link with the staff. Each person buys their own pass.",
};

export type Settings = { priceNaira: string; limit: string; payer: StaffPassPayer };

export function SettingsFields({
  value,
  onChange,
  limitLabel = "Number of passes",
  vendors = 1,
}: {
  value: Settings;
  onChange: (v: Settings) => void;
  limitLabel?: string;
  /** Bulk: how many vendors get these settings (for the "up to" total) */
  vendors?: number;
}) {
  const price = Number(value.priceNaira);
  const limit = Number(value.limit);
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelCls} htmlFor="sp-price">Price per pass (₦)</label>
          <input
            id="sp-price"
            className={inputCls}
            type="number"
            min={100}
            step={1}
            inputMode="numeric"
            value={value.priceNaira}
            onChange={(e) => onChange({ ...value, priceNaira: e.target.value })}
            required
          />
        </div>
        <div>
          <label className={labelCls} htmlFor="sp-limit">{limitLabel}</label>
          <input
            id="sp-limit"
            className={inputCls}
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            value={value.limit}
            onChange={(e) => onChange({ ...value, limit: e.target.value })}
            placeholder="e.g. 2"
            required
          />
        </div>
      </div>
      {price > 0 && limit > 0 && vendors > 0 && (
        <p className="text-[11px] text-gray-500 -mt-1">
          Up to <span className="text-gray-300">{naira(price * limit * vendors)}</span> if every pass is bought
          {vendors > 1 ? ` (${limit * vendors} passes across ${vendors} vendors)` : ""}.
        </p>
      )}
      <div>
        <span className={labelCls}>Who pays</span>
        <div className="grid sm:grid-cols-2 gap-2">
          {(Object.keys(PAYER_LABELS) as StaffPassPayer[]).map((p) => {
            const on = value.payer === p;
            return (
              <label
                key={p}
                className={`relative rounded-lg border px-3 py-2.5 cursor-pointer transition-colors ${
                  on ? "border-[#FFFF00]/60 bg-[#FFFF00]/5" : "border-white/10 hover:border-white/25"
                }`}
              >
                <input type="radio" name="payer" className="sr-only" checked={on} onChange={() => onChange({ ...value, payer: p })} />
                <span className={`flex items-center gap-2 text-xs font-bold ${on ? "text-[#FFFF00]" : "text-gray-300"}`}>
                  <span className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${on ? "border-[#FFFF00]" : "border-white/25"}`}>
                    {on && <span className="w-1.5 h-1.5 rounded-full bg-[#FFFF00]" />}
                  </span>
                  {PAYER_LABELS[p]}
                </span>
                <span className="block text-[11px] text-gray-500 mt-1 pl-5.5 leading-snug">{PAYER_HINTS[p]}</span>
              </label>
            );
          })}
        </div>
      </div>
    </>
  );
}

/**
 * An email shown in a sandboxed frame at desktop or phone width, over
 * everything else (portalled to <body>). The caller loads it and supplies the
 * footer (Send, Close…). Esc and the backdrop close it unless `busy`.
 */
export function EmailPreviewFrame({
  label,
  to,
  toProblem,
  subject,
  html,
  error,
  footer,
  busy,
  onClose,
}: {
  label: string;
  to: React.ReactNode;
  toProblem?: boolean;
  subject?: string;
  html: string | null;
  error?: string;
  footer: React.ReactNode;
  busy?: boolean;
  onClose: () => void;
}) {
  const [phone, setPhone] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);

  return createPortal(
    <motion.div
      className="fixed inset-0 z-600 flex items-center justify-center p-2 sm:p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      role="dialog"
      aria-modal="true"
      aria-label={label}
    >
      <div className="absolute inset-0 bg-black/85 backdrop-blur-sm" onClick={busy ? undefined : onClose} />
      <motion.div
        className="relative w-full max-w-3xl h-[92vh] flex flex-col bg-[#050505] border border-[#FFFF00]/25 rounded-2xl overflow-hidden"
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
      >
        {/* To / subject */}
        <div className="flex items-start gap-3 px-5 py-3 border-b border-white/8 shrink-0">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-[10px] text-gray-600 uppercase tracking-widest">{label}</p>
            <p className="text-xs text-gray-500 truncate">
              To <span className={toProblem ? "text-[#FF3333]" : "text-gray-200"}>{to}</span>
            </p>
            <p className="text-sm text-white truncate">{subject ?? "Loading…"}</p>
          </div>
          <div className="flex rounded-lg border border-white/10 overflow-hidden shrink-0">
            {([[false, Monitor, "Desktop"], [true, Smartphone, "Phone"]] as const).map(([isPhone, Icon, name]) => (
              <button
                key={name}
                type="button"
                onClick={() => setPhone(isPhone)}
                aria-label={name}
                aria-pressed={phone === isPhone}
                title={name}
                className={`w-8 h-8 flex items-center justify-center transition-colors ${
                  phone === isPhone ? "text-[#FFFF00] bg-[#FFFF00]/10" : "text-white/40 hover:text-white"
                }`}
              >
                <Icon className="w-4 h-4" />
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-500 hover:text-white hover:bg-white/5 transition-colors shrink-0"
            aria-label="Close preview"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 bg-black flex justify-center overflow-hidden">
          {error ? (
            <p className="p-6 text-[#FF3333] text-sm self-center text-center">{error}</p>
          ) : html ? (
            // sandbox="": no scripts, links can't navigate this page
            <iframe title="Email preview" srcDoc={html} sandbox="" className="h-full bg-black transition-all" style={{ width: phone ? 375 : "100%" }} />
          ) : (
            <div className="self-center w-6 h-6 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 px-5 py-3 border-t border-white/8 shrink-0">{footer}</div>
      </motion.div>
    </motion.div>,
    document.body,
  );
}
