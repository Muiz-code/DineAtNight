import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeFirestore } from "./fakeFirestore";

let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
vi.mock("@/lib/checkin", () => ({ pushTicketToCheckin: vi.fn(async () => {}) }));
const sent = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("@/lib/resend", () => ({
  formatOrdinalDate: (iso: string) => (iso.startsWith("2026-12-17") ? "17th December" : iso),
  sendTicketConfirmationEmail: vi.fn(async (data: Record<string, unknown>) => {
    sent.push(data);
    return true;
  }),
}));

const { deliverPaidTicket, resendTicketEmail } = await import("@/lib/ticketDelivery");

beforeEach(() => {
  sent.length = 0;
  fake = createFakeFirestore({
    "events/ev": {
      title: "DAN",
      ticketTypes: [
        { name: "After Dark", price: 17000, entryStart: "20:00", entryEnd: "00:00" },
        { name: "VIP", price: 50000 },
      ],
    },
    "tickets/FREE-1": {
      eventId: "ev", eventTitle: "DAN", name: "Ada", email: "ada@x.com", quantity: 1, amount: 0, status: "paid",
      reference: "FREE-1", ticketType: "After Dark",
      coupon: { code: "DAN-AAAA22", percentOff: 100, codeNumber: 1, codeCount: 40, campaignId: "c", campaignName: "Naira", discountKobo: 1700000, fullAmountKobo: 1700000 },
    },
    "tickets/ORD": {
      eventId: "ev", eventTitle: "DAN", name: "Bo", email: "bo@x.com", quantity: 1, orderQuantity: 2, amount: 3400000, status: "paid",
      reference: "ORD", ticketType: "After Dark", guests: [{ name: "Cy", email: "cy@x.com" }], guestReferences: ["ORD-2"],
    },
    "tickets/ORD-2": { eventId: "ev", eventTitle: "DAN", name: "Cy", email: "cy@x.com", quantity: 1, amount: 0, status: "paid", reference: "ORD-2", ticketType: "After Dark", parentReference: "ORD", purchasedBy: "Bo" },
    "tickets/VIP1": { eventId: "ev", eventTitle: "DAN", name: "Di", email: "di@x.com", quantity: 1, amount: 5000000, status: "paid", reference: "VIP1", ticketType: "VIP" },
  });
});

describe("ticket emails", () => {
  it("a free coupon ticket's email shows its entry time and says Free", async () => {
    await deliverPaidTicket("FREE-1");
    expect(sent).toEqual([expect.objectContaining({ email: "ada@x.com", entryTime: "8:00 PM – 12:00 AM", free: true })]);
  });

  it("buyer and guests all get the entry time; a paid order isn't marked free", async () => {
    vi.useFakeTimers();
    const done = deliverPaidTicket("ORD");
    await vi.runAllTimersAsync(); // the pause between emails
    await done;
    vi.useRealTimers();
    expect(sent.map((s) => [s.email, s.entryTime, s.free])).toEqual([
      ["bo@x.com", "8:00 PM – 12:00 AM", undefined],
      ["cy@x.com", "8:00 PM – 12:00 AM", undefined],
    ]);
  });

  it("a ticket type with no entry time has no entry row", async () => {
    await deliverPaidTicket("VIP1");
    expect(sent[0].entryTime).toBeUndefined();
  });

  it("passes the ticket type, venue and date for the email's placeholders", async () => {
    fake.store.set("events/ev", {
      ...fake.store.get("events/ev"),
      venue: "Federal Palace",
      date: { toDate: () => new Date("2026-12-17T19:00:00Z") },
    });
    await deliverPaidTicket("VIP1");
    expect(sent[0]).toMatchObject({ ticketType: "VIP", venue: "Federal Palace", eventDateLabel: "17th December" });
    expect(sent[0].eventDate).toBeUndefined(); // the ticket card's Date row stays as before
  });

  it("resending keeps the entry time", async () => {
    await resendTicketEmail("ORD-2");
    expect(sent[0]).toMatchObject({ email: "cy@x.com", entryTime: "8:00 PM – 12:00 AM", sentBy: "Bo" });
  });
});
