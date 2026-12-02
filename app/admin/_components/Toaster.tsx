"use client";

import { useSyncExternalStore } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { CheckCircle2, AlertCircle, Info, X } from "lucide-react";
import {
  toast,
  dismissToast,
  pauseToast,
  resumeToast,
  subscribeToasts,
  getToasts,
  getServerToasts,
  type ToastItem,
  type ToastKind,
} from "./toastStore";

export { toast } from "./toastStore";

/** The admin toast API for components: `const toast = useToast(); toast.success("Saved")`. */
export const useToast = () => toast;

const STYLE: Record<ToastKind, { color: string; icon: typeof Info }> = {
  success: { color: "#00FF41", icon: CheckCircle2 },
  error: { color: "#FF3333", icon: AlertCircle },
  info: { color: "#FFFF00", icon: Info },
};

/** A short message reads as an admin heading (uppercase); a sentence stays readable. */
const isHeadline = (message: string) => message.length <= 40;

/**
 * Renders the admin toasts: bottom-right on desktop, bottom-centre above the
 * mobile tab bar on phones. Mounted once in app/admin/layout.tsx.
 */
export default function Toaster() {
  const items = useSyncExternalStore(subscribeToasts, getToasts, getServerToasts);
  const reduceMotion = useReducedMotion();

  return (
    <div
      aria-label="Notifications"
      className="pointer-events-none fixed z-[1100] inset-x-0 bottom-20 px-3 flex flex-col items-center gap-2 md:inset-x-auto md:right-6 md:bottom-6 md:px-0 md:items-end"
    >
      <AnimatePresence initial={false}>
        {items.map((item) => (
          <motion.div
            key={item.id}
            layout={!reduceMotion}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 24, scale: 0.96 }}
            animate={reduceMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: 40, scale: 0.96 }}
            transition={reduceMotion ? { duration: 0.15 } : { type: "spring", stiffness: 380, damping: 30 }}
            className="pointer-events-auto w-full max-w-sm"
          >
            <ToastCard item={item} />
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

function ToastCard({ item }: { item: ToastItem }) {
  const { color, icon: Icon } = STYLE[item.kind];
  const isError = item.kind === "error";
  return (
    <div
      role={isError ? "alert" : "status"}
      aria-live={isError ? "assertive" : "polite"}
      aria-atomic="true"
      onMouseEnter={() => pauseToast(item.id)}
      onMouseLeave={() => resumeToast(item.id)}
      onFocus={() => pauseToast(item.id)}
      onBlur={() => resumeToast(item.id)}
      className="relative flex items-start gap-3 rounded-xl border pl-4 pr-10 py-3 bg-[#0a0a0a]/95 backdrop-blur-md shadow-[0_8px_30px_rgba(0,0,0,0.6)] overflow-hidden"
      style={{ borderColor: `${color}40`, boxShadow: `0 8px 30px rgba(0,0,0,0.6), 0 0 18px ${color}14` }}
    >
      <span aria-hidden className="absolute left-0 top-0 bottom-0 w-1" style={{ background: color }} />
      <Icon aria-hidden className="w-4 h-4 mt-0.5 flex-shrink-0" style={{ color }} />
      <div className="min-w-0 flex-1">
        <p
          className={
            isHeadline(item.message)
              ? "text-xs font-bold uppercase tracking-widest break-words"
              : "text-sm font-semibold leading-snug break-words"
          }
          style={{ color: isHeadline(item.message) ? color : "#fff" }}
        >
          {item.message}
        </p>
        {item.description && (
          <p className="text-xs text-gray-400 mt-1 leading-relaxed break-words">{item.description}</p>
        )}
      </div>
      <button
        type="button"
        onClick={() => dismissToast(item.id)}
        aria-label="Dismiss notification"
        className="absolute top-2.5 right-2.5 p-1 rounded-md text-gray-600 hover:text-white hover:bg-white/10 transition-colors"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
