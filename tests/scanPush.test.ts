import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeFirestore } from "./fakeFirestore";

// Report alerts on gate agents' phones: which subscriptions are accepted, who
// gets alerts, and that logging out or being cut off stops them.
let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
const push = vi.hoisted(() => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ default: push }));
vi.stubEnv("SESSION_SECRET", "unit-test-secret");
vi.stubEnv("VAPID_PUBLIC_KEY", "BPublicKeyForTests");
vi.stubEnv("VAPID_PRIVATE_KEY", "privateKeyForTests");

const { parseSubscription, savePushSubscription, removePushSubscription, notifyAgent, reportPushPayload, MAX_DEVICES } = await import("@/lib/scanPush");
const { revokeScanner, endScannerSession, createScannerSessionValue, endGateShift } = await import("@/lib/scanners");
import type { GateReport } from "@/lib/gateReportShared";

const AGENT = "a".repeat(24);
const fcm = (n: number | string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`, keys: { p256dh: "BKey_" + n, auth: "auth-" + n } });
const apple = { endpoint: "https://web.push.apple.com/QGabc123", keys: { p256dh: "BApple", auth: "appleAuth" } };
const subs = async () => ((await fake.db.collection("scanners").doc(AGENT).get()).get("pushSubs") ?? {}) as Record<string, { endpoint: string }>;

const report = (over: Partial<GateReport> = {}): GateReport => ({
  id: "rep1",
  type: "ticket_problem",
  status: "open",
  scannerId: AGENT,
  scannerName: "Tunde",
  ticketReference: "DAN-ADA1",
  messages: [
    { id: "m1", from: "agent", name: "Tunde", text: "Already scanned?", at: 1 },
    { id: "m2", from: "admin", name: "Muiz", text: "Let them in", at: 2 },
  ],
  createdAt: 1,
  updatedAt: 2,
  adminUnread: false,
  agentUnread: true,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  push.sendNotification.mockResolvedValue({ statusCode: 201 });
  fake = createFakeFirestore({
    [`scanners/${AGENT}`]: { kind: "staff", name: "Tunde", sessionId: "sess1", codeHash: null, revoked: false },
    "scanners/admin_x": { kind: "admin", name: "Admin", sessionId: null, codeHash: null },
  });
});

describe("parseSubscription", () => {
  it("accepts real push services", () => {
    expect(parseSubscription(fcm(1))).toEqual(fcm(1));
    expect(parseSubscription(apple)).toEqual(apple);
    expect(parseSubscription({ ...fcm(2), endpoint: "https://updates.push.services.mozilla.com/wpush/v2/x" })).not.toBeNull();
  });

  it("refuses anything else, so the server never posts to an address a phone made up", () => {
    expect(parseSubscription({ ...fcm(1), endpoint: "https://evil.example.com/push" })).toBeNull();
    expect(parseSubscription({ ...fcm(1), endpoint: "http://fcm.googleapis.com/x" })).toBeNull();
    expect(parseSubscription({ ...fcm(1), endpoint: "https://fcm.googleapis.com.evil.com/x" })).toBeNull();
    expect(parseSubscription({ ...fcm(1), endpoint: "https://169.254.169.254/latest" })).toBeNull();
    expect(parseSubscription({ endpoint: fcm(1).endpoint, keys: { p256dh: "has spaces", auth: "x" } })).toBeNull();
    expect(parseSubscription({ endpoint: fcm(1).endpoint })).toBeNull();
    expect(parseSubscription("nope")).toBeNull();
  });
});

describe("saving and removing phones", () => {
  it("keeps the newest few phones", async () => {
    for (let i = 0; i < MAX_DEVICES + 2; i++) expect(await savePushSubscription(AGENT, fcm(i), 1000 + i)).toBe(true);
    const kept = Object.values(await subs()).map((s) => s.endpoint);
    expect(kept).toHaveLength(MAX_DEVICES);
    expect(kept).toContain(fcm(MAX_DEVICES + 1).endpoint);
    expect(kept).not.toContain(fcm(0).endpoint);
  });

  it("the same phone twice is stored once", async () => {
    await savePushSubscription(AGENT, fcm(1), 1);
    await savePushSubscription(AGENT, fcm(1), 2);
    expect(Object.keys(await subs())).toHaveLength(1);
  });

  it("refuses logged-out, cut-off and admin accounts", async () => {
    await fake.db.collection("scanners").doc(AGENT).update({ sessionId: null });
    expect(await savePushSubscription(AGENT, fcm(1))).toBe(false);
    await fake.db.collection("scanners").doc(AGENT).update({ sessionId: "s2", revoked: true });
    expect(await savePushSubscription(AGENT, fcm(1))).toBe(false);
    expect(await savePushSubscription("admin_x", fcm(1))).toBe(false);
    expect(await subs()).toEqual({});
  });

  it("switching off removes just that phone", async () => {
    await savePushSubscription(AGENT, fcm(1), 1);
    await savePushSubscription(AGENT, fcm(2), 2);
    await removePushSubscription(AGENT, fcm(1).endpoint);
    expect(Object.values(await subs()).map((s) => s.endpoint)).toEqual([fcm(2).endpoint]);
  });
});

describe("notifyAgent", () => {
  it("sends the admin's answer to every phone", async () => {
    await savePushSubscription(AGENT, fcm(1), 1);
    await savePushSubscription(AGENT, apple, 2);
    expect(await notifyAgent(report(), "reply")).toBe(2);
    expect(push.sendNotification).toHaveBeenCalledTimes(2);
    const [, body, opts] = push.sendNotification.mock.calls[0];
    expect(JSON.parse(body)).toEqual({ title: "Muiz replied", body: "Let them in\nProblem with a ticket · DAN-ADA1", url: "/scan?report=rep1", tag: "report-rep1" });
    expect(opts).toMatchObject({ urgency: "high", TTL: 3600 });
  });

  it("says when a report was resolved", () => {
    expect(reportPushPayload(report({ status: "resolved", resolvedBy: "Muiz" }), "resolve")).toMatchObject({
      title: "Report resolved",
      body: "Problem with a ticket · DAN-ADA1: marked resolved by Muiz.",
    });
  });

  it("drops phones the push service says are gone, keeps the rest", async () => {
    await savePushSubscription(AGENT, fcm(1), 1);
    await savePushSubscription(AGENT, fcm(2), 2);
    push.sendNotification.mockImplementation(async (sub: { endpoint: string }) => {
      if (sub.endpoint === fcm(1).endpoint) throw Object.assign(new Error("Gone"), { statusCode: 410 });
      return { statusCode: 201 };
    });
    expect(await notifyAgent(report(), "reply")).toBe(1);
    expect(Object.values(await subs()).map((s) => s.endpoint)).toEqual([fcm(2).endpoint]);
  });

  it("never alerts a logged-out or cut-off agent, and never throws", async () => {
    await savePushSubscription(AGENT, fcm(1), 1);
    await fake.db.collection("scanners").doc(AGENT).update({ sessionId: null });
    expect(await notifyAgent(report(), "reply")).toBe(0);
    await fake.db.collection("scanners").doc(AGENT).update({ sessionId: "s", revoked: true });
    expect(await notifyAgent(report(), "reply")).toBe(0);
    expect(push.sendNotification).not.toHaveBeenCalled();
    expect(await notifyAgent(report({ scannerId: "missing" }), "reply")).toBe(0);
  });

  it("records the last attempt on the agent, so a missing alert can be traced", async () => {
    const last = async () => (await fake.db.collection("scanners").doc(AGENT).get()).get("pushLast");
    await notifyAgent(report(), "reply");
    expect(await last()).toMatchObject({ sent: 0, note: "alerts not switched on", report: "rep1", kind: "reply" });
    await savePushSubscription(AGENT, apple, 1);
    push.sendNotification.mockRejectedValueOnce(Object.assign(new Error("Forbidden"), { statusCode: 403, body: "{\"reason\":\"BadJwtToken\"}" }));
    await notifyAgent(report(), "reply");
    expect(await last()).toMatchObject({ sent: 0, failed: [{ host: "web.push.apple.com", status: 403, reason: "{\"reason\":\"BadJwtToken\"}" }] });
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    await notifyAgent(report(), "reply");
    expect(await last()).toMatchObject({ sent: 0, note: "VAPID_PRIVATE_KEY missing" });
    vi.stubEnv("VAPID_PRIVATE_KEY", "privateKeyForTests");
  });

  it("does nothing until the keys are set", async () => {
    await savePushSubscription(AGENT, fcm(1), 1);
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    expect(await notifyAgent(report(), "reply")).toBe(0);
    vi.stubEnv("VAPID_PRIVATE_KEY", "privateKeyForTests");
  });
});

describe("alerts stop with the login", () => {
  it("cut off (lost phone) clears every phone", async () => {
    await savePushSubscription(AGENT, fcm(1), 1);
    expect(await revokeScanner(AGENT)).toBe(true);
    expect(await subs()).toEqual({});
  });

  it("logging out clears them", async () => {
    await savePushSubscription(AGENT, fcm(1), 1);
    await endScannerSession(await createScannerSessionValue(AGENT, "sess1"));
    expect(await subs()).toEqual({});
  });

  it("the 6 AM end of the night clears them", async () => {
    await savePushSubscription(AGENT, fcm(1), 1);
    await endGateShift(["Edition 2"]);
    expect(await subs()).toEqual({});
  });
});
