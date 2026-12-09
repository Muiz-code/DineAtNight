/**
 * How the Activity log (app/admin/logs) shows each action: a readable label,
 * a colour for what kind of change it was, and the area of the admin it
 * belongs to. Actions not listed still get a readable label and a colour from
 * their first word, so a new log action never shows as RAW_CODE.
 */

export type LogTone = "create" | "update" | "remove" | "good" | "email" | "warn" | "neutral";
export type LogArea =
  | "events"
  | "tickets"
  | "coupons"
  | "vendors"
  | "gate"
  | "emails"
  | "shop"
  | "gallery"
  | "reviews"
  | "account"
  | "other";

export const TONE_COLOR: Record<LogTone, string> = {
  create: "#FFFF00",
  update: "#FFB800",
  remove: "#FF3333",
  good: "#00FF41",
  email: "#00CFFF",
  warn: "#FF9F1C",
  neutral: "#9CA3AF",
};

export const AREAS: Record<LogArea, { label: string; href: string | null }> = {
  events: { label: "Events", href: "/admin/events" },
  tickets: { label: "Tickets", href: "/admin/tickets" },
  coupons: { label: "Coupons", href: "/admin/coupons" },
  vendors: { label: "Vendors", href: "/admin/vendors" },
  gate: { label: "Gate & scanners", href: "/admin/confirm" },
  emails: { label: "Emails", href: "/admin/email-templates" },
  shop: { label: "Shop", href: "/admin/shop" },
  gallery: { label: "Gallery", href: "/admin/gallery" },
  reviews: { label: "Reviews", href: "/admin/testimonials" },
  account: { label: "Sign-ins", href: null },
  other: { label: "Other", href: null },
};

/** Labels that read better than the generated ones. */
const LABELS: Record<string, string> = {
  LOGIN: "Signed in",
  LOGOUT: "Signed out",
  DELETE_EVENT: "Archived event",
  DELETE_PRODUCT: "Archived product",
  CONFIRM_TICKET: "Checked in ticket",
  CANCEL_REFUNDED_TICKET: "Cancelled refunded ticket",
  RESEND_TICKET_EMAIL: "Resent ticket email",
  SEND_CHECKOUT_REMINDER: "Sent checkout reminder",
  UPDATE_EMAIL_TEMPLATE: "Edited email template",
  RESET_EMAIL_TEMPLATE: "Reset email template",
  UPLOAD_GALLERY: "Uploaded to gallery",
  DELETE_GALLERY: "Deleted from gallery",
  APPROVE_TESTIMONIAL: "Approved review",
  CREATE_TESTIMONIAL: "Added review",
  UPDATE_TESTIMONIAL: "Edited review",
  DELETE_TESTIMONIAL: "Deleted review",
  CREATE_SCANNER: "Added gate agent",
  DELETE_SCANNER: "Deleted gate agent",
  REVOKE_SCANNER: "Revoked gate agent",
  SCANNER_NEW_CODE: "New code for gate agent",
  SCANNER_GIVE_OVERRIDE: "Gave gate override",
  SCANNER_REMOVE_OVERRIDE: "Removed gate override",
  GATE_ENTRY_EXTENSION: "Changed entry time at gate",
  GATE_SHIFT_ENDED: "Event ended, gate agents logged out",
  CREATE_STAFF_PASSES: "Created staff passes",
  EDIT_STAFF_PASSES: "Edited staff passes",
  NEW_STAFF_PASS_LINK: "New staff pass link",
  EMAIL_STAFF_PASS_LINK: "Emailed staff pass link",
  FIX_VENDOR_EVENTS: "Fixed vendor events",
  PIN_VENDOR: "Pinned vendor",
  UNPIN_VENDOR: "Unpinned vendor",
  RESEND_DAILY_LIMIT: "Daily email limit reached",
  RESEND_MONTHLY_LIMIT: "Monthly email limit reached",
  RESEND_NEWSLETTER_DAILY_LIMIT: "Newsletter daily limit reached",
  CREATE_COUPON_CAMPAIGN: "Created coupon campaign",
  UPDATE_COUPON_CAMPAIGN: "Updated coupon campaign",
  DELETE_COUPON_CAMPAIGN: "Deleted coupon campaign",
  CREATE_POPUP: "Created pop-up",
  UPDATE_POPUP: "Edited pop-up",
  POPUP_LIVE: "Put pop-up live",
  POPUP_PAUSED: "Paused pop-up",
  DELETE_POPUP: "Deleted pop-up",
};

/** First word of the action → past tense, for generated labels. */
const VERBS: Record<string, string> = {
  CREATE: "Created",
  ADD: "Added",
  UPDATE: "Updated",
  EDIT: "Edited",
  DELETE: "Deleted",
  REMOVE: "Removed",
  APPROVE: "Approved",
  DECLINE: "Declined",
  REVOKE: "Revoked",
  PUBLISH: "Published",
  UNPUBLISH: "Unpublished",
  SEND: "Sent",
  RESEND: "Resent",
  UPLOAD: "Uploaded",
  CANCEL: "Cancelled",
  CONFIRM: "Confirmed",
  ARCHIVE: "Archived",
  RESTORE: "Restored",
  RESET: "Reset",
  ISSUE: "Issued",
  MARK: "Marked",
  MOVE: "Moved",
  FIX: "Fixed",
  PIN: "Pinned",
  UNPIN: "Unpinned",
  GIVE: "Gave",
};

const TONE_BY_VERB: Record<string, LogTone> = {
  CREATE: "create",
  ADD: "create",
  UPLOAD: "create",
  ISSUE: "create",
  NEW: "create",
  UPDATE: "update",
  EDIT: "update",
  RESET: "update",
  MOVE: "update",
  FIX: "update",
  PIN: "update",
  UNPIN: "update",
  MARK: "update",
  GATE: "update",
  DELETE: "remove",
  REMOVE: "remove",
  REVOKE: "remove",
  DECLINE: "remove",
  CANCEL: "remove",
  ARCHIVE: "remove",
  APPROVE: "good",
  CONFIRM: "good",
  PUBLISH: "good",
  RESTORE: "good",
  GIVE: "good",
  LOGIN: "good",
  SEND: "email",
  RESEND: "email",
  EMAIL: "email",
  UNPUBLISH: "neutral",
  LOGOUT: "neutral",
};

function areaOf(action: string, entityType?: string): LogArea {
  const a = action;
  if (a === "LOGIN" || a === "LOGOUT") return "account";
  if (/LIMIT$|EMAIL_TEMPLATE|NEWSLETTER/.test(a)) return "emails";
  if (/SCANNER|GATE_/.test(a) || entityType === "scanner") return "gate";
  if (/COUPON/.test(a) || entityType === "coupon") return "coupons";
  if (/STAFF_PASS|VENDOR/.test(a) || entityType === "vendor") return "vendors";
  if (/TICKET|CHECKOUT|REFUND/.test(a) || entityType === "ticket") return "tickets";
  if (/EVENT/.test(a) || entityType === "event") return "events";
  if (/PRODUCT|ORDER/.test(a) || entityType === "product" || entityType === "order") return "shop";
  if (/GALLERY/.test(a) || entityType === "gallery" || entityType === "photo") return "gallery";
  if (/TESTIMONIAL/.test(a) || entityType === "testimonial") return "reviews";
  return "other";
}

function generatedLabel(action: string): string {
  const words = action.split("_").filter(Boolean);
  if (!words.length) return "Action";
  const verb = VERBS[words[0]];
  const rest = words.slice(verb ? 1 : 0).join(" ").toLowerCase();
  const text = verb ? `${verb} ${rest}`.trim() : rest;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export type ActionInfo = { label: string; tone: LogTone; color: string; area: LogArea };

export function actionInfo(action: string, entityType?: string): ActionInfo {
  const first = action.split("_")[0];
  const tone: LogTone = /LIMIT$/.test(action) ? "warn" : (TONE_BY_VERB[action] ?? TONE_BY_VERB[first] ?? "neutral");
  return { label: LABELS[action] ?? generatedLabel(action), tone, color: TONE_COLOR[tone], area: areaOf(action, entityType) };
}

const LAGOS = "Africa/Lagos";
const dayKey = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: LAGOS });

/** "Today", "Yesterday" or "Fri, 4 Dec 2026", in Lagos time. */
export function dayLabel(ms: number, nowMs = Date.now()): string {
  const key = dayKey(ms);
  if (key === dayKey(nowMs)) return "Today";
  if (key === dayKey(nowMs - 86_400_000)) return "Yesterday";
  return new Date(ms).toLocaleDateString("en-GB", { timeZone: LAGOS, weekday: "short", day: "numeric", month: "short", year: "numeric" });
}
export { dayKey };

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function timeAgo(ms: number, nowMs = Date.now()): string {
  const s = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}
