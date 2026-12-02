import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock("next/cache", () => cache);
const session = vi.hoisted(() => ({ getAdminEmail: vi.fn() }));
vi.mock("@/lib/session", () => session);
const client = vi.hoisted(() => ({ adminFetch: vi.fn(async () => new Response("{}", { status: 200 })) }));
vi.mock("@/lib/adminSessionClient", () => client);

const { POST } = await import("@/app/api/admin/revalidate/route");
const { PAGES_FOR, PUBLIC_PAGES, REFRESH_DEBOUNCE_MS } = await import("@/lib/publicPages");

const req = (body: unknown) =>
  new NextRequest("http://localhost/api/admin/revalidate", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  cache.revalidatePath.mockClear();
  client.adminFetch.mockClear();
  session.getAdminEmail.mockResolvedValue("admin@x.com");
});

describe("POST /api/admin/revalidate", () => {
  it("rebuilds the requested public pages once each", async () => {
    const res = await POST(req({ paths: ["/gallery", "/home", "/gallery"] }));
    expect(res.status).toBe(200);
    expect(cache.revalidatePath.mock.calls.map((c) => c[0])).toEqual(["/gallery", "/home"]);
  });

  it("ignores pages that aren't public cached pages", async () => {
    const res = await POST(req({ paths: ["/admin", "/api/x", "/"] }));
    expect(res.status).toBe(400);
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });

  it("is admin-only", async () => {
    session.getAdminEmail.mockResolvedValue(null);
    const res = await POST(req({ paths: ["/home"] }));
    expect(res.status).toBe(401);
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("refreshPublicPages", () => {
  const listeners: Record<string, () => void> = {};
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { addEventListener: (ev: string, fn: () => void) => (listeners[ev] = fn) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("batches changes into one request for the affected pages", async () => {
    const { refreshPublicPages } = await import("@/lib/publicPages");
    refreshPublicPages("gallery");
    refreshPublicPages("gallery");
    refreshPublicPages("vendors");
    expect(client.adminFetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS);
    expect(client.adminFetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse((client.adminFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.paths.sort()).toEqual(["/gallery", "/home", "/vendors"]);
  });

  it("sends straight away if the admin leaves the page", async () => {
    const { refreshPublicPages } = await import("@/lib/publicPages");
    refreshPublicPages("events");
    listeners.pagehide();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.adminFetch).toHaveBeenCalledTimes(1);
  });

  it("every page in the map can be rebuilt by the route", () => {
    Object.values(PAGES_FOR).flat().forEach((p) => expect(PUBLIC_PAGES).toContain(p));
  });
});
