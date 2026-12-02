/* ── Admin toasts: the store ───────────────────────────────────
   Plain module state (no React) so any admin page, modal or helper can
   call `toast.success("Saved")` from an event handler, and the logic can
   be unit-tested. <Toaster /> (mounted in app/admin/layout.tsx) renders
   whatever is in the list; useToast() hands the same `toast` to components.

   Toasts are for the result of an action (saved, sent, deleted, failed).
   Messages about a form field, or status that stays true, belong inline. */

export type ToastKind = "success" | "error" | "info";

export type ToastItem = {
  id: number;
  kind: ToastKind;
  message: string;
  description?: string;
};

export type ToastOptions = {
  /** A second, smaller line: who it went to, what to try next. */
  description?: string;
  /** Milliseconds on screen. Defaults to TOAST_DURATION[kind]; 0 keeps it until closed. */
  duration?: number;
};

/** How long each kind stays up. Errors stay longer so there's time to read what to do. */
export const TOAST_DURATION: Record<ToastKind, number> = { success: 4000, info: 5000, error: 7000 };

/** Older toasts make way once this many are showing. */
export const MAX_TOASTS = 4;

type Timer = { handle: ReturnType<typeof setTimeout> | null; remaining: number; startedAt: number };

let items: ToastItem[] = [];
let nextId = 1;
const timers = new Map<number, Timer>();
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());

function startTimer(id: number, ms: number) {
  if (ms <= 0) { timers.set(id, { handle: null, remaining: 0, startedAt: Date.now() }); return; }
  timers.set(id, { handle: setTimeout(() => dismissToast(id), ms), remaining: ms, startedAt: Date.now() });
}

function clearTimer(id: number) {
  const t = timers.get(id);
  if (t?.handle) clearTimeout(t.handle);
  timers.delete(id);
}

export function showToast(kind: ToastKind, message: string, options: ToastOptions = {}): number {
  const duration = options.duration ?? TOAST_DURATION[kind];
  // The same message twice in a row (a double-click, a retry): restart it instead of stacking
  const same = items.find((t) => t.kind === kind && t.message === message && t.description === options.description);
  if (same) {
    clearTimer(same.id);
    startTimer(same.id, duration);
    return same.id;
  }
  const item: ToastItem = { id: nextId++, kind, message, ...(options.description ? { description: options.description } : {}) };
  items = [...items, item];
  while (items.length > MAX_TOASTS) {
    clearTimer(items[0].id);
    items = items.slice(1);
  }
  startTimer(item.id, duration);
  emit();
  return item.id;
}

export function dismissToast(id: number) {
  clearTimer(id);
  const next = items.filter((t) => t.id !== id);
  if (next.length === items.length) return;
  items = next;
  emit();
}

/** Hovering or focusing a toast holds it on screen; leaving resumes the countdown. */
export function pauseToast(id: number) {
  const t = timers.get(id);
  if (!t?.handle) return;
  clearTimeout(t.handle);
  timers.set(id, { handle: null, remaining: Math.max(0, t.remaining - (Date.now() - t.startedAt)), startedAt: Date.now() });
}

export function resumeToast(id: number) {
  const t = timers.get(id);
  if (!t || t.handle || t.remaining <= 0) return;
  // Leave at least a moment to finish reading
  startTimer(id, Math.max(t.remaining, 1500));
}

export function subscribeToasts(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const getToasts = () => items;
const NO_TOASTS: ToastItem[] = [];
export const getServerToasts = () => NO_TOASTS;

/** Test helper: forget every toast and timer. */
export function resetToasts() {
  for (const id of timers.keys()) clearTimer(id);
  items = [];
  emit();
}

export const toast = {
  success: (message: string, options?: ToastOptions) => showToast("success", message, options),
  error: (message: string, options?: ToastOptions) => showToast("error", message, options),
  info: (message: string, options?: ToastOptions) => showToast("info", message, options),
  dismiss: dismissToast,
};

export type Toast = typeof toast;
