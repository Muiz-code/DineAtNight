import { describe, expect, it } from "vitest";
import { cleanText, instagramUrl } from "@/lib/text";

describe("cleanText", () => {
  it("drops the � left by a lost emoji but keeps real emojis", () => {
    expect(cleanText("homemade recipes. �\n")).toBe("homemade recipes.");
    expect(cleanText("Cold brew ☕️ and matcha 🍵")).toBe("Cold brew ☕️ and matcha 🍵");
  });
  it("handles empty values", () => {
    expect(cleanText(undefined)).toBe("");
    expect(cleanText(null)).toBe("");
  });
});

describe("instagramUrl", () => {
  it("builds a profile link from a handle", () => {
    expect(instagramUrl("@drinkcafeyoyo")).toBe("https://www.instagram.com/drinkcafeyoyo/");
    expect(instagramUrl("instagram.com/some.brand/")).toBe("https://www.instagram.com/some.brand/");
    expect(instagramUrl("https://instagram.com/x")).toBe("https://instagram.com/x");
  });
  it("gives no link for something that isn't a handle", () => {
    expect(instagramUrl("my brand page")).toBeNull();
    expect(instagramUrl("")).toBeNull();
  });
});
