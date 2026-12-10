/**
 * Gate reports: a ticket agent flags a problem at the gate (a lost phone, a
 * fake ticket, trouble) and admins answer in a chat (Admin → Tickets → Gate
 * Reports). Shared by the agent's scanner, the admin page and the server
 * (lib/gateReports.ts). Pure: no database, safe in the browser.
 */

export const REPORT_TYPES = [
  { key: "lost_phone", label: "Lost or stolen phone", hint: "Whose phone is missing? An admin can cut off its login.", urgent: true },
  { key: "need_admin", label: "Need an admin now", hint: "An admin is needed at the gate.", urgent: true },
  { key: "safety", label: "Safety or emergency", hint: "Fight, injury, crush at the gate, anything unsafe.", urgent: true },
  { key: "ticket_problem", label: "Problem with a ticket", hint: "Fake ticket, already scanned, payment disputed, wrong day.", urgent: false },
  { key: "guest_trouble", label: "Difficult guest", hint: "Someone arguing, refusing to leave, or pushing in.", urgent: false },
  { key: "scanner_problem", label: "Scanner or network down", hint: "The camera, the site or the internet isn't working.", urgent: false },
  { key: "other", label: "Something else", hint: "Anything else the admins should know.", urgent: false },
] as const;

export type ReportType = (typeof REPORT_TYPES)[number]["key"];
export type ReportTypeInfo = (typeof REPORT_TYPES)[number];

export const reportTypeInfo = (type: string): ReportTypeInfo =>
  REPORT_TYPES.find((t) => t.key === type) ?? REPORT_TYPES[REPORT_TYPES.length - 1];

export const parseReportType = (v: unknown): ReportType | null =>
  typeof v === "string" && REPORT_TYPES.some((t) => t.key === v) ? (v as ReportType) : null;

export type ReportMessage = {
  id: string;
  from: "agent" | "admin";
  /** Who wrote it: the agent's or the admin's name */
  name: string;
  text: string;
  /** Epoch ms */
  at: number;
};

export type GateReport = {
  id: string;
  type: ReportType;
  /** open = needs attention; resolved = dealt with (the admin page's "Resolved" filter) */
  status: "open" | "resolved";
  /** The agent (or admin) who reported it */
  scannerId: string;
  scannerName: string;
  /** The event on at the gate when it was sent, if any */
  eventId?: string;
  eventTitle?: string;
  ticketReference?: string;
  /** Admin list only: the name on that ticket, looked up when the list loads */
  ticketHolder?: string;
  /** Lost phone: whose */
  phoneOf?: { id: string; name: string };
  messages: ReportMessage[];
  createdAt: number;
  updatedAt: number;
  /** The agent wrote something admins haven't opened */
  adminUnread: boolean;
  /** An admin answered and the agent hasn't seen it */
  agentUnread: boolean;
  /** When an admin last opened it (the agent sees "Seen") */
  adminSeenAt?: number;
  /** When the agent last saw the admins' answers (admins see "Seen") */
  agentSeenAt?: number;
  resolvedBy?: string;
  resolvedAt?: number;
};

/** One-tap answers for admins, so the agent hears back in seconds. */
export const QUICK_REPLIES = ["Seen, thanks", "On my way", "Don't let them in", "Let them in", "Send them to me", "Call me"] as const;

export const MAX_MESSAGE_LENGTH = 1000;
/** A thread stops taking messages past this; start a new report. */
export const MAX_MESSAGES = 200;

/** Trimmed, length-capped text; null if empty. */
export function cleanText(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+\n/g, "\n").trim().slice(0, MAX_MESSAGE_LENGTH);
  return t || null;
}

/** What the first message says when the agent sent the report without words. */
export function defaultReportText(type: ReportType, phoneOf?: { name: string } | null): string {
  switch (type) {
    case "lost_phone":
      return phoneOf ? `${phoneOf.name}'s phone is missing.` : "A gate phone is missing.";
    case "need_admin":
      return "Please come to the gate.";
    case "safety":
      return "There's a safety problem at the gate.";
    case "ticket_problem":
      return "There's a problem with a ticket.";
    case "guest_trouble":
      return "A guest is causing trouble at the gate.";
    case "scanner_problem":
      return "The scanner isn't working.";
    default:
      return "Please check the gate.";
  }
}

/** "TO" for "Tunde Okafor", "T" for "Tunde". */
export const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase())
    .join("") || "?";
