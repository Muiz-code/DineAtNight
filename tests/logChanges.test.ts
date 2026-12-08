import { describe, expect, it } from "vitest";
import { diffChanges, diffObjects, eventChanges, fieldLabel, fmt, looksLikeImage } from "@/lib/logChanges";

describe("diffChanges", () => {
  it("keeps only fields whose readable value changed", () => {
    const out = diffChanges(
      { price: 5000, name: "Cap", active: true },
      { price: 7500, name: "Cap", active: false },
      [
        { label: "Price", get: (o) => o.price, format: fmt.money },
        { label: "Name", get: (o) => o.name },
        { label: "Active", get: (o) => o.active, format: fmt.yesNo },
      ],
    );
    expect(out).toEqual([
      { field: "Price", before: "₦5,000", after: "₦7,500" },
      { field: "Active", before: "Yes", after: "No" },
    ]);
  });

  it("treats blank, missing and null as the same (no change)", () => {
    expect(diffObjects({ instagram: undefined }, { instagram: "" })).toEqual([]);
    expect(diffObjects({ note: null }, { note: "  " })).toEqual([]);
  });

  it("marks new and cleared values with null", () => {
    expect(diffObjects({ role: "" }, { role: "Chef" })).toEqual([{ field: "Role", before: null, after: "Chef" }]);
    expect(diffObjects({ role: "Chef" }, { role: "" })).toEqual([{ field: "Role", before: "Chef", after: null }]);
  });

  it("clips very long values", () => {
    const [c] = diffObjects({ quote: "a" }, { quote: "b".repeat(3000) });
    expect(c.after!.length).toBeLessThan(1600);
    expect(c.after!.endsWith("…")).toBe(true);
  });
});

describe("diffObjects", () => {
  it("labels camelCase keys, honours custom labels and skip", () => {
    const out = diffObjects(
      { brandName: "A", imageUrl: "x", updatedAt: 1 },
      { brandName: "B", imageUrl: "y", updatedAt: 2 },
      { labels: { imageUrl: "Main picture" }, skip: ["updatedAt"] },
    );
    expect(out.map((c) => c.field)).toEqual(["Brand name", "Main picture"]);
  });

  it("lists arrays one item per line", () => {
    const [c] = diffObjects({ categories: ["Food"] }, { categories: ["Food", "Drinks"] });
    expect(c).toEqual({ field: "Categories", before: "Food", after: "Food\nDrinks" });
  });

  it("only compares the keys of the update", () => {
    expect(diffObjects({ a: 1, b: 2 }, { a: 1 })).toEqual([]);
  });
});

describe("fieldLabel", () => {
  it("turns keys into words", () => {
    expect(fieldLabel("percentOff")).toBe("Percent off");
    expect(fieldLabel("entry_end")).toBe("Entry end");
  });
});

describe("eventChanges", () => {
  const base = {
    title: "DAN 2",
    ticketPrice: 20000,
    isPast: false,
    sponsors: [{ name: "MTN", logoUrl: "u" }],
    ticketTypes: [
      { name: "Regular", price: 20000 },
      { name: "VIP", price: 50000, limit: 100 },
    ],
  };

  it("reports nothing for an identical event", () => {
    expect(eventChanges(base, structuredClone(base))).toEqual([]);
  });

  it("shows field and ticket type changes before → after", () => {
    const out = eventChanges(base, {
      ...base,
      title: "DAN II",
      sponsors: [{ name: "MTN", logoUrl: "u2", logoBg: "light", logoScale: 130 }],
      ticketTypes: [{ name: "Regular", price: 25000 }, { name: "Table", price: 300000 }],
    });
    expect(out).toContainEqual({ field: "Title", before: "DAN 2", after: "DAN II" });
    expect(out).toContainEqual({ field: "Sponsors", before: "MTN", after: "MTN (light tile, size 130%)" });
    expect(out).toContainEqual({ field: "Ticket type: Regular", before: "₦20,000", after: "₦25,000" });
    expect(out).toContainEqual({ field: "Ticket type: VIP", before: "₦50,000 · limit 100", after: null });
    expect(out).toContainEqual({ field: "Ticket type: Table", before: null, after: "₦300,000" });
  });

  it("formats dates in Lagos time", () => {
    const [c] = eventChanges({ date: Date.UTC(2026, 11, 17, 18, 0) }, { date: Date.UTC(2026, 11, 17, 19, 0) });
    expect(c.field).toBe("Date & time");
    expect(c.before).toContain("17 Dec 2026");
    expect(c.before).toMatch(/7:00\s?pm/i);
    expect(c.after).toMatch(/8:00\s?pm/i);
  });
});

describe("looksLikeImage", () => {
  it("spots storage and image links only", () => {
    expect(looksLikeImage("https://firebasestorage.googleapis.com/v0/b/x/o/a?alt=media")).toBe(true);
    expect(looksLikeImage("https://example.com/logo.png")).toBe(true);
    expect(looksLikeImage("https://example.com/tickets")).toBe(false);
    expect(looksLikeImage("MTN")).toBe(false);
    expect(looksLikeImage(null)).toBe(false);
  });
});
