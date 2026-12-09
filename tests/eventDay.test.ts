import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createFakeFirestore } from "./fakeFirestore";
import { eventOverAt, eventPhase } from "@/lib/eventDay";

let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath }));
const { GET } = await import("@/app/api/cron/events/route");

// 17 Dec 2026, 18:00 Lagos = 17:00 UTC
const START = Date.UTC(2026, 11, 17, 17, 0);
const lagos = (day: number, h: number, m = 0) => Date.UTC(2026, 11, day, h - 1, m);

describe("eventPhase", () => {
  it("is over at 06:00 Lagos the morning after", () => {
    expect(eventOverAt(START)).toBe(lagos(18, 6));
  });
  it("is upcoming before the start, live until the morning after, then over", () => {
    expect(eventPhase(START, lagos(17, 17, 59))).toBe("upcoming");
    expect(eventPhase(START, lagos(17, 18))).toBe("live");
    expect(eventPhase(START, lagos(18, 2))).toBe("live");
    expect(eventPhase(START, lagos(18, 6))).toBe("over");
    expect(eventPhase(null, lagos(18, 6))).toBe("upcoming");
  });
});

describe("GET /api/cron/events", () => {
  const saved = process.env.CRON_SECRET;
  beforeAll(() => { process.env.CRON_SECRET = "cron-test"; });
  afterAll(() => { if (saved === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = saved; });
  const call = (auth = "Bearer cron-test") =>
    GET(new NextRequest("https://x.test/api/cron/events", { headers: { authorization: auth } }));
  const day = 86_400_000;
  const seconds = (ms: number) => ({ seconds: Math.floor(ms / 1000) });

  beforeEach(() => {
    revalidatePath.mockClear();
    fake = createFakeFirestore({
      "events/old": { title: "Old", status: "active", isPast: false, date: seconds(Date.now() - 3 * day), gateSalesOpen: true },
      "events/soon": { title: "Soon", status: "active", isPast: false, date: seconds(Date.now() + 5 * day) },
      "events/draft": { title: "Draft", status: "draft", isPast: false, date: seconds(Date.now() - 3 * day) },
    });
  });

  it("refuses calls without the cron secret", async () => {
    expect((await call("Bearer nope")).status).toBe(401);
    expect(fake.store.get("events/old")?.isPast).toBe(false);
  });

  it("marks only active events that are over as past and ended, and rebuilds the event pages", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect((await res.json()).markedPast).toEqual(["old"]);
    expect(fake.store.get("events/old")).toMatchObject({ isPast: true, status: "ended", gateSalesOpen: false });
    expect(fake.store.get("events/soon")).toMatchObject({ isPast: false, status: "active" });
    expect(fake.store.get("events/draft")).toMatchObject({ isPast: false, status: "draft" });
    expect(revalidatePath).toHaveBeenCalledWith("/event");
  });

  it("does nothing on a quiet day", async () => {
    fake.store.delete("events/old");
    fake.store.set("scanners/a1", { kind: "staff", name: "Tunde", sessionId: "sess1", codeHash: null, revoked: false });
    expect((await (await call()).json()).markedPast).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(fake.store.get("scanners/a1")?.sessionId).toBe("sess1");
  });

  it("signs every gate agent out and cancels unused codes once an event ends, keeping their history", async () => {
    fake.store.set("scanners/a1", { kind: "staff", name: "Tunde", sessionId: "sess1", codeHash: null, revoked: false, scanCount: 40, canOverride: true });
    fake.store.set("scanners/a2", { kind: "staff", name: "Kemi", sessionId: null, codeHash: "h2", revoked: false });
    fake.store.set("scanner_codes/h2", { scannerId: "a2" });
    fake.store.set("scanners/admin_x", { kind: "admin", name: "Tami", sessionId: null, codeHash: null });

    const body = await (await call()).json();
    expect(body.gate).toEqual({ loggedOut: 1, codesCancelled: 1 });
    expect(fake.store.get("scanners/a1")).toMatchObject({ sessionId: null, codeHash: null, scanCount: 40, canOverride: true });
    expect(fake.store.get("scanners/a2")).toMatchObject({ sessionId: null, codeHash: null });
    expect(fake.store.has("scanner_codes/h2")).toBe(false);
    const log = [...fake.store.entries()].find(([p]) => p.startsWith("admin_logs/"))?.[1];
    expect(log).toMatchObject({ action: "GATE_SHIFT_ENDED", details: "Old ended at 6 AM: 1 gate agent logged out, 1 unused code cancelled" });
  });
});
