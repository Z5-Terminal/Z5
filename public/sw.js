// Z5 :: notification worker. Shows pushes and opens the app when one is
// tapped. It deliberately has no fetch handler: nothing is cached, so a new
// deploy is always what people see.
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (event) => {
  let n = {};
  try { n = event.data.json().notification || {}; } catch { /* not ours: generic text below */ }
  event.waitUntil(self.registration.showNotification(n.title || "Z5", {
    body: n.body || "",
    lang: n.lang,
    dir: n.dir || "auto",
    icon: "icon-192.png",
    badge: "badge-96.png",
    data: { url: n.navigate || self.registration.scope },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || self.registration.scope;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // Never take over a public survey or exam that happens to be open.
    const win = windows.find((w) => w.url.startsWith(self.registration.scope) && !w.url.includes("#/recruitment/"));
    if (!win) return self.clients.openWindow(url);
    win.postMessage({ z5Open: url });
    return win.focus();
  })());
});
