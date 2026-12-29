import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// Opens the webmail page with a stand-in for Supabase. `refresh` is what renewing the session does.
async function openPage(page, { expiresIn = -10, refresh, site = 'https://email.test/', rpc = {}, push = {} }) {
  const calls = [];
  page.calls = calls;
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', path: `${root}index.html` });
    if (['/mail-ui.js', '/devices.js'].includes(url.pathname)) return route.fulfill({ contentType: 'text/javascript', path: root + url.pathname });
    if (url.pathname.startsWith('/api/')) calls.push(`${route.request().method()} ${url.pathname}${url.search}`);
    if (url.pathname === '/api/push') return route.fulfill({ json: { success: true, publicKey: 'k', mailbox: 'me@caffncode.com', connected: false, connectUrl: 'https://lark.test/', ...push } });
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { success: true, folders: [], messages: [], contacts: [] } });
    return route.fulfill({ contentType: 'text/javascript', body: '' });
  });
  await page.addInitScript(([seconds, outcome, answers]) => {
    window.asked = [];
    const session = { access_token: 'old', expires_at: Math.floor(Date.now() / 1000) + seconds, user: { id: 'me', email: 'me@caffncode.com' } };
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: null }) };
    window.supabase = {
      createClient: (url, key, options) => { window.authOptions = options.auth; return {
        from: () => query,
        rpc: async (name, args) => { window.asked.push([name, args]); return { data: answers[name] ?? null }; },
        auth: {
          getSession: async () => ({ data: { session: seconds > 0 || window.justSignedIn ? session : null } }),
          refreshSession: async () => ({ data: {}, error: { name: outcome } }),
          signOut: async (how) => { window.signedOut = true; window.signOutScope = how?.scope; },
          signInWithPassword: async () => {
            const { storage, storageKey } = window.authOptions;
            window.justSignedIn = true;
            session.expires_at += 4000;
            storage.setItem(storageKey, JSON.stringify(session));
            return { data: { session } };
          },
          onAuthStateChange(listener) { window.authChanged = () => listener('TOKEN_REFRESHED', session); },
        },
      }; },
    };
  }, [expiresIn, refresh, rpc]);
  await page.goto(site);
}

test('a network failure keeps you signed in, and the app opens when it is back', async ({ page }) => {
  await openPage(page, { refresh: 'AuthRetryableFetchError' });
  await expect(page.locator('#login-error')).toContainText('still signed in');
  expect(await page.evaluate(() => window.signedOut)).toBeUndefined();
  await page.evaluate(() => window.authChanged());
  await expect(page.locator('#mail-app')).toBeVisible();
});

test('a session that still works is used while it cannot be renewed', async ({ page }) => {
  await openPage(page, { expiresIn: 40, refresh: 'AuthRetryableFetchError' });
  await expect(page.locator('#mail-app')).toBeVisible();
});

test('CaffnCode is credited on the sign-in page', async ({ page }) => {
  await openPage(page, { refresh: 'AuthApiError' });
  const credit = page.locator('.cc-credit');
  await expect(credit).toBeVisible();
  await expect(credit).toHaveAttribute('aria-label', 'Designed by caffncode.com');
  await expect(credit).toHaveAttribute('href', 'https://verification.caffncode.com/?site=email.caffncode.com');
  await expect(credit).toHaveAttribute('referrerpolicy', 'origin'); // the page checks which site was clicked
});

test('a session that is really over signs you out', async ({ page }) => {
  await openPage(page, { expiresIn: 40, refresh: 'AuthApiError' });
  await expect(page.locator('#login-error')).toContainText('expired');
  expect(await page.evaluate(() => window.signedOut)).toBe(true);
});

const AUTH = 'sb-qjcnqslvoseyaabjjvkn-auth-token';
async function signIn(page, keep) {
  await page.fill('#login-username', 'me');
  await page.fill('#login-password', 'x');
  await page.setChecked('#login-keep', keep);
  await page.click('#login-btn');
  await expect(page.locator('#mail-app')).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === `${AUTH}.0`);
}

test('a trusted device stays signed in for a year, and the server renews that', async ({ page }) => {
  await openPage(page, { refresh: 'none', site: 'https://email.caffncode.com/' });
  const cookie = await signIn(page, true);
  expect(cookie.expires * 1000).toBeGreaterThan(Date.now() + 300 * 86400e3);
  await page.evaluate(() => { window.authChanged(); window.authChanged(); });
  await expect.poll(() => page.calls.filter((c) => c === 'POST /api/keep-signed-in').length).toBe(1);
});

test('without "Keep me signed in" the session ends with the browser', async ({ page }) => {
  await openPage(page, { refresh: 'none', site: 'https://email.caffncode.com/' });
  const cookie = await signIn(page, false);
  expect(cookie.expires).toBe(-1);
  expect(await page.evaluate((key) => localStorage.getItem(key), AUTH)).toBeNull();
  await page.evaluate(() => window.authChanged());
  expect(page.calls).not.toContain('POST /api/keep-signed-in');
});

test('signing out leaves other devices signed in', async ({ page }) => {
  await openPage(page, { expiresIn: 4000 });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('#login-screen')).toBeVisible();
  expect(await page.evaluate(() => window.signOutScope)).toBe('local');
});

test('the device list can sign out another device', async ({ page }) => {
  const agent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15';
  const devices = [
    { id: 'a', user_agent: agent, last_used_at: '2027-01-01T00:00:00Z', notifications: false, this_device: true },
    { id: 'b', user_agent: '<img src=x>iPhone', last_used_at: '2027-01-01T00:00:00Z', notifications: true, this_device: false },
  ];
  await openPage(page, { expiresIn: 4000, rpc: { my_devices: devices, sign_out_device: true } });
  await page.getByRole('button', { name: 'Notifications' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Mac · Safari');
  await expect(dialog).toContainText('notifications on');
  await expect(dialog.getByRole('link', { name: 'Connect Lark' })).toHaveAttribute('href', 'https://lark.test/');
  await expect(dialog.locator('details')).toHaveCount(0); // only super admins get the setup steps
  await dialog.getByRole('button', { name: 'Sign out' }).click();
  await expect(dialog).toContainText('Signed out.');
  expect(await page.evaluate(() => window.asked)).toContainEqual(['sign_out_device', { p_id: 'b' }]);
});

test('an iPhone is told to add the site to its Home Screen', async ({ browser }) => {
  const page = await browser.newPage({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', viewport: { width: 390, height: 800 } });
  await openPage(page, { expiresIn: 4000 });
  await page.getByRole('button', { name: 'Notifications' }).click();
  await expect(page.getByRole('dialog')).toContainText('Add to Home Screen');
  await page.close();
});

test('a tapped notification opens its mail', async ({ page }) => {
  await openPage(page, { expiresIn: 4000, site: 'https://email.test/?mail=m%2B1' });
  await expect.poll(() => page.calls.some((c) => c.startsWith('GET /api/message?id=m%2B1'))).toBe(true);
  expect(page.url()).toBe('https://email.test/');
});

test('the privacy notice is linked at sign-in and inside, and notifications say what they show', async ({ page }) => {
  const notice = 'https://caffncode.com/privacy/team';
  await openPage(page, { refresh: 'AuthApiError' });
  await expect(page.locator(`#login-screen a[href="${notice}"]`)).toBeVisible();
  await expect(page.locator('#login-screen')).toContainText('up to a year');

  await openPage(page, { expiresIn: 4000 });
  // Chromium without a screen reports notifications as blocked
  await page.evaluate(() => Object.defineProperty(Notification, 'permission', { value: 'default' }));
  await page.getByRole('button', { name: 'Notifications' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('locked screen');
  await expect(dialog.getByRole('link', { name: 'How we use your data' })).toHaveAttribute('href', notice);
});

test('a task reminder opens the admin panel, and a mail notification still opens its mail', async () => {
  const on = {};
  const shown = [];
  const opened = [];
  const self = {
    addEventListener: (name, listener) => { on[name] = listener; },
    registration: { showNotification: async (title, options) => { shown.push({ title, ...options }); }, getNotifications: async () => shown },
    navigator: {},
    clients: { matchAll: async () => [], openWindow: async (url) => { opened.push(url); } },
  };
  vm.runInNewContext(fs.readFileSync(`${root}sw.js`, 'utf8'), { self });
  const run = async (name, event) => { let work; on[name]({ ...event, waitUntil: (promise) => { work = promise; } }); await work; };
  const url = 'https://admin.caffncode.com/#tasks';
  for (const data of [{ title: 'A task is due today', tag: 'tasks', url }, { id: 'm1', title: 'Friend' }]) await run('push', { data: { json: () => data } });
  expect(shown.map((n) => n.tag)).toEqual(['tasks', 'm1']);
  for (const { data } of shown) await run('notificationclick', { notification: { data, close() {} } });
  expect(opened).toEqual([url, '/?mail=m1']);
});

test('an open page moves to a new version when you come back to it, but not while you write', async ({ page }) => {
  await openPage(page, { expiresIn: 4000 });
  let version = 'one';
  let loads = 0;
  page.on('load', () => { loads += 1; });
  await page.route(/\/(mail-ui\.js|devices\.js)?$/, async (route) => {
    const path = new URL(route.request().url()).pathname;
    await route.fulfill({ path: root + (path === '/' ? 'index.html' : path), contentType: path === '/' ? 'text/html' : 'text/javascript', headers: { etag: `"${version}"` } });
  });
  await page.reload();
  await expect(page.locator('#mail-app')).toBeVisible();
  await page.waitForLoadState('networkidle');
  const before = loads;
  const comeBack = async () => {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(500);
  };
  await comeBack();
  expect(loads).toBe(before);
  version = 'two';
  await page.locator('[data-act="compose"]').click();
  await comeBack();
  expect(loads).toBe(before);
  await page.locator('[data-act="close"]').first().click();
  await comeBack();
  await expect.poll(() => loads).toBe(before + 1);
  await comeBack();
  expect(loads).toBe(before + 1);
});

test.describe('the reminder that notifications are off', () => {
  const here = (over = {}) => ({ my_devices: [{ id: 'a', user_agent: '', last_used_at: '2027-01-01T00:00:00Z', notifications: false, this_device: true, ...over }] });
  // Chromium without a screen reports notifications as blocked
  const allowAsking = (page) => page.addInitScript(() => {
    let answer = 'default';
    Object.defineProperty(Notification, 'permission', { get: () => answer });
    Notification.requestPermission = async () => { answer = 'granted'; return answer; };
    const subscription = { toJSON: () => ({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'p', auth: 'a' } }) };
    const registration = { pushManager: { getSubscription: async () => subscription } };
    Object.defineProperty(navigator, 'serviceWorker', { value: { register: async () => registration, ready: Promise.resolve(registration), getRegistration: async () => registration, addEventListener() {} } });
  });

  test('turns them on with one tap', async ({ page }) => {
    await allowAsking(page);
    await openPage(page, { expiresIn: 4000, rpc: here() });
    const bar = page.locator('#push-off');
    await expect(bar).toContainText('Notifications are off on this device');
    await bar.getByRole('button', { name: 'Turn on' }).click();
    await expect(bar).toBeHidden();
    expect((await page.evaluate(() => window.asked)).map(([name]) => name)).toContain('turn_on_notifications');
  });

  test('stays away after "Not now" until the next sign-in', async ({ page }) => {
    await allowAsking(page);
    await openPage(page, { expiresIn: 4000, rpc: here() });
    const bar = page.locator('#push-off');
    await bar.getByRole('button', { name: 'Not now' }).click();
    await expect(bar).toBeHidden();
    await page.reload();
    await expect.poll(() => page.evaluate(() => window.asked.length)).toBeGreaterThan(0);
    await expect(bar).toBeHidden();
    await page.evaluate(() => localStorage.setItem('cn_push_reminded', 'an older sign-in'));
    await page.reload();
    await expect(bar).toBeVisible();
  });

  test('does not show when they are on', async ({ page }) => {
    await allowAsking(page);
    await openPage(page, { expiresIn: 4000, rpc: here({ notifications: true }) });
    await expect.poll(() => page.evaluate(() => window.asked.length)).toBeGreaterThan(0);
    await page.waitForTimeout(200);
    await expect(page.locator('#push-off')).toBeHidden();
  });

  test('sends an iPhone tab to the Home Screen, and leaves room for the mail', async ({ browser }) => {
    const page = await browser.newPage({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', viewport: { width: 390, height: 800 } });
    await openPage(page, { expiresIn: 4000, rpc: here() });
    const bar = page.locator('#push-off');
    await expect(bar).toContainText('Home Screen');
    const [top, mail] = [await bar.boundingBox(), await page.locator('#mail-root').boundingBox()];
    expect(top.y + top.height).toBeLessThanOrEqual(mail.y);
    expect(mail.y + mail.height).toBeLessThanOrEqual(800);
    await bar.getByRole('button', { name: 'Show me how' }).click();
    await expect(page.getByRole('dialog')).toContainText('Add to Home Screen');
    await page.close();
  });
});
