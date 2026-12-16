// Kubbe's service worker. It does two things only: show a reminder that was pushed, and
// open the right screen when the reminder is pressed. It caches nothing and answers no
// requests, so it can never serve an old version of the app.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    // Not ours, or damaged: still show something, since a push must show a notification.
  }
  const title = typeof message.title === "string" && message.title ? message.title : "Kubbe";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof message.body === "string" ? message.body : "",
      tag: typeof message.tag === "string" ? message.tag : undefined,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { url: typeof message.url === "string" ? message.url : "/home" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const asked = event.notification.data && event.notification.data.url;
  // Only ever a screen of this app: an address starting with one slash.
  const path = typeof asked === "string" && /^\/(?!\/)/.test(asked) ? asked : "/home";
  const url = new URL(path, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        await client.focus();
        if ("navigate" in client) return client.navigate(url);
        return undefined;
      }
      return self.clients.openWindow(url);
    }),
  );
});
