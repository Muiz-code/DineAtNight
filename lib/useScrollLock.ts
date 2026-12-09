import { useEffect } from "react";

// Module-level counter so multiple overlays can each call useScrollLock(true)
// without one unmounting overlay resetting the scroll while another is still open.
let lockCount = 0;

/** The smooth-scroll engine (Lenis, app/_components/SmoothScroll.tsx), if running. */
type ScrollEngine = { stop(): void; start(): void };
let engine: ScrollEngine | null = null;

/**
 * Lenis scrolls the page itself, so overflow: hidden alone doesn't stop the
 * page behind a modal from moving: it has to be paused too. Scroll areas
 * inside the modal still scroll.
 */
export function setScrollEngine(next: ScrollEngine | null): void {
  engine = next;
  if (engine && lockCount > 0) engine.stop();
}

/** A modal (checkout, vendor details, a pop-up…) is open right now. */
export const isScrollLocked = (): boolean => lockCount > 0;

export function useScrollLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    lockCount++;
    document.body.style.overflow = "hidden";
    engine?.stop();
    return () => {
      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0) {
        document.body.style.overflow = "";
        engine?.start();
      }
    };
  }, [active]);
}
