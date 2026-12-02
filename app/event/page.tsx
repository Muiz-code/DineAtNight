import EventClient from "./EventClient";
import { getPublicEvents, type SerializedEvent } from "@/lib/publicData";

// ISR: render on the server and cache the HTML for a day. Admin changes rebuild
// it straight away (lib/publicPages.ts). A shorter revalidate re-saved the page
// every busy minute and burnt Vercel ISR writes.
// Live Firestore subscriptions on the client keep ticket counts up to date.
export const revalidate = 86400;

export default async function EventPage() {
  let active: SerializedEvent[] | null = null;
  let past: SerializedEvent[] | null = null;
  try {
    ({ active, past } = await getPublicEvents());
  } catch (err) {
    // e.g. FIREBASE_SERVICE_ACCOUNT missing at build time — the client loads instead
    console.error("[/event] server render failed, falling back to client load:", err);
  }
  return <EventClient initialActive={active} initialPast={past} />;
}
