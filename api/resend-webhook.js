// Receives Resend's delivery reports. The database checks the signature, so no secret is needed here.
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://qjcnqslvoseyaabjjvkn.supabase.co';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_01TSfCXJMwGFVt2PxJQvSA_n8eL2zn7';

// This signature gives the raw body, which the report's signature covers.
export async function POST(request) {
  const headers = request.headers;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/record_email_event`, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_payload: await request.text(),
        p_id: headers.get('svix-id'),
        p_timestamp: headers.get('svix-timestamp'),
        p_signature: headers.get('svix-signature'),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Supabase error ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const accepted = await res.json();
    return Response.json({ success: accepted }, { status: accepted ? 200 : 401 });
  } catch (err) {
    // Resend tries again later when it does not get a 200.
    console.error('Could not record delivery report:', err.message);
    return Response.json({ success: false }, { status: 500 });
  }
}
