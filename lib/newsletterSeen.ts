/**
 * The browser's note that this visitor doesn't need the newsletter sign-up pop-up
 * (app/_components/NewsletterModal.tsx): set when they close it or sign up there,
 * sign up in the footer, or get a ticket (buyers are on the Email List already).
 * It's per browser: another phone, private browsing or cleared site data shows it again.
 */
const KEY = "dan_newsletter_seen";

export function newsletterSeen(): boolean {
  try {
    return !!localStorage.getItem(KEY);
  } catch {
    return false;
  }
}

export function markNewsletterSeen(): void {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // storage blocked (private mode on some browsers): the pop-up may show again, nothing breaks
  }
}
