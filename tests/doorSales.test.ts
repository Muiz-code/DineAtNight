import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeFirestore } from "./fakeFirestore";

let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));

const { doorCode, doorPrice, isDoorCode } = await import("@/lib/doorSales");
const { createPendingTicket, quoteTicket } = await import("@/lib/payments");

const savedSecret = process.env.SESSION_SECRET;
beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret-for-door-codes";
});
afterAll(() => {
  if (savedSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = savedSecret;
});

describe("door codes", () => {
  it("are 16 characters, stable per event and different between events", () => {
    const a = doorCode("ev1");
    expect(a).toHaveLength(16);
    expect(doorCode("ev1")).toBe(a);
    expect(doorCode("ev2")).not.toBe(a);
  });

  it("only accept the code made for that event", () => {
    expect(isDoorCode("ev1", doorCode("ev1"))).toBe(true);
    expect(isDoorCode("ev2", doorCode("ev1"))).toBe(false);
    expect(isDoorCode("ev1", "x".repeat(16))).toBe(false);
    expect(isDoorCode("ev1", doorCode("ev1").slice(0, 15))).toBe(false);
    expect(isDoorCode("ev1", undefined)).toBe(false);
    expect(isDoorCode("ev1", 123)).toBe(false);
  });

  it("refuse everything when SESSION_SECRET is missing", () => {
    const code = doorCode("ev1");
    delete process.env.SESSION_SECRET;
    try {
      expect(isDoorCode("ev1", code)).toBe(false);
      expect(() => doorCode("ev1")).toThrow();
    } finally {
      process.env.SESSION_SECRET = "test-secret-for-door-codes";
    }
  });
});

describe("doorPrice", () => {
  it("uses the door price when set, else the online price", () => {
    expect(doorPrice({ price: 10000, gatePrice: 15000 }, 1)).toBe(15000);
    expect(doorPrice({ price: 10000 }, 1)).toBe(10000);
    expect(doorPrice({ price: 10000, gatePrice: 0 }, 1)).toBe(10000);
    expect(doorPrice(undefined, 7000)).toBe(7000);
  });
});

describe("door pricing at checkout", () => {
  const seed = (gateSalesOpen: boolean) => ({
    title: "Event",
    status: "active",
    isPast: false,
    totalTickets: 100,
    soldTickets: 0,
    ticketPrice: 10000,
    gateSalesOpen,
    ticketTypes: [
      { name: "Regular", price: 10000, gatePrice: 15000 },
      { name: "VIP", price: 50000 },
    ],
  });
  const order = (reference: string, amount: number, soldAtGate?: boolean) => ({
    reference,
    eventId: "ev",
    eventTitle: "Event",
    name: "Buyer",
    email: "buyer@example.com",
    phone: "",
    quantity: 1,
    ticketType: "Regular",
    amount,
    ...(soldAtGate ? { soldAtGate: true } : {}),
  });

  beforeEach(() => {
    fake = createFakeFirestore({ "events/ev": seed(true) });
  });

  it("charges the door price only through the door QR while door sales are on", async () => {
    expect((await quoteTicket("ev", 1, "Regular", true)).unitPrice).toBe(15000);
    expect((await quoteTicket("ev", 1, "Regular", true)).atGate).toBe(true);
    expect((await quoteTicket("ev", 1, "Regular")).unitPrice).toBe(10000);
    expect((await quoteTicket("ev", 1, "Regular")).atGate).toBe(false);
  });

  it("charges the online price for a tier with no door price", async () => {
    expect((await quoteTicket("ev", 1, "VIP", true)).unitPrice).toBe(50000);
  });

  it("charges online prices through the QR while door sales are off", async () => {
    fake.store.set("events/ev", seed(false));
    const quote = await quoteTicket("ev", 1, "Regular", true);
    expect(quote.unitPrice).toBe(10000);
    expect(quote.atGate).toBe(false);
  });

  it("reserves a door ticket at the door price", async () => {
    await createPendingTicket(order("door1", 1500000, true));
    expect(fake.store.get("tickets/door1")).toMatchObject({ status: "pending", soldAtGate: true, amount: 1500000 });
  });

  it("refuses the online amount for a door order, and the door amount for an online order", async () => {
    await expect(createPendingTicket(order("a", 1000000, true))).rejects.toThrow(/price changed/);
    await expect(createPendingTicket(order("b", 1500000))).rejects.toThrow(/price changed/);
  });

  it("refuses a door order once door sales are switched off", async () => {
    fake.store.set("events/ev", seed(false));
    await expect(createPendingTicket(order("late", 1500000, true))).rejects.toThrow(/price changed/);
    await expect(createPendingTicket(order("late2", 1000000, true))).rejects.toThrow(/price changed/);
    expect(fake.store.has("tickets/late")).toBe(false);
  });
});
