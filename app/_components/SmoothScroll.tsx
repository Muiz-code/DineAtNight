"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import Lenis from "lenis";
import { setScrollEngine } from "@/lib/useScrollLock";

/**
 * Smooth wheel scrolling on the public site (Lenis). Touch scrolling stays
 * native on phones. Off in admin and on the gate scanner (/scan), where
 * scrolling should be instant. Honors reduced motion (Lenis's default).
 *
 * - Scroll areas inside the page (modals, sideways rows…) scroll on their own
 *   (`allowNestedScroll`); add `data-lenis-prevent` to opt one out entirely.
 * - In-page # links scroll smoothly too (`anchors`).
 */
export default function SmoothScroll() {
  const pathname = usePathname();
  const off = pathname.startsWith("/admin") || pathname.startsWith("/scan");
  const lenisRef = useRef<Lenis | null>(null);

  useEffect(() => {
    if (off) return;
    const lenis = new Lenis({
      autoRaf: true,
      lerp: 0.1,
      allowNestedScroll: true,
      anchors: true,
      stopInertiaOnNavigate: true,
    });
    lenisRef.current = lenis;
    setScrollEngine(lenis); // modals pause it (lib/useScrollLock.ts)
    return () => {
      setScrollEngine(null);
      lenis.destroy();
      lenisRef.current = null;
    };
  }, [off]);

  // A new page starts at the top, without gliding there from the old position
  useEffect(() => {
    if (!window.location.hash) lenisRef.current?.scrollTo(0, { immediate: true, force: true });
  }, [pathname]);

  return null;
}
