import { test, expect } from '@playwright/test';

Object.assign(process.env, { RESEND_API_KEY: 'test', LARK_APP_ID: 'test', LARK_APP_SECRET: 'test' });
const load = async (name) => (await import(`../api/${name}.js`)).default;
const [action, send, inbox, message, folders] = await Promise.all(['action', 'send', 'inbox', 'message', 'folders'].map(load));
const { POST: resendWebhook } = await import('../api/resend-webhook.js');

const SENT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ID = '22222222-2222-4222-8222-222222222222';
// A session token as Supabase makes them, for this user id. The signature is not real.
const tokenFor = (sub, more = {}) => `x.${Buffer.from(JSON.stringify({ sub, ...more })).toString('base64url')}.x`;
const json = (data, status = 200) => Response.json(data, { status });
const realFetch = globalThis.fetch;
let world;

// Stands in for Supabase, Lark and Resend.
async function fakeFetch(address, options = {}) {
  const url = String(address);
  const method = options.method || 'GET';
  world.calls.push(`${method} ${url}`);
  if (url.endsWith('/auth/v1/user') && world.authDown) return json({}, 503);
  if (url.endsWith('/auth/v1/user')) return world.signedIn ? json({ id: world.id, email: 'me@caffncode.com', factors: world.factors }) : json({}, 401);
  if (url.includes('/profiles') && !url.includes(`id=eq.${world.id}&`)) return json([{ mailbox: 'someone-else@caffncode.com' }]);
  if (url.includes('/profiles')) return json([{ id: 'user-1', mailbox: world.mailbox, display_name: 'Me' }]);
  if (url.includes('/email_deliveries')) return world.statusDown ? json({}, 500) : json([{ email_id: SENT_ID, recipient: 'a@example.com', status: 'delivered', detail: null }]);
  if (url.includes('/sent_emails') && method === 'DELETE') return json(world.deletedRows);
  if (url.includes('/sent_emails') && method === 'POST') { world.saved = JSON.parse(options.body); return json(null, 201); }
  if (url.includes('/sent_emails')) return json(world.notMine ? [] : [{ id: SENT_ID, subject: 's', created_at: world.sentAt, attachments: world.savedFiles, to_recipients: ['a@example.com'], cc_recipients: [], body_text: 'b' }]);
  if (url.includes('api.resend.com') && url.endsWith('/attachments')) return world.files ? json({ data: world.files }) : json({ message: 'restricted' }, 401);
  if (url.includes('api.resend.com')) { world.mail = JSON.parse(options.body); return json({ id: SENT_ID }); }
  if (url.includes('tenant_access_token')) return json({ code: 0, tenant_access_token: 't' });
  if (url.includes('batch_get') && world.inbox) return json({ code: 0, data: { messages: world.inbox } });
  if (url.includes('/messages?') && world.inbox) return json({ code: 0, data: { items: world.inbox.map((m) => m.message_id) } });
  if (url.includes('batch_')) return json({ code: world.larkCode, msg: 'nope' });
  if (url.includes('larksuite')) return json({ code: 0, data: { items: [] } });
  throw new Error(`Unexpected request: ${url}`);
}

async function call(handler, { method = 'GET', headers = { authorization: 'Bearer t' }, query = {}, body } = {}) {
  let result;
  const res = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(data) { result = { status: this.code, ...data }; return this; },
    end() {},
  };
  await handler({ method, headers, query, body }, res);
  return result;
}

test.beforeEach(() => {
  world = { id: 'user-1', calls: [], signedIn: true, mailbox: 'me@caffncode.com', statusDown: false, deletedRows: [{ id: SENT_ID }], larkCode: 0, mail: null, sentAt: new Date().toISOString(), savedFiles: null, files: [] };
  globalThis.fetch = fakeFetch;
  console.error = console.warn = () => {};
});
test.afterEach(() => { globalThis.fetch = realFetch; });

for (const [name, handler] of Object.entries({ folders, inbox, message, action, send })) {
  test(`${name} refuses visitors and people without a mailbox`, async () => {
    const request = { method: ['action', 'send'].includes(name) ? 'POST' : 'GET', query: { id: 'm' }, body: { action: 'delete', ids: ['m'], to: 'a@example.com', html: 'x' } };
    world.signedIn = false;
    expect((await call(handler, request)).status).toBe(401);
    world.signedIn = true;
    world.mailbox = null;
    expect((await call(handler, request)).status).toBe(403);
    expect(world.mail).toBeNull();
    expect(world.calls.some((c) => c.includes('/user_mailboxes/'))).toBe(false);
  });
}

test('a Supabase outage does not count as signed out', async () => {
  world.authDown = true;
  expect((await call(inbox)).status).toBe(503);
});

test('the list carries each mail’s text for the search box', async () => {
  world.inbox = [{ message_id: 'm', body_preview: 'short', body_plain_text: Buffer.from('café '.repeat(2000)).toString('base64') }, { message_id: 'n' }];
  const { messages } = await call(inbox);
  expect(messages.map((m) => [m.snippet, m.text.length])).toEqual([['short', 4000], ['', 0]]);
  expect(messages[0].text).toContain('café');
});

test('mail is sent from your own mailbox and tagged for delivery reports', async () => {
  const result = await call(send, { method: 'POST', body: { to: 'a@example.com', subject: 's', html: 'h', from: 'boss@caffncode.com' } });
  expect(result.status).toBe(200);
  expect(world.mail.from).toBe('Me <me@caffncode.com>');
  expect(world.mail.tags).toEqual([{ name: 'source', value: 'webmail' }]);
});

test('plain text mail is escaped and keeps its lines', async () => {
  await call(send, { method: 'POST', body: { to: 'a@example.com', text: 'one\ntwo & <three>' } });
  expect(world.mail.html).toContain('one<br>two &amp; &lt;three&gt;');
});

test('a change Lark refuses is reported', async () => {
  world.larkCode = 123;
  for (const name of ['delete', 'archive', 'star', 'mark_read']) {
    expect((await call(action, { method: 'POST', body: { action: name, ids: ['m'] } })).status, name).toBe(502);
  }
});

test('deleting sent mail reports when nothing was deleted', async () => {
  const request = { method: 'POST', body: { action: 'delete', ids: [SENT_ID] } };
  expect((await call(action, request)).status).toBe(200);
  world.deletedRows = [];
  expect((await call(action, request)).status).toBe(502);
});

test('sent mail carries its delivery status, and opens without it', async () => {
  const list = await call(inbox, { query: { folder: 'SENT' } });
  expect(list.messages[0].deliveries).toEqual([{ email: 'a@example.com', status: 'delivered', detail: '' }]);
  world.statusDown = true;
  const opened = await call(message, { query: { id: SENT_ID } });
  expect(opened.status).toBe(200);
  expect(opened.message.deliveries).toEqual([]);
});

test('sent mail remembers its files, and the list marks it', async () => {
  const attachments = [{ filename: 'a.pdf', size: 12, contentType: 'application/pdf', content: 'eA==' }, { filename: 'no content' }];
  await call(send, { method: 'POST', body: { to: 'a@example.com', html: 'x', attachments } });
  expect(world.saved.attachments).toEqual([{ filename: 'a.pdf', size: 12, contentType: 'application/pdf' }]);
  world.savedFiles = world.saved.attachments;
  const { messages } = await call(inbox, { query: { folder: 'SENT' } });
  expect(messages[0]).toMatchObject({ hasAttachments: true, attachmentCount: 1 });
});

test.describe('files on sent mail', () => {
  const file = { id: 'f1', filename: 'a.pdf', size: 12, content_type: 'application/pdf', download_url: 'https://files.test/a' };
  const saved = [{ filename: 'a.pdf', size: 12, contentType: 'application/pdf' }];
  const open = async () => (await call(message, { query: { id: SENT_ID } })).message.attachments;
  const download = (id) => call(message, { query: { id: SENT_ID, attachment_id: id } });

  test('open from Resend, also for mail sent before files were remembered', async () => {
    world.files = [file, { ...file, id: 'logo', content_disposition: 'inline', content_id: 'logo' }];
    expect(await open()).toEqual([{ id: 'f1', filename: 'a.pdf', size: 12, contentType: 'application/pdf' }]);
    expect((await download('f1')).downloadUrl).toBe('https://files.test/a');
    expect((await download('other')).status).toBe(404);
  });

  test('keep their names when they cannot be opened', async () => {
    world.savedFiles = saved;
    world.files = null;
    expect(await open()).toEqual([{ ...saved[0], id: '', gone: false }]);
    world.sentAt = '2026-01-01T00:00:00Z';
    expect(await open()).toEqual([{ ...saved[0], id: '', gone: true }]);
  });

  test('are not looked up for mail known to have none', async () => {
    world.savedFiles = [];
    expect(await open()).toEqual([]);
    expect(world.calls.some((c) => c.includes('resend.com'))).toBe(false);
  });

  test('stay closed to people who cannot see the mail', async () => {
    world.notMine = true;
    world.files = [file];
    expect((await download('f1')).downloadUrl).toBeUndefined();
    expect(world.calls.some((c) => c.includes('resend.com'))).toBe(false);
  });
});

test('delivery reports reach the database unchanged', async () => {
  const body = '{ "type": "email.sent",\n "x": "café" }';
  let passedOn;
  let answer = json(true);
  globalThis.fetch = async (url, options) => { passedOn = JSON.parse(options.body); return answer; };
  const report = () => resendWebhook(new Request('https://mail.test/api/resend-webhook', {
    method: 'POST', body, headers: { 'svix-id': 'id', 'svix-timestamp': '1', 'svix-signature': 'v1,x' },
  }));
  expect((await report()).status).toBe(200);
  expect(passedOn).toEqual({ p_payload: body, p_id: 'id', p_timestamp: '1', p_signature: 'v1,x' });
  answer = json(false);
  expect((await report()).status, 'bad signature').toBe(401);
  answer = json({}, 500);
  expect((await report()).status, 'asks Resend to try again').toBe(500);
});

test('the mailbox belongs to the signed-in person, whatever the token claims', async () => {
  world.id = ID;
  const open = (sub) => call(folders, { headers: { authorization: `Bearer ${tokenFor(sub)}` } });
  expect((await open(ID)).email).toBe('me@caffncode.com');
  expect(world.calls.filter((c) => c.includes('/profiles'))).toHaveLength(1);
  expect((await open(SENT_ID)).email).toBe('me@caffncode.com');
  world.signedIn = false;
  expect((await open(ID)).status).toBe(401);
});

test('with a second sign-in step, a session without the code opens no mail', async () => {
  world.id = ID;
  world.factors = [{ id: 'f', status: 'verified' }];
  const as = (aal) => ({ headers: { authorization: `Bearer ${tokenFor(ID, { aal })}` } });
  expect((await call(folders, as('aal1'))).status).toBe(401);
  expect(world.calls.some((c) => c.includes('/user_mailboxes/'))).toBe(false);
  expect((await call(folders, as('aal2'))).status).toBe(200);
});
