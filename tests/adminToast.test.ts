import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_TOASTS,
  TOAST_DURATION,
  getToasts,
  pauseToast,
  resetToasts,
  resumeToast,
  subscribeToasts,
  toast,
} from "@/app/admin/_components/toastStore";
import { matchesSearch, normalizeSearch } from "@/lib/emailListSearch";

beforeEach(() => {
  vi.useFakeTimers();
  resetToasts();
});
afterEach(() => {
  resetToasts();
  vi.useRealTimers();
});

describe("admin toasts", () => {
  it("shows a toast with its description and tells subscribers", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToasts(listener);
    toast.success("Email sent", { description: "To me@x.com" });
    expect(getToasts()).toEqual([expect.objectContaining({ kind: "success", message: "Email sent", description: "To me@x.com" })]);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("dismisses success after 4s and errors after 7s", () => {
    expect(TOAST_DURATION.success).toBe(4000);
    expect(TOAST_DURATION.error).toBe(7000);
    toast.success("Saved");
    toast.error("Couldn't save");
    vi.advanceTimersByTime(4000);
    expect(getToasts().map((t) => t.message)).toEqual(["Couldn't save"]);
    vi.advanceTimersByTime(3000);
    expect(getToasts()).toEqual([]);
  });

  it("can be closed by hand, and duration 0 stays until then", () => {
    const id = toast.info("Heads up", { duration: 0 });
    vi.advanceTimersByTime(60_000);
    expect(getToasts()).toHaveLength(1);
    toast.dismiss(id);
    expect(getToasts()).toEqual([]);
  });

  it("restarts a repeated toast instead of stacking it", () => {
    toast.error("Network error");
    vi.advanceTimersByTime(6000);
    toast.error("Network error");
    expect(getToasts()).toHaveLength(1);
    vi.advanceTimersByTime(6000);
    expect(getToasts()).toHaveLength(1); // the timer started again
    vi.advanceTimersByTime(1000);
    expect(getToasts()).toEqual([]);
  });

  it(`keeps at most ${MAX_TOASTS}, dropping the oldest`, () => {
    for (let i = 1; i <= MAX_TOASTS + 2; i++) toast.success(`Saved ${i}`);
    expect(getToasts().map((t) => t.message)).toEqual(
      Array.from({ length: MAX_TOASTS }, (_, i) => `Saved ${i + 3}`),
    );
  });

  it("holds while hovered and resumes the rest of the countdown", () => {
    const id = toast.success("Saved");
    vi.advanceTimersByTime(3000);
    pauseToast(id);
    vi.advanceTimersByTime(30_000);
    expect(getToasts()).toHaveLength(1);
    resumeToast(id);
    vi.advanceTimersByTime(1400);
    expect(getToasts()).toHaveLength(1); // at least 1.5s left after a pause
    vi.advanceTimersByTime(100);
    expect(getToasts()).toEqual([]);
  });
});

describe("Email List search", () => {
  it("normalises case and extra spaces", () => {
    expect(normalizeSearch("  Ada   OBI ")).toBe("ada obi");
  });

  it("matches email or name, every word somewhere", () => {
    const fields = ["ada.obi@gmail.com", "Ada Obi"];
    expect(matchesSearch("", fields)).toBe(true);
    expect(matchesSearch("   ", fields)).toBe(true);
    expect(matchesSearch("GMAIL", fields)).toBe(true);
    expect(matchesSearch("  ada   obi ", fields)).toBe(true);
    expect(matchesSearch("obi gmail", fields)).toBe(true);
    expect(matchesSearch("yahoo", fields)).toBe(false);
    expect(matchesSearch("ada yahoo", fields)).toBe(false);
  });

  it("handles rows with only an email", () => {
    expect(matchesSearch("tunde", ["tunde@x.com", undefined, ""])).toBe(true);
    expect(matchesSearch("tunde ade", ["tunde@x.com", undefined])).toBe(false);
  });
});
