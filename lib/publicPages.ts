/**
 * The public pages kept in Vercel's ISR cache, and which admin changes
 * affect them.
 *
 * Every rebuild of a cached page is billed as ISR writes (the whole HTML +
 * page data, in 8 KB units). With a 60 s revalidate, every busy minute
 * rebuilt home, events, gallery and vendors, so a quiet site still burnt
 * thousands of write units a day. Now the pages keep for a day and the admin
 * asks for a rebuild only when something they show changes
 * (POST /api/admin/revalidate, called by refreshPublicPages()).
 */

export type PublicContent = "events" | "gallery" | "vendors";

/** Pages that show each kind of content. */
export const PAGES_FOR: Record<PublicContent, readonly string[]> = {
  events: ["/home", "/event"],
  gallery: ["/home", "/gallery"],
  vendors: ["/home", "/vendors"],
};

/** Every page the revalidate route may rebuild. */
export const PUBLIC_PAGES: readonly string[] = [...new Set(Object.values(PAGES_FOR).flat())];

/** Wait this long after the last change, so a batch upload rebuilds once. */
export const REFRESH_DEBOUNCE_MS = 2000;

let pending = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let listening = false;

function flush() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!pending.size) return;
  const paths = [...pending];
  pending = new Set();
  // Imported lazily so server code that imports lib/firestore never loads it
  import("./adminSessionClient")
    .then(({ adminFetch }) =>
      adminFetch("/api/admin/revalidate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths }),
        keepalive: true, // still sent if the admin closes the tab
      }),
    )
    .then((res) => {
      if (!res.ok) console.error(`[public pages] refresh failed (${res.status}) for`, paths);
    })
    .catch((err) => console.error("[public pages] refresh failed for", paths, err));
}

/**
 * After an admin change: rebuild the public pages that show this content.
 * Never throws and never blocks the save; if it fails the page still
 * refreshes on its own within a day.
 */
export function refreshPublicPages(...content: PublicContent[]): void {
  if (typeof window === "undefined") return;
  content.forEach((c) => PAGES_FOR[c].forEach((p) => pending.add(p)));
  if (timer) clearTimeout(timer);
  timer = setTimeout(flush, REFRESH_DEBOUNCE_MS);
  if (!listening) {
    listening = true;
    window.addEventListener("pagehide", flush);
  }
}
