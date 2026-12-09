import { beforeEach, describe, expect, it } from "vitest";
import { NEWSLETTER_GAP_MS, popupGate } from "@/lib/popupGate";

describe("popupGate", () => {
  beforeEach(() => popupGate.reset());

  it("lets the newsletter open when no site pop-up is involved", () => {
    expect(popupGate.newsletterMayShow(1000)).toBe(true);
  });

  it("holds the newsletter while a site pop-up is checked for or open", () => {
    popupGate.checking();
    expect(popupGate.newsletterMayShow()).toBe(false);
    popupGate.opened();
    expect(popupGate.newsletterMayShow()).toBe(false);
  });

  it("lets it through when the page turns out to have no site pop-up", () => {
    popupGate.checking();
    popupGate.none();
    expect(popupGate.newsletterMayShow()).toBe(true);
    expect(popupGate.shownThisLoad()).toBe(false);
  });

  it("waits a gap after a site pop-up closes, and allows no second site pop-up this load", () => {
    popupGate.checking();
    popupGate.opened();
    popupGate.closed(50_000);
    expect(popupGate.newsletterMayShow(50_000 + NEWSLETTER_GAP_MS - 1)).toBe(false);
    expect(popupGate.newsletterMayShow(50_000 + NEWSLETTER_GAP_MS)).toBe(true);
    expect(popupGate.shownThisLoad()).toBe(true);
  });

  it("a late 'none' doesn't undo an open pop-up", () => {
    popupGate.checking();
    popupGate.opened();
    popupGate.none();
    expect(popupGate.newsletterMayShow()).toBe(false);
  });
});
