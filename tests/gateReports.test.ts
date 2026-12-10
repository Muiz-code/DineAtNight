import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createFakeFirestore } from "./fakeFirestore";

// Gate reports: an agent's Report button, the admin chat, and the version
// tokens that keep both sides' polling cheap.
let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
const session = vi.hoisted(() => ({ getAdminEmail: vi.fn() }));
vi.mock("@/lib/session", async (orig) => ({ ...(await orig<typeof import("@/lib/session")>()), ...session }));
vi.stubEnv("SESSION_SECRET", "unit-test-secret");
// Phone alerts are tested in scanPush.test.ts; here only that the admin route asks for them
const pushAlerts = vi.hoisted(() => ({ notifyAgent: vi.fn() }));
vi.mock("@/lib/scanPush", () => pushAlerts);
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => unknown) => void fn() }));

const { createReport, listAgentReports, agentAction, adminAction, adminReportsVersion, listAdminReports, reportableAgents } = await import("@/lib/gateReports");
const { createScanner, redeemCode, createScannerSessionValue, revokeScanner, SCANNER_COOKIE } = await import("@/lib/scanners");
const agentRoute = await import("@/app/api/scan/reports/route");
const agentThreadRoute = await import("@/app/api/scan/reports/[id]/route");
const adminRoute = await import("@/app/api/admin/gate-reports/route");
const { cleanText, defaultReportText, initials, parseReportType, reportTypeInfo } = await import("@/lib/gateReportShared");

const T0 = 1_800_000_000_000;
const tunde = { id: "a".repeat(24), name: "Tunde", kind: "staff" as const };
const kemi = { id: "b".repeat(24), name: "Kemi", kind: "staff" as const };

const scannerDoc = (id: string) => fake.db.collection("scanners").doc(id).get();
const metaVersion = async () => (await fake.db.collection("gate_reports_meta").doc("summary").get()).get("version");

beforeEach(() => {
  vi.clearAllMocks();
  session.getAdminEmail.mockResolvedValue(null);
  fake = createFakeFirestore({
    [`scanners/${tunde.id}`]: { kind: "staff", name: "Tunde", sessionId: null, codeHash: null },
    [`scanners/${kemi.id}`]: { kind: "staff", name: "Kemi", sessionId: null, codeHash: null },
    "scanners/cccccccccccccccccccccccc": { kind: "staff", name: "Gone", revoked: true, sessionId: null, codeHash: null },
    "scanners/admin-x": { kind: "admin", name: "Muiz", sessionId: null, codeHash: null },
  });
});

async function newReport(input: Record<string, unknown> = { type: "need_admin" }, actor = tunde, now = T0) {
  const res = await createReport(actor, input, now);
  if ("error" in res) throw new Error(res.error);
  return res.report;
}

describe("shared helpers", () => {
  it("knows the report types and which are urgent", () => {
    expect(parseReportType("lost_phone")).toBe("lost_phone");
    expect(parseReportType("nope")).toBeNull();
    expect(reportTypeInfo("lost_phone").urgent).toBe(true);
    expect(reportTypeInfo("ticket_problem").urgent).toBe(false);
    expect(reportTypeInfo("made-up").key).toBe("other");
  });

  it("trims and caps message text", () => {
    expect(cleanText("  hi  ")).toBe("hi");
    expect(cleanText("   ")).toBeNull();
    expect(cleanText(42)).toBeNull();
    expect(cleanText("x".repeat(5000))).toHaveLength(1000);
  });

  it("writes a first message when the agent sends none", () => {
    expect(defaultReportText("lost_phone", { name: "Kemi" })).toBe("Kemi's phone is missing.");
    expect(defaultReportText("lost_phone", null)).toBe("A gate phone is missing.");
    expect(initials("Tunde Okafor Ade")).toBe("TO");
    expect(initials("  ")).toBe("?");
  });
});

describe("sending a report", () => {
  it("stores it unread for admins and moves both version tokens on", async () => {
    const r = await newReport({ type: "ticket_problem", text: "Says it's already scanned", ticketReference: "abcdef1234" });
    expect(r).toMatchObject({ type: "ticket_problem", status: "open", scannerId: tunde.id, scannerName: "Tunde", adminUnread: true, agentUnread: false, createdAt: T0 });
    expect(r.messages).toEqual([expect.objectContaining({ from: "agent", name: "Tunde", text: "Says it's already scanned", at: T0 })]);
    const v = await metaVersion();
    expect(v).toBeTruthy();
    expect((await scannerDoc(tunde.id)).get("reportsVersion")).toBe(v);
    expect((await scannerDoc(kemi.id)).get("reportsVersion")).toBeUndefined();
  });

  it("needs a known type, and words for \"Something else\"", async () => {
    expect(await createReport(tunde, { type: "party" }, T0)).toEqual({ error: "Choose what you're reporting." });
    expect(await createReport(tunde, { type: "other" }, T0)).toEqual({ error: "Say what happened." });
  });

  it("names whose phone is missing, and fills in the message", async () => {
    const r = await newReport({ type: "lost_phone", phoneOfId: kemi.id });
    expect(r.phoneOf).toEqual({ id: kemi.id, name: "Kemi" });
    expect(r.messages[0].text).toBe("Kemi's phone is missing.");
  });

  it("ignores a phone owner that isn't a gate agent", async () => {
    const r = await newReport({ type: "lost_phone", phoneOfId: "d".repeat(24) });
    expect(r.phoneOf).toBeUndefined();
    const notStaff = await newReport({ type: "lost_phone", phoneOfId: "admin-x" });
    expect(notStaff.phoneOf).toBeUndefined();
  });

  it("drops a ticket reference that isn't one", async () => {
    const r = await newReport({ type: "ticket_problem", ticketReference: "<script>" });
    expect(r.ticketReference).toBeUndefined();
  });

  it("lists agents for the lost-phone picker without removed ones or admins", async () => {
    expect(await reportableAgents()).toEqual([
      { id: kemi.id, name: "Kemi" },
      { id: tunde.id, name: "Tunde" },
    ]);
  });
});

describe("the agent's side", () => {
  it("only sees their own reports, open ones and resolved ones from the last day", async () => {
    const old = await newReport({ type: "need_admin" }, tunde, T0 - 3 * 86_400_000);
    const recent = await newReport({ type: "safety" }, tunde, T0 - 3_600_000);
    await newReport({ type: "need_admin" }, kemi, T0);
    await adminAction("Muiz", old.id, "resolve", undefined, T0 - 2 * 86_400_000);
    await adminAction("Muiz", recent.id, "resolve", undefined, T0 - 1000);
    const stillOpen = await newReport({ type: "scanner_problem" }, tunde, T0 - 5 * 86_400_000);
    const list = await listAgentReports(tunde.id, T0);
    expect(list.map((r) => r.id)).toEqual([recent.id, stillOpen.id]);
  });

  it("replies reopen a resolved report and make it unread for admins", async () => {
    const r = await newReport();
    await adminAction("Muiz", r.id, "resolve", undefined, T0 + 1);
    const res = await agentAction(tunde, r.id, "reply", "They came back", T0 + 2);
    expect(res).toMatchObject({ report: { status: "open", adminUnread: true, agentUnread: false } });
    if ("report" in res) expect(res.report.messages.at(-1)).toMatchObject({ from: "agent", text: "They came back" });
  });

  it("can't touch another agent's report", async () => {
    const r = await newReport({ type: "need_admin" }, kemi);
    expect(await agentAction(tunde, r.id, "reply", "hi")).toEqual({ error: "Report not found.", status: 404 });
  });

  it("marking seen only writes when there's something unseen", async () => {
    const r = await newReport();
    const before = await metaVersion();
    expect(await agentAction(tunde, r.id, "seen", undefined, T0 + 5)).toMatchObject({ report: { agentUnread: false } });
    expect(await metaVersion()).toBe(before);
    await adminAction("Muiz", r.id, "reply", "On my way", T0 + 10);
    const res = await agentAction(tunde, r.id, "seen", undefined, T0 + 20);
    expect(res).toMatchObject({ report: { agentUnread: false, agentSeenAt: T0 + 20 } });
  });

  it("refuses empty replies and bad ids", async () => {
    const r = await newReport();
    expect(await agentAction(tunde, r.id, "reply", "   ")).toEqual({ error: "Write a message first.", status: 400 });
    expect(await agentAction(tunde, "../x", "reply", "hi")).toEqual({ error: "Report not found.", status: 404 });
  });
});

describe("the admin's side", () => {
  it("opening marks it seen (the agent sees Seen)", async () => {
    const r = await newReport();
    const res = await adminAction("Muiz", r.id, "seen", undefined, T0 + 3);
    expect(res).toMatchObject({ report: { adminUnread: false, adminSeenAt: T0 + 3 } });
  });

  it("a reply goes to the agent's phone: unread for them and their version moves on", async () => {
    const r = await newReport();
    const before = (await scannerDoc(tunde.id)).get("reportsVersion");
    const res = await adminAction("Muiz", r.id, "reply", "Don't let them in", T0 + 4);
    expect(res).toMatchObject({ report: { agentUnread: true, adminUnread: false } });
    if ("report" in res) expect(res.report.messages.at(-1)).toMatchObject({ from: "admin", name: "Muiz", text: "Don't let them in" });
    expect((await scannerDoc(tunde.id)).get("reportsVersion")).not.toBe(before);
  });

  it("resolving tells the agent; reopening brings it back", async () => {
    const r = await newReport();
    expect(await adminAction("Muiz", r.id, "resolve", undefined, T0 + 5)).toMatchObject({
      report: { status: "resolved", resolvedBy: "Muiz", resolvedAt: T0 + 5, agentUnread: true, adminUnread: false },
    });
    expect(await adminAction("Muiz", r.id, "reopen", undefined, T0 + 6)).toMatchObject({ report: { status: "open" } });
  });

  it("lists every report, newest activity first", async () => {
    const a = await newReport({ type: "need_admin" }, tunde, T0);
    const b = await newReport({ type: "safety" }, kemi, T0 + 10);
    await adminAction("Muiz", a.id, "reply", "Coming", T0 + 20);
    expect((await listAdminReports()).map((r) => r.id)).toEqual([a.id, b.id]);
  });

  it("adds the ticket holder's name so admins can tell customers apart", async () => {
    await fake.db.collection("tickets").doc("DAN-ADA1").set({ name: "Ada Obi", eventId: "e1", status: "paid" });
    const withName = await newReport({ type: "ticket_problem", ticketReference: "DAN-ADA1" }, tunde, T0);
    const unknown = await newReport({ type: "ticket_problem", ticketReference: "DAN-NOPE" }, tunde, T0 + 1);
    const none = await newReport({ type: "need_admin" }, tunde, T0 + 2);
    const list = await listAdminReports();
    expect(list.find((r) => r.id === withName.id)?.ticketHolder).toBe("Ada Obi");
    expect(list.find((r) => r.id === unknown.id)?.ticketHolder).toBeUndefined();
    expect(list.find((r) => r.id === none.id)?.ticketHolder).toBeUndefined();
    // Never stored on the report itself
    expect((await fake.db.collection("gate_reports").doc(withName.id).get()).get("ticketHolder")).toBeUndefined();
  });

  it("refuses unknown actions", async () => {
    const r = await newReport();
    expect(await adminAction("Muiz", r.id, "delete", undefined)).toEqual({ error: "Invalid request.", status: 400 });
  });
});

/* ── Routes ── */

async function agentCookie(name = "Ola") {
  const { id, code } = await createScanner(name, "Admin");
  const s = await redeemCode(code);
  return { id, cookie: await createScannerSessionValue(s!.scannerId, s!.sessionId) };
}
const agentReq = (cookie: string, path = "", init?: { method: string; body: string }) => {
  const req = new NextRequest(`http://localhost/api/scan/reports${path}`, init);
  req.cookies.set(SCANNER_COOKIE, cookie);
  return req;
};

describe("agent routes", () => {
  it("send, then poll: full list first, \"unchanged\" until something changes", async () => {
    const { cookie } = await agentCookie();
    const sent = await agentRoute.POST(agentReq(cookie, "", { method: "POST", body: JSON.stringify({ type: "need_admin" }) }));
    expect(sent.status).toBe(200);
    const { report } = await sent.json();

    const first = await (await agentRoute.GET(agentReq(cookie))).json();
    expect(first.reports.map((r: { id: string }) => r.id)).toEqual([report.id]);
    const again = await (await agentRoute.GET(agentReq(cookie, `?v=${first.version}`))).json();
    expect(again).toEqual({ version: first.version, unchanged: true });

    await adminAction("Muiz", report.id, "reply", "On my way");
    const after = await (await agentRoute.GET(agentReq(cookie, `?v=${first.version}`))).json();
    expect(after.unchanged).toBeUndefined();
    expect(after.reports[0].agentUnread).toBe(true);
  });

  it("replies and marks seen in their own thread", async () => {
    const { cookie } = await agentCookie();
    const { report } = await (await agentRoute.POST(agentReq(cookie, "", { method: "POST", body: JSON.stringify({ type: "safety" }) }))).json();
    const res = await agentThreadRoute.POST(
      agentReq(cookie, `/${report.id}`, { method: "POST", body: JSON.stringify({ action: "reply", text: "Two people fighting" }) }),
      { params: Promise.resolve({ id: report.id }) },
    );
    expect(res.status).toBe(200);
    expect((await res.json()).report.messages).toHaveLength(2);
  });

  it("turns away a logged-out or revoked phone", async () => {
    const { id, cookie } = await agentCookie();
    await revokeScanner(id);
    expect((await agentRoute.GET(agentReq(cookie))).status).toBe(401);
    expect((await agentRoute.POST(agentReq(cookie, "", { method: "POST", body: JSON.stringify({ type: "need_admin" }) }))).status).toBe(401);
    expect((await agentRoute.GET(new NextRequest("http://localhost/api/scan/reports"))).status).toBe(401);
  });

  it("says plainly what's missing", async () => {
    const { cookie } = await agentCookie();
    const res = await agentRoute.POST(agentReq(cookie, "", { method: "POST", body: JSON.stringify({ type: "other" }) }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Say what happened." });
  });
});

describe("admin route", () => {
  const adminGet = (v = "") => new NextRequest(`http://localhost/api/admin/gate-reports${v ? `?v=${v}` : ""}`);
  const adminPost = (body: object) => new NextRequest("http://localhost/api/admin/gate-reports", { method: "POST", body: JSON.stringify(body) });

  it("is admin-only", async () => {
    expect((await adminRoute.GET(adminGet())).status).toBe(401);
    expect((await adminRoute.POST(adminPost({ id: "x", action: "seen" }))).status).toBe(401);
  });

  it("answers \"unchanged\" for the version it last gave, and the full list after a change", async () => {
    session.getAdminEmail.mockResolvedValue("admin@dineatnight.com");
    const empty = await (await adminRoute.GET(adminGet())).json();
    expect(empty).toEqual({ version: "", reports: [] });

    const r = await newReport();
    const first = await (await adminRoute.GET(adminGet())).json();
    expect(first.version).toBe(await adminReportsVersion());
    expect(first.reports).toHaveLength(1);
    expect(await (await adminRoute.GET(adminGet(first.version))).json()).toEqual({ version: first.version, unchanged: true });

    const res = await adminRoute.POST(adminPost({ id: r.id, action: "reply", text: "Seen, thanks" }));
    expect(res.status).toBe(200);
    const next = await (await adminRoute.GET(adminGet(first.version))).json();
    expect(next.reports[0].messages.at(-1)).toMatchObject({ from: "admin", text: "Seen, thanks" });
  });

  it("alerts the agent's phone for a reply or resolve, not for seen or reopen", async () => {
    session.getAdminEmail.mockResolvedValue("admin@dineatnight.com");
    const r = await newReport({ type: "ticket_problem" });
    await adminRoute.POST(adminPost({ id: r.id, action: "seen" }));
    expect(pushAlerts.notifyAgent).not.toHaveBeenCalled();
    await adminRoute.POST(adminPost({ id: r.id, action: "reply", text: "Let them in" }));
    expect(pushAlerts.notifyAgent).toHaveBeenLastCalledWith(expect.objectContaining({ id: r.id, scannerId: tunde.id }), "reply");
    await adminRoute.POST(adminPost({ id: r.id, action: "resolve" }));
    expect(pushAlerts.notifyAgent).toHaveBeenLastCalledWith(expect.objectContaining({ id: r.id, status: "resolved" }), "resolve");
    await adminRoute.POST(adminPost({ id: r.id, action: "reopen" }));
    expect(pushAlerts.notifyAgent).toHaveBeenCalledTimes(2);
  });

  it("passes on plain errors", async () => {
    session.getAdminEmail.mockResolvedValue("admin@dineatnight.com");
    const res = await adminRoute.POST(adminPost({ id: "missing1", action: "seen" }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Report not found." });
  });
});
