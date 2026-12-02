import { describe, expect, it } from "vitest";
import { MAX_COPY_RECIPIENTS, copyListProblem, parseCopyList } from "@/lib/emailCopies";

describe('"Send a copy to" addresses', () => {
  it("accepts commas, semicolons, spaces, new lines and Name <email>", () => {
    const list = parseCopyList("Temi <TEMI@dineatnight.com>, sponsor@brand.com; ops@x.co\nboss@y.com");
    expect(list.emails).toEqual(["temi@dineatnight.com", "sponsor@brand.com", "ops@x.co", "boss@y.com"]);
    expect(copyListProblem(list)).toBe("");
  });

  it("drops duplicates and people already on the campaign", () => {
    const list = parseCopyList("a@x.com, A@x.com, b@x.com", ["b@x.com"]);
    expect(list.emails).toEqual(["a@x.com"]);
  });

  it("names invalid addresses in plain words", () => {
    const list = parseCopyList("good@x.com, not-an-email, also@bad");
    expect(list.invalid).toEqual(["not-an-email", "also@bad"]);
    expect(copyListProblem(list)).toBe("These aren't a valid email address: not-an-email, also@bad");
  });

  it("caps the number of copies", () => {
    const list = parseCopyList(Array.from({ length: MAX_COPY_RECIPIENTS + 1 }, (_, i) => `p${i}@x.com`).join(","));
    expect(list.tooMany).toBe(true);
    expect(copyListProblem(list)).toMatch(/up to 20/);
  });

  it("empty is fine", () => {
    expect(parseCopyList("  ").emails).toEqual([]);
    expect(copyListProblem(parseCopyList(""))).toBe("");
  });
});
