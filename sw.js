// Shows notifications while the webmail is closed. It stores nothing, so the site itself is never out of date.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const openPages = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });

self.addEventListener('push', (event) => {
  let mail = {};
  try { mail = event.data.json(); } catch {}
  event.waitUntil((async () => {
    // Lark can report the same mail twice. The tag makes the second one replace the first.
    await self.registration.showNotification(mail.title || 'New mail', {
      body: mail.body || '', tag: mail.id || 'caffncode', icon: '/icons/icon-192.png', data: { id: mail.id || '' },
    });
    const waiting = await self.registration.getNotifications();
    await self.navigator.setAppBadge?.(waiting.length).catch(() => {});
    if (mail.id) (await openPages()).forEach((page) => page.postMessage({ type: 'new-mail' }));
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { id } = event.notification.data || {};
  event.waitUntil((async () => {
    const page = (await openPages())[0];
    if (!page) return self.clients.openWindow(id ? `/?mail=${encodeURIComponent(id)}` : '/');
    await page.focus();
    if (id) page.postMessage({ type: 'open-mail', id });
  })());
});
