/* DAN gate scanner: shows report alerts from the admins (lib/scanPush.ts) when
   the phone is locked or the scanner is in the background. Registered by
   lib/agentPush.ts with scope /scan. It only handles push and notification
   taps: no fetch handler, so it never caches or changes how pages load. */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "Admin replied";
  const url = data.url || "/scan";
  event.waitUntil(
    (async () => {
      // An open scanner checks for the answer straight away (it also shows its own banner)
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of open) c.postMessage({ type: "dan-report-update" });
      // Always shown: browsers drop alerts that arrive without a notification
      await self.registration.showNotification(title, {
        body: data.body || "",
        tag: data.tag || "dan-report",
        renotify: true,
        icon: "/scan-icon-192.png",
        badge: "/scan-badge-96.png",
        data: { url },
        vibrate: [200, 100, 200],
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/scan";
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const scanner = open.find((c) => new URL(c.url).pathname.startsWith("/scan"));
      if (scanner) {
        await scanner.focus();
        const id = new URL(url, self.location.origin).searchParams.get("report");
        scanner.postMessage({ type: "dan-open-report", id });
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
