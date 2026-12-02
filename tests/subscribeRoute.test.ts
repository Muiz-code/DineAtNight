import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// A tiny stand-in for the Admin SDK: records what the sign-up route writes
const db = vi.hoisted(() => ({
  created: [] as string[],
  deleted: [] as string[],
  existing: new Set<string>(),
  failDelete: false,
}));
vi.mock("@/lib/firebase-admin", () => ({
  adminDb: () => ({
    collection: (c: string) => ({
      doc: (id: string) => ({
        create: async () => {
          if (db.existing.has(`${c}/${id}`)) throw Object.assign(new Error("exists"), { code: 6 });
          db.created.push(`${c}/${id}`);
        },
        delete: async () => {
          if (db.failDelete) throw new Error("offline");
          db.deleted.push(`${c}/${id}`);
        },
      }),
    }),
  }),
}));
vi.mock("@/lib/rateLimit", () => ({ checkRateLimit: async () => true, clientIp: () => "1.1.1.1" }));
const mail = vi.hoisted(() => ({ sendNewsletterWelcomeEmail: vi.fn(async () => {}) }));
vi.mock("@/lib/resend", () => mail);

const { POST } = await import("@/app/api/subscribe/route");

const req = (email: string) =>
  new NextRequest("http://localhost/api/subscribe", { method: "POST", body: JSON.stringify({ email }) });

beforeEach(() => {
  db.created.length = 0;
  db.deleted.length = 0;
  db.existing.clear();
  db.failDelete = false;
  mail.sendNewsletterWelcomeEmail.mockClear();
});

describe("newsletter sign-up", () => {
  it("signing up again after unsubscribing clears the unsubscribe", async () => {
    const res = await POST(req(" Ada@X.com "));
    expect(await res.json()).toEqual({ ok: true, isNew: true });
    expect(db.created).toEqual(["subscribers/ada@x.com"]);
    expect(db.deleted).toEqual(["suppressed_emails/ada@x.com"]);
    expect(mail.sendNewsletterWelcomeEmail).toHaveBeenCalledWith("ada@x.com");
  });

  it("an existing subscriber gets no second welcome", async () => {
    db.existing.add("subscribers/ada@x.com");
    const res = await POST(req("ada@x.com"));
    expect(await res.json()).toEqual({ ok: true, isNew: false });
    expect(mail.sendNewsletterWelcomeEmail).not.toHaveBeenCalled();
  });

  it("the sign-up still succeeds if clearing the unsubscribe fails", async () => {
    db.failDelete = true;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await POST(req("ada@x.com"));
    expect(res.status).toBe(200);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
