"use client";

import { useSyncExternalStore, type CSSProperties } from "react";

/**
 * The part of the screen you can actually see, for full-screen sheets on phones.
 *
 * When the keyboard opens, iPhones don't shrink the page: they slide the visible
 * area (the "visual viewport") over it, so a `fixed inset-0` sheet ends up half
 * hidden behind the keyboard with the page showing through. A sheet that takes
 * this box's top and height instead stays exactly above the keyboard, and goes
 * back to full height when it closes. Android behaves the same way through it.
 *
 * Returns style for a `fixed inset-x-0` element; full height before the page
 * has loaded (server render) and in browsers without visualViewport.
 */
const subscribe = (cb: () => void) => {
  const vv = window.visualViewport;
  if (!vv) return () => {};
  vv.addEventListener("resize", cb);
  vv.addEventListener("scroll", cb);
  return () => {
    vv.removeEventListener("resize", cb);
    vv.removeEventListener("scroll", cb);
  };
};
// A string, so an unchanged box is the same value and doesn't re-render
const snapshot = () => {
  const vv = window.visualViewport;
  return vv ? `${Math.round(vv.offsetTop)}:${Math.round(vv.height)}` : "";
};
const serverSnapshot = () => "";

const FULL: CSSProperties = { top: 0, height: "100dvh" };

export function useVisibleViewport(): CSSProperties {
  const box = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  if (!box) return FULL;
  const [top, height] = box.split(":").map(Number);
  return { top, height };
}
