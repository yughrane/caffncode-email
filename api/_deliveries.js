const SUPABASE_URL = process.env.SUPABASE_URL || 'https://qjcnqslvoseyaabjjvkn.supabase.co';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_01TSfCXJMwGFVt2PxJQvSA_n8eL2zn7';

/**
 * Delivery status per recipient, as { [emailId]: [{ email, status, detail }] }.
 * Empty when it can't be read, because the mail itself matters more.
 */
export async function getDeliveries(ids, token) {
  // 50 ids at a time keeps the address short enough for Supabase
  const groups = [];
  for (let i = 0; i < ids.length; i += 50) groups.push(readDeliveries(ids.slice(i, i + 50), token));
  return Object.assign({}, ...(await Promise.all(groups)));
}

async function readDeliveries(ids, token) {
  const byEmail = {};
  try {
    const list = ids.map((id) => `"${id}"`).join(',');
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/email_deliveries?email_id=in.(${encodeURIComponent(list)})&select=email_id,recipient,status,detail&order=recipient`,
      {
        headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY },
        signal: AbortSignal.timeout(4000),
      },
    );
    if (!res.ok) throw new Error(`Supabase error ${res.status}`);
    for (const d of await res.json()) {
      (byEmail[d.email_id] ||= []).push({ email: d.recipient, status: d.status, detail: d.detail || '' });
    }
  } catch (err) {
    console.warn('Could not read delivery status:', err.message);
  }
  return byEmail;
}
