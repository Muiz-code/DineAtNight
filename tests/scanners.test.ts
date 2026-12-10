import { beforeEach, describe, expect, it, vi } from "vitest";
import { FieldValue } from "firebase-admin/firestore";
import { createFakeFirestore } from "./fakeFirestore";

let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));

const {
  createScanner,
  redeemCode,
  createScannerSessionValue,
  parseScannerSessionValue,
  getScannerFromCookie,
  endScannerSession,
  issueNewCode,
  revokeScanner,
  deleteScanner,
  requestNewCode,
  listScanners,
  setScannerOverride,
  confirmTicketScan,
  acceptGateRules,
  generateCode,
  normalizeCode,
} = await import("@/lib/scanners");

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "unit-test-secret");
  fake = createFakeFirestore({
    // Tickets are only admitted on their event's day: this one started an hour ago
    "events/ev2": { title: "DAN 2026", date: { seconds: Math.floor(Date.now() / 1000) - 3600 } },
    "tickets/PAID1": { name: "Ada", eventId: "ev2", eventTitle: "DAN 2026", quantity: 3, status: "paid", email: "a@x.com" },
    "tickets/PEND1": { name: "Bo", eventTitle: "DAN 2026", quantity: 1, status: "pending" },
  });
});

/** Logs a new scanner in and returns its cookie value. */
async function loggedInScanner(name = "Tunde") {
  const { id, code } = await createScanner(name, "Admin");
  const session = await redeemCode(code);
  return { id, code, cookie: await createScannerSessionValue(session!.scannerId, session!.sessionId) };
}

describe("one-time codes", () => {
  it("generates readable XXXX-XXXX codes without look-alike characters", () => {
    for (let i = 0; i < 50; i++) expect(generateCode()).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
  });

  it("normalises case, spaces and dashes", () => {
    expect(normalizeCode(" k7m2 x9-qp ")).toBe("K7M2X9QP");
  });

  it("works exactly once", async () => {
    const { code } = await createScanner("Tunde", "Admin");
    expect(await redeemCode(code)).toMatchObject({ name: "Tunde" });
    expect(await redeemCode(code)).toBeNull();
  });

  it("accepts the code typed in lower case without the dash", async () => {
    const { code } = await createScanner("Tunde", "Admin");
    expect(await redeemCode(code.toLowerCase().replace("-", ""))).not.toBeNull();
  });

  it("rejects unknown codes", async () => {
    await createScanner("Tunde", "Admin");
    expect(await redeemCode("AAAA-AAAA")).toBeNull();
    expect(await redeemCode("short")).toBeNull();
  });

  it("stops the old code working when a new one is issued", async () => {
    const { id, code } = await createScanner("Tunde", "Admin");
    const fresh = await issueNewCode(id);
    expect(await redeemCode(code)).toBeNull();
    expect(await redeemCode(fresh!.code)).not.toBeNull();
  });

  it("never stores the code itself", async () => {
    const { code } = await createScanner("Tunde", "Admin");
    expect(JSON.stringify([...fake.store.entries()])).not.toContain(normalizeCode(code));
    expect(JSON.stringify([...fake.store.entries()])).not.toContain(code);
  });
});

describe("scanner sessions", () => {
  it("accepts a live session", async () => {
    const { cookie } = await loggedInScanner();
    expect(await getScannerFromCookie(cookie)).toMatchObject({ name: "Tunde", kind: "staff" });
  });

  it("rejects a tampered or expired cookie", async () => {
    const { cookie } = await loggedInScanner();
    const [id, sid, exp, sig] = cookie.split(":");
    expect(await parseScannerSessionValue(`${id}:${sid}:${Number(exp) + 999}:${sig}`)).toBeNull();
    expect(await parseScannerSessionValue(`${id}:other:${exp}:${sig}`)).toBeNull();

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    expect(await parseScannerSessionValue(cookie)).toBeNull();
    vi.useRealTimers();
  });

  it("ends for good on logout", async () => {
    const { cookie } = await loggedInScanner();
    await endScannerSession(cookie);
    expect(await getScannerFromCookie(cookie)).toBeNull();
  });

  it("ends when an admin issues a new code or revokes", async () => {
    const a = await loggedInScanner("A");
    await issueNewCode(a.id);
    expect(await getScannerFromCookie(a.cookie)).toBeNull();

    const b = await loggedInScanner("B");
    await revokeScanner(b.id);
    expect(await getScannerFromCookie(b.cookie)).toBeNull();
  });

  it("signs an agent out and removes them when deleted, with their totals for the log", async () => {
    const a = await loggedInScanner("Tunde");
    fake.store.set(`scanners/${a.id}`, { ...fake.store.get(`scanners/${a.id}`), scanCount: 4, admittedCount: 6 });
    expect(await deleteScanner(a.id)).toEqual({ name: "Tunde", scanCount: 4, admittedCount: 6 });
    expect(await getScannerFromCookie(a.cookie)).toBeNull();
    expect(fake.store.has(`scanners/${a.id}`)).toBe(false);
    expect((await listScanners()).map((s) => s.id)).not.toContain(a.id);
    expect(await deleteScanner(a.id)).toBeNull();
  });

  it("deletes an unused code with the agent", async () => {
    const { id, code } = await createScanner("Kemi", "Admin");
    await deleteScanner(id);
    expect(await redeemCode(code)).toBeNull();
  });

  it("lets a logged-out scanner request a new code", async () => {
    const { id, cookie } = await loggedInScanner();
    await endScannerSession(cookie);
    expect(await requestNewCode(id)).toBe(true);
    const [s] = await listScanners();
    expect(s.status).toBe("logged_out");
    expect(fake.updates.at(-1)?.data.newCodeRequestedAt).toBeInstanceOf(FieldValue);
  });
});

describe("confirmTicketScan", () => {
  const staff = { id: "s1", name: "Tunde", kind: "staff" as const };

  it("admits a paid ticket and credits the scanner", async () => {
    const res = await confirmTicketScan("PAID1", staff);
    expect(res).toMatchObject({ result: "confirmed", ticket: { name: "Ada", quantity: 3 } });
    expect(fake.store.get("tickets/PAID1")).toMatchObject({ status: "confirmed", confirmedBy: staff });
    expect(fake.updates.find((u) => u.path === "tickets/PAID1")!.data.confirmedAt).toEqual(FieldValue.serverTimestamp());

    const stats = fake.updates.find((u) => u.path === "scanners/s1")!.data;
    expect(stats.scanCount).toEqual(FieldValue.increment(1));
    expect(stats.admittedCount).toEqual(FieldValue.increment(3));
  });

  it("counts scans per event, and leaves test tickets out of the event count", async () => {
    fake.store.set("tickets/EV1", { name: "Ada", eventId: "ev2", eventTitle: "DAN", quantity: 2, status: "paid" });
    fake.store.set("tickets/TEST1", { name: "Bo", eventId: "ev2", eventTitle: "DAN", quantity: 1, status: "paid", test: true });

    await confirmTicketScan("EV1", staff);
    const real = fake.updates.filter((u) => u.path === "scanners/s1").at(-1)!.data;
    expect(real.eventCounts).toEqual({ ev2: { scans: FieldValue.increment(1), admitted: FieldValue.increment(2) } });

    await confirmTicketScan("TEST1", staff);
    const test = fake.updates.filter((u) => u.path === "scanners/s1").at(-1)!.data;
    expect(test.eventCounts).toBeUndefined();
    expect(test.scanCount).toEqual(FieldValue.increment(1));
  });

  it("lists each agent's per-event counts", async () => {
    const { id } = await createScanner("Kemi", "Admin");
    fake.store.set(`scanners/${id}`, { ...fake.store.get(`scanners/${id}`), eventCounts: { ev2: { scans: 4, admitted: 7 } } });
    const s = (await listScanners()).find((x) => x.id === id)!;
    expect(s.eventCounts).toEqual({ ev2: { scans: 4, admitted: 7 } });
  });

  it("refuses a second scan and says who scanned it first", async () => {
    await confirmTicketScan("PAID1", staff);
    const res = await confirmTicketScan("PAID1", { id: "admin_x", name: "Tami", kind: "admin" });
    expect(res).toMatchObject({ result: "already", confirmedBy: "Tunde" });
  });

  it("tags tickets bought at the door, guests of a door order included", async () => {
    fake.store.set("tickets/DOOR1", { eventId: "ev2", name: "Ada", eventTitle: "DAN", quantity: 1, status: "paid", soldAtGate: true, guestReferences: ["DOOR1-2"] });
    fake.store.set("tickets/DOOR1-2", { eventId: "ev2", name: "Bo", eventTitle: "DAN", quantity: 1, status: "paid", parentReference: "DOOR1" });
    expect(await confirmTicketScan("DOOR1", staff)).toMatchObject({ result: "confirmed", ticket: { boughtAtDoor: true } });
    expect(await confirmTicketScan("DOOR1-2", staff)).toMatchObject({ result: "confirmed", ticket: { boughtAtDoor: true } });
    expect((await confirmTicketScan("PAID1", staff)) as { ticket: object }).not.toHaveProperty("ticket.boughtAtDoor");
  });

  it("refuses unpaid and unknown tickets", async () => {
    expect(await confirmTicketScan("PEND1", staff)).toMatchObject({ result: "unpaid" });
    expect(await confirmTicketScan("NOPE", staff)).toEqual({ result: "not_found" });
  });

  it("shows how much of a split order is in (Ada 1/3, then 2/3)", async () => {
    fake.store.set("tickets/ORD", { eventId: "ev2", name: "Ada", eventTitle: "DAN", quantity: 1, status: "paid", guestReferences: ["ORD-2", "ORD-3"] });
    fake.store.set("tickets/ORD-2", { eventId: "ev2", name: "Bo", eventTitle: "DAN", quantity: 1, status: "paid", parentReference: "ORD" });
    fake.store.set("tickets/ORD-3", { eventId: "ev2", name: "Cy", eventTitle: "DAN", quantity: 1, status: "paid", parentReference: "ORD" });

    expect(await confirmTicketScan("ORD-2", staff)).toMatchObject({
      result: "confirmed",
      ticket: { name: "Bo" },
      order: { buyer: "Ada", scanned: 1, total: 3 },
    });
    expect(await confirmTicketScan("ORD", staff)).toMatchObject({ order: { buyer: "Ada", scanned: 2, total: 3 } });
    // Re-scanning doesn't count twice
    expect(await confirmTicketScan("ORD-2", staff)).toMatchObject({ result: "already", order: { scanned: 2, total: 3 } });
  });

  it("never exposes the buyer's email or amount at the gate", async () => {
    const res = await confirmTicketScan("PAID1", staff);
    expect(JSON.stringify(res)).not.toContain("a@x.com");
  });
});

describe("override: one gate agent at a time", () => {
  const holders = async () => (await listScanners()).filter((s) => s.canOverride).map((s) => s.name);

  it("nobody has it unless an admin gives it", async () => {
    const { cookie } = await loggedInScanner("Tunde");
    expect(await getScannerFromCookie(cookie)).toMatchObject({ canOverride: false });
    expect(await holders()).toEqual([]);
  });

  it("can be given when the agent is created, taking it from the last holder", async () => {
    await createScanner("Tunde", "Admin", true);
    const second = await createScanner("Kemi", "Admin", true);
    expect(second.overrideTakenFrom).toEqual(["Tunde"]);
    expect(await holders()).toEqual(["Kemi"]);
  });

  it("moves to whoever it's given to, and can be removed", async () => {
    const a = await loggedInScanner("Tunde");
    const b = await loggedInScanner("Kemi");
    expect(await setScannerOverride(a.id, true)).toEqual({ takenFrom: [] });
    expect(await getScannerFromCookie(a.cookie)).toMatchObject({ canOverride: true });
    expect(await setScannerOverride(b.id, true)).toEqual({ takenFrom: ["Tunde"] });
    expect(await getScannerFromCookie(a.cookie)).toMatchObject({ canOverride: false });
    expect(await holders()).toEqual(["Kemi"]);
    await setScannerOverride(b.id, false);
    expect(await holders()).toEqual([]);
  });

  it("is lost on revoke, and can't be given to a revoked agent", async () => {
    const a = await loggedInScanner("Tunde");
    await setScannerOverride(a.id, true);
    await revokeScanner(a.id);
    expect(await holders()).toEqual([]);
    expect(await setScannerOverride(a.id, true)).toBe("revoked");
    expect(await setScannerOverride("missing", true)).toBeNull();
  });

  it("admins always count as able to override", async () => {
    fake.store.set("scanners/admin_m@x.com", { kind: "admin", name: "Muiz", scanCount: 1 });
    expect((await listScanners()).find((s) => s.kind === "admin")).toMatchObject({ canOverride: true });
  });
});

describe("gate rules after each login", () => {
  it("must be accepted before scanning, and only counts for that login", async () => {
    const { id, cookie } = await loggedInScanner();
    expect(await getScannerFromCookie(cookie)).toMatchObject({ rulesAccepted: false });
    expect(await acceptGateRules(cookie)).toBe(true);
    expect(await getScannerFromCookie(cookie)).toMatchObject({ rulesAccepted: true });

    // A new code and login asks again
    const fresh = await issueNewCode(id);
    const session = await redeemCode(fresh!.code);
    const again = await createScannerSessionValue(session!.scannerId, session!.sessionId);
    expect(await getScannerFromCookie(again)).toMatchObject({ rulesAccepted: false });
  });

  it("can't be accepted with an ended session", async () => {
    const { cookie } = await loggedInScanner();
    await endScannerSession(cookie);
    expect(await acceptGateRules(cookie)).toBe(false);
    expect(await acceptGateRules("garbage")).toBe(false);
  });
});
