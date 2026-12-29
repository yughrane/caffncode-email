import { verifyUser, getLarkToken, setCors, errorStatus } from './_lark.js';
import { getDeliveries } from './_deliveries.js';

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://qjcnqslvoseyaabjjvkn.supabase.co';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_01TSfCXJMwGFVt2PxJQvSA_n8eL2zn7';

// How much of each mail's text goes to the browser for its search box to look through
const SEARCH_TEXT = 4000;

async function readSentMail(userId, token) {
  try {
    const sRes = await fetch(`${SUPABASE_URL}/rest/v1/sent_emails?user_id=eq.${userId}&select=id,subject,from_name,from_email,to_recipients,cc_recipients,created_at,body_text,attachments&order=created_at.desc&limit=200`, {
      headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY }
    });
    if (!sRes.ok) return [];
    const rows = (await sRes.json()) || [];
    const deliveries = await getDeliveries(rows.map(s => s.id), token);
    const people = (list) => (list || []).map(r => typeof r === 'string' ? { name: '', email: r } : r);
    return rows.map(s => ({
      id: s.id,
      threadId: s.id,
      subject: s.subject || '(no subject)',
      from: { name: s.from_name || '', email: s.from_email || '' },
      to: people(s.to_recipients),
      cc: people(s.cc_recipients),
      date: new Date(s.created_at).getTime(),
      unread: false,
      starred: false,
      labels: ['SENT'],
      snippet: (s.body_text || '').slice(0, 140),
      text: (s.body_text || '').slice(0, SEARCH_TEXT),
      hasAttachments: Boolean(s.attachments?.length),
      attachmentCount: s.attachments?.length || 0,
      deliveries: deliveries[s.id] || [],
    }));
  } catch (err) {
    console.warn('Could not fetch sent_emails from DB:', err);
    return [];
  }
}

export default async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  // How long each step took goes to the log, without anything about the person or the mail
  const startedAt = Date.now();
  const took = {};
  let last = startedAt;
  const step = (name) => { const now = Date.now(); took[name] = now - last; last = now; };

  try {
    const { user, email } = await verifyUser(req);
    step('signIn');
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');

    const folder = (req.query.folder || 'INBOX').toUpperCase();
    const onlyUnread = req.query.only_unread === 'true' || req.query.only_unread === '1';
    const pageSize = Math.min(Math.max(parseInt(req.query.page_size || '20', 10), 1), 20);
    const pageToken = req.query.page_token || '';

    // Sent mail is also saved in Supabase. It is read while Lark is being asked.
    const savedSent = folder === 'SENT' && !pageToken && !onlyUnread ? readSentMail(user.id, token) : [];

    const larkToken = await getLarkToken();
    step('larkToken');

    let url = `https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/${encodeURIComponent(email)}/messages?page_size=${pageSize}`;
    if (folder === 'STARRED') {
      url += `&label_id=FLAGGED`;
    } else {
      url += `&folder_id=${encodeURIComponent(folder)}`;
    }
    if (onlyUnread) {
      url += `&only_unread=true`;
    }
    if (pageToken) {
      url += `&page_token=${encodeURIComponent(pageToken)}`;
    }

    const listRes = await fetch(url, {
      headers: { 'Authorization': `Bearer ${larkToken}`, 'User-Agent': 'CaffnCode/1.0' },
    });

    const listData = await listRes.json();
    step('larkList');
    const sentDbMessages = await savedSent;
    if (listData.code !== 0) {
      if (sentDbMessages.length > 0) {
        return res.status(200).json({
          success: true,
          folder,
          messages: sentDbMessages,
          hasMore: false,
          pageToken: '',
        });
      }
      throw new Error(listData.msg || 'Failed to list messages');
    }

    const rawItems = listData.data?.items || [];
    const messageIds = rawItems.map(item => {
      if (typeof item === 'string') return item;
      return item?.message_id || item?.id || '';
    }).filter(Boolean);

    if (!messageIds.length) {
      return res.status(200).json({
        success: true,
        folder,
        messages: sentDbMessages,
        hasMore: false,
        pageToken: '',
      });
    }

    const batchRes = await fetch(`https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/${encodeURIComponent(email)}/messages/batch_get`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${larkToken}`,
        'Content-Type': 'application/json',
        'User-Agent': 'CaffnCode/1.0',
      },
      body: JSON.stringify({ message_ids: messageIds }),
    });

    const batchData = await batchRes.json();
    step('larkDetails');
    console.log('Inbox timing (ms):', JSON.stringify({ ...took, total: Date.now() - startedAt }));
    if (batchData.code !== 0) {
      console.error('Lark batch_get failed:', batchData);
      throw new Error(batchData.msg || 'Failed to fetch message details');
    }

    const rawMessages = batchData.data?.messages || [];

    const messages = rawMessages.map(m => {
      const text = Buffer.from(m.body_plain_text || '', 'base64').toString('utf-8');
      const snippet = m.body_preview || text.slice(0, 140);
      const labels = m.label_ids || [];
      const nonInlineAttachments = (m.attachments || []).filter(a => !a.is_inline);

      return {
        id: m.message_id,
        threadId: m.thread_id || m.message_id,
        subject: m.subject || '(no subject)',
        from: {
          name: m.head_from?.name || '',
          email: m.head_from?.mail_address || '',
        },
        to: (m.to || []).map(t => ({ name: t.name || '', email: t.mail_address || '' })),
        cc: (m.cc || []).map(c => ({ name: c.name || '', email: c.mail_address || '' })),
        date: parseInt(m.internal_date || '0', 10),
        unread: labels.includes('UNREAD'),
        starred: labels.includes('FLAGGED'),
        labels,
        snippet,
        text: text.slice(0, SEARCH_TEXT),
        hasAttachments: nonInlineAttachments.length > 0,
        attachmentCount: nonInlineAttachments.length,
      };
    });

    // Deduplicate if a sent email exists in both Supabase and Lark
    const seenKeys = new Set(messages.map(m => `${m.subject}|${Math.floor(m.date / 60000)}`));
    const uniqueSentDb = sentDbMessages.filter(s => !seenKeys.has(`${s.subject}|${Math.floor(s.date / 60000)}`));

    const allMessages = [...uniqueSentDb, ...messages];
    allMessages.sort((a, b) => b.date - a.date);

    return res.status(200).json({
      success: true,
      folder,
      messages: allMessages,
      hasMore: listData.data?.has_more || false,
      pageToken: listData.data?.page_token || '',
    });

  } catch (err) {
    console.error('Inbox API error:', err);
    return res.status(errorStatus(err)).json({
      success: false,
      error: err.message,
    });
  }
}
