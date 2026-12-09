// Notifications, added to the service worker that vite-plugin-pwa makes (see
// workbox.importScripts in vite.config.ts). The server sends a small JSON message
// when someone changes an expense you are part of; worker/push.ts has the sending side.

self.addEventListener('push', (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    // Not ours, or garbled: still show something, since browsers expect a notification for every push.
  }
  const url = message.url || '/';
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(message.title || 'Trip Kitty', {
        body: message.body || 'Something changed on one of your trips.',
        tag: message.tag,
        renotify: Boolean(message.tag),
        icon: '/icon-192.png',
        data: { url },
      });
      // An open copy of the app picks up the change now rather than at its next 20-second check.
      for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'trip-kitty:sync' });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((client) => new URL(client.url).origin === url.origin);
      if (open) {
        // The app moves to the trip itself, without reloading.
        await open.focus();
        open.postMessage({ type: 'trip-kitty:open', path: url.pathname });
      } else {
        await self.clients.openWindow(url.href);
      }
    })(),
  );
});

// The browser replaced the subscription (keys expire on some push services): hand the
// new one to the server. The app also sends it again each time it opens.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      let subscription = event.newSubscription;
      if (!subscription) {
        const applicationServerKey = event.oldSubscription?.options?.applicationServerKey;
        if (!applicationServerKey) return;
        subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      }
      await fetch('/api/push/subscription', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...subscription.toJSON(), replaces: event.oldSubscription?.endpoint }),
      });
    })(),
  );
});
