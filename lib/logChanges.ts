/**
 * Before → after values for the activity log. Admin pages pass the old and
 * new version of what they changed; only fields that differ are kept, as
 * readable text (₦ amounts, Lagos dates, Yes/No, one list item per line).
 * Shown in the activity log's side panel (app/admin/logs).
 */
import { entryLabel, timestampMillis } from "./entryWindow";

export type LogChange = { field: string; before: string | null; after: string | null };

type Formatter = (v: unknown) => string | null;
const MAX_LEN = 1500; // per value, so one log entry stays small

const clip = (s: string | null) => (s && s.length > MAX_LEN ? `${s.slice(0, MAX_LEN)}…` : s);

export const fmt = {
  text: ((v) => (v == null || v === "" ? null : String(v).trim() || null)) as Formatter,
  money: ((v) => (typeof v === "number" && Number.isFinite(v) ? `₦${v.toLocaleString("en-NG")}` : null)) as Formatter,
  number: ((v) => (typeof v === "number" && Number.isFinite(v) ? v.toLocaleString("en-NG") : null)) as Formatter,
  yesNo: ((v) => (v ? "Yes" : "No")) as Formatter,
  percent: ((v) => (typeof v === "number" ? `${v}%` : null)) as Formatter,
  date: ((v) => {
    const ms = typeof v === "number" ? v : timestampMillis(v);
    if (ms == null) return null;
    return new Date(ms).toLocaleString("en-GB", {
      timeZone: "Africa/Lagos",
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
  }) as Formatter,
  lines: ((v) => (Array.isArray(v) && v.length ? v.map((x) => auto(x) ?? "").filter(Boolean).join("\n") || null : null)) as Formatter,
};

/** Best guess for a value with no formatter. */
export function auto(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") return Number.isFinite(v) ? v.toLocaleString("en-NG") : null;
  if (typeof v === "string") return v.trim() || null;
  if (Array.isArray(v)) return fmt.lines(v);
  const ms = timestampMillis(v);
  if (ms != null) return fmt.date(ms);
  if (typeof v === "object") {
    const parts = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x != null && x !== "")
      .map(([k, x]) => `${k}: ${auto(x)}`);
    return parts.length ? parts.join(", ") : null;
  }
  return String(v);
}

export type FieldSpec<T> = {
  label: string;
  get: (o: T) => unknown;
  format?: Formatter;
};

/** The fields whose readable value differs between `before` and `after`. */
export function diffChanges<T>(before: T | null | undefined, after: T, specs: FieldSpec<T>[]): LogChange[] {
  const out: LogChange[] = [];
  for (const s of specs) {
    const f = s.format ?? auto;
    const b = clip(before ? f(s.get(before)) : null);
    const a = clip(f(s.get(after)));
    if (b !== a) out.push({ field: s.label, before: b, after: a });
  }
  return out;
}

/** "Price" for "price", "Brand name" for "brandName". */
export function fieldLabel(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Every key of `after` (a form, or a partial update) compared with `before`. */
export function diffObjects(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown>,
  opts: { labels?: Record<string, string>; formats?: Record<string, Formatter>; skip?: string[] } = {},
): LogChange[] {
  const specs: FieldSpec<Record<string, unknown>>[] = Object.keys(after)
    .filter((k) => !opts.skip?.includes(k))
    .map((k) => ({ label: opts.labels?.[k] ?? fieldLabel(k), get: (o) => o[k], format: opts.formats?.[k] }));
  return diffChanges(before ?? null, after, specs);
}

/* ── Events ──────────────────────────────────────────────────────────── */

type TierLike = { name: string; price: number; limit?: number; description?: string; entryStart?: string; entryEnd?: string; gatePrice?: number };
type SponsorLike = { name: string; logoUrl?: string; logoBg?: string; logoScale?: number };
type EventLike = {
  title?: string;
  edition?: string;
  date?: unknown;
  venue?: string;
  venueAddress?: string;
  venueLocation?: { lat: number; lng: number } | null;
  description?: string;
  status?: string;
  isPast?: boolean;
  hidden?: boolean;
  ticketPrice?: number;
  totalTickets?: number;
  imageUrl?: string;
  highlights?: string[];
  ticketTypes?: TierLike[];
  sponsors?: SponsorLike[];
  minAge?: number | null;
  maxAge?: number | null;
  entryGraceMinutes?: number | null;
  externalTicketUrl?: string;
  gateSalesOpen?: boolean;
};

function tierText(t: TierLike): string {
  const bits = [`₦${t.price.toLocaleString("en-NG")}`];
  if (t.limit != null) bits.push(`limit ${t.limit}`);
  const entry = entryLabel(t);
  if (entry) bits.push(`entry ${entry}`);
  if (t.gatePrice) bits.push(`door ₦${t.gatePrice.toLocaleString("en-NG")}`);
  if (t.description?.trim()) bits.push(t.description.trim().replace(/\n+/g, ", "));
  return bits.join(" · ");
}

function sponsorText(s: SponsorLike): string {
  const extras = [s.logoBg === "light" ? "light tile" : null, s.logoScale && s.logoScale !== 100 ? `size ${s.logoScale}%` : null].filter(Boolean);
  return `${s.name || "(no name)"}${extras.length ? ` (${extras.join(", ")})` : ""}`;
}

function ageText(e: EventLike): string | null {
  if (e.minAge == null && e.maxAge == null) return null;
  if (e.minAge != null && e.maxAge != null) return `${e.minAge}–${e.maxAge}`;
  return e.minAge != null ? `${e.minAge}+` : `Up to ${e.maxAge}`;
}

/** Changes between two versions of an event, one line per ticket type. */
export function eventChanges(before: EventLike | null | undefined, after: EventLike): LogChange[] {
  const changes = diffChanges<EventLike>(before, after, [
    { label: "Title", get: (e) => e.title },
    { label: "Edition", get: (e) => e.edition },
    { label: "Date & time", get: (e) => e.date, format: fmt.date },
    { label: "Venue", get: (e) => e.venue },
    { label: "Venue address", get: (e) => e.venueAddress },
    { label: "Venue map", get: (e) => (e.venueLocation ? `${e.venueLocation.lat}, ${e.venueLocation.lng}` : null) },
    { label: "Description", get: (e) => e.description },
    { label: "Status", get: (e) => e.status },
    { label: "Past", get: (e) => e.isPast, format: fmt.yesNo },
    { label: "Hidden test event", get: (e) => e.hidden === true, format: fmt.yesNo },
    { label: "Base price", get: (e) => e.ticketPrice, format: fmt.money },
    { label: "Capacity", get: (e) => e.totalTickets, format: fmt.number },
    { label: "Cover image", get: (e) => e.imageUrl },
    { label: "Highlights", get: (e) => e.highlights, format: fmt.lines },
    { label: "Sponsors", get: (e) => (e.sponsors ?? []).map(sponsorText), format: fmt.lines },
    { label: "Age limit", get: ageText },
    { label: "Early entry grace (minutes)", get: (e) => e.entryGraceMinutes, format: fmt.number },
    { label: "External ticket link", get: (e) => e.externalTicketUrl },
  ]);
  // Ticket types, matched by name
  const old = new Map((before?.ticketTypes ?? []).map((t) => [t.name, tierText(t)]));
  const now = new Map((after.ticketTypes ?? []).map((t) => [t.name, tierText(t)]));
  for (const name of new Set([...old.keys(), ...now.keys()])) {
    const b = old.get(name) ?? null;
    const a = now.get(name) ?? null;
    if (b !== a) changes.push({ field: `Ticket type: ${name}`, before: b, after: a });
  }
  return changes;
}

/** True for values the log panel can show as a picture. */
export const looksLikeImage = (v: string | null) =>
  !!v && /^https:\/\/\S+$/.test(v) && /(firebasestorage\.googleapis\.com|\.(png|jpe?g|webp|gif|svg)(\?|$))/i.test(v);
