// Helper for Lark Open API & Supabase Auth Verification
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://qjcnqslvoseyaabjjvkn.supabase.co';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_01TSfCXJMwGFVt2PxJQvSA_n8eL2zn7';

const LARK_APP_ID = process.env.LARK_APP_ID;
const LARK_APP_SECRET = process.env.LARK_APP_SECRET;

let cachedToken = null;
let tokenExpiresAt = 0;
let tokenRequest = null;

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// What a session token says. Not proof of anything until Supabase has checked the token.
function readClaims(token) {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf-8')) || {};
  } catch {
    return {};
  }
}

function readProfile(userId, token) {
  return fetch(
    `${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}&select=mailbox,display_name,username,role`,
    {
      headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY },
      signal: AbortSignal.timeout(6000),
    },
  );
}

/**
 * Verifies the Supabase session and resolves which Lark mailbox the user may access.
 */
export async function verifyUser(req) {
  const authHeader = req.headers['authorization'] || req.headers['Authorization'] || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) throw httpError(401, 'Unauthorized: No token provided');

  // Both lookups start together to save a round trip. The profile is used only once the
  // session is confirmed to belong to the same person.
  const claims = readClaims(token);
  const claimedId = /^[0-9a-f-]{36}$/i.test(claims.sub) ? claims.sub : '';
  const early = claimedId ? readProfile(claimedId, token) : null;
  early?.catch(() => {});
  if (claimedId) getLarkToken().catch(() => {}); // most requests need it next

  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY },
    signal: AbortSignal.timeout(6000),
  });
  if (res.status >= 500 || res.status === 429) throw httpError(503, 'Could not check your sign-in just now. Please try again.');
  if (!res.ok) throw httpError(401, 'Unauthorized: Invalid or expired session');
  const user = await res.json();
  // Supabase has accepted the token, so what it says about the second step can be trusted.
  if (user.factors?.some((f) => f.status === 'verified') && claims.aal !== 'aal2') {
    throw httpError(401, 'Unauthorized: enter the code from your authenticator app first');
  }

  // Only a mailbox that a super admin assigned may be opened. The sign-in email is not
  // proof of owning one, so a failed lookup is an error and never falls back to it.
  let profile = null;
  try {
    const pRes = await (early && claimedId === user.id ? early : readProfile(user.id, token));
    if (!pRes.ok) throw new Error(`Supabase error ${pRes.status}`);
    profile = (await pRes.json())?.[0] || null;
  } catch (err) {
    console.error('Mailbox lookup failed:', err.message);
    throw httpError(503, 'Could not check your mailbox just now. Please try again.');
  }

  const mailbox = (profile?.mailbox || '').trim().toLowerCase();
  if (!mailbox) {
    throw httpError(403, 'No mailbox assigned to your account. Ask a super admin to assign one.');
  }

  return {
    user,
    email: mailbox,
    displayName: profile?.display_name || profile?.username || user.user_metadata?.display_name || user.user_metadata?.username || mailbox.split('@')[0],
    role: profile?.role || 'member',
  };
}

export async function getLarkToken() {
  if (!LARK_APP_ID || !LARK_APP_SECRET) {
    throw httpError(500, 'Server is missing LARK_APP_ID / LARK_APP_SECRET');
  }
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && tokenExpiresAt > now + 60) return cachedToken;
  tokenRequest ||= requestLarkToken(now).finally(() => { tokenRequest = null; });
  return tokenRequest;
}

async function requestLarkToken(now) {
  const res = await fetch('https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'User-Agent': 'CaffnCode/1.0' },
    body: JSON.stringify({ app_id: LARK_APP_ID, app_secret: LARK_APP_SECRET }),
    signal: AbortSignal.timeout(6000),
  });

  const data = await res.json();
  if (data.code !== 0 || !data.tenant_access_token) {
    throw httpError(502, `Failed to obtain Lark token: ${data.msg || 'Unknown error'}`);
  }

  cachedToken = data.tenant_access_token;
  tokenExpiresAt = now + (data.expire || 7200);
  return cachedToken;
}

export function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
  // Lets the admin panel skip asking for permission before every request
  res.setHeader('Access-Control-Max-Age', '7200');
}

export function errorStatus(err) {
  if (err.status) return err.status;
  return /Unauthorized/.test(err.message) ? 401 : 500;
}
