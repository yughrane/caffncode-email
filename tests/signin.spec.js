import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// Opens the webmail page with a stand-in for Supabase. `refresh` is what renewing the session does.
async function openPage(page, { expiresIn = -10, refresh }) {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', path: `${root}index.html` });
    if (url.pathname === '/mail-ui.js') return route.fulfill({ contentType: 'text/javascript', path: `${root}mail-ui.js` });
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { success: true, folders: [], messages: [], contacts: [] } });
    return route.fulfill({ contentType: 'text/javascript', body: '' });
  });
  await page.addInitScript(([seconds, outcome]) => {
    const session = { access_token: 'old', expires_at: Math.floor(Date.now() / 1000) + seconds, user: { id: 'me', email: 'me@caffncode.com' } };
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: null }) };
    window.supabase = {
      createClient: () => ({
        from: () => query,
        auth: {
          getSession: async () => ({ data: { session: seconds > 0 ? session : null } }),
          refreshSession: async () => ({ data: {}, error: { name: outcome } }),
          signOut: async () => { window.signedOut = true; },
          onAuthStateChange(listener) { window.authChanged = () => listener('TOKEN_REFRESHED', session); },
        },
      }),
    };
  }, [expiresIn, refresh]);
  await page.goto('https://email.test/');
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
  await expect(credit).toHaveAttribute('href', 'https://caffncode.com');
});

test('a session that is really over signs you out', async ({ page }) => {
  await openPage(page, { expiresIn: 40, refresh: 'AuthApiError' });
  await expect(page.locator('#login-error')).toContainText('expired');
  expect(await page.evaluate(() => window.signedOut)).toBe(true);
});
