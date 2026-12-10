import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createFakeFirestore } from "./fakeFirestore";
import { maskEmail, toPublicTicket } from "@/lib/publicTicket";
import type { DanTicket } from "@/lib/firestore";

let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
const { GET } = await import("@/app/api/tickets/view/route");

const ada = {
  reference: "ORD", eventId: "ev", eventTitle: "DAN", name: "Ada Okafor", email: "ada.okafor@gmail.com", phone: "08031234567",
  status: "paid", amount: 3_400_000, quantity: 1, orderQuantity: 2, ticketType: "After Dark Pass", guestReferences: ["ORD-2"],
  coupon: { campaignId: "c1", campaignName: "Staff", code: "DAN-7KQ2X9", codeNumber: 1, codeCount: 5, percentOff: 10, discountKobo: 1, fullAmountKobo: 2 },
} as unknown as DanTicket;

beforeEach(() => {
  fake = createFakeFirestore({
    "tickets/ORD": ada as never,
    "tickets/ORD-2": { eventId: "ev", eventTitle: "DAN", name: "Bo", email: "bo@x.com", phone: "", status: "confirmed", amount: 0, quantity: 1, parentReference: "ORD", purchasedBy: "Ada Okafor" },
    "tickets/PEND": { eventId: "ev", eventTitle: "DAN", name: "Cy", email: "cy@x.com", phone: "0802", status: "pending", amount: 100, quantity: 1, paymentReview: true },
  });
});

describe("maskEmail", () => {
  it("keeps the start and the domain", () => {
    expect(maskEmail("ada.okafor@gmail.com")).toBe("ad•••@gmail.com");
    expect(maskEmail("bo@x.com")).toBe("b•••@x.com");
    expect(maskEmail("")).toBe("");
    expect(maskEmail("not-an-email")).toBe("");
  });
});

describe("toPublicTicket", () => {
  it("never carries the phone, the full email or other tickets' references", () => {
    const t = toPublicTicket(ada);
    const json = JSON.stringify(t);
    expect(json).not.toContain("08031234567");
    expect(json).not.toContain("ada.okafor@");
    expect(json).not.toContain("ORD-2");
    expect(json).not.toContain("campaign");
    expect(t).toMatchObject({ name: "Ada Okafor", emailHint: "ad•••@gmail.com", guestCount: 1, coupon: { code: "DAN-7KQ2X9", percentOff: 10 } });
  });
});

describe("GET /api/tickets/view", () => {
  const get = (ref: string) => GET(new NextRequest(`http://localhost/api/tickets/view?reference=${encodeURIComponent(ref)}`));

  it("serves the safe version of a ticket", async () => {
    const res = await get("ORD-2");
    expect(res.status).toBe(200);
    const { ticket } = await res.json();
    expect(ticket).toMatchObject({ reference: "ORD-2", name: "Bo", status: "confirmed", sentBy: "Ada Okafor", emailHint: "b•••@x.com" });
    expect(ticket.email).toBeUndefined();
  });

  it("says only why for an unpaid ticket", async () => {
    const { ticket } = await (await get("PEND")).json();
    expect(ticket).toMatchObject({ status: "pending", paymentReview: true, name: "", emailHint: "" });
    expect(JSON.stringify(ticket)).not.toContain("0802");
  });

  it("404s for unknown or malformed references", async () => {
    expect((await get("NOPE")).status).toBe(404);
    expect((await get("../x")).status).toBe(404);
  });
});
