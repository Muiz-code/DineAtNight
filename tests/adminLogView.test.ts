import { describe, expect, it } from "vitest";
import { actionInfo, dayLabel, timeAgo, TONE_COLOR } from "@/lib/adminLogView";

describe("actionInfo", () => {
  it("never shows a raw ACTION_CODE", () => {
    for (const a of ["CANCEL_REFUNDED_TICKET", "CREATE_SCANNER", "PIN_VENDOR", "UPDATE_TICKET", "SOMETHING_NEW_LATER"]) {
      expect(actionInfo(a).label).not.toMatch(/_|^[A-Z ]+$/);
    }
    expect(actionInfo("UPDATE_TICKET").label).toBe("Updated ticket");
    expect(actionInfo("CREATE_SCANNER").label).toBe("Added gate agent");
  });

  it("colours by the kind of change", () => {
    expect(actionInfo("DELETE_COUPON_CAMPAIGN").color).toBe(TONE_COLOR.remove);
    expect(actionInfo("CREATE_EVENT").color).toBe(TONE_COLOR.create);
    expect(actionInfo("APPROVE_VENDOR").color).toBe(TONE_COLOR.good);
    expect(actionInfo("RESEND_DAILY_LIMIT").tone).toBe("warn");
  });

  it("puts each action in its admin area", () => {
    expect(actionInfo("CANCEL_REFUNDED_TICKET").area).toBe("tickets");
    expect(actionInfo("UPDATE_COUPON_CAMPAIGN").area).toBe("coupons");
    expect(actionInfo("SCANNER_GIVE_OVERRIDE").area).toBe("gate");
    expect(actionInfo("EMAIL_STAFF_PASS_LINK").area).toBe("vendors");
    expect(actionInfo("UPDATE_EMAIL_TEMPLATE").area).toBe("emails");
    expect(actionInfo("UPDATE_EVENT").area).toBe("events");
    expect(actionInfo("LOGIN").area).toBe("account");
  });
});

describe("dates", () => {
  const now = Date.UTC(2026, 11, 8, 12, 0); // 13:00 Lagos
  it("labels days in Lagos time", () => {
    expect(dayLabel(now - 3600_000, now)).toBe("Today");
    expect(dayLabel(now - 24 * 3600_000, now)).toBe("Yesterday");
    expect(dayLabel(Date.UTC(2026, 11, 4, 11, 0), now)).toBe("Fri, 4 Dec 2026");
  });
  it("says how long ago", () => {
    expect(timeAgo(now - 20_000, now)).toBe("just now");
    expect(timeAgo(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(timeAgo(now - 3 * 3600_000, now)).toBe("3 h ago");
    expect(timeAgo(now - 2 * 86_400_000, now)).toBe("2 days ago");
  });
});
