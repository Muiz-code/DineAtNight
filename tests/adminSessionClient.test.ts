import { describe, expect, it } from "vitest";
import { safeAdminNext } from "@/lib/adminSessionClient";

describe("where the login page sends an admin afterwards", () => {
  it("goes back to the admin page that was asked for", () => {
    expect(safeAdminNext("/admin/coupons")).toBe("/admin/coupons");
    expect(safeAdminNext("/admin/tickets?tab=scanned")).toBe("/admin/tickets?tab=scanned");
  });

  it("falls back to the dashboard for anything else", () => {
    expect(safeAdminNext(null)).toBe("/admin");
    expect(safeAdminNext("")).toBe("/admin");
    expect(safeAdminNext("/admin/login")).toBe("/admin");
    expect(safeAdminNext("/admin/login?next=/admin")).toBe("/admin");
    // never off-site or outside the admin
    expect(safeAdminNext("https://evil.example/admin")).toBe("/admin");
    expect(safeAdminNext("//evil.example/admin")).toBe("/admin");
    expect(safeAdminNext("/\\evil.example")).toBe("/admin");
    expect(safeAdminNext("/tickets/ABC")).toBe("/admin");
  });
});
