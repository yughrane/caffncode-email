// Safari deletes cookies that a page's own script wrote after 7 days without a visit. It keeps cookies
// that come from the server, so this sends the browser's own sign-in cookies back with a year to live.
// It only ever repeats what the browser sent, so it can't sign anyone in.
const AUTH_COOKIE = /^sb-qjcnqslvoseyaabjjvkn-auth-token\.\d$/;
const YEAR = 31536000;

export default function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const cookies = (req.headers.cookie || '').split(';').map((pair) => {
    const at = pair.indexOf('=');
    return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
  });
  // Set when the person did not tick "Keep me signed in"
  const forget = cookies.some(([name]) => name === 'cn_session_only');
  if (!forget) {
    res.setHeader('Set-Cookie', cookies
      .filter(([name, value]) => AUTH_COOKIE.test(name) && value)
      .map(([name, value]) => `${name}=${value}; Path=/; Domain=.caffncode.com; Max-Age=${YEAR}; SameSite=Lax; Secure`));
  }
  res.setHeader('Cache-Control', 'no-store');
  return res.status(204).end();
}
