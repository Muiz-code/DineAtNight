import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// "Send test" goes the way a real campaign does: Mailjet first, then Resend
const resendApi = vi.hoisted(() => ({ send: vi.fn(), batchSend: vi.fn() }));
vi.mock("resend", () => ({
  Resend: vi.fn(() => ({ emails: { send: resendApi.send }, batch: { send: resendApi.batchSend } })),
}));
const session = vi.hoisted(() => ({ getAdminEmail: vi.fn() }));
vi.mock("@/lib/session", async (orig) => ({ ...(await orig<typeof import("@/lib/session")>()), ...session }));
vi.mock("@/lib/firebase-admin", () => ({ getStorageFileInfo: vi.fn(), adminDb: vi.fn() }));
const quota = vi.hoisted(() => ({ recordEmailSent: vi.fn(async () => {}), reserveNewsletterQuota: vi.fn(), releaseNewsletterQuota: vi.fn() }));
vi.mock("@/lib/emailQuota", () => quota);
const mailjet = vi.hoisted(() => ({ isMailjetConfigured: vi.fn(), sendMailjet: vi.fn() }));
vi.mock("@/lib/mailjet", () => mailjet);

const { POST } = await import("@/app/api/admin/newsletter/route");

const req = (body: object) => new NextRequest("http://localhost/api/admin/newsletter", { method: "POST", body: JSON.stringify(body) });
const test = { emails: ["me@x.com"], subject: "Edition 3", bodyHtml: "<p>Hello</p>", audience: "subscribers", test: true };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RESEND_API_KEY = "re_test";
  session.getAdminEmail.mockResolvedValue("admin@dineatnight.com");
  resendApi.batchSend.mockResolvedValue({ data: { data: [] }, error: null });
});

describe("Send test", () => {
  it("goes through Mailjet when it's set up, and says so", async () => {
    mailjet.isMailjetConfigured.mockReturnValue(true);
    mailjet.sendMailjet.mockResolvedValue({ results: [{ status: "sent" }] });
    const data = await (await POST(req(test))).json();
    expect(data).toMatchObject({ ok: true, sent: 1, provider: "mailjet", recipients: ["me@x.com"] });
    const [[messages]] = mailjet.sendMailjet.mock.calls;
    expect(messages[0]).toMatchObject({ to: "me@x.com", subject: "[TEST] Edition 3" });
    expect(resendApi.batchSend).not.toHaveBeenCalled();
    expect(quota.recordEmailSent).toHaveBeenCalledWith("mailjet", 1);
  });

  it("falls back to Resend if Mailjet refuses it", async () => {
    mailjet.isMailjetConfigured.mockReturnValue(true);
    mailjet.sendMailjet.mockResolvedValue({ results: [{ status: "failed", error: "sender not active" }] });
    const data = await (await POST(req(test))).json();
    expect(data).toMatchObject({ ok: true, provider: "resend" });
    expect(resendApi.batchSend).toHaveBeenCalledTimes(1);
  });

  it("uses Resend when Mailjet isn't set up", async () => {
    mailjet.isMailjetConfigured.mockReturnValue(false);
    const data = await (await POST(req(test))).json();
    expect(data).toMatchObject({ ok: true, provider: "resend" });
    expect(mailjet.sendMailjet).not.toHaveBeenCalled();
  });
});
