import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createFakeFirestore } from "./fakeFirestore";

// ── Mocks: nothing here reaches Firestore, Storage, Resend or Mailjet ──────────
let fake = createFakeFirestore();
const fbAdmin = vi.hoisted(() => ({
  adminDb: vi.fn(),
  getStorageFileInfo: vi.fn(),
  downloadStorageFile: vi.fn(),
}));
vi.mock("@/lib/firebase-admin", () => fbAdmin);

const resendApi = vi.hoisted(() => ({ send: vi.fn(), batchSend: vi.fn() }));
vi.mock("resend", () => ({
  Resend: vi.fn(() => ({ emails: { send: resendApi.send }, batch: { send: resendApi.batchSend } })),
}));

const session = vi.hoisted(() => ({ getAdminEmail: vi.fn() }));
vi.mock("@/lib/session", async (orig) => ({ ...(await orig<typeof import("@/lib/session")>()), ...session }));

const afterFns = vi.hoisted(() => [] as (() => Promise<unknown>)[]);
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  after: (fn: () => Promise<unknown>) => void afterFns.push(fn),
}));

const quota = await import("@/lib/emailQuota");
const sender = await import("@/lib/newsletterSender");
const { composeSummary, estimateQueue } = await import("@/lib/newsletterQueue");
type CampaignProgress = import("@/lib/newsletterQueue").CampaignProgress;
const { POST: createRoute } = await import("@/app/api/admin/newsletter/campaigns/route");
const { POST: actionRoute } = await import("@/app/api/admin/newsletter/campaigns/[id]/route");
const { GET: cronRoute } = await import("@/app/api/cron/newsletters/route");

// ── Helpers ────────────────────────────────────────────────────────────────────
const DAY1 = Date.UTC(2026, 11, 2, 9, 0); // 2 Dec 2026, 10:00 Lagos
const DAY2 = Date.UTC(2026, 11, 3, 7, 5); // the next morning's cron run
const DAY3 = Date.UTC(2026, 11, 4, 7, 5);
const MB = 1024 * 1024;

/** Mailjet's Send API as a fetch mock: records each call's messages; every message succeeds unless `fail` says no */
let mailjetCalls: { Messages: { To: { Email: string }[]; Headers?: Record<string, string>; Attachments?: unknown[]; HTMLPart: string }[] }[] = [];
let mailjetFail: (email: string) => boolean = () => false;
let mailjetStatus = 200;
function mailjetFetch() {
  return vi.fn(async (url: string, init: RequestInit) => {
    if (!String(url).startsWith("https://api.mailjet.com/v3.1/send")) throw new Error(`unexpected fetch ${url}`);
    const body = JSON.parse(String(init.body));
    mailjetCalls.push(body);
    if (mailjetStatus !== 200) return new Response(JSON.stringify({ ErrorMessage: "nope" }), { status: mailjetStatus });
    return new Response(
      JSON.stringify({
        Messages: body.Messages.map((m: { To: { Email: string }[] }) =>
          mailjetFail(m.To[0].Email)
            ? { Status: "error", Errors: [{ ErrorCode: "mj-0013", ErrorMessage: "rejected", StatusCode: 400 }] }
            : { Status: "success", To: [{ Email: m.To[0].Email }] },
        ),
      }),
      { status: 200 },
    );
  });
}

const mailjetTo = () => mailjetCalls.flatMap((c) => c.Messages.map((m) => m.To[0].Email));
const resendTo = () => [
  ...resendApi.batchSend.mock.calls.flatMap(([msgs]) => (msgs as { to: string }[]).map((m) => m.to)),
  ...resendApi.send.mock.calls.map(([m]) => (m as { to: string }).to),
];
const everyoneSent = () => [...mailjetTo(), ...resendTo()];

const emails = (n: number, prefix = "u") => Array.from({ length: n }, (_, i) => `${prefix}${i}@x.com`);

const base = {
  subject: "Edition 3",
  bodyHtml: "<p>Hello</p>",
  text: "Hello",
  audience: "subscribers" as const,
  attachments: [],
  copies: [] as string[],
  createdBy: "admin@dineatnight.com",
};

const run = (id: string, at: number) =>
  sender.runCampaign(id, { deadline: at + 240_000, now: () => at, sleep: async () => {} });

const campaign = (id: string) => fake.store.get(`newsletters/${id}`) as Record<string, unknown> & {
  status: string; progress: CampaignProgress; copiedTo: string[]; lastError: string; nextRunAt: number | null;
};

function setLimits(mailjet: number, resend: number) {
  vi.stubEnv("MAILJET_DAILY_LIMIT", String(mailjet));
  vi.stubEnv("RESEND_NEWSLETTER_DAILY_LIMIT", String(resend));
}

beforeEach(() => {
  vi.clearAllMocks();
  fake = createFakeFirestore();
  fbAdmin.adminDb.mockImplementation(() => fake.db);
  mailjetCalls = [];
  mailjetFail = () => false;
  mailjetStatus = 200;
  afterFns.length = 0;
  vi.stubGlobal("fetch", mailjetFetch());
  vi.stubEnv("MAILJET_API_KEY", "mj_key");
  vi.stubEnv("MAILJET_SECRET_KEY", "mj_secret");
  setLimits(190, 70);
  resendApi.send.mockResolvedValue({ data: { id: "e1" }, error: null });
  resendApi.batchSend.mockResolvedValue({ data: { data: [], errors: [] }, error: null });
  session.getAdminEmail.mockResolvedValue("admin@dineatnight.com");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// ── Quota ──────────────────────────────────────────────────────────────────────
describe("email quota", () => {
  const limits = { daily: 100, newsletterDaily: 70, monthly: 3000 };
  const counts = (daySent: number, dayNews: number, monthSent = daySent) => ({
    day: { sent: daySent, newsletter: dayNews },
    month: { sent: monthSent, newsletter: dayNews },
  });

  it("newsletters get 70 of Resend's 100, less when ticket emails ate into the rest", () => {
    expect(quota.newsletterAllowance("resend", counts(0, 0), limits)).toBe(70);
    expect(quota.newsletterAllowance("resend", counts(20, 0), limits)).toBe(70); // 20 tickets: still within their 30
    expect(quota.newsletterAllowance("resend", counts(45, 0), limits)).toBe(55); // a busy ticket day
    expect(quota.newsletterAllowance("resend", counts(90, 70), limits)).toBe(0);
    // Near the end of the month the month's 3,000 binds, keeping today's ticket room
    expect(quota.newsletterAllowance("resend", counts(0, 0, 2950), limits)).toBe(20);
  });

  it("reserves in a transaction, never past the cap, and gives back what wasn't sent", async () => {
    setLimits(190, 70);
    const a = await quota.reserveNewsletterQuota("resend", 50, DAY1);
    const b = await quota.reserveNewsletterQuota("resend", 50, DAY1);
    expect([a.granted, b.granted]).toEqual([50, 20]);
    expect((await quota.reserveNewsletterQuota("resend", 5, DAY1)).granted).toBe(0);
    await quota.releaseNewsletterQuota(a, 10);
    expect(fake.store.get("email_quota/resend-2026-12-02")).toMatchObject({ sent: 60, newsletter: 60 });
    expect(fake.store.get("email_quota/resend-2026-12")).toMatchObject({ sent: 60 });
    expect((await quota.reserveNewsletterQuota("resend", 50, DAY1)).granted).toBe(10);
    // A new UTC day starts again
    expect((await quota.reserveNewsletterQuota("resend", 50, DAY2)).granted).toBe(50);
  });

  it("ticket, vendor and test emails are counted, and shrink what newsletters may use", async () => {
    await quota.recordEmailSent("resend", 45, DAY1);
    expect(fake.store.get("email_quota/resend-2026-12-02")).toMatchObject({ sent: 45, newsletter: 0 });
    expect((await quota.reserveNewsletterQuota("resend", 100, DAY1)).granted).toBe(55);
  });

  it("counting never breaks the email that was sent", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fbAdmin.adminDb.mockImplementation(() => { throw new Error("no firestore"); });
    await expect(quota.recordEmailSent("resend", 1)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("lib/resend.ts sends count towards Resend", async () => {
    const { sendContactConfirmationEmail } = await import("@/lib/resend");
    await sendContactConfirmationEmail({ name: "Ada", email: "ada@x.com", topic: "General" });
    expect(resendApi.send).toHaveBeenCalledTimes(1);
    const today = new Date().toISOString().slice(0, 10);
    expect(fake.store.get(`email_quota/resend-${today}`)).toMatchObject({ sent: 1, newsletter: 0 });
  });
});

// ── Routing, caps and the queue ─────────────────────────────────────────────────
describe("queued campaigns", () => {
  it("copies go first, then Mailjet up to its cap, then Resend up to its cap; the rest waits for tomorrow", async () => {
    setLimits(3, 2);
    const list = emails(8);
    const { id } = await sender.createCampaign({ ...base, emails: list, copies: ["sponsor@brand.com"] }, DAY1);

    const out = await run(id, DAY1);
    expect(out).toMatchObject({ ran: true, reason: "quota", sentNow: 4, copiesSentNow: 1, status: "scheduled" });
    // Copy first, through Mailjet; then the list in order
    expect(mailjetTo()).toEqual(["sponsor@brand.com", "u0@x.com", "u1@x.com"]);
    expect(resendTo()).toEqual(["u2@x.com", "u3@x.com"]);
    // Copies carry their own unsubscribe link, like list sends
    expect(mailjetCalls[0].Messages[0].Headers?.["List-Unsubscribe"]).toBeTruthy();
    expect(mailjetCalls[0].Messages[0].HTMLPart).toContain("/unsubscribe");
    expect(mailjetCalls[0].Messages[0].HTMLPart).not.toContain("approved Dine At Night vendor");
    // (copies and the list go in separate calls)
    expect(mailjetCalls[1].Messages[0].Headers?.["List-Unsubscribe"]).toBeTruthy();

    const c = campaign(id);
    expect(c.progress).toMatchObject({ total: 8, sent: 4, copiesSent: 1, pending: 4, byProvider: { mailjet: 3, resend: 2 } });
    expect(c.copiedTo).toEqual(["sponsor@brand.com"]);
    expect(c.nextRunAt).toBe(Date.UTC(2026, 11, 3));
    expect(fake.store.get("email_quota/mailjet-2026-12-02")).toMatchObject({ sent: 3, newsletter: 3 });
    expect(fake.store.get("email_quota/resend-2026-12-02")).toMatchObject({ sent: 2, newsletter: 2 });

    // Same day again: nothing left today, nobody sent twice
    expect((await run(id, DAY1 + 3600_000)).sentNow).toBe(0);

    // Next day carries on, then finishes
    expect((await run(id, DAY2)).sentNow).toBe(4);
    expect(campaign(id).status).toBe("done");
    expect(campaign(id).recipientCount).toBe(8);
    expect(everyoneSent().sort()).toEqual([...list, "sponsor@brand.com"].sort());
  });

  it("vendor campaigns carry the vendor note and an unsubscribe link, and skip vendors who unsubscribed", async () => {
    fake.store.set("suppressed_emails/gone@x.com", { reason: "unsubscribed" });
    const { id } = await sender.createCampaign({ ...base, audience: "vendors", emails: ["v@x.com", "gone@x.com"] }, DAY1);
    await run(id, DAY1);
    expect(everyoneSent()).toEqual(["v@x.com"]);
    const [msg] = mailjetCalls[0].Messages;
    expect(msg.Headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(msg.HTMLPart).toContain("approved Dine At Night vendor");
    expect(msg.HTMLPart).toContain(">Unsubscribe</a>");
  });

  it("without Mailjet keys, sends through Resend only, within its cap", async () => {
    vi.stubEnv("MAILJET_API_KEY", "");
    setLimits(190, 3);
    const { id } = await sender.createCampaign({ ...base, emails: emails(5) }, DAY1);
    const out = await run(id, DAY1);
    expect(out).toMatchObject({ sentNow: 3, status: "scheduled" });
    expect(mailjetCalls).toHaveLength(0);
    expect(resendTo()).toEqual(["u0@x.com", "u1@x.com", "u2@x.com"]);
  });

  it("the daily cron takes the oldest campaign first and is safe to run twice", async () => {
    setLimits(4, 0);
    const older = await sender.createCampaign({ ...base, subject: "Older", emails: emails(3, "a") }, DAY1);
    const newer = await sender.createCampaign({ ...base, subject: "Newer", emails: emails(3, "b") }, DAY1 + 1000);

    const first = await sender.processQueue({ deadline: DAY2 + 240_000, now: () => DAY2, sleep: async () => {} });
    expect(first.sent).toBe(4);
    expect(mailjetTo()).toEqual(["a0@x.com", "a1@x.com", "a2@x.com", "b0@x.com"]);
    expect(campaign(older.id).status).toBe("done");
    expect(campaign(newer.id).status).toBe("scheduled");

    // A second (overlapping or repeated) run the same day sends nobody again
    const second = await sender.processQueue({ deadline: DAY2 + 240_000, now: () => DAY2, sleep: async () => {} });
    expect(second.sent).toBe(0);
    expect(mailjetTo()).toHaveLength(4);
  });

  it("two runs at once: only one gets the campaign", async () => {
    const { id } = await sender.createCampaign({ ...base, emails: emails(30) }, DAY1);
    const [a, b] = await Promise.all([run(id, DAY1), run(id, DAY1)]);
    expect([a.reason, b.reason].sort()).toEqual(["busy", "done"]);
    expect(everyoneSent()).toHaveLength(30);
    expect(new Set(everyoneSent()).size).toBe(30);
  });

  it("a run that died mid-send never sends those people again", async () => {
    const { id } = await sender.createCampaign({ ...base, emails: emails(3) }, DAY1);
    // As a crashed run leaves it: u0 claimed ("c"), lease expired
    fake.store.get(`newsletter_recipients/${id}_0`)!.state = { "0": "c" };
    await run(id, DAY1);
    expect(everyoneSent()).toEqual(["u1@x.com", "u2@x.com"]);
    expect(campaign(id).progress).toMatchObject({ sent: 2, uncertain: 1, pending: 0 });
    expect(campaign(id).status).toBe("done");
  });

  it("skips people who unsubscribed or were removed after the campaign was created", async () => {
    fake.store.set("subscribers/u0@x.com", { email: "u0@x.com" });
    fake.store.set("subscribers/u1@x.com", { email: "u1@x.com" });
    const { id } = await sender.createCampaign({ ...base, emails: [...emails(3), "Buyer@X.com"] }, DAY1);
    fake.store.delete("subscribers/u0@x.com"); // clicked unsubscribe
    fake.store.set("suppressed_emails/buyer@x.com", {}); // "Remove from email list"
    await run(id, DAY1);
    // u2 was never a subscriber (a ticket buyer), so a missing subscriber doc doesn't skip them
    expect(everyoneSent().sort()).toEqual(["u1@x.com", "u2@x.com"]);
    expect(campaign(id).progress).toMatchObject({ sent: 2, skipped: 2, pending: 0 });
  });

  it("refused emails are tried again on later runs, then given up after 3 tries", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("RESEND_API_KEY", ""); // Mailjet only, so every try hits the same refusal
    mailjetFail = (e) => e === "bad@x.com";
    const { id } = await sender.createCampaign({ ...base, emails: ["ok@x.com", "bad@x.com"] }, DAY1);
    await run(id, DAY1);
    expect(campaign(id).progress).toMatchObject({ sent: 1, retrying: 1, pending: 1 });
    expect(campaign(id).status).toBe("scheduled");
    expect(campaign(id).lastError).toMatch(/refused 1 email/);
    // Refused emails give their allowance back
    expect(fake.store.get("email_quota/mailjet-2026-12-02")).toMatchObject({ newsletter: 1 });
    await run(id, DAY2);
    await run(id, DAY3);
    expect(campaign(id).progress).toMatchObject({ sent: 1, failed: 1, pending: 0 });
    expect(campaign(id).status).toBe("done");
    expect(mailjetTo().filter((e) => e === "bad@x.com")).toHaveLength(3);
    log.mockRestore();
  });

  it("when Mailjet refuses the whole call, those people go through Resend without losing a try", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mailjetStatus = 401;
    const { id } = await sender.createCampaign({ ...base, emails: emails(3) }, DAY1);
    const out = await run(id, DAY1);
    expect(out.sentNow).toBe(3);
    expect(resendTo()).toEqual(["u0@x.com", "u1@x.com", "u2@x.com"]);
    expect(campaign(id).progress.byProvider).toEqual({ mailjet: 0, resend: 3 });
    expect(campaign(id).lastError).toMatch(/Mailjet wasn't accepting/);
    // Mailjet's reservation was given back
    expect(fake.store.get("email_quota/mailjet-2026-12-02")).toMatchObject({ newsletter: 0 });
    log.mockRestore();
  });

  it("attachments: Mailjet gets them as Base64, Resend fetches them by URL one email at a time", async () => {
    setLimits(1, 2);
    const pdf = { path: "newsletters/attachments/1-ab/pack.pdf", filename: "pack.pdf", size: 3, contentType: "application/pdf" };
    fbAdmin.getStorageFileInfo.mockResolvedValue({ size: 3, contentType: "application/pdf", downloadUrl: "https://files/pack.pdf" });
    fbAdmin.downloadStorageFile.mockResolvedValue(Buffer.from("PDF"));
    const { id } = await sender.createCampaign({ ...base, emails: emails(3), attachments: [pdf] }, DAY1);
    await run(id, DAY1);
    expect(mailjetCalls[0].Messages[0].Attachments).toEqual([{ ContentType: "application/pdf", Filename: "pack.pdf", Base64Content: Buffer.from("PDF").toString("base64") }]);
    expect(resendApi.batchSend).not.toHaveBeenCalled();
    expect(resendApi.send).toHaveBeenCalledTimes(2);
    expect(resendApi.send.mock.calls[0][0].attachments).toEqual([{ filename: "pack.pdf", path: "https://files/pack.pdf" }]);
    expect(resendApi.send.mock.calls[0][1]).toEqual({ idempotencyKey: `${id}-0-1` });
    expect(campaign(id).status).toBe("done");
  });

  it("an attachment deleted from storage pauses the campaign with a plain message", async () => {
    const pdf = { path: "newsletters/attachments/1-ab/pack.pdf", filename: "pack.pdf", size: 3, contentType: "application/pdf" };
    fbAdmin.getStorageFileInfo.mockResolvedValue(null);
    const { id } = await sender.createCampaign({ ...base, emails: emails(2), attachments: [pdf] }, DAY1);
    await run(id, DAY1);
    expect(everyoneSent()).toHaveLength(0);
    expect(campaign(id).status).toBe("paused");
    expect(campaign(id).lastError).toMatch(/"pack.pdf" is no longer available/);
  });

  it("with attachments, Mailjet calls carry only what fits in one request", async () => {
    const { mailjetMessagesPerCall } = await import("@/lib/mailjet");
    expect(mailjetMessagesPerCall(0, 30_000)).toBe(50);
    expect(mailjetMessagesPerCall(Math.ceil((1 * MB * 4) / 3), 30_000)).toBe(10);
    expect(mailjetMessagesPerCall(Math.ceil((10 * MB * 4) / 3), 30_000)).toBe(1);
  });

  it("stops starting new sends near the time limit, and says more can go today", async () => {
    let t = DAY1;
    const { id } = await sender.createCampaign({ ...base, emails: emails(120) }, DAY1);
    resendApi.batchSend.mockImplementation(async () => ({ data: { data: [], errors: [] }, error: null }));
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      t += 200_000; // each Mailjet call takes "200 s"
      return mailjetFetch()(url, init);
    }));
    const out = await sender.runCampaign(id, { deadline: DAY1 + 240_000, now: () => t, sleep: async () => {} });
    expect(out).toMatchObject({ reason: "time", status: "sending" });
    expect(out.sentNow).toBe(100);
    expect(campaign(id).nextRunAt).toBe(t);
  });

  it("pause stops it, resume carries on, cancel ends it", async () => {
    setLimits(2, 0);
    const { id } = await sender.createCampaign({ ...base, emails: emails(6) }, DAY1);
    await run(id, DAY1);
    expect(await sender.changeCampaign(id, "pause", DAY1)).toEqual({ ok: true, status: "paused" });
    expect((await run(id, DAY2)).reason).toBe("paused");
    expect(mailjetTo()).toHaveLength(2);
    expect(await sender.changeCampaign(id, "resume", DAY2)).toMatchObject({ ok: true });
    expect((await run(id, DAY2)).sentNow).toBe(2);
    expect(await sender.changeCampaign(id, "cancel", DAY2)).toEqual({ ok: true, status: "cancelled" });
    expect((await run(id, DAY3)).ran).toBe(false);
    expect(mailjetTo()).toHaveLength(4);
    expect(campaign(id).progress.pending).toBe(2);
  });

  it("delete removes the campaign and its recipient chunks", async () => {
    const { id } = await sender.createCampaign({ ...base, emails: emails(600) }, DAY1);
    expect(fake.store.has(`newsletter_recipients/${id}_1`)).toBe(true);
    expect(await sender.deleteCampaign(id, DAY1)).toEqual({ ok: true });
    expect([...fake.store.keys()].filter((k) => k.includes(id))).toEqual([]);
  });

  it("stores big lists in chunks of 500", async () => {
    const { id, total } = await sender.createCampaign({ ...base, emails: [...emails(1200), "U0@x.com"] }, DAY1);
    expect(total).toBe(1200); // the duplicate in another case was dropped
    expect(campaign(id).chunkCount).toBe(3);
    expect((fake.store.get(`newsletter_recipients/${id}_2`)!.emails as string[]).length).toBe(200);
  });
});

// ── Summaries ──────────────────────────────────────────────────────────────────
describe("summaries", () => {
  it("compose result", () => {
    expect(composeSummary({ sentNow: 260, copiesSentNow: 0, remaining: 280, status: "scheduled", perDay: 260 })).toBe(
      "Sent 260 now · 280 scheduled over the next 2 days.",
    );
    expect(composeSummary({ sentNow: 260, copiesSentNow: 2, remaining: 200, status: "scheduled", perDay: 260 })).toBe(
      "Sent 260 now · 2 copies sent · 200 scheduled for tomorrow.",
    );
    expect(composeSummary({ sentNow: 40, copiesSentNow: 0, remaining: 0, status: "done", perDay: 260 })).toBe("Sent to all 40.");
  });

  it("queue estimate: oldest first, shared daily allowance", () => {
    const est = estimateQueue(
      [
        { id: "b", createdAtMs: 2, active: true, remaining: 300 },
        { id: "a", createdAtMs: 1, active: true, remaining: 200 },
        { id: "c", createdAtMs: 3, active: false, remaining: 50 },
      ],
      260,
    );
    expect(est).toEqual({ a: { nextRun: 200, daysLeft: 1 }, b: { nextRun: 60, daysLeft: 2 } });
  });
});

// ── Routes ─────────────────────────────────────────────────────────────────────
describe("routes", () => {
  const req = (url: string, body?: object, headers: Record<string, string> = {}) =>
    new NextRequest(url, { method: body ? "POST" : "GET", headers, ...(body ? { body: JSON.stringify(body) } : {}) });

  it("POST /api/admin/newsletter/campaigns sends today's portion and says what's scheduled", async () => {
    setLimits(3, 2);
    const res = await createRoute(req("http://localhost/api/admin/newsletter/campaigns", {
      emails: emails(8), copies: ["sponsor@brand.com"], subject: "Edition 3", bodyHtml: "<p>Hi</p><script>x</script>", audience: "subscribers",
    }));
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data).toMatchObject({ ok: true, sentNow: 4, copiesSentNow: 1, status: "scheduled" });
    expect(data.message).toBe("Sent 4 now · 1 copy sent · 4 scheduled for tomorrow.");
    expect(campaign(data.id).bodyHtml).toBe("<p>Hi</p>");
  });

  it("refuses an invalid copy address before queueing anything", async () => {
    const res = await createRoute(req("http://localhost/api/admin/newsletter/campaigns", {
      emails: emails(2), copies: ["not-an-email"], subject: "s", bodyHtml: "<p>b</p>", audience: "subscribers",
    }));
    expect(res.status).toBe(400);
    expect([...fake.store.keys()].some((k) => k.startsWith("newsletters/"))).toBe(false);
  });

  it("Resend to new never includes anyone the original or an earlier resend was for", async () => {
    fake.store.set("newsletters/OLD1", { subject: "Old", recipients: ["u0@x.com", "U1@x.com"], audience: "subscribers" });
    const first = await (await createRoute(req("http://localhost/api/admin/newsletter/campaigns", {
      emails: emails(3), subject: "Old", body: "Hi", audience: "subscribers", resendOf: "OLD1",
    }))).json();
    expect(first.sentNow).toBe(1); // only u2
    const again = await createRoute(req("http://localhost/api/admin/newsletter/campaigns", {
      emails: emails(3), subject: "Old", body: "Hi", audience: "subscribers", resendOf: "OLD1",
    }));
    expect(again.status).toBe(400);
    expect((await again.json()).error).toBe("No new recipients since this newsletter was sent.");
    expect(everyoneSent()).toEqual(["u2@x.com"]);
  });

  it("Send more now on the Sent tab", async () => {
    setLimits(2, 0);
    const { id } = await sender.createCampaign({ ...base, emails: emails(3) }, Date.now());
    const ctx = { params: Promise.resolve({ id }) };
    const first = await (await actionRoute(req(`http://localhost/api/admin/newsletter/campaigns/${id}`, { action: "send-now" }), ctx)).json();
    expect(first.message).toBe("Sent 2 now · 1 scheduled for tomorrow.");
    const second = await (await actionRoute(req(`http://localhost/api/admin/newsletter/campaigns/${id}`, { action: "send-now" }), ctx)).json();
    expect(second.message).toMatch(/allowance is used up/);
    expect(mailjetTo()).toHaveLength(2);
  });

  it("the cron route needs CRON_SECRET", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("CRON_SECRET", "");
    expect((await cronRoute(req("http://localhost/api/cron/newsletters"))).status).toBe(500);
    vi.stubEnv("CRON_SECRET", "s3cret");
    expect((await cronRoute(req("http://localhost/api/cron/newsletters", undefined, { authorization: "Bearer wrong" }))).status).toBe(401);
    log.mockRestore();
  });

  it("the cron route sends queued campaigns", async () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubEnv("CRON_SECRET", "s3cret");
    await sender.createCampaign({ ...base, emails: emails(2) }, Date.now() - 1000);
    const res = await cronRoute(req("http://localhost/api/cron/newsletters", undefined, { authorization: "Bearer s3cret" }));
    expect(await res.json()).toMatchObject({ ok: true, campaigns: 1, sent: 2, more: false, continued: false });
    expect(afterFns).toHaveLength(0);
    info.mockRestore();
  });
});
