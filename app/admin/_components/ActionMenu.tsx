"use client";

/**
 * A "⋯" button that opens a small menu of less-used and destructive actions
 * (vendor rows, the vendor details window, staff-pass cards). Destructive
 * items are listed last, under a divider, in red. Closes on outside click or
 * Esc. `up` opens it above the button, for buttons near the bottom of a panel.
 */
import { useEffect, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";

export type ActionMenuItem = {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
};

export default function ActionMenu({
  label,
  items,
  up = false,
  size = "sm",
}: {
  /** What the menu is for, read out to screen readers ("More actions for …"). */
  label: string;
  items: ActionMenuItem[];
  up?: boolean;
  size?: "sm" | "md";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const firstDanger = items.findIndex((i) => i.danger);
  const box = size === "md" ? "w-10 h-10" : "w-8 h-8";

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More actions for ${label}`}
        className={`${box} flex items-center justify-center rounded-lg border transition-colors ${
          open ? "border-white/25 text-white" : "border-white/10 text-gray-500 hover:text-white hover:border-white/25"
        }`}
      >
        <MoreHorizontal className="w-4 h-4" />
      </button>
      {open && (
        <div
          role="menu"
          className={`absolute right-0 z-30 min-w-52 rounded-lg border border-white/10 bg-[#0d0d0d] shadow-xl shadow-black/60 py-1 ${
            up ? "bottom-full mb-1" : "top-full mt-1"
          }`}
        >
          {items.map((it, i) => (
            <div key={it.label}>
              {i === firstDanger && i > 0 && <div className="my-1 border-t border-white/8" />}
              <button
                type="button"
                role="menuitem"
                disabled={it.disabled}
                onClick={() => {
                  setOpen(false);
                  it.onClick();
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs text-left transition-colors disabled:opacity-40 ${
                  it.danger ? "text-[#FF5555] hover:bg-[#FF3333]/10" : "text-gray-300 hover:bg-white/5 hover:text-white"
                }`}
              >
                {it.icon}
                {it.label}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
