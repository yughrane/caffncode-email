import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { fakeAuth, phone } from './auth.js';

const root = fileURLToPath(new URL('..', import.meta.url));

// The real page and the real Supabase script, with a stand-in for the servers.
async function openMail(page, auth) {
  await page.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith('/auth/v1/')) return route.fulfill(auth.answer(request));
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ json: [] });
    if (url.pathname.startsWith('/api/')) {
      auth.calls.push(url.pathname);
      return route.fulfill({ json: { success: true, folders: [], messages: [], contacts: [] } });
    }
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', path: `${root}index.html` });
    return route.fulfill({ path: root + url.pathname }).catch(() => route.fulfill({ status: 404, body: '' }));
  });
  await page.goto('https://email.test/');
}

async function signIn(page) {
  await page.fill('#login-username', 'me');
  await page.fill('#login-password', 'right-password');
  await page.click('#login-btn');
}

test('the mail opens only after the code', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const auth = fakeAuth({ factors: [{ ...phone }] });
  await openMail(page, auth);
  await signIn(page);
  const code = page.locator('#login-code');
  await expect(code).toBeVisible();
  await expect(page.locator('#login-password')).toBeHidden();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/mail-code.png` });

  await page.reload(); // leaving and coming back does not skip it
  await expect(code).toBeVisible();
  await expect(page.locator('#mail-app')).toBeHidden();
  expect(auth.calls.filter((c) => c.startsWith('/api/') && c !== '/api/keep-signed-in')).toEqual([]);

  await code.fill('000000');
  await page.click('#code-btn');
  await expect(page.locator('#code-error')).toContainText('not right');
  await code.fill('123 456');
  await code.press('Enter');
  await expect(page.locator('#mail-app')).toBeVisible();
  await page.reload();
  await expect(page.locator('#mail-app')).toBeVisible();
});

test('you can go back from the code and sign in as someone without one', async ({ page }) => {
  const auth = fakeAuth({ factors: [{ ...phone }] });
  await openMail(page, auth);
  await signIn(page);
  await page.click('#login-restart');
  await expect(page.locator('#login-password')).toBeVisible();
  await expect(page.locator('#login-code')).toBeHidden();
  auth.factors = [];
  await signIn(page);
  await expect(page.locator('#mail-app')).toBeVisible();
});
