import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createFakeFirestore } from "./fakeFirestore";

// Admin API for the Email Templates page, and Test Emails sending the saved wording
const resendApi = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("resend", () => ({ Resend: vi.fn(() => ({ emails: { send: resendApi.send } })) }));
const session = vi.hoisted(() => ({ getAdminEmail: vi.fn() }));
vi.mock("@/lib/session", async (orig) => ({ ...(await orig<typeof import("@/lib/session")>()), ...session }));
let fake = createFakeFirestore();
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
vi.stubEnv("SESSION_SECRET", "test-secret-for-unsubscribe-links");

const templates = await import("@/app/api/admin/email-templates/route");
const preview = await import("@/app/api/admin/email-templates/preview/route");
const testEmail = await import("@/app/api/admin/test-email/route");
const { SITE_EMAILS, defaultFields } = await import("@/lib/siteEmailTemplates");
const { clearSiteEmailCache } = await import("@/lib/emailTemplates");

const post = (body: object, path = "email-templates") =>
  new NextRequest(`http://localhost/api/admin/${path}`, { method: "POST", body: JSON.stringify(body) });
const get = () => new NextRequest("http://localhost/api/admin/email-templates");

beforeEach(() => {
  vi.clearAllMocks();
  fake = createFakeFirestore();
  clearSiteEmailCache();
  session.getAdminEmail.mockResolvedValue("admin@dineatnight.com");
  resendApi.send.mockResolvedValue({ data: { id: "e1" }, error: null });
});

describe("GET /api/admin/email-templates", () => {
  it("lists every email with the built-in wording, plus the vendor approval templates for the vendor window", async () => {
    const data = await (await templates.GET(get())).json();
    expect(data.emails.map((e: { key: string }) => e.key)).toEqual(SITE_EMAILS.map((d) => d.key));
    expect(data.emails.every((e: { isDefault: boolean }) => e.isDefault)).toBe(true);
    expect(data.templates.map((t: { package: string }) => t.package)).toEqual(["standard", "mini_market"]);
  });

  it("is admin-only", async () => {
    session.getAdminEmail.mockResolvedValue(null);
    expect((await templates.GET(get())).status).toBe(401);
    expect((await templates.POST(post({ key: "ticket_confirmation", reset: true }))).status).toBe(401);
  });
});

describe("POST /api/admin/email-templates", () => {
  const fields = { ...defaultFields("ticket_confirmation"), subject: "Your {eventTitle} ticket" };

  it("saves, then lists the saved wording", async () => {
    const res = await templates.POST(post({ key: "ticket_confirmation", fields }));
    expect(res.status).toBe(200);
    expect(fake.store.get("email_templates/ticket_confirmation")).toMatchObject({ subject: "Your {eventTitle} ticket" });
    const { emails } = await (await templates.GET(get())).json();
    const saved = emails.find((e: { key: string }) => e.key === "ticket_confirmation");
    expect(saved).toMatchObject({ isDefault: false, updatedBy: "admin@dineatnight.com", fields: { subject: "Your {eventTitle} ticket" } });
  });

  it("refuses unknown placeholders and writes nothing", async () => {
    const res = await templates.POST(post({ key: "ticket_confirmation", fields: { ...fields, outro: "Order {orderRef}" } }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("{orderRef}");
    expect(fake.store.has("email_templates/ticket_confirmation")).toBe(false);
  });

  it("refuses an unknown email", async () => {
    expect((await templates.POST(post({ key: "admin_contact", fields }))).status).toBe(400);
  });

  it("reset removes the saved wording", async () => {
    fake.store.set("email_templates/order_delivered", { subject: "x", heading: "y", intro: "z" });
    expect((await templates.POST(post({ key: "order_delivered", reset: true }))).status).toBe(200);
    expect(fake.store.has("email_templates/order_delivered")).toBe(false);
  });

  it("still takes the vendor approval shape ({ package, subject, preview, body })", async () => {
    const res = await templates.POST(post({ package: "standard", subject: "Hi {brandName}", preview: "", body: "Welcome {ownerName}" }));
    expect(res.status).toBe(200);
    expect(fake.store.get("email_templates/vendor_standard")).toMatchObject({ subject: "Hi {brandName}", body: "Welcome {ownerName}" });
    const bad = await templates.POST(post({ package: "standard", subject: "Hi", preview: "", body: "{fee}" }));
    expect(bad.status).toBe(400);
  });
});

describe("POST /api/admin/email-templates/preview", () => {
  it("renders every email as being edited, flagging unknown placeholders without refusing", async () => {
    for (const def of SITE_EMAILS) {
      const res = await preview.POST(post({ key: def.key, fields: { ...def.defaults, subject: `${def.defaults.subject} {oops}` } }, "email-templates/preview"));
      expect(res.status, def.key).toBe(200);
      const data = await res.json();
      expect(data.html, def.key).toContain("<!DOCTYPE html>");
      expect(data.unknown, def.key).toEqual(["{oops}"]);
    }
  });

  it("still previews a vendor approval email for a particular vendor", async () => {
    const res = await preview.POST(post({ template: { subject: "Hi {brandName}", body: "x" }, brandName: "Suya" }, "email-templates/preview"));
    expect((await res.json()).subject).toBe("Hi Suya");
  });
});

describe("Test Emails send the saved wording", () => {
  it("even when this server had the old wording cached", async () => {
    const send = () => testEmail.POST(post({ to: "me@x.com", templates: ["contact-confirmation"] }, "test-email"));
    await send();
    expect(resendApi.send.mock.calls.at(-1)![0].subject).toBe("We got your message — Dine At Night");
    // Saved from another server instance: this one's cache doesn't know
    fake.store.set("email_templates/contact_confirmation", { ...defaultFields("contact_confirmation"), subject: "Thanks, {name}" });
    const data = await (await send()).json();
    expect(data.results).toEqual([{ template: "contact-confirmation", ok: true }]);
    expect(resendApi.send.mock.calls.at(-1)![0].subject).toBe("Thanks, Test Customer");
  });
});
