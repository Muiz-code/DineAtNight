/**
 * Site pop-ups (Admin → Pop-ups): partner flyers like Yousend's, shown on chosen
 * public pages, with a call to action per slide and their own view/click counts.
 * Pure rules here (safe on client and server); Firestore in lib/popupsServer.ts.
 *
 * Firestore (server-only, Admin SDK):
 *   popups/{id}        the campaign
 *   popup_stats/{id}   { views, closes, clicks: { "0": n, "1": n… } } — counted by /api/popups/track
 */

/** Public pages a pop-up can show on. */
export const POPUP_PAGES = [
  { key: "home", label: "Home", path: "/" },
  { key: "event", label: "Events", path: "/event" },
  { key: "vendors", label: "Vendors", path: "/vendors" },
  { key: "shop", label: "Shop", path: "/shop" },
  { key: "gallery", label: "Gallery", path: "/gallery" },
  { key: "about", label: "About", path: "/aboutUs" },
  { key: "contact", label: "Contact", path: "/contact" },
] as const;
export type PopupPage = (typeof POPUP_PAGES)[number]["key"];

/** Which pop-up page a URL path is, or null where pop-ups never show (admin, checkout results, tickets…). */
export function popupPageFor(path: string): PopupPage | null {
  if (path === "/" || path === "/home") return "home";
  if (path === "/event") return "event";
  if (path === "/vendors") return "vendors";
  if (path === "/shop") return "shop";
  if (path === "/gallery") return "gallery";
  if (path === "/aboutUs") return "about";
  if (path === "/contact") return "contact";
  return null;
}

/**
 * A pop-up's "Open ticket checkout" on the event page: SitePopups fires this and
 * EventClient opens checkout (detail: { payWithYousend }). From other pages it goes
 * to /event?buy=next (&pay=yousend).
 */
export const OPEN_CHECKOUT_EVENT = "dan:open-checkout";

export type PopupStatus = "draft" | "live" | "paused";

/** Where a slide's call to action sits: a button under the flyer, or an area drawn on it (over its printed button). */
export type PopupCtaPlacement = "button" | "area";
/** % of the flyer image, from its top-left corner. */
export interface PopupArea {
  left: number;
  top: number;
  width: number;
  height: number;
}
/** Where the "Click here" bubble sits beside a marked area. auto picks from where the area is; off hides it. */
export type PopupHintSide = "auto" | "left" | "right" | "top" | "bottom" | "off";
export const POPUP_HINT_SIDES: { value: PopupHintSide; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "top", label: "Above" },
  { value: "bottom", label: "Below" },
  { value: "off", label: "Off" },
];
/**
 * The side the bubble actually goes on. Auto: left of the area when there's room (flyers usually have art
 * there, not text), else right, else above, else below when the area is at the very top.
 */
export function popupHintSide(area: PopupArea | undefined, hint: PopupHintSide | undefined): Exclude<PopupHintSide, "auto"> {
  if (hint && hint !== "auto") return hint;
  if (!area) return "top";
  if (area.left >= 30) return "left";
  if (100 - (area.left + area.width) >= 30) return "right";
  return area.top >= 12 ? "top" : "bottom";
}

export interface PopupCta {
  /** none: just the flyer; link: opens `url` in a new tab; checkout: opens ticket checkout */
  kind: "none" | "link" | "checkout";
  url?: string;
  /** Checkout opens with "Pay with Yousend" picked */
  payWithYousend?: boolean;
  placement: PopupCtaPlacement;
  /** Button text (placement "button"); also read out by screen readers for an area */
  label: string;
  area?: PopupArea;
  /** "Click here" bubble position for an area; missing means auto */
  hint?: PopupHintSide;
}
export interface PopupSlide {
  image: string; // https URL (uploaded) or a /path in public/
  alt: string; // the flyer's text, for screen readers
  caption: string; // small line under the slide; "" for none
  cta: PopupCta;
}

export interface Popup {
  id?: string;
  name: string; // admin only
  status: PopupStatus;
  pages: PopupPage[];
  startsAt: number | null; // ms; null = as soon as it's live
  endsAt: number | null; // ms; null = until paused
  /** Border, dots and button colour */
  accent: string;
  slides: PopupSlide[];
  createdAt: number;
  createdBy: string;
  updatedAt: number;
}

export interface PopupStats {
  views: number;
  closes: number;
  /** By slide index */
  clicks: Record<string, number>;
}

/** What the public site gets: no names, dates or counts. */
export type PublicPopup = Pick<Popup, "accent" | "slides"> & { id: string };

/** One-tap links in the editor (the same profiles as the site footer). */
export const POPUP_LINK_SHORTCUTS = [
  { label: "Follow on Instagram", url: "https://www.instagram.com/dineatnight.ng/" },
  { label: "Follow on TikTok", url: "https://tiktok.com/@dineatnight.ng" },
] as const;

export const MAX_POPUP_SLIDES = 6;
export const DEFAULT_POPUP_ACCENT = "#00C2FF";

/** Live and inside its dates right now. */
export function isPopupLive(p: Pick<Popup, "status" | "startsAt" | "endsAt" | "slides">, now: number): boolean {
  if (p.status !== "live" || p.slides.length === 0) return false;
  if (p.startsAt != null && now < p.startsAt) return false;
  if (p.endsAt != null && now > p.endsAt) return false;
  return true;
}

/** What admin shows: Draft, Paused, Scheduled, Ended or Live. */
export function popupStatusLabel(p: Pick<Popup, "status" | "startsAt" | "endsAt">, now: number): "Draft" | "Paused" | "Scheduled" | "Ended" | "Live" {
  if (p.status === "draft") return "Draft";
  if (p.status === "paused") return "Paused";
  if (p.startsAt != null && now < p.startsAt) return "Scheduled";
  if (p.endsAt != null && now > p.endsAt) return "Ended";
  return "Live";
}

export function totalClicks(s: PopupStats | null | undefined): number {
  return Object.values(s?.clicks ?? {}).reduce((a, b) => a + (Number(b) || 0), 0);
}

/** "12.5%" of views that clicked; "—" before anyone has seen it. */
export function clickRate(s: PopupStats | null | undefined): string {
  const views = s?.views ?? 0;
  if (!views) return "—";
  return `${Math.round((totalClicks(s) / views) * 1000) / 10}%`;
}

export function toPublicPopup(p: Popup & { id: string }): PublicPopup {
  return { id: p.id, accent: p.accent, slides: p.slides };
}

// ── Checking what the admin typed ─────────────────────────────────────────────

// A function declaration (not an arrow) so TypeScript narrows after `if (...) fail(...)`
function fail(message: string): never {
  throw new Error(message);
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const pct = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n * 10) / 10)) : 0;
};
/** https links, or a path on this site */
export function isPopupUrl(url: string): boolean {
  return /^https:\/\/[^\s]+$/i.test(url) || /^\/[^\s/][^\s]*$/.test(url) || url === "/";
}
const isImage = (url: string) => /^https:\/\/[^\s]+$/i.test(url) || /^\/[^\s]+$/.test(url);

/**
 * The editable fields of a pop-up, checked and cleaned. Throws plain-language
 * errors. Status is set separately (draft / live / paused).
 */
export function cleanPopupInput(input: Record<string, unknown>): Pick<Popup, "name" | "pages" | "startsAt" | "endsAt" | "accent" | "slides"> {
  const name = text(input.name, 80);
  if (name.length < 2) fail("Give the pop-up a name (at least 2 characters).");

  const pageKeys = POPUP_PAGES.map((p) => p.key as string);
  const pages = Array.isArray(input.pages) ? [...new Set(input.pages.filter((p): p is PopupPage => typeof p === "string" && pageKeys.includes(p)))] : [];
  if (!pages.length) fail("Choose at least one page to show the pop-up on.");

  const date = (v: unknown, what: string) => {
    if (v == null || v === "") return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) fail(`The ${what} date isn't valid.`);
    return n;
  };
  const startsAt = date(input.startsAt, "start");
  const endsAt = date(input.endsAt, "end");
  if (startsAt != null && endsAt != null && endsAt <= startsAt) fail("The end date must be after the start date.");

  const accent = typeof input.accent === "string" && /^#[0-9a-f]{6}$/i.test(input.accent) ? input.accent.toUpperCase() : DEFAULT_POPUP_ACCENT;

  const rawSlides = Array.isArray(input.slides) ? input.slides : [];
  if (!rawSlides.length) fail("Add at least one flyer.");
  if (rawSlides.length > MAX_POPUP_SLIDES) fail(`A pop-up can have up to ${MAX_POPUP_SLIDES} flyers.`);
  const slides = rawSlides.map((raw, i): PopupSlide => {
    const s = (raw ?? {}) as Record<string, unknown>;
    const n = i + 1;
    const image = text(s.image, 2000);
    if (!image || !isImage(image)) fail(`Flyer ${n}: upload an image.`);
    const c = (s.cta ?? {}) as Record<string, unknown>;
    const kind = c.kind === "link" || c.kind === "checkout" ? c.kind : "none";
    const placement: PopupCtaPlacement = c.placement === "area" ? "area" : "button";
    const label = text(c.label, 60);
    const cta: PopupCta = { kind, placement, label };
    if (kind === "link") {
      const url = text(c.url, 2000);
      if (!isPopupUrl(url)) fail(`Flyer ${n}: enter the full link, starting with https://`);
      cta.url = url;
    }
    if (kind === "checkout" && c.payWithYousend === true) cta.payWithYousend = true;
    if (kind !== "none") {
      if (placement === "button" && !label) fail(`Flyer ${n}: give the button some text.`);
      if (placement === "area") {
        const a = (c.area ?? {}) as Record<string, unknown>;
        const area = { left: pct(a.left), top: pct(a.top), width: pct(a.width), height: pct(a.height) };
        if (area.width < 2 || area.height < 2) fail(`Flyer ${n}: draw the clickable area on the flyer.`);
        area.width = Math.min(area.width, 100 - area.left);
        area.height = Math.min(area.height, 100 - area.top);
        cta.area = area;
        const hint = POPUP_HINT_SIDES.find((h) => h.value === c.hint)?.value;
        if (hint && hint !== "auto") cta.hint = hint;
        if (!cta.label) cta.label = kind === "checkout" ? "Buy tickets" : "Open link";
      }
    }
    return { image, alt: text(s.alt, 600), caption: text(s.caption, 200), cta };
  });

  return { name, pages, startsAt, endsAt, accent, slides };
}
