"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence } from "framer-motion";
import PopupView, { loadPopupImages } from "./PopupView";
import { isScrollLocked } from "@/lib/useScrollLock";
import { popupGate } from "@/lib/popupGate";
import { OPEN_CHECKOUT_EVENT, popupPageFor, type PopupSlide, type PublicPopup } from "@/lib/popups";

/** Each pop-up shows once per visit (browser tab session). */
const SEEN_KEY = "dan_popup_seen_";
/** Set for the whole visit when someone arrives from the venue's door QR: no pop-ups at the gate. */
const OFF_KEY = "dan_popups_off";
const MIN_DELAY_MS = 400;

function send(id: string, body: Record<string, unknown>) {
  const data = JSON.stringify({ id, ...body });
  // sendBeacon survives leaving the page (a link click or checkout)
  if (!navigator.sendBeacon?.("/api/popups/track", data)) {
    void fetch("/api/popups/track", { method: "POST", body: data, keepalive: true }).catch(() => {});
  }
}

/**
 * Site pop-ups from Admin → Pop-ups, on the pages each one is set for. At most one per page load
 * (lib/popupGate.ts): moving around the site after one has shown brings no more until a reload or a
 * later visit. When several share a page, it's a random one the visitor hasn't seen this visit.
 * The newsletter sign-up waits for it (lib/popupGate.ts).
 * `?popup_preview=<id>` shows one to a signed-in admin whatever its status
 * (not counted).
 */
export default function SitePopups() {
  const pathname = usePathname();
  const router = useRouter();
  const [shown, setShown] = useState<{ path: string; popup: PublicPopup; aspects: number[]; preview: boolean } | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has("door")) sessionStorage.setItem(OFF_KEY, "1");
    const previewId = params.get("popup_preview");
    if (!previewId && (sessionStorage.getItem(OFF_KEY) || !popupPageFor(pathname) || popupGate.shownThisLoad())) return;

    popupGate.checking();
    let cancelled = false;
    let opened = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      try {
        const res = await fetch(
          previewId ? `/api/popups?preview=${encodeURIComponent(previewId)}` : `/api/popups?path=${encodeURIComponent(pathname)}`,
          previewId ? { cache: "no-store" } : undefined,
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (previewId) console.error("[popups] preview failed:", data.error ?? res.status);
          popupGate.none();
          return;
        }
        const list: PublicPopup[] = Array.isArray(data.popups) ? data.popups : [];
        // Several on one page: a random one of those this visitor hasn't seen yet, so each gets a fair share
        const unseen = list.filter((p) => !sessionStorage.getItem(SEEN_KEY + p.id));
        const next = previewId ? list[0] : unseen[Math.floor(Math.random() * unseen.length)];
        if (!next || cancelled) {
          popupGate.none();
          return;
        }
        const started = Date.now();
        const aspects = await loadPopupImages(next);
        // Never on top of checkout or another modal: wait until it's closed
        const open = () => {
          if (cancelled) return;
          if (isScrollLocked()) {
            timer = setTimeout(open, 1000);
            return;
          }
          opened = true;
          popupGate.opened();
          if (!previewId) {
            sessionStorage.setItem(SEEN_KEY + next.id, "1");
            send(next.id, { type: "view" });
          }
          setShown({ path: pathname, popup: next, aspects, preview: !!previewId });
        };
        timer = setTimeout(open, Math.max(0, MIN_DELAY_MS - (Date.now() - started)));
      } catch (err) {
        console.error("[popups] load failed:", err);
        popupGate.none();
      }
    })();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (!opened) popupGate.none();
    };
  }, [pathname]);

  const current = shown && shown.path === pathname ? shown : null;
  // Closed by any route (the X, its button, or leaving the page): the newsletter may follow after a gap
  const isOpen = !!current;
  useEffect(() => {
    if (isOpen) return () => popupGate.closed();
  }, [isOpen]);

  const close = () => {
    if (current && !current.preview) send(current.popup.id, { type: "close" });
    setShown(null);
  };

  const onCta = (index: number, slide: PopupSlide) => {
    if (!current) return;
    if (!current.preview) send(current.popup.id, { type: "click", slide: index });
    setShown(null);
    if (slide.cta.kind !== "checkout") return; // links open by themselves
    const yousend = slide.cta.payWithYousend === true;
    if (pathname === "/event") window.dispatchEvent(new CustomEvent(OPEN_CHECKOUT_EVENT, { detail: { payWithYousend: yousend } }));
    else router.push(`/event?buy=next${yousend ? "&pay=yousend" : ""}`);
  };

  return (
    <AnimatePresence>
      {current && (
        <PopupView key={current.popup.id} popup={current.popup} aspects={current.aspects} preview={current.preview} onClose={close} onCta={onCta} />
      )}
    </AnimatePresence>
  );
}
