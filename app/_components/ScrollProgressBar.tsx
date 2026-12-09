"use client";

import { useEffect, useRef } from "react";

// Writes straight to the bar's transform on each scroll frame (no React
// state, no CSS transition) so it tracks the page exactly, including
// Lenis's smooth scroll.
export default function ScrollProgressBar() {
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const bar = barRef.current;
      if (!bar) return;
      const docHeight =
        document.documentElement.scrollHeight - window.innerHeight;
      const p = docHeight > 0 ? Math.min(1, Math.max(0, window.scrollY / docHeight)) : 0;
      bar.style.transform = `scaleX(${p})`;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div
      ref={barRef}
      className="fixed top-0 left-0 z-[9999] h-[3px] w-full pointer-events-none origin-left"
      style={{
        transform: "scaleX(0)",
        background: "linear-gradient(to right, #FF3333, #FFFF00, #00FF41)",
        willChange: "transform",
      }}
    />
  );
}
