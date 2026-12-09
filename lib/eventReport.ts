/**
 * One event's report for the admin Tickets page (app/admin/_components/EventReport.tsx):
 *  - every ticket type split by how it was bought (online before the event, or
 *    at the door through the door QR — `soldAtGate`), plus vendor staff passes;
 *  - what each gate agent did (from the tickets' `confirmedBy`, so it survives
 *    an agent being deleted and works for past events).
 * Counts are people (a group QR for 4 counts 4). Pure — safe on client and server.
 */
import type { DanEvent, DanTicket } from "./firestore";
import { isStaffPass } from "./staffPassRules";
import { entryOverrideNote, timestampMillis } from "./entryWindow";
import { staffPassLabel } from "./staffPassRules";

export type ReportCell = { people: number; checkedIn: number; revenueKobo: number };
export type ReportRow = {
  label: string;
  kind: "tier" | "staff" | "total";
  online: ReportCell;
  /** Null for staff passes (never sold at the door) */
  door: ReportCell | null;
  total: ReportCell;
};
export type AgentRow = {
  id: string;
  name: string;
  kind: "staff" | "admin" | "unknown";
  tickets: number;
  people: number;
  overrides: number;
  firstMs: number | null;
  lastMs: number | null;
};
/** One check-in, for the scan log (newest first). */
export type ScanRow = {
  reference: string;
  name: string;
  /** The tier, or "Vendor staff · Brand" for a staff pass */
  type: string;
  kind: "tier" | "staff";
  atDoor: boolean;
  people: number;
  agentId: string;
  agentName: string;
  atMs: number | null;
  /** "Let in late by Tunde" etc. when an agent admitted it anyway */
  override: string | null;
};
export type EventReport = { rows: ReportRow[]; agents: AgentRow[]; scans: ScanRow[]; doorSales: boolean };

const cell = (): ReportCell => ({ people: 0, checkedIn: 0, revenueKobo: 0 });
const add = (c: ReportCell, t: DanTicket) => {
  const people = t.quantity ?? 1;
  c.people += people;
  if (t.status === "confirmed") c.checkedIn += people;
  c.revenueKobo += t.amount ?? 0; // a split order's payment is on the buyer's ticket only
};
const sum = (...cells: (ReportCell | null)[]): ReportCell =>
  cells.reduce<ReportCell>(
    (a, c) => (c ? { people: a.people + c.people, checkedIn: a.checkedIn + c.checkedIn, revenueKobo: a.revenueKobo + c.revenueKobo } : a),
    cell(),
  );

/** Legacy single-price tickets have no type */
export const UNTYPED_LABEL = "Standard";

/** `tickets` = the event's paid and checked-in tickets (no unfinished checkouts). */
export function buildEventReport(tickets: DanTicket[], event: Pick<DanEvent, "ticketTypes"> | null | undefined): EventReport {
  const byRef = new Map(tickets.map((t) => [t.reference, t]));
  // A guest's ticket was bought the same way as the buyer's
  const atDoor = (t: DanTicket) => (t.parentReference ? byRef.get(t.parentReference)?.soldAtGate : t.soldAtGate) === true;

  const tiers = new Map<string, { online: ReportCell; door: ReportCell }>();
  for (const name of (event?.ticketTypes ?? []).map((tt) => tt.name)) tiers.set(name, { online: cell(), door: cell() });
  const staff = cell();
  const agents = new Map<string, AgentRow>();
  const scans: ScanRow[] = [];

  for (const t of tickets) {
    if (t.status !== "paid" && t.status !== "confirmed") continue;
    if (isStaffPass(t)) add(staff, t);
    else {
      const name = t.ticketType || UNTYPED_LABEL;
      if (!tiers.has(name)) tiers.set(name, { online: cell(), door: cell() });
      add(atDoor(t) ? tiers.get(name)!.door : tiers.get(name)!.online, t);
    }

    if (t.status === "confirmed") {
      const id = t.confirmedBy?.id ?? "unknown";
      const staffPass = isStaffPass(t);
      scans.push({
        reference: t.reference,
        name: t.name,
        type: staffPass ? staffPassLabel(t.brandName) : t.ticketType || UNTYPED_LABEL,
        kind: staffPass ? "staff" : "tier",
        atDoor: !staffPass && atDoor(t),
        people: t.quantity ?? 1,
        agentId: id,
        agentName: t.confirmedBy?.name ?? "Not recorded",
        atMs: timestampMillis(t.confirmedAt),
        override: t.entryOverride ? entryOverrideNote(t.entryOverride) : null,
      });
      const a = agents.get(id) ?? {
        id,
        name: t.confirmedBy?.name ?? "Not recorded",
        kind: t.confirmedBy?.kind ?? "unknown",
        tickets: 0,
        people: 0,
        overrides: 0,
        firstMs: null,
        lastMs: null,
      };
      a.tickets += 1;
      a.people += t.quantity ?? 1;
      if (t.entryOverride) a.overrides += 1;
      const at = timestampMillis(t.confirmedAt);
      if (at !== null) {
        a.firstMs = a.firstMs === null ? at : Math.min(a.firstMs, at);
        a.lastMs = a.lastMs === null ? at : Math.max(a.lastMs, at);
      }
      agents.set(id, a);
    }
  }

  const rows: ReportRow[] = [...tiers].map(([label, c]) => ({ label, kind: "tier", online: c.online, door: c.door, total: sum(c.online, c.door) }));
  // Untyped tickets only get a row when there are some
  const shown = rows.filter((r) => r.label !== UNTYPED_LABEL || r.total.people > 0 || !event?.ticketTypes?.length);
  if (staff.people > 0) shown.push({ label: "Vendor staff passes", kind: "staff", online: staff, door: null, total: staff });
  shown.push({
    label: "Total",
    kind: "total",
    online: sum(...shown.map((r) => r.online)),
    door: sum(...shown.map((r) => r.door)),
    total: sum(...shown.map((r) => r.total)),
  });

  return {
    rows: shown,
    scans: scans.sort((a, b) => (b.atMs ?? 0) - (a.atMs ?? 0)),
    // "Not recorded" (checked in before agents were tracked) goes last
    agents: [...agents.values()].sort((a, b) => Number(a.kind === "unknown") - Number(b.kind === "unknown") || b.people - a.people || a.name.localeCompare(b.name)),
    doorSales: shown.some((r) => r.kind === "tier" && (r.door?.people ?? 0) > 0),
  };
}

/** A gate agent account (from /api/admin/scanners), to list everyone before they've scanned. */
export type RosterEntry = { id: string; name: string; kind: "staff" | "admin"; status: "code_issued" | "logged_in" | "logged_out" | "revoked" };
export type AgentWithStatus = AgentRow & { status?: RosterEntry["status"] };

/**
 * Adds every current gate agent account to the agents table, with zeros for
 * those who haven't scanned yet and each one's login status. Revoked accounts
 * only show if they scanned for this event. Admins show once they've scanned.
 */
export function withRoster(agents: AgentRow[], roster: RosterEntry[]): AgentWithStatus[] {
  const byId = new Map(roster.map((r) => [r.id, r]));
  const rows: AgentWithStatus[] = agents.map((a) => {
    const r = byId.get(a.id);
    return r?.kind === "staff" ? { ...a, status: r.status } : a;
  });
  const seen = new Set(agents.map((a) => a.id));
  for (const r of roster) {
    if (seen.has(r.id) || r.kind !== "staff" || r.status === "revoked") continue;
    rows.push({ id: r.id, name: r.name, kind: "staff", tickets: 0, people: 0, overrides: 0, firstMs: null, lastMs: null, status: r.status });
  }
  // Busiest first, then the ones yet to scan by name; "Not recorded" last
  return rows.sort(
    (a, b) => Number(a.kind === "unknown") - Number(b.kind === "unknown") || b.people - a.people || a.name.localeCompare(b.name),
  );
}
