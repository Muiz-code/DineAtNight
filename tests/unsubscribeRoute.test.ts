import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// A tiny stand-in for the Admin SDK: records what the route writes in its batch
const writes = vi.hoisted(() => ({ deleted: [] as string[], set: [] as { path: string; data: Record<string, unknown> }[], committed: 0 }));
vi.mock("@/lib/firebase-admin", () => ({
  adminDb: () => ({
    collection: (c: string) => ({ doc: (id: string) => ({ path: `${c}/${id}` }) }),
    batch: () => ({
      delete: (ref: { path: string }) => writes.deleted.push(ref.path),
      set: (ref: { path: string }, data: Record<string, unknown>) => writes.set.push({ path: ref.path, data }),
      commit: async () => {
        writes.committed++;
      },
    }),
  }),
}));
const session = vi.hoisted(() => ({ verifyHmacHex: vi.fn() }));
vi.mock("@/lib/session", () => session);

const { GET, POST } = await import("@/app/api/unsubscribe/route");

beforeEach(() => {
  writes.deleted.length = 0;
  writes.set.length = 0;
  writes.committed = 0;
  session.verifyHmacHex.mockResolvedValue(true);
});

const req = (method: string, email: string) =>
  new NextRequest(`http://localhost/api/unsubscribe?email=${encodeURIComponent(email)}&token=t`, { method });

describe("unsubscribe", () => {
  it("removes the newsletter sign-up AND suppresses the address (ticket buyers have no sign-up)", async () => {
    const res = await GET(req("GET", " Buyer@Example.com "));
    expect(res.headers.get("location")).toContain("status=success");
    expect(writes.deleted).toEqual(["subscribers/buyer@example.com"]);
    expect(writes.set).toEqual([
      { path: "suppressed_emails/buyer@example.com", data: expect.objectContaining({ reason: "unsubscribed" }) },
    ]);
    expect(writes.committed).toBe(1);
  });

  it("one-click (POST) does the same", async () => {
    const res = await POST(req("POST", "a@x.com"));
    expect(res.status).toBe(200);
    expect(writes.set[0].path).toBe("suppressed_emails/a@x.com");
  });

  it("a bad token changes nothing", async () => {
    session.verifyHmacHex.mockResolvedValue(false);
    const res = await GET(req("GET", "a@x.com"));
    expect(res.headers.get("location")).toContain("status=invalid");
    expect(writes.committed).toBe(0);
  });
});
