import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { createFakeFirestore } from "./fakeFirestore";
import { cleanPopupInput, clickRate, isPopupLive, popupHintSide, popupPageFor, popupStatusLabel, type Popup } from "@/lib/popups";

let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
vi.mock("@/lib/rateLimit", () => ({ checkRateLimit: vi.fn(async () => true), clientIp: () => "1.2.3.4" }));
const admin = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/lib/session", () => ({ getAdminEmail: vi.fn(async () => admin.email) }));

const { createPopup, livePopupsFor, recordPopupEvent, updatePopup } = await import("@/lib/popupsServer");
const { GET: getPopups } = await import("@/app/api/popups/route");
const { POST: track } = await import("@/app/api/popups/track/route");

const slide = (over: Record<string, unknown> = {}) => ({
  image: "https://img.example/flyer.webp",
  alt: "Flyer",
  caption: "",
  cta: { kind: "link", url: "https://www.instagram.com/dineatnight.ng/", placement: "button", label: "Follow us" },
  ...over,
});
const input = (over: Record<string, unknown> = {}) => ({ name: "Yousend", pages: ["event"], slides: [slide()], ...over });

const NOW = Date.parse("2026-12-10T12:00:00+01:00");
const livePopup = (over: Partial<Popup> = {}): Popup => ({
  name: "P", status: "live", pages: ["event"], startsAt: null, endsAt: null, accent: "#00C2FF",
  slides: [slide() as Popup["slides"][number]], createdAt: 1, createdBy: "a", updatedAt: 1, ...over,
});

beforeEach(() => {
  admin.email = null;
  fake = createFakeFirestore({
    "popups/live1": { ...livePopup({ updatedAt: 5 }) },
    "popups/live2": { ...livePopup({ updatedAt: 9, pages: ["event", "home"] }) },
    "popups/draft1": { ...livePopup({ status: "draft" }) },
    "popups/ended": { ...livePopup({ endsAt: Date.now() - 1000 }) },
    "popups/vendorsOnly": { ...livePopup({ pages: ["vendors"] }) },
  });
});

describe("rules", () => {
  it("pages: only the public pages chosen in admin", () => {
    expect(popupPageFor("/")).toBe("home");
    expect(popupPageFor("/event")).toBe("event");
    expect(popupPageFor("/admin/popups")).toBeNull();
    expect(popupPageFor("/tickets/ABC")).toBeNull();
    expect(popupPageFor("/shop/verify")).toBeNull();
  });

  it("live only when live, with flyers, inside its dates", () => {
    expect(isPopupLive(livePopup(), NOW)).toBe(true);
    expect(isPopupLive(livePopup({ status: "paused" }), NOW)).toBe(false);
    expect(isPopupLive(livePopup({ startsAt: NOW + 1 }), NOW)).toBe(false);
    expect(isPopupLive(livePopup({ endsAt: NOW - 1 }), NOW)).toBe(false);
    expect(isPopupLive(livePopup({ slides: [] }), NOW)).toBe(false);
    expect(popupStatusLabel(livePopup({ startsAt: NOW + 1 }), NOW)).toBe("Scheduled");
    expect(popupStatusLabel(livePopup({ endsAt: NOW - 1 }), NOW)).toBe("Ended");
  });

  it("click rate", () => {
    expect(clickRate({ views: 0, closes: 0, clicks: {} })).toBe("—");
    expect(clickRate({ views: 8, closes: 0, clicks: { "0": 1, "1": 2 } })).toBe("37.5%");
  });

  it("checks what the admin typed, in plain words", () => {
    expect(() => cleanPopupInput(input({ name: "" }))).toThrow(/name/);
    expect(() => cleanPopupInput(input({ pages: [] }))).toThrow(/at least one page/);
    expect(() => cleanPopupInput(input({ slides: [] }))).toThrow(/at least one flyer/);
    expect(() => cleanPopupInput(input({ slides: [slide({ image: "" })] }))).toThrow(/Flyer 1: upload an image/);
    expect(() => cleanPopupInput(input({ slides: [slide({ cta: { kind: "link", url: "instagram.com", placement: "button", label: "x" } })] }))).toThrow(/https:\/\//);
    expect(() => cleanPopupInput(input({ slides: [slide({ cta: { kind: "link", url: "javascript:alert(1)", placement: "button", label: "x" } })] }))).toThrow(/https:\/\//);
    expect(() => cleanPopupInput(input({ slides: [slide({ cta: { kind: "checkout", placement: "area", label: "" } })] }))).toThrow(/draw the clickable area/);
    expect(() => cleanPopupInput(input({ startsAt: 20, endsAt: 10 }))).toThrow(/after the start/);
  });

  it("keeps an area inside the flyer and fills in its label", () => {
    const out = cleanPopupInput(input({ slides: [slide({ cta: { kind: "checkout", payWithYousend: true, placement: "area", label: "", area: { left: 90, top: 50, width: 40, height: 10 } } })] }));
    expect(out.slides[0].cta).toEqual({ kind: "checkout", payWithYousend: true, placement: "area", label: "Buy tickets", area: { left: 90, top: 50, width: 10, height: 10 } });
  });

  it("keeps a chosen \"Click here\" side, drops auto and nonsense", () => {
    const area = { left: 10, top: 50, width: 30, height: 10 };
    const hintOf = (hint: unknown) => cleanPopupInput(input({ slides: [slide({ cta: { kind: "checkout", placement: "area", label: "Go", area, hint } })] })).slides[0].cta.hint;
    expect(hintOf("right")).toBe("right");
    expect(hintOf("off")).toBe("off");
    expect(hintOf("auto")).toBeUndefined();
    expect(hintOf("sideways")).toBeUndefined();
  });

  it("auto puts \"Click here\" left, then right, then above, then below", () => {
    expect(popupHintSide({ left: 54, top: 79, width: 35, height: 6 }, undefined)).toBe("left");
    expect(popupHintSide({ left: 5, top: 50, width: 30, height: 6 }, "auto")).toBe("right");
    expect(popupHintSide({ left: 0, top: 84, width: 100, height: 13 }, undefined)).toBe("top");
    expect(popupHintSide({ left: 0, top: 2, width: 100, height: 10 }, undefined)).toBe("bottom");
    expect(popupHintSide({ left: 54, top: 79, width: 35, height: 6 }, "top")).toBe("top");
  });
});

describe("server", () => {
  it("a new pop-up is a draft, so it isn't on the site until it's put live", async () => {
    const p = await createPopup(input({ pages: ["shop"] }), "admin@x.com");
    expect(p.status).toBe("draft");
    expect(await livePopupsFor("shop")).toEqual([]);
    await updatePopup(p.id, { status: "live" });
    expect((await livePopupsFor("shop")).map((x) => x.id)).toEqual([p.id]);
  });

  it("the site only gets live pop-ups for that page, newest first, without names or counts", async () => {
    const list = await livePopupsFor("event");
    expect(list.map((p) => p.id)).toEqual(["live2", "live1"]);
    expect(Object.keys(list[0]).sort()).toEqual(["accent", "id", "slides"]);
  });

  it("counts views and clicks per flyer, only on live pop-ups", async () => {
    expect(await recordPopupEvent("live1", { type: "view" })).toBe(true);
    expect(await recordPopupEvent("live1", { type: "click", slide: 0 })).toBe(true);
    expect(await recordPopupEvent("live1", { type: "click", slide: 5 })).toBe(false); // no such flyer
    expect(await recordPopupEvent("draft1", { type: "view" })).toBe(false); // previews/drafts don't count
    const writes = fake.updates.filter((u) => u.path === "popup_stats/live1").map((u) => u.data);
    expect(writes[0].views).toBeInstanceOf(FieldValue);
    expect((writes[1].clicks as Record<string, unknown>)["0"]).toBeInstanceOf(FieldValue);
    expect(writes).toHaveLength(2);
  });
});

describe("routes", () => {
  it("GET /api/popups?path=/event — live ones for the page", async () => {
    const res = await getPopups(new NextRequest("http://localhost/api/popups?path=/event"));
    expect((await res.json()).popups.map((p: { id: string }) => p.id)).toEqual(["live2", "live1"]);
    expect(res.headers.get("Cache-Control")).toMatch(/s-maxage=60/);
  });

  it("preview: admins only, any status", async () => {
    const out = await getPopups(new NextRequest("http://localhost/api/popups?preview=draft1"));
    expect(out.status).toBe(401);
    admin.email = "admin@x.com";
    const res = await getPopups(new NextRequest("http://localhost/api/popups?preview=draft1"));
    expect(await res.json()).toMatchObject({ preview: true, popups: [{ id: "draft1" }] });
  });

  it("POST /api/popups/track counts a click and refuses junk", async () => {
    const ok = await track(new NextRequest("http://localhost/api/popups/track", { method: "POST", body: JSON.stringify({ id: "live1", type: "click", slide: 0 }) }));
    expect(ok.status).toBe(204);
    const bad = await track(new NextRequest("http://localhost/api/popups/track", { method: "POST", body: JSON.stringify({ id: "../x", type: "view" }) }));
    expect(bad.status).toBe(400);
  });
});
