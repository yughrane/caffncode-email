// Shows notifications about new mail and due tasks while the webmail is closed. It stores nothing, so the site itself is never out of date.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const openPages = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });

self.addEventListener('push', (event) => {
  let mail = {};
  try { mail = event.data.json(); } catch {}
  event.waitUntil((async () => {
    // Lark can report the same mail twice. The tag makes the second one replace the first.
    await self.registration.showNotification(mail.title || 'New mail', {
      body: mail.body || '', tag: mail.tag || mail.id || 'caffncode', icon: '/icons/icon-192.png', data: { id: mail.id || '', url: mail.url || '' },
    });
    const waiting = await self.registration.getNotifications();
    await self.navigator.setAppBadge?.(waiting.length).catch(() => {});
    if (mail.id) (await openPages()).forEach((page) => page.postMessage({ type: 'new-mail' }));
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { id, url } = event.notification.data || {};
  event.waitUntil((async () => {
    if (url) return self.clients.openWindow(url); // a task reminder opens the admin panel
    const page = (await openPages())[0];
    if (!page) return self.clients.openWindow(id ? `/?mail=${encodeURIComponent(id)}` : '/');
    await page.focus();
    if (id) page.postMessage({ type: 'open-mail', id });
  })());
});
