import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeFirestore } from "./fakeFirestore";
import { checkEntry, entryClosed, entryLabel, entryWindow, formatEntryTime } from "@/lib/entryWindow";

let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
const { confirmTicketScan, getGateControls, setGateExtension } = await import("@/lib/scanners");

// 17 Dec 2026, 7:00 PM in Lagos (UTC+1) = 18:00 UTC
const EVENT_MS = Date.parse("2026-12-17T18:00:00Z");
const lagos = (hhmm: string, day = 17) => Date.parse(`2026-12-${day}T${hhmm}:00+01:00`);

describe("entryWindow (Lagos time, on the event date)", () => {
  it("places an 8 PM – 12 AM slot on the event night, ending at midnight", () => {
    const w = entryWindow(EVENT_MS, { entryStart: "20:00", entryEnd: "00:00" })!;
    expect(w.startMs).toBe(lagos("20:00"));
    expect(w.endMs).toBe(lagos("00:00", 18));
    expect(w.opensMs).toBe(w.startMs);
  });
  it("uses Lagos time, not the server's (UTC)", () => {
    // An event stored at 00:30 Lagos is still that Lagos date, though it's the previous day in UTC
    const w = entryWindow(Date.parse("2026-12-17T00:30:00+01:00"), { entryStart: "16:00", entryEnd: "20:00" })!;
    expect(w.startMs).toBe(lagos("16:00"));
  });
  it("opens early by the grace minutes", () => {
    const w = entryWindow(EVENT_MS, { entryStart: "20:00", entryEnd: "23:00" }, 15)!;
    expect(w.opensMs).toBe(lagos("19:45"));
  });
  it("moves the opening earlier and the end later by a gate extension", () => {
    const w = entryWindow(EVENT_MS, { entryStart: "20:00", entryEnd: "00:00" }, 15, { earlyMinutes: 30, lateMinutes: 60 })!;
    expect(w.startMs).toBe(lagos("20:00")); // the printed start never moves
    expect(w.opensMs).toBe(lagos("19:15")); // 15 grace + 30 extension
    expect(w.endMs).toBe(lagos("01:00", 18));
  });
  it("ignores nonsense extension minutes and caps them at 4 hours", () => {
    const w = entryWindow(EVENT_MS, { entryStart: "20:00", entryEnd: "23:00" }, 0, { earlyMinutes: -30, lateMinutes: 9999 })!;
    expect(w.opensMs).toBe(lagos("20:00"));
    expect(w.endMs).toBe(lagos("03:00", 18));
  });
  it("is null without both times", () => {
    expect(entryWindow(EVENT_MS, {})).toBeNull();
    expect(entryWindow(EVENT_MS, { entryStart: "20:00" })).toBeNull();
    expect(entryWindow(EVENT_MS, { entryStart: "25:00", entryEnd: "23:00" })).toBeNull();
  });
  it("checks early / ok / late — late from the end time on", () => {
    const w = entryWindow(EVENT_MS, { entryStart: "20:00", entryEnd: "00:00" }, 15)!;
    expect(checkEntry(lagos("16:00"), w)).toBe("early");
    expect(checkEntry(lagos("19:44"), w)).toBe("early");
    expect(checkEntry(lagos("19:45"), w)).toBe("ok");
    expect(checkEntry(lagos("23:59"), w)).toBe("ok");
    expect(checkEntry(lagos("00:00", 18), w)).toBe("late");
  });
  it("formats times in 12-hour clock", () => {
    expect(formatEntryTime("20:00")).toBe("8:00 PM");
    expect(formatEntryTime("00:00")).toBe("12:00 AM");
    expect(formatEntryTime("12:30")).toBe("12:30 PM");
    expect(entryLabel({ entryStart: "16:00", entryEnd: "20:00" })).toBe("4:00 PM – 8:00 PM");
    expect(entryLabel({ entryStart: "16:00" })).toBeNull();
  });
});

describe("gate scan with tier entry windows", () => {
  const staff = { id: "s1", name: "Tunde", kind: "staff" as const };
  const seed = (event: Record<string, unknown> = {}) => {
    fake = createFakeFirestore({
      "events/ev": {
        title: "DAN",
        date: { seconds: EVENT_MS / 1000 },
        ticketTypes: [
          { name: "Night Market Pass", price: 14500, entryStart: "16:00", entryEnd: "20:00" },
          { name: "After Dark", price: 17000, entryStart: "20:00", entryEnd: "00:00" },
          { name: "VIP", price: 50000 },
        ],
        ...event,
      },
      "tickets/LATE8": { eventId: "ev", name: "Ada", eventTitle: "DAN", quantity: 1, status: "paid", ticketType: "After Dark" },
      "tickets/EARLY4": { eventId: "ev", name: "Bo", eventTitle: "DAN", quantity: 1, status: "paid", ticketType: "Night Market Pass" },
      "tickets/VIP1": { eventId: "ev", name: "Cy", eventTitle: "DAN", quantity: 1, status: "paid", ticketType: "VIP" },
    });
  };
  beforeEach(() => seed());

  it("refuses an 8–12 ticket at 4 PM, without using it up", async () => {
    const res = await confirmTicketScan("LATE8", staff, undefined, { now: lagos("16:00") });
    expect(res).toMatchObject({ result: "too_early", entry: { label: "8:00 PM – 12:00 AM", startMs: lagos("20:00") }, canOverride: false });
    expect(fake.store.get("tickets/LATE8")!.status).toBe("paid");
    // …and admits it once the slot opens
    expect(await confirmTicketScan("LATE8", staff, undefined, { now: lagos("20:05") })).toMatchObject({ result: "confirmed" });
  });

  it("blocks late entry from the end time", async () => {
    expect(await confirmTicketScan("EARLY4", staff, undefined, { now: lagos("20:00") })).toMatchObject({ result: "too_late" });
  });

  it("lets early arrivals in within the grace minutes", async () => {
    seed({ entryGraceMinutes: 15 });
    expect(await confirmTicketScan("LATE8", staff, undefined, { now: lagos("19:50") })).toMatchObject({ result: "confirmed" });
  });

  it("ignores an override from a scanner without override", async () => {
    expect(await confirmTicketScan("LATE8", staff, undefined, { now: lagos("16:00"), override: true })).toMatchObject({ result: "too_early", canOverride: false });
    expect(fake.store.get("tickets/LATE8")!.status).toBe("paid");
  });

  it("admits on override for the override holder, and records who and why", async () => {
    const refused = await confirmTicketScan("LATE8", staff, undefined, { now: lagos("16:00"), canOverride: true });
    expect(refused).toMatchObject({ result: "too_early", canOverride: true });
    const res = await confirmTicketScan("LATE8", staff, undefined, { now: lagos("16:00"), override: true, canOverride: true });
    expect(res).toMatchObject({ result: "confirmed", overridden: "early" });
    expect(fake.store.get("tickets/LATE8")).toMatchObject({ status: "confirmed", entryOverride: { reason: "early", by: "Tunde", at: lagos("16:00") } });
  });

  it("tiers without entry times admit any time", async () => {
    expect(await confirmTicketScan("VIP1", staff, undefined, { now: lagos("03:00") })).toMatchObject({ result: "confirmed" });
  });

  it("doesn't count a refused scan in a split order's progress", async () => {
    fake.store.set("tickets/ORD", { eventId: "ev", name: "Ada", eventTitle: "DAN", quantity: 1, status: "paid", ticketType: "After Dark", guestReferences: ["ORD-2"] });
    fake.store.set("tickets/ORD-2", { eventId: "ev", name: "Bo", eventTitle: "DAN", quantity: 1, status: "paid", ticketType: "After Dark", parentReference: "ORD" });
    expect(await confirmTicketScan("ORD-2", staff, undefined, { now: lagos("16:00") })).toMatchObject({ result: "too_early", order: { scanned: 0, total: 2 } });
  });
});

describe("gate scan only on the ticket's own event day", () => {
  const staff = { id: "s1", name: "Tunde", kind: "staff" as const };
  const ED1_MS = Date.parse("2025-12-14T18:00:00Z");
  const ED3_MS = Date.parse("2027-04-10T18:00:00Z");
  beforeEach(() => {
    fake = createFakeFirestore({
      "events/ev1": { title: "Edition 1", date: { seconds: ED1_MS / 1000 } },
      "events/ev2": { title: "Edition 2", date: { seconds: EVENT_MS / 1000 }, ticketTypes: [{ name: "VIP", price: 50000 }] },
      "events/ev3": { title: "Edition 3", date: { seconds: ED3_MS / 1000 } },
      "tickets/OLD1": { eventId: "ev1", name: "Ada", eventTitle: "Edition 1", quantity: 2, status: "paid", ticketType: "Regular" },
      "tickets/GONE1": { eventId: "deleted", name: "Bo", eventTitle: "TEST – Gate rehearsal", quantity: 1, status: "paid" },
      "tickets/STAFF1": { eventId: "ev1", name: "Cy", eventTitle: "Edition 1", quantity: 1, status: "paid", kind: "vendor_staff", brandName: "Suya Co" },
      "tickets/NEXT1": { eventId: "ev3", name: "Ed", eventTitle: "Edition 3", quantity: 1, status: "paid" },
      "tickets/NOW1": { eventId: "ev2", name: "Di", eventTitle: "Edition 2", quantity: 1, status: "paid", ticketType: "VIP" },
    });
  });
  const tonight = lagos("21:00");

  it("refuses over, later and deleted events, staff passes included, without using them up", async () => {
    const cases: [string, string, number | null][] = [["OLD1", "over", ED1_MS], ["STAFF1", "over", ED1_MS], ["NEXT1", "upcoming", ED3_MS], ["GONE1", "missing", null]];
    for (const [ref, issue, eventDateMs] of cases) {
      expect(await confirmTicketScan(ref, staff, undefined, { now: tonight })).toMatchObject({ result: "wrong_event", issue, eventDateMs, canOverride: false });
      expect(fake.store.get(`tickets/${ref}`)!.status).toBe("paid");
    }
  });

  it("admits a ticket from midnight on its event date until 6 AM the next morning", async () => {
    expect(await confirmTicketScan("NOW1", staff, undefined, { now: lagos("00:00") })).toMatchObject({ result: "confirmed" });
    fake.store.set("tickets/NOW1", { ...fake.store.get("tickets/NOW1"), status: "paid" });
    // Event on the 17th: still fine at 5:59 AM on the 18th
    expect(await confirmTicketScan("NOW1", staff, undefined, { now: lagos("05:59", 18) })).toMatchObject({ result: "confirmed" });
  });

  it("refuses the day before and from 6 AM the next morning", async () => {
    expect(await confirmTicketScan("NOW1", staff, undefined, { now: lagos("23:59", 16) })).toMatchObject({ result: "wrong_event", issue: "upcoming" });
    expect(await confirmTicketScan("NOW1", staff, undefined, { now: lagos("06:00", 18) })).toMatchObject({ result: "wrong_event", issue: "over" });
  });

  it("ignores an override from a scanner without override", async () => {
    expect(await confirmTicketScan("OLD1", staff, undefined, { now: tonight, override: true })).toMatchObject({ result: "wrong_event" });
    expect(fake.store.get("tickets/OLD1")!.status).toBe("paid");
  });

  it("lets the override holder admit it and records why", async () => {
    const res = await confirmTicketScan("OLD1", staff, undefined, { now: tonight, override: true, canOverride: true });
    expect(res).toMatchObject({ result: "confirmed", overridden: "wrong_event" });
    expect(fake.store.get("tickets/OLD1")).toMatchObject({
      status: "confirmed",
      entryOverride: { reason: "wrong_event", by: "Tunde", at: tonight, issue: "over" },
    });
  });
});

describe("gate entry extensions (override holders)", () => {
  const staff = { id: "s1", name: "Tunde", kind: "staff" as const };
  beforeEach(() => {
    fake = createFakeFirestore({
      "events/ev": {
        title: "DAN",
        status: "active",
        date: { seconds: EVENT_MS / 1000 },
        ticketTypes: [
          { name: "Night Market Pass", price: 14500, entryStart: "16:00", entryEnd: "20:00" },
          { name: "After Dark", price: 17000, entryStart: "20:00", entryEnd: "00:00" },
          { name: "VIP", price: 50000 },
        ],
      },
      "tickets/LATE8": { eventId: "ev", name: "Ada", eventTitle: "DAN", quantity: 1, status: "paid", ticketType: "After Dark" },
      "tickets/EARLY4": { eventId: "ev", name: "Bo", eventTitle: "DAN", quantity: 1, status: "paid", ticketType: "Night Market Pass" },
    });
  });

  it("lets everyone with that tier in earlier, and nobody else", async () => {
    const res = await setGateExtension("ev", "After Dark", { earlyMinutes: 30, lateMinutes: 0 }, { name: "Tunde" });
    expect(res).toMatchObject({ tiers: [{ name: "Night Market Pass", earlyMinutes: 0 }, { name: "After Dark", earlyMinutes: 30, opensMs: lagos("19:30"), by: "Tunde" }] });
    expect(await confirmTicketScan("LATE8", staff, undefined, { now: lagos("19:25") })).toMatchObject({ result: "too_early" });
    expect(await confirmTicketScan("LATE8", staff, undefined, { now: lagos("19:35") })).toMatchObject({ result: "confirmed" });
    // Night Market Pass still closes at 8 PM
    expect(await confirmTicketScan("EARLY4", staff, undefined, { now: lagos("20:05") })).toMatchObject({ result: "too_late" });
  });

  it("keeps a tier open later, and is logged", async () => {
    await setGateExtension("ev", "Night Market Pass", { earlyMinutes: 0, lateMinutes: 15 }, { name: "Muiz", email: "m@x.com" });
    expect(await confirmTicketScan("EARLY4", staff, undefined, { now: lagos("20:10") })).toMatchObject({ result: "confirmed" });
    const log = [...fake.store.entries()].find(([p]) => p.startsWith("admin_logs/"))![1];
    expect(log).toMatchObject({ action: "GATE_ENTRY_EXTENSION", adminName: "Muiz", adminEmail: "m@x.com", entityId: "ev" });
    expect(log.details).toContain("closes 15 min later");
  });

  it("all tiers back to printed times with 0 and 0", async () => {
    await setGateExtension("ev", "all", { earlyMinutes: 30, lateMinutes: 30 }, { name: "Tunde" });
    expect(Object.keys(fake.store.get("events/ev")!.gateExtensions as object)).toEqual(["Night Market Pass", "After Dark"]);
    await setGateExtension("ev", "all", { earlyMinutes: 0, lateMinutes: 0 }, { name: "Tunde" });
    expect(fake.store.get("events/ev")!.gateExtensions).toEqual({});
  });

  it("refuses tiers without entry times and unknown events", async () => {
    expect(await setGateExtension("ev", "VIP", { earlyMinutes: 15, lateMinutes: 0 }, { name: "Tunde" })).toBe("no_tier");
    expect(await setGateExtension("nope", "After Dark", { earlyMinutes: 15, lateMinutes: 0 }, { name: "Tunde" })).toBe("not_found");
  });

  it("shows the next event's tiers with entry times", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(lagos("15:00"));
    try {
      const c = await getGateControls();
      expect(c).toMatchObject({ eventId: "ev", eventTitle: "DAN", graceMinutes: 0 });
      expect(c!.tiers.map((t) => t.name)).toEqual(["Night Market Pass", "After Dark"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("entryClosed", () => {
  // 17 Dec 2026, 18:00 Lagos (17:00 UTC)
  const event = { date: { seconds: Date.UTC(2026, 11, 17, 17, 0) / 1000 } };
  const tier = { name: "Night Market Pass", entryStart: "16:00", entryEnd: "18:00" };
  const at = (h: number, m = 0) => Date.UTC(2026, 11, 17, h - 1, m); // Lagos hour → UTC ms

  it("is false before the end time and true from it", () => {
    expect(entryClosed(event, tier, at(17, 59))).toBe(false);
    expect(entryClosed(event, tier, at(18))).toBe(true);
  });
  it("counts late minutes given at the gate", () => {
    const extended = { ...event, gateExtensions: { "Night Market Pass": { lateMinutes: 30 } } };
    expect(entryClosed(extended, tier, at(18, 15))).toBe(false);
    expect(entryClosed(extended, tier, at(18, 30))).toBe(true);
  });
  it("handles windows past midnight and tiers without entry times", () => {
    const late = { name: "After Dark", entryStart: "20:00", entryEnd: "00:00" };
    expect(entryClosed(event, late, at(23, 59))).toBe(false);
    expect(entryClosed(event, late, Date.UTC(2026, 11, 17, 23, 0))).toBe(true);
    expect(entryClosed(event, { name: "VIP" }, at(23))).toBe(false);
  });
});
