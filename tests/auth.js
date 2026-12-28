// A stand-in for Supabase Auth, used with the real Supabase script. The right code is 123456.
const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');

export function fakeAuth({ factors = [], password = 'right-password' } = {}) {
  const auth = { factors, password, calls: [], aal: 'aal1', refreshes: 0 };
  const user = () => ({ id: '22222222-2222-4222-8222-222222222222', email: 'me@caffncode.com', user_metadata: {}, factors: auth.factors });
  const session = () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    auth.refreshes += 1;
    return {
      access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: user().id, aal: auth.aal, exp })}.${encode('x')}`,
      refresh_token: `r${auth.refreshes}`, token_type: 'bearer', expires_in: 3600, expires_at: exp, user: user(),
    };
  };
  const refuse = (status, code) => ({ status, json: { code: status, error_code: code, msg: code } });

  auth.answer = (request) => {
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname.replace('/auth/v1', '');
    const body = request.postDataJSON?.() || {};
    auth.calls.push(`${method} ${path}`);
    if (path === '/token' && url.searchParams.get('grant_type') === 'password') {
      if (body.password !== auth.password) return refuse(400, 'invalid_credentials');
      auth.aal = 'aal1';
      return { json: session() };
    }
    if (path === '/token') return { json: session() };
    if (path === '/verify') { auth.aal = 'aal1'; return { json: session() }; }
    if (path === '/logout') return { status: 204, body: '' };
    if (path === '/user' && method === 'PUT') {
      if (auth.factors.some((f) => f.status === 'verified') && auth.aal !== 'aal2') return refuse(401, 'insufficient_aal');
      auth.changed = body;
      return { json: user() };
    }
    if (path === '/user') return { json: user() };
    if (path === '/factors') {
      const factor = { id: `f${auth.factors.length + 1}`, factor_type: 'totp', status: 'unverified', friendly_name: body.friendly_name, created_at: new Date().toISOString() };
      auth.factors.push(factor);
      return { json: { id: factor.id, type: 'totp', friendly_name: body.friendly_name, totp: { qr_code: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><path fill="#000" d="M0 0h9v9H0z"/></svg>', secret: 'SECRETKEY', uri: 'otpauth://totp/CaffnCode:me?secret=SECRETKEY' } } };
    }
    const [, id, step] = path.match(/^\/factors\/([^/]+)(?:\/(\w+))?$/) || [];
    if (id && method === 'DELETE') { auth.factors = auth.factors.filter((f) => f.id !== id); return { json: { id } }; }
    if (step === 'challenge') return { json: { id: 'c', type: 'totp', expires_at: 9e9 } };
    if (step === 'verify') {
      if (body.code !== '123456') return refuse(422, 'mfa_verification_failed');
      auth.factors.find((f) => f.id === id).status = 'verified';
      auth.aal = 'aal2';
      return { json: session() };
    }
    return refuse(404, 'not_found');
  };
  return auth;
}

export const phone = { id: 'phone', factor_type: 'totp', status: 'verified', created_at: '2026-12-28T10:00:00Z' };
