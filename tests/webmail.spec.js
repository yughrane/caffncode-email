import { test, expect } from '@playwright/test';
import { openWebmail, mail, ME, SENT_ID } from './webmail.js';

const sentMail = (over) => mail({
  id: SENT_ID, from: { name: 'Me', email: ME }, to: [{ email: 'client@example.com' }], ...over,
});

test.describe('sending', () => {
  test('the draft is kept until the undo wait is over', async ({ page }) => {
    const app = await openWebmail(page);
    const closingIsHeld = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    await app.compose('One');
    await app.queueSend();
    await expect.poll(async () => (await app.drafts()).length).toBe(1);
    expect(await closingIsHeld()).toBe(true);

    await app.toast('Undo');
    await expect(app.el('c-subj')).toHaveValue('One');
    expect(await closingIsHeld()).toBe(false);
    expect(app.sent).toHaveLength(0);

    await app.send();
    await expect.poll(app.drafts).toEqual([]);
  });

  test('a failed send reopens the mail and keeps the draft', async ({ page }) => {
    const app = await openWebmail(page);
    app.sendError = 'Mail service error';
    await app.compose('Two');
    await app.send();
    await expect(app.el('c-err')).toBeVisible();
    await expect(app.el('c-subj')).toHaveValue('Two');
    expect(await app.drafts()).toHaveLength(1);
  });

  test('a reopened draft names the files that need attaching again', async ({ page }) => {
    const app = await openWebmail(page);
    await app.compose('Three');
    await app.el('c-file').setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
    await expect(app.el('modal')).toContainText('plan.txt');
    await app.act('close');
    await app.folder('DRAFT');
    await app.items.first().click();
    await expect(app.el('c-err')).toContainText('plan.txt');
  });

  test('replying to your own mail goes to the person you wrote to', async ({ page }) => {
    const app = await openWebmail(page, { sentFolder: [sentMail()] });
    await app.folder('SENT');
    await app.items.first().click();
    await app.act('reply');
    await expect(app.el('chips-to')).toContainText('client@example.com');
  });
});

test.describe('line breaks in sent mail', () => {
  // Outlook ignores the white-space style, so the text has to read the same without it.
  const asInOutlook = (page, html) => page.evaluate((source) => {
    const box = document.createElement('div');
    box.style.width = '700px';
    box.innerHTML = source;
    box.querySelectorAll('*').forEach((el) => { el.style.whiteSpace = el.tagName === 'PRE' ? 'normal' : ''; });
    document.body.append(box);
    const text = box.innerText.replace(/\u00a0/g, ' ');
    box.remove();
    return text;
  }, html);

  async function sendHtml(page, app, html) {
    await page.evaluate(() => window.app.compose({ to: ['x@example.com'], subject: 'Lines' }));
    await app.el('c-editor').evaluate((el, value) => {
      el.innerHTML = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, html);
    return (await app.send()).html;
  }

  test('pasted text and the signature', async ({ page }) => {
    const app = await openWebmail(page);
    const html = await sendHtml(page, app, '<div><span style="white-space:pre-wrap">Hi,\n\n1. One\n2. Two\n\nThanks</span></div>'
      + '<div data-cm-sig="1" style="white-space:pre-wrap">Me\nFounder</div>');
    expect(await asInOutlook(page, html)).toBe('Hi,\n\n1. One\n2. Two\n\nThanks\nMe\nFounder');
  });

  test('spaces and tabs', async ({ page }) => {
    const app = await openWebmail(page);
    const html = await sendHtml(page, app, '<div style="white-space:pre">a   b\n\tc</div>');
    expect(await asInOutlook(page, html)).toBe('a   b\n    c');
  });

  test('ordinary formatting gets no extra breaks', async ({ page }) => {
    const app = await openWebmail(page);
    const html = await sendHtml(page, app, '<p>a\n b</p><ul>\n<li>one</li>\n</ul><table><tbody><tr>\n<td>c</td>\n</tr></tbody></table>');
    expect(html).not.toContain('<br');
  });

  test('quick replies', async ({ page }) => {
    const app = await openWebmail(page, { signature: 'Me\nFounder' });
    await app.items.first().click();
    await expect(page.locator('.cm-frame')).toBeVisible(); // a reply waits until the message is loaded
    await app.el('qr-body').fill('one\ntwo\n\n<three>');
    await app.el('qr-body').press('Control+Enter');
    await app.toast('Send now');
    await expect.poll(() => app.sent.length).toBe(1);
    const text = await asInOutlook(page, app.sent[0].html);
    expect(text).toContain('one\ntwo\n\n<three>');
    expect(text).toContain('Me\nFounder');
  });
});

test.describe('mail from strangers', () => {
  const hostile = mail({
    from: { name: '<img src=x onerror="window.hacked=1">', email: 'stranger@example.com' },
    html: '<p>Hi <b>bold</b></p><img src=x onerror="window.hacked=1"><script>window.hacked=1</script><a href="javascript:window.hacked=1">x</a>',
  });
  const hacked = (page) => page.evaluate(() => !!window.hacked);

  for (const action of ['reply', 'forward']) {
    test(`cannot run code when you ${action}`, async ({ page }) => {
      const app = await openWebmail(page, { inbox: [hostile] });
      await app.items.first().click();
      await app.act(action);
      await expect(app.el('c-editor')).toContainText('bold');
      await page.waitForTimeout(300);
      expect(await hacked(page)).toBe(false);
      const unsafe = await app.el('c-editor').evaluate((el) => [...el.querySelectorAll('*')].filter((node) => node.tagName === 'SCRIPT'
        || [...node.attributes].some((a) => a.name.startsWith('on') || a.value.startsWith('javascript:'))).length);
      expect(unsafe).toBe(0);
    });
  }

  test('remote images wait for Show images, and replies still carry them', async ({ page }) => {
    const tracked = mail({
      html: '<p style="background:url(https://track.test/bg.png)">x</p><img src="https://track.test/a.png" srcset="https://track.test/b.png 2x">',
    });
    const app = await openWebmail(page, { inbox: [tracked] });
    await app.items.first().click();
    await expect(page.locator('.cm-imgbar')).toBeVisible();
    await app.act('reply');
    const { html } = await app.send();
    expect(app.outside).toEqual([]);
    expect(html).toContain('src="https://track.test/a.png"');
    expect(html).not.toContain('data-cm-src');

    await app.act('show-images');
    await expect.poll(() => app.outside.length).toBeGreaterThan(0);
    await expect(page.locator('.cm-imgbar')).toBeHidden();
  });
});

test.describe('changing mail', () => {
  test('mail comes back when the server refuses to delete it', async ({ page }) => {
    const app = await openWebmail(page, { inbox: [mail(), mail({ id: 'm2' })] });
    app.actionError = 'Lark refused the change';
    await page.locator('[data-chk-id="m1"]').click();
    await app.act('bulk-delete');
    await expect(app.el('toast')).toContainText(/refused/i);
    await expect(app.items).toHaveCount(2);
  });

  test('deleting sent mail asks first', async ({ page }) => {
    const app = await openWebmail(page, { sentFolder: [sentMail()] });
    await app.folder('SENT');
    await app.items.first().click();
    page.once('dialog', (d) => d.dismiss());
    await app.act('delete');
    expect(app.actions.filter((a) => a.action === 'delete')).toHaveLength(0);
    page.once('dialog', (d) => d.accept());
    await app.act('delete');
    await expect.poll(() => app.actions.filter((a) => a.action === 'delete').length).toBe(1);
  });
});

test('delivery status shows for each person and updates by itself', async ({ page }) => {
  const people = (client, copy) => [
    { email: 'client@example.com', status: client, detail: '' },
    { email: 'copy@example.com', status: copy, detail: copy === 'bounced' ? 'no such <b>user</b>' : '' },
  ];
  const message = sentMail({ cc: [{ email: 'copy@example.com' }], date: Date.now(), deliveries: people('sent', 'sent') });
  const app = await openWebmail(page, { sentFolder: [message] });
  await app.folder('SENT');
  await app.items.first().click();
  const panel = page.locator('.cm-deliv');
  await expect(panel).toContainText('On its way');

  message.deliveries = people('delivered', 'bounced');
  await expect(panel).toContainText('To: client@example.com · ✓ Delivered', { timeout: 8000 });
  await expect(panel).toContainText('Cc: copy@example.com · ✕ Not delivered');
  await expect(panel).toContainText('no such <b>user</b>');
  await expect(page.locator('.cm-bounce-pill')).toHaveCount(1);
});

test('files on sent mail are listed and open', async ({ page }) => {
  const app = await openWebmail(page, { sentFolder: [sentMail({
    hasAttachments: true,
    attachments: [{ id: 'f1', filename: 'photo.png', size: 2048 }, { id: '', filename: 'old.pdf', size: 0, gone: true }],
  })] });
  await app.folder('SENT');
  await expect(app.items.first()).toContainText('File');
  await app.items.first().click();
  await expect(page.locator('span.cm-att-chip')).toHaveText(/old\.pdf\s+No longer available/);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await page.locator('button.cm-att-chip', { hasText: 'photo.png' }).click();
  await expect(app.el('prev-body').locator('img')).toHaveAttribute('src', 'https://files.test/photo.png');
  expect(app.errors).toEqual([]);
});

test('signing out warns about drafts and clears this browser', async ({ page }) => {
  const app = await openWebmail(page, { signature: 'Me' });
  await app.compose('Unsent');
  await expect.poll(async () => (await app.drafts()).length).toBe(1);
  let question = '';
  page.once('dialog', (d) => { question = d.message(); d.dismiss(); });
  expect(await page.evaluate(() => CaffnMail.confirmSignOut())).toBe(false);
  expect(question).toContain('1 unsent draft');

  await page.evaluate(() => { window.app.destroy(); CaffnMail.clearLocal(); });
  await page.waitForTimeout(900); // longer than the autosave delay
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([`cm_sig_${ME}`]);
  expect(await page.evaluate(() => CaffnMail.confirmSignOut())).toBe(true);
  expect(app.errors).toEqual([]);
});

test.describe('search', () => {
  const page20 = (n) => [mail({ id: `p${n}`, subject: `Page ${n}`, date: -n })];
  async function openWithOlderMail(page, pages) {
    const app = await openWebmail(page);
    app.older = Array.from({ length: pages }, (_, i) => page20(i + 1));
    await app.act('refresh');
    await expect(page.locator('.cm-more')).toHaveText('Load more');
    return app;
  }

  test('finds mail that was not loaded yet, by its text too', async ({ page }) => {
    const app = await openWithOlderMail(page, 3);
    app.older[2][0].text = 'the invoice is attached';
    await app.el('search').fill('INVOICE');
    await expect(app.items).toHaveCount(1);
    await expect(app.items).toContainText('Page 3');
    await expect(page.locator('.cm-more')).toHaveCount(0);
    await app.el('search-clear').click();
    await expect(app.items).toHaveCount(4);
    expect(app.pagesRead).toBe(3);
    expect(app.errors).toEqual([]);
  });

  test('pauses after ten pages and goes on when asked', async ({ page }) => {
    const app = await openWithOlderMail(page, 12);
    await app.el('search').fill('Page 12');
    await expect.poll(() => app.pagesRead).toBe(10);
    await expect(page.locator('.cm-more')).toHaveText('Search older mail');
    await app.act('more');
    await expect(app.items).toHaveCount(1);
    expect(app.pagesRead).toBe(12);
  });

  test('stops when the server fails, and can be tried again', async ({ page }) => {
    const app = await openWithOlderMail(page, 2);
    app.pagingError = true;
    await app.el('search').fill('Page 2');
    await expect.poll(() => app.pagesRead).toBe(1);
    await expect(page.locator('.cm-more')).toHaveText('Search older mail');
    app.pagingError = false;
    await app.act('more');
    await expect(app.items).toHaveCount(1);
  });

  test('ends quietly when you sign out', async ({ page }) => {
    const app = await openWebmail(page);
    for (const wait of [0, 450]) { // before and during the reading of older mail
      app.older = [page20(1), page20(2)];
      await app.act('refresh');
      await expect(page.locator('.cm-more')).toBeVisible();
      app.pageDelay = 300;
      await app.el('search').fill('invoice');
      await page.waitForTimeout(wait);
      await page.evaluate(() => { window.app.destroy(); document.getElementById('root').innerHTML = ''; });
      await page.waitForTimeout(800);
      expect(app.errors).toEqual([]);
      app.older = [];
      app.pageDelay = 0;
      await app.start();
    }
  });

  test('older mail stays reachable under a filter', async ({ page }) => {
    const app = await openWithOlderMail(page, 1);
    app.older[0][0].hasAttachments = true;
    await page.locator('[data-filter="files"]').click();
    await app.act('more');
    await expect(app.items).toHaveCount(1);
  });
});

test.describe('waiting less', () => {
  const held = () => { let release; const wait = new Promise((done) => { release = done; }); return { wait, release }; };

  test('a folder you already saw shows at once and then updates', async ({ page }) => {
    const app = await openWebmail(page, { sentFolder: [sentMail()] });
    await app.folder('SENT');
    await expect(app.items).toContainText('client@example.com');
    const gate = held();
    app.onInbox = () => gate.wait;
    await app.folder('INBOX');
    await expect(app.items).toContainText('Friend');
    app.inbox.unshift(mail({ id: 'm2', subject: 'New one' }));
    gate.release();
    await expect(app.items).toHaveCount(2);
  });

  test('leaving a folder before it loads does not mix up the lists', async ({ page }) => {
    const app = await openWebmail(page, { sentFolder: [sentMail()] });
    const gate = held();
    app.onInbox = () => gate.wait;
    await app.folder('SENT');
    await app.folder('ARCHIVED');
    await app.folder('SENT');
    await expect(app.items).toHaveCount(0);
    gate.release();
    await expect(app.items).toContainText('client@example.com');
  });

  test('deleted mail does not come back from the kept list', async ({ page }) => {
    const app = await openWebmail(page, { sentFolder: [sentMail()] });
    await app.folder('SENT');
    await expect(app.items).toContainText('client@example.com');
    page.once('dialog', (d) => d.accept());
    await page.locator(`[data-chk-id="${SENT_ID}"]`).click();
    app.sentFolder.length = 0;
    await app.act('bulk-delete');
    await app.folder('INBOX');
    await expect(app.items).toContainText('Friend');
    app.onInbox = () => new Promise(() => {});
    await app.folder('SENT');
    await expect(app.items).toHaveCount(0);
  });

  test('the text shows while a message loads, and replies wait for the message', async ({ page }) => {
    const app = await openWebmail(page, {
      inbox: [mail({ text: 'early <b>text</b>' }), mail({ id: 'm2', subject: 'Second', from: { name: 'Other', email: 'other@example.com' } })],
    });
    await page.locator('[data-id="m2"]').click();
    await expect(page.locator('.cm-tcard')).toHaveCount(1);
    const gate = held();
    app.onMessage = (id) => (id === 'm1' ? gate.wait : null);
    await page.locator('[data-id="m1"]').click();
    await expect(page.locator('.cm-early')).toHaveText('early <b>text</b>');
    await app.act('reply');
    await expect(app.el('modal')).toBeHidden();

    // The slow answer for the first message must not replace the second
    await page.locator('[data-id="m2"]').click();
    await expect(page.locator('.cm-tcard')).toHaveCount(1);
    gate.release();
    await page.waitForTimeout(300);
    await expect(app.el('subj')).toHaveText('Second');
    expect(app.errors).toEqual([]);
  });

  test('a message opened before shows at once', async ({ page }) => {
    const app = await openWebmail(page, { inbox: [mail(), mail({ id: 'm2', subject: 'Second' })] });
    await page.locator('[data-id="m1"]').click();
    await expect(page.locator('.cm-tcard')).toHaveCount(1);
    await page.locator('[data-id="m2"]').click();
    await expect(app.el('subj')).toHaveText('Second');
    await expect(page.locator('.cm-tcard')).toHaveCount(1);
    app.onMessage = () => new Promise(() => {});
    await page.locator('[data-id="m1"]').click();
    await expect(page.locator('[data-tcard-id="m1"]')).toBeVisible();
  });

  test('the inbox does not wait for the folder counts, and read marks still apply', async ({ page }) => {
    const app = await openWebmail(page);
    await page.locator('[data-id="m1"]').click();
    await expect(page.locator('.cm-tcard')).toHaveCount(1);
    const gate = held();
    app.onFolders = () => gate.wait;
    await app.start();
    await expect(app.items).toHaveClass(/unread/);
    gate.release();
    await expect(app.items).not.toHaveClass(/unread/);
  });
});

test('the background check reloads the list only when something changed', async ({ page }) => {
  await page.clock.install();
  let lists = 0;
  let unread = 1;
  const app = await openWebmail(page);
  await page.route('**/api/folders', (route) => route.fulfill({ json: { success: true, email: 'me@caffncode.com', folders: [{ id: 'INBOX', unreadCount: unread }] } }));
  app.onInbox = () => { lists += 1; };
  await page.evaluate(() => window.app.checkMail());
  await expect.poll(() => lists).toBe(1);

  const quiet = page.waitForResponse('**/api/folders');
  await page.clock.runFor(60_000);
  await quiet;
  expect(lists).toBe(1);

  unread = 2;
  app.inbox.unshift(mail({ id: 'm2', subject: 'Second' }));
  await page.clock.runFor(60_000);
  await expect(app.items).toHaveCount(2);
  expect(lists).toBe(2);
});

test.describe('the inbox kept in this browser', () => {
  const never = () => new Promise(() => {});
  const kept = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('cm_inbox_')));

  test('shows at once on the next visit, then updates', async ({ page }) => {
    const app = await openWebmail(page, { keepInbox: true });
    let release;
    app.onInbox = () => new Promise((done) => { release = done; });
    await app.open();
    await expect(app.items).toContainText('Friend');
    await expect(app.el('loadbar')).toBeVisible();
    app.inbox.unshift(mail({ id: 'm2', subject: 'New one' }));
    release();
    await expect(app.items).toHaveCount(2);
    await expect(app.el('loadbar')).toBeHidden();
    expect(app.errors).toEqual([]);
  });

  test('is not shown to someone else', async ({ page }) => {
    const app = await openWebmail(page, { keepInbox: true });
    app.onInbox = never;
    app.user = 'u2';
    await app.open();
    await expect(app.el('loadbar')).toBeVisible();
    await expect(app.items).toHaveCount(0);

  });

  test('is not kept where the page did not ask for it, as in the admin panel', async ({ page }) => {
    const app = await openWebmail(page);
    await expect(app.items).toHaveCount(1);
    expect(await kept(page)).toEqual([]);
  });

  test('is not kept for someone who did not tick "Keep me signed in"', async ({ page, context }) => {
    await context.addCookies([{ name: 'cn_session_only', value: '1', url: 'https://mail.test/' }]);
    const app = await openWebmail(page, { keepInbox: true });
    await expect(app.items).toHaveCount(1);
    expect(await kept(page)).toEqual([]);
  });

  test('goes when the server refuses the mailbox', async ({ page }) => {
    const app = await openWebmail(page, { keepInbox: true });
    expect(await kept(page)).toEqual(['cm_inbox_u1']);
    app.inboxRefused = 403;
    await app.open();
    await expect(app.el('items')).toContainText('No mailbox assigned');
    await expect(app.items).toHaveCount(0);
    expect(await kept(page)).toEqual([]);
  });

  test('deleted mail does not come back from an answer that was on its way', async ({ page }) => {
    const app = await openWebmail(page, { keepInbox: true, inbox: [mail(), mail({ id: 'm2', subject: 'Second' })] });
    let release;
    app.onInbox = () => new Promise((done) => { release = done; });
    await app.open();
    await page.locator('[data-chk-id="m1"]').click();
    await app.act('bulk-delete');
    await expect(app.items).toHaveCount(1);
    const answer = page.waitForResponse('**/api/inbox**');
    release();
    await answer;
    await expect(app.el('loadbar')).toBeHidden();
    await expect(app.items).toHaveCount(1);
    app.onInbox = never;
    await app.open();
    await expect(app.items).toHaveCount(1);
    await expect(app.items).toContainText('Second');
  });
});

test('refreshing keeps the mail on screen, and the button does not turn', async ({ page }) => {
  const app = await openWebmail(page);
  let release;
  app.onInbox = () => new Promise((done) => { release = done; });
  await app.act('refresh');
  await expect(app.el('loadbar')).toBeVisible();
  await expect(app.items).toHaveCount(1);
  const button = page.locator('[data-act="refresh"]');
  await expect(button).toHaveAttribute('aria-busy', 'true');
  expect(await button.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  release();
  await expect(app.el('loadbar')).toBeHidden();
  await expect(button).toHaveAttribute('aria-busy', 'false');
});

test('the phone menu closes from its button, beside it, and with Escape', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const app = await openWebmail(page);
  const menu = page.locator('.cm-folders');
  const close = page.getByRole('button', { name: 'Close menu' });
  for (const leave of [
    () => close.click(),
    () => page.mouse.click(350, 400),
    () => page.keyboard.press('Escape'),
  ]) {
    await app.act('menu');
    await expect(menu).toBeVisible();
    await leave();
    await expect(menu).toBeHidden();
  }
  await expect(app.el('msg')).toBeHidden(); // the tap beside the menu opened no mail
  await page.setViewportSize({ width: 1200, height: 780 });
  await expect(menu).toBeVisible();
  await expect(close).toBeHidden();
});

test('refreshing adds new mail on top and keeps older pages', async ({ page }) => {
  const app = await openWebmail(page);
  app.older = [[mail({ id: 'old', subject: 'Older', date: 0 })]];
  await app.act('refresh');
  await page.locator('.cm-more').click();
  await expect(app.items).toHaveCount(2);
  app.inbox.unshift(mail({ id: 'new', subject: 'Newest', date: 2 }));
  await app.act('refresh');
  await expect(app.items).toHaveCount(3);
  await expect(app.items.first()).toContainText('Newest');
  await expect(app.items.last()).toContainText('Older');
});

test('the unread filter keeps mail on screen while it loads', async ({ page }) => {
  const app = await openWebmail(page, { inbox: [mail(), mail({ id: 'm2', subject: 'Read', unread: false })] });
  app.onInbox = () => new Promise(() => {});
  await page.locator('[data-filter="unread"]').click();
  await expect(app.items).toHaveCount(1);
  await expect(app.el('loadbar')).toBeVisible();
});

test('a tap counts once after signing out and in again', async ({ page }) => {
  const app = await openWebmail(page);
  await page.evaluate(() => {
    window.app.destroy();
    window.app = CaffnMail.mount(document.getElementById('root'), { getToken: async () => 't' });
  });
  await expect(app.items).toHaveCount(1);
  let lists = 0;
  app.onInbox = () => { lists += 1; };
  await app.act('refresh');
  await expect(app.el('loadbar')).toBeHidden();
  await page.waitForTimeout(200);
  expect(lists).toBe(1);
});
