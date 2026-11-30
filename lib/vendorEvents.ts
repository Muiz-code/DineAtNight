/**
 * Matching vendors' event names to the real events (Admin → Vendors →
 * "Fix event names").
 *
 * A vendor stores the event it applied for as a title string. Titles typed by
 * hand (the apply form had a free-text box when no event was open) or left
 * behind by a renamed event don't match any real event, so exports showed
 * many "events". A name can also match a real event but still be wrong: a
 * vendor who applied in October 2026 and typed "Dine at Night" matches the
 * December 2025 event of that name, which had already happened. These pure
 * helpers group both kinds, suggest the real event for each, and work out each
 * vendor's corrected list. The admin reviews the suggestions before saving.
 *
 * Re-applications: the public apply form can't search existing vendor records
 * (security rules), so a re-application is saved as a new record instead of
 * being merged (reapplyCount stays 0). Returning vendors are therefore found
 * by matching brand name / email across records — see returningVendorIds.
 */
import type { DanVendor } from "@/lib/firestore";
import { NO_EVENT, eventKey } from "@/lib/vendorExport";

export type RealEvent = { title: string; dateMs: number };

/** Choice for a group: a real event title, "byDate", "remove" or "keep". */
export type EventFixChoice =
  | { kind: "event"; title: string }
  | { kind: "byDate" }
  | { kind: "remove" }
  | { kind: "keep" };

export type EventFixGroup = {
  /**
   * eventKey of the typed name; NO_EVENT for vendors with no event; or
   * "<key>@after><target key>" for a name that matches an event the vendor
   * registered after (split by the event their registration date points to)
   */
  key: string;
  /** "unmatched" = no such event; "after" = the event had already happened when they applied */
  reason: "unmatched" | "after" | "none";
  /** For "after": the event the name matches */
  matchedEvent?: RealEvent;
  /** How it was typed (most common first); empty for NO_EVENT */
  spellings: string[];
  vendors: DanVendor[];
  suggested: EventFixChoice;
};

const ms = (t?: { seconds: number } | null) => (t?.seconds ?? 0) * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Approved with no review time = added by an admin with "Add Vendor" (public
 * applications get a review time when approved). Their event was picked from
 * the list, so it's trusted even if the record was created after the event.
 */
function addedByAdmin(v: DanVendor): boolean {
  return v.status === "approved" && !v.reviewedAt;
}

/**
 * Which fix group one of a vendor's event names belongs to, or null if it's
 * fine (matches a real event they applied before).
 */
function groupKeyFor(v: DanVendor, name: string, events: RealEvent[]): string | null {
  const k = eventKey(name);
  if (!k) return null;
  const match = events.find((e) => eventKey(e.title) === k);
  if (!match) return k;
  // Applied (a day or more) after the event had taken place → probably meant the next one
  if (!addedByAdmin(v) && ms(v.submittedAt) > match.dateMs + DAY_MS) {
    const target = eventByRegistration(v, events);
    if (target && eventKey(target) !== k) return `${k}@after>${eventKey(target)}`;
  }
  return null;
}

/** "Edition 2", "2nd edition", "Dine at Night 3" → 2 / 3. Years (2026) are ignored. */
export function editionNumber(title: string): number | null {
  const nums = [...title.matchAll(/(?<!\d)(\d{1,2})(?:st|nd|rd|th)?(?!\d)/gi)].map((m) => Number(m[1]));
  const unique = [...new Set(nums)];
  return unique.length === 1 ? unique[0] : null;
}

/** The event a vendor most likely applied for: the first one on/after they registered, else the latest. */
export function eventByRegistration(v: DanVendor, events: RealEvent[]): string | null {
  if (!events.length) return null;
  const sorted = [...events].sort((a, b) => a.dateMs - b.dateMs);
  const t = ms(v.submittedAt);
  return (sorted.find((e) => e.dateMs >= t) ?? sorted[sorted.length - 1]).title;
}

function suggest(spellings: string[], vendors: DanVendor[], events: RealEvent[]): EventFixChoice {
  if (!events.length) return { kind: "keep" };
  // A number in the typed name ("Dine at Night 2", "2nd Edition") that only one real event shares
  const n = spellings.length ? editionNumber(spellings[0]) : null;
  if (n !== null) {
    const hits = events.filter((e) => editionNumber(e.title) === n);
    if (hits.length === 1) return { kind: "event", title: hits[0].title };
  }
  // Otherwise by when they registered; one event for all of them if they agree
  const picks = new Set(vendors.map((v) => eventByRegistration(v, events)));
  return picks.size === 1 ? { kind: "event", title: [...picks][0]! } : { kind: "byDate" };
}

/** Vendors whose event names need checking, grouped by name. */
export function eventFixGroups(vendors: DanVendor[], events: RealEvent[]): EventFixGroup[] {
  const groups = new Map<string, { spellings: Map<string, number>; vendors: DanVendor[] }>();
  const add = (key: string, v: DanVendor, spelling?: string) => {
    const g = groups.get(key) ?? { spellings: new Map<string, number>(), vendors: [] as DanVendor[] };
    if (!g.vendors.includes(v)) g.vendors.push(v);
    if (spelling) g.spellings.set(spelling, (g.spellings.get(spelling) ?? 0) + 1);
    groups.set(key, g);
  };
  for (const v of vendors) {
    const names = (v.events ?? []).map((e) => e.trim()).filter((e) => eventKey(e));
    if (!names.length) add(NO_EVENT, v);
    for (const name of names) {
      const gk = groupKeyFor(v, name, events);
      if (gk) add(gk, v, name);
    }
  }
  return [...groups.entries()]
    .map(([key, g]): EventFixGroup => {
      const spellings = [...g.spellings.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s);
      if (key === NO_EVENT) {
        return { key, reason: "none", spellings, vendors: g.vendors, suggested: suggest(spellings, g.vendors, events) };
      }
      if (key.includes("@after>")) {
        const matchedEvent = events.find((e) => eventKey(e.title) === key.split("@after>")[0]);
        const target = events.find((e) => eventKey(e.title) === key.split("@after>")[1]);
        return {
          key,
          reason: "after",
          matchedEvent,
          spellings,
          vendors: g.vendors,
          suggested: target ? { kind: "event", title: target.title } : { kind: "keep" },
        };
      }
      return { key, reason: "unmatched", spellings, vendors: g.vendors, suggested: suggest(spellings, g.vendors, events) };
    })
    .sort((a, b) => (a.key === NO_EVENT ? 1 : b.key === NO_EVENT ? -1 : b.vendors.length - a.vendors.length));
}

/**
 * A vendor's event list after applying the choices (keyed by group key).
 * Returns null when nothing changes.
 */
export function fixedVendorEvents(
  v: DanVendor,
  choices: Record<string, EventFixChoice | undefined>,
  events: RealEvent[],
): string[] | null {
  const resolve = (c: EventFixChoice | undefined): string | null | undefined => {
    if (!c || c.kind === "keep") return undefined;
    if (c.kind === "remove") return null;
    if (c.kind === "byDate") return eventByRegistration(v, events) ?? undefined;
    return c.title;
  };
  const before = (v.events ?? []).map((e) => e.trim()).filter((e) => eventKey(e));
  let after: string[];
  if (!before.length) {
    const t = resolve(choices[NO_EVENT]);
    if (!t) return null;
    after = [t];
  } else {
    after = [];
    for (const name of before) {
      const gk = groupKeyFor(v, name, events);
      const t = gk ? resolve(choices[gk]) : undefined;
      if (t === null) continue; // removed
      after.push(t === undefined ? name : t);
    }
  }
  // One entry per event
  const seen = new Set<string>();
  after = after.filter((e) => (seen.has(eventKey(e)) ? false : (seen.add(eventKey(e)), true)));
  const same = after.length === (v.events ?? []).length && after.every((e, i) => e === v.events![i]);
  return same ? null : after;
}

/** For a preview: how many vendors in a group end up at each event. */
export function fixOutcome(
  group: EventFixGroup,
  choice: EventFixChoice,
  events: RealEvent[],
): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const v of group.vendors) {
    let label: string;
    if (choice.kind === "keep") label = "Unchanged";
    else if (choice.kind === "remove") label = "No event";
    else if (choice.kind === "byDate") label = eventByRegistration(v, events) ?? "Unchanged";
    else label = choice.title;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
}

const brandKey = (v: DanVendor) => (v.brandName ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const emailKey = (v: DanVendor) => (v.email ?? "").trim().toLowerCase();

/**
 * Records of vendors who applied before: an older record has the same brand
 * name (ignoring case, spaces and punctuation) or the same email.
 */
export function returningVendorIds(vendors: DanVendor[]): Set<string> {
  const firstSeen = new Map<string, number>(); // brand/email → earliest registration
  const note = (k: string, t: number) => {
    if (k && (!firstSeen.has(k) || t < firstSeen.get(k)!)) firstSeen.set(k, t);
  };
  for (const v of vendors) {
    note("b:" + brandKey(v), ms(v.submittedAt));
    note("e:" + emailKey(v), ms(v.submittedAt));
  }
  const out = new Set<string>();
  for (const v of vendors) {
    const t = ms(v.submittedAt);
    const earlier = (k: string) => k.length > 2 && (firstSeen.get(k) ?? Infinity) < t;
    if (v.id && (earlier("b:" + brandKey(v)) || earlier("e:" + emailKey(v)))) out.add(v.id);
  }
  return out;
}

/**
 * A vendor who applied before: an older record of theirs exists (see
 * returningVendorIds), their record was merged on re-applying, or they're
 * also tagged with another event.
 */
export function isReturningVendor(v: DanVendor, forEventKey: string, returningIds?: Set<string>): boolean {
  if (v.id && returningIds?.has(v.id)) return true;
  if ((v.reapplyCount ?? 0) > 0) return true;
  return (v.events ?? []).some((e) => {
    const k = eventKey(e);
    return k !== "" && k !== forEventKey;
  });
}

export type EventVendorSummary = {
  total: number;
  approved: number;
  approvedNew: number;
  approvedReturning: number;
  pending: number;
  pendingReturning: number;
  declined: number;
};

/** Counts for one event (Admin → Vendors, when an event is picked). */
export function eventVendorSummary(
  vendors: DanVendor[],
  forEventKey: string,
  returningIds?: Set<string>,
): EventVendorSummary {
  const s: EventVendorSummary = { total: 0, approved: 0, approvedNew: 0, approvedReturning: 0, pending: 0, pendingReturning: 0, declined: 0 };
  for (const v of vendors) {
    const keys = (v.events ?? []).map(eventKey).filter(Boolean);
    const inEvent = forEventKey === NO_EVENT ? keys.length === 0 : keys.includes(forEventKey);
    if (!inEvent) continue;
    s.total++;
    const returning = isReturningVendor(v, forEventKey, returningIds);
    if (v.status === "approved") {
      s.approved++;
      if (returning) s.approvedReturning++;
      else s.approvedNew++;
    } else if (v.status === "pending") {
      s.pending++;
      if (returning) s.pendingReturning++;
    } else {
      s.declined++;
    }
  }
  return s;
}
