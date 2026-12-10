"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { Bell, BellRing } from "lucide-react";
import { reportTypeInfo } from "@/lib/gateReportShared";
import { getReports, getServerReports, startReportsPolling, subscribeReports, unreadReports } from "./gateReportsStore";

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * The admin's notification bell for gate reports. Mounted once in the layout:
 * it keeps the reports store polling on every admin page, counts what's unread,
 * and puts the count in the tab title.
 * `placement`: "sidebar" opens to the right of the desktop sidebar; "header" drops down on phones.
 */
export default function ReportBell({ placement, showLabel = false }: { placement: "sidebar" | "header"; showLabel?: boolean }) {
  const { reports } = useSyncExternalStore(subscribeReports, getReports, getServerReports);
  const [open, setOpen] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("unsupported");
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => startReportsPolling(), []);
  useEffect(() => {
    // Read once in the browser: Notification doesn't exist during server rendering
    const t = setTimeout(() => setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission), 0);
    return () => clearTimeout(t);
  }, []);

  const unread = unreadReports(reports);
  const urgent = unread.some((r) => reportTypeInfo(r.type).urgent);

  // "(2) Dine At Night Admin": the count shows on the browser tab too
  useEffect(() => {
    if (placement !== "sidebar") return;
    const base = document.title.replace(/^\(\d+\)\s*/, "");
    document.title = unread.length ? `(${unread.length}) ${base}` : base;
  }, [unread.length, placement]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const latest = [...reports].filter((r) => r.adminUnread || r.status === "open").sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6);
  const Icon = unread.length ? BellRing : Bell;

  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={unread.length ? `Gate reports: ${unread.length} new` : "Gate reports"}
        title={placement === "sidebar" && !showLabel ? "Gate reports" : undefined}
        className={`relative flex items-center gap-3 rounded-lg transition-colors ${placement === "sidebar" ? "px-[11px] py-2.5 w-full text-sm" : "p-2"}`}
        style={{ color: unread.length ? (urgent ? "#FF3333" : "#FFFF00") : "rgba(255,255,255,0.35)" }}
      >
        <span className="relative flex-shrink-0">
          <Icon className={`w-4 h-4 ${unread.length ? "animate-[wiggle_1s_ease-in-out_infinite]" : ""}`} />
          {unread.length > 0 && (
            <span
              className="absolute -top-2 -right-2.5 min-w-[16px] h-4 px-1 rounded-full text-[9px] font-black flex items-center justify-center"
              style={{ background: urgent ? "#FF3333" : "#FFFF00", color: urgent ? "#fff" : "#000" }}
            >
              {unread.length > 9 ? "9+" : unread.length}
            </span>
          )}
        </span>
        {placement === "sidebar" && (
          <motion.span className="font-medium tracking-wide whitespace-nowrap" initial={false} animate={{ opacity: showLabel ? 1 : 0, x: showLabel ? 0 : -8 }} transition={{ duration: 0.18 }}>
            Gate reports
          </motion.span>
        )}
      </button>
      <style>{`@keyframes wiggle { 0%,100% { transform: rotate(0) } 15% { transform: rotate(14deg) } 30% { transform: rotate(-12deg) } 45% { transform: rotate(8deg) } 60% { transform: rotate(0) } }`}</style>

      <AnimatePresence>
        {open && (
          <motion.div
            className={`z-[70] w-[min(360px,calc(100vw-24px))] rounded-xl border border-white/10 bg-[#0c0c0c] shadow-[0_20px_60px_rgba(0,0,0,0.7)] overflow-hidden ${placement === "sidebar" ? "fixed top-[84px]" : "fixed right-3 top-[60px]"}`}
            // Beside the sidebar: it is open (208px) while the pointer is on it or this panel
            style={placement === "sidebar" ? { left: showLabel ? 216 : 76 } : undefined}
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.15 }}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
              <p className="text-xs font-bold uppercase tracking-widest text-white">Gate reports</p>
              <span className="text-[10px] text-gray-500">{unread.length ? `${unread.length} new` : "Nothing new"}</span>
            </div>
            {latest.length === 0 ? (
              <p className="px-4 py-6 text-center text-gray-500 text-sm">No open reports from the gate.</p>
            ) : (
              <ul className="max-h-[50vh] overflow-y-auto divide-y divide-white/5">
                {latest.map((r) => {
                  const info = reportTypeInfo(r.type);
                  return (
                    <li key={r.id}>
                      <Link href={`/admin/reports?id=${r.id}`} onClick={() => setOpen(false)} className="flex gap-3 px-4 py-3 hover:bg-white/[0.03]">
                        <span className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${r.adminUnread ? (info.urgent ? "bg-[#FF3333]" : "bg-[#FFFF00]") : "bg-transparent"}`} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline justify-between gap-2">
                            <span className={`text-sm font-bold truncate ${info.urgent ? "text-[#FF6666]" : "text-white"}`}>{info.label}</span>
                            <span className="text-[10px] text-gray-600 flex-shrink-0">{timeOf(r.updatedAt)}</span>
                          </span>
                          <span className="block text-xs text-gray-400 truncate">
                            {r.scannerName}: {r.messages.at(-1)?.text}
                          </span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="border-t border-white/10 px-4 py-2.5 flex items-center justify-between gap-3">
              <Link href="/admin/reports" onClick={() => setOpen(false)} className="text-xs font-bold uppercase tracking-widest text-[#FFFF00]">
                Open gate reports
              </Link>
              {permission === "default" && (
                <button
                  onClick={async () => setPermission(await Notification.requestPermission())}
                  className="text-[11px] text-gray-400 hover:text-white"
                >
                  Turn on desktop alerts
                </button>
              )}
              {permission === "denied" && <span className="text-[10px] text-gray-600">Desktop alerts blocked in this browser</span>}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
