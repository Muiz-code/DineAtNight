/**
 * Keeps the site pop-ups (Admin → Pop-ups, app/_components/SitePopups.tsx) and the newsletter
 * sign-up (app/_components/NewsletterModal.tsx) from getting in each other's way:
 *
 * - One site pop-up per page load: once one has shown, moving around the site shows no more
 *   until the visitor reloads or comes back later. (Module state, so a reload resets it.)
 * - The newsletter doesn't count towards that, but it never opens while a site pop-up is being
 *   checked for, loading or open, and waits NEWSLETTER_GAP_MS after one closes, so the two
 *   never stack or come back to back.
 */
import { isScrollLocked } from "./useScrollLock";

export const NEWSLETTER_GAP_MS = 10_000;

type State = "idle" | "checking" | "open";
let state: State = "idle";
let closedAt = 0;
let shownThisLoad = false;

export const popupGate = {
  /** A site pop-up already showed since the page was loaded. */
  shownThisLoad: () => shownThisLoad,
  /** SitePopups is fetching or loading a pop-up for this page. */
  checking() {
    state = "checking";
  },
  /** No site pop-up for this page after all (none live, all seen, or it failed). */
  none() {
    if (state === "checking") state = "idle";
  },
  opened() {
    state = "open";
    shownThisLoad = true;
  },
  closed(now = Date.now()) {
    state = "idle";
    closedAt = now;
  },
  /** Whether the newsletter sign-up may open now. */
  newsletterMayShow(now = Date.now()): boolean {
    return state === "idle" && !isScrollLocked() && (closedAt === 0 || now - closedAt >= NEWSLETTER_GAP_MS);
  },
  /** Tests only */
  reset() {
    state = "idle";
    closedAt = 0;
    shownThisLoad = false;
  },
};
