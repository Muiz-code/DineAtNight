import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createFakeFirestore } from "./fakeFirestore";

// ── Mocks ───────────────────────────────────────────────────────────────────
const resendApi = vi.hoisted(() => ({
  send: vi.fn(),
  batchSend: vi.fn(),
}));
vi.mock("resend", () => ({
  Resend: vi.fn(() => ({ emails: { send: resendApi.send }, batch: { send: resendApi.batchSend } })),
}));

const session = vi.hoisted(() => ({ getAdminEmail: vi.fn() }));
vi.mock("@/lib/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/session")>()),
  ...session,
}));

const fbAdmin = vi.hoisted(() => ({ getStorageFileInfo: vi.fn(), adminDb: vi.fn() }));
vi.mock("@/lib/firebase-admin", () => fbAdmin);

const { POST: send } = await import("@/app/api/admin/newsletter/route");
const { POST: preview } = await import("@/app/api/admin/newsletter/preview/route");

const MB = 1024 * 1024;
const PDF = {
  path: "newsletters/attachments/1700000000000-ab12/Vendor pack.pdf",
  filename: "Vendor pack.pdf",
  size: 2 * MB,
  contentType: "application/pdf",
};
const DOWNLOAD_URL = "https://firebasestorage.googleapis.com/v0/b/b/o/newsletters%2Fattachments%2Fx.pdf?alt=media&token=t";

function request(body: object, url = "http://localhost/api/admin/newsletter") {
  return new NextRequest(url, { method: "POST", body: JSON.stringify(body) });
}
const base = {
  emails: ["a@x.com", "b@x.com"],
  subject: "Edition 3",
  bodyHtml: '<p>Hello <strong>all</strong></p><script>alert(1)</script>',
  audience: "subscribers",
};

let fake = createFakeFirestore();
const today = () => new Date().toISOString().slice(0, 10);

beforeEach(() => {
  vi.clearAllMocks();
  // Today's email allowance (lib/emailQuota.ts) lives in Firestore
  fake = createFakeFirestore();
  fbAdmin.adminDb.mockImplementation(() => fake.db);
  session.getAdminEmail.mockResolvedValue("admin@dineatnight.com");
  resendApi.send.mockResolvedValue({ data: { id: "e1" }, error: null });
  resendApi.batchSend.mockResolvedValue({ data: { data: [] }, error: null });
  fbAdmin.getStorageFileInfo.mockResolvedValue({ size: 2 * MB, contentType: "application/pdf", downloadUrl: DOWNLOAD_URL });
});

describe("POST /api/admin/newsletter", () => {
  it("needs an admin", async () => {
    session.getAdminEmail.mockResolvedValue(null);
    expect((await send(request(base))).status).toBe(401);
    expect(resendApi.batchSend).not.toHaveBeenCalled();
  });

  it("without attachments: batch-sends, and returns the sanitized body for Sent history", async () => {
    const res = await send(request(base));
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data).toMatchObject({ ok: true, sent: 2, failed: 0, recipients: ["a@x.com", "b@x.com"], attachments: [] });
    expect(data.bodyHtml).toBe("<p>Hello <strong>all</strong></p>");
    expect(data.text).toBe("Hello all");
    expect(resendApi.send).not.toHaveBeenCalled();
    const [messages] = resendApi.batchSend.mock.calls[0];
    expect(messages).toHaveLength(2);
    expect(messages[0].html).not.toContain("<script>");
    expect(messages[0].headers["List-Unsubscribe"]).toBeTruthy();
    expect(fbAdmin.getStorageFileInfo).not.toHaveBeenCalled();
  });

  it("with attachments: sends one by one with each file as a Resend attachment fetched by URL", async () => {
    const res = await send(request({ ...base, attachments: [PDF] }));
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data).toMatchObject({ ok: true, sent: 2, recipients: ["a@x.com", "b@x.com"], attachments: [PDF] });
    expect(fbAdmin.getStorageFileInfo).toHaveBeenCalledWith(PDF.path);
    expect(resendApi.batchSend).not.toHaveBeenCalled();
    expect(resendApi.send).toHaveBeenCalledTimes(2);
    const msg = resendApi.send.mock.calls[0][0];
    expect(msg.to).toBe("a@x.com");
    expect(msg.attachments).toEqual([{ filename: "Vendor pack.pdf", path: DOWNLOAD_URL }]);
    expect(msg.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  });

  it("vendor sends with attachments keep no unsubscribe headers", async () => {
    await send(request({ ...base, emails: ["v@x.com"], audience: "vendors", attachments: [PDF] }));
    const msg = resendApi.send.mock.calls[0][0];
    expect(msg.headers).toBeUndefined();
    expect(msg.html).toContain("approved Dine At Night vendor");
  });

  it("refuses an attachment outside the attachments folder without looking it up", async () => {
    const res = await send(request({ ...base, attachments: [{ ...PDF, path: "vendors/logo.png" }] }));
    expect(res.status).toBe(400);
    expect(fbAdmin.getStorageFileInfo).not.toHaveBeenCalled();
    expect(resendApi.send).not.toHaveBeenCalled();
  });

  it("refuses a file type that can't be attached", async () => {
    const res = await send(request({ ...base, attachments: [{ ...PDF, filename: "run.exe" }] }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/can't be attached/);
  });

  it("says so plainly when an attachment was deleted from storage", async () => {
    fbAdmin.getStorageFileInfo.mockResolvedValue(null);
    const res = await send(request({ ...base, attachments: [PDF] }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('"Vendor pack.pdf" is no longer available. Remove it and attach it again.');
    expect(resendApi.send).not.toHaveBeenCalled();
  });

  it("checks the stored size, not the size the browser reported", async () => {
    fbAdmin.getStorageFileInfo.mockResolvedValue({ size: 11 * MB, contentType: "application/pdf", downloadUrl: DOWNLOAD_URL });
    const res = await send(request({ ...base, attachments: [PDF] }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/up to 10 MB/);
    expect(resendApi.send).not.toHaveBeenCalled();
  });

  it("gives a plain message (details in the log) when storage can't be reached", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fbAdmin.getStorageFileInfo.mockRejectedValue(new Error("permission denied"));
    const res = await send(request({ ...base, attachments: [PDF] }));
    expect(res.status).toBe(500);
    const { error } = await res.json();
    expect(error).not.toMatch(/permission|storage/i);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("refuses more recipients per request than the page sends when there are attachments", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const emails = Array.from({ length: 26 }, (_, i) => `u${i}@x.com`);
    const res = await send(request({ ...base, emails, attachments: [PDF] }));
    expect(res.status).toBe(400);
    expect(resendApi.send).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("only lists the addresses that were actually sent to", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    resendApi.send
      .mockResolvedValueOnce({ data: null, error: { message: "rate limited" } })
      .mockResolvedValueOnce({ data: { id: "e2" }, error: null });
    const data = await (await send(request({ ...base, attachments: [PDF] }))).json();
    expect(data).toMatchObject({ ok: true, sent: 1, failed: 1, recipients: ["b@x.com"] });
    log.mockRestore();
  });

  it("still sends old plain-text newsletters (Resend to new from Sent history)", async () => {
    const res = await send(request({ emails: ["c@x.com"], subject: "Old", body: "Line <1>\n\nLine 2", linkUrl: "https://dineatnight.com/event", linkLabel: "Events", audience: "subscribers" }));
    expect(res.status).toBe(200);
    const [messages] = resendApi.batchSend.mock.calls[0];
    expect(messages[0].html).toContain("Line &lt;1&gt;");
    expect(messages[0].html).toContain('href="https://dineatnight.com/event"');
    expect(messages[0].text).toContain("Events: https://dineatnight.com/event");
  });

  it("refuses an empty message", async () => {
    expect((await send(request({ ...base, bodyHtml: "<p></p>" }))).status).toBe(400);
    expect((await send(request({ ...base, subject: "  " }))).status).toBe(400);
  });

  it("test sends go to one address with [TEST] in the subject", async () => {
    await send(request({ ...base, emails: ["me@x.com"], test: true, attachments: [PDF] }));
    expect(resendApi.send.mock.calls[0][0].subject).toBe("[TEST] Edition 3");
    expect((await send(request({ ...base, test: true }))).status).toBe(400);
  });
});

describe("today's allowance (lib/emailQuota.ts)", () => {
  it("list sends take from Resend's newsletter allowance, and give back what failed", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    resendApi.send
      .mockResolvedValueOnce({ data: null, error: { message: "rate limited" } })
      .mockResolvedValueOnce({ data: { id: "e2" }, error: null });
    await send(request({ ...base, attachments: [PDF] }));
    expect(fake.store.get(`email_quota/resend-${today()}`)).toMatchObject({ sent: 1, newsletter: 1 });
    log.mockRestore();
  });

  it("refuses a list send once today's allowance is used up, sending nothing", async () => {
    fake.store.set(`email_quota/resend-${today()}`, { sent: 70, newsletter: 70 });
    const res = await send(request(base));
    expect(res.status).toBe(429);
    expect((await res.json()).error).toMatch(/allowance is used up/);
    expect(resendApi.batchSend).not.toHaveBeenCalled();
    expect(fake.store.get(`email_quota/resend-${today()}`)).toMatchObject({ sent: 70, newsletter: 70 });
  });

  it("test sends still go, and are counted like ticket emails", async () => {
    fake.store.set(`email_quota/resend-${today()}`, { sent: 70, newsletter: 70 });
    expect((await send(request({ ...base, emails: ["me@x.com"], test: true }))).status).toBe(200);
    expect(fake.store.get(`email_quota/resend-${today()}`)).toMatchObject({ sent: 71, newsletter: 70 });
  });
});

describe("POST /api/admin/newsletter/preview", () => {
  it("renders the sanitized email without sending", async () => {
    const res = await preview(request(base, "http://localhost/api/admin/newsletter/preview"));
    const { html } = await res.json();
    expect(html).toContain("<strong");
    expect(html).not.toContain("<script>");
    expect(html).toContain("Unsubscribe");
    expect(resendApi.send).not.toHaveBeenCalled();
    expect(resendApi.batchSend).not.toHaveBeenCalled();
  });
});

describe("Send a copy to", () => {
  it("copies go out one each, without the unsubscribe link or list headers", async () => {
    const res = await send(request({ ...base, emails: ["sponsor@brand.com"], copy: true }));
    const data = await res.json();
    expect(data).toMatchObject({ ok: true, sent: 1, recipients: ["sponsor@brand.com"] });
    const [messages] = resendApi.batchSend.mock.calls[0];
    expect(messages).toHaveLength(1);
    expect(messages[0].headers).toBeUndefined();
    expect(messages[0].html).not.toContain("/unsubscribe");
    expect(messages[0].html).not.toContain("approved Dine At Night vendor");
    // …whereas the same email to the list carries it
    await send(request(base));
    const [listMessages] = resendApi.batchSend.mock.calls[1];
    expect(listMessages[0].html).toContain("/unsubscribe");
  });

  it("refuses more copies than the limit", async () => {
    const emails = Array.from({ length: 21 }, (_, i) => `p${i}@x.com`);
    expect((await send(request({ ...base, emails, copy: true }))).status).toBe(400);
    expect(resendApi.batchSend).not.toHaveBeenCalled();
  });
});
