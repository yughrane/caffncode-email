// Opens the webmail in a browser with a made-up mailbox. Nothing leaves the test.
import { expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
export const ME = 'me@caffncode.com';
export const SENT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

export const mail = (over = {}) => ({
  id: 'm1', threadId: over.id || 'm1', subject: 'Hello', from: { name: 'Friend', email: 'friend@example.com' },
  to: [{ email: ME }], cc: [], date: 1, unread: true, html: '<p>Hi</p>', plainText: 'Hi', attachments: [], ...over,
});

export async function openWebmail(page, { inbox = [mail()], sentFolder = [], signature, keepInbox = false } = {}) {
  const app = {
    inbox, sentFolder, sent: [], actions: [], outside: [], errors: [],
    sendError: null, actionError: null, onMessage: null, inboxRefused: 0, user: 'u1', older: [], pagesRead: 0,
  };
  page.on('pageerror', (e) => app.errors.push(e.message));

  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const reply = (data) => route.fulfill({ json: { success: true, ...data } });
    const refuse = (status, error) => route.fulfill({ status, json: { success: false, error } });
    if (url.hostname !== 'mail.test') {
      app.outside.push(url.href);
      return route.fulfill({ contentType: 'image/png', body: '' });
    }
    if (url.pathname === '/') {
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset="utf-8"><div id="root" style="height:800px"></div><script src="/mail-ui.js"></script>',
      });
    }
    if (url.pathname === '/mail-ui.js' || url.pathname.startsWith('/vendor/')) {
      return route.fulfill({ contentType: 'text/javascript', path: root + url.pathname });
    }
    switch (url.pathname) {
      case '/api/folders': await app.onFolders?.(); return reply({ email: ME, displayName: 'Me', folders: [] });
      case '/api/contacts': return reply({ contacts: [] });
      case '/api/inbox': {
        await app.onInbox?.(url.searchParams.get('folder'));
        if (app.inboxRefused) return refuse(app.inboxRefused, 'No mailbox assigned');
        // Each entry of app.older is one more page of the inbox
        const next = Number(url.searchParams.get('page_token') || 0);
        const paging = { hasMore: next < app.older.length, pageToken: String(next + 1) };
        if (next) {
          app.pagesRead += 1;
          if (app.pageDelay) await new Promise((done) => { setTimeout(done, app.pageDelay); });
          return app.pagingError ? refuse(502, 'no') : reply({ messages: app.older[next - 1], ...paging });
        }
        if (url.searchParams.get('folder') !== 'SENT' && app.older.length) return reply({ messages: app.inbox, ...paging });
        return reply({ messages: url.searchParams.get('folder') === 'SENT' ? app.sentFolder : app.inbox });
      }
      case '/api/message': {
        await app.onMessage?.(url.searchParams.get('id'));
        if (url.searchParams.get('attachment_id')) return reply({ downloadUrl: 'https://files.test/photo.png' });
        const message = [...app.inbox, ...app.sentFolder].find((m) => m.id === url.searchParams.get('id'));
        return reply({ message, messages: [message] });
      }
      case '/api/action':
        app.actions.push(request.postDataJSON());
        return app.actionError ? refuse(502, app.actionError) : reply({});
      case '/api/send':
        app.sent.push(request.postDataJSON());
        return app.sendError ? refuse(400, app.sendError) : reply({ messageId: 'x' });
      default: return route.fulfill({ status: 404, body: '' });
    }
  });

  app.el = (name) => page.locator(`[data-el="${name}"]`);
  app.act = (name) => page.locator(`[data-act="${name}"]`).first().click();
  app.toast = (label) => page.locator('[data-toast-idx]', { hasText: label }).click();
  app.folder = (name) => page.locator(`[data-folder="${name}"]`).first().click();
  app.items = page.locator('.cm-item');
  app.drafts = () => page.evaluate((me) => JSON.parse(localStorage.getItem(`cm_drafts_${me}`) || '[]'), ME);
  // Opens the page without waiting for the mail
  app.open = async () => {
    await page.goto('https://mail.test/');
    await page.evaluate(([keep, sub]) => {
      const token = `h.${btoa(JSON.stringify({ sub }))}.s`;
      window.app = CaffnMail.mount(document.getElementById('root'), { getToken: async () => token, keepInbox: keep });
    }, [keepInbox, app.user]);
  };
  app.start = async () => {
    await app.open();
    await expect(app.items).toHaveCount(app.inbox.length);
  };
  app.compose = async (subject) => {
    await page.evaluate(() => window.app.compose({ to: ['x@example.com'] }));
    // The window moves the cursor to the text just after opening. Typing before that lands in the wrong field.
    await expect(app.el('c-editor')).toBeFocused();
    await app.el('c-subj').fill(subject);
    await app.el('c-editor').click();
    await page.keyboard.type('hello');
  };
  app.queueSend = () => page.keyboard.press('Control+Enter');
  // Sends what is in the open compose window and returns the request the webmail made.
  app.send = async () => {
    const before = app.sent.length;
    await app.queueSend();
    await app.toast('Send now');
    await expect.poll(() => app.sent.length).toBe(before + 1);
    return app.sent.at(-1);
  };

  if (signature) {
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value),
      [`cm_sig_${ME}`, JSON.stringify({ enabled: true, text: signature })]);
  }
  await app.start();
  return app;
}
