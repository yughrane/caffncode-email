const RESEND_API_KEY = (process.env.RESEND_API_KEY || '').trim();

// Resend deletes its copy of an email, and the files in it, after this long.
const KEPT_FOR = 30 * 24 * 60 * 60 * 1000;

/** What is saved with a sent email about its files. The files themselves stay at Resend. */
export function describeFiles(files) {
  return (Array.isArray(files) ? files : [])
    .filter((f) => f && f.filename && (f.content || f.path))
    .map((f) => ({
      filename: String(f.filename).slice(0, 255),
      contentType: String(f.contentType || '').slice(0, 100),
      size: Math.max(0, Math.round(Number(f.size))) || 0,
    }));
}

/** The files of one email as Resend has them, each with a short-lived download link. */
export async function getSentFiles(emailId) {
  if (!RESEND_API_KEY) throw new Error('Server is missing RESEND_API_KEY');
  const res = await fetch(`https://api.resend.com/emails/${encodeURIComponent(emailId)}/attachments`, {
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'User-Agent': 'CaffnCode/1.0' },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Resend error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).data || [];
}

/**
 * The files to show on a sent email. A file that can't be opened has no id, and `gone` says
 * whether that is for good. Mail sent before file names were saved has only what Resend knows.
 */
export async function sentAttachments(row) {
  const saved = row.attachments;
  if (saved && !saved.length) return [];
  const gone = Date.now() - new Date(row.created_at).getTime() > KEPT_FOR;
  if (!gone) {
    try {
      const files = await getSentFiles(row.id);
      if (files.length) {
        return files
          .filter((f) => !(f.content_disposition === 'inline' && f.content_id))
          .map((f) => ({ id: f.id, filename: f.filename || 'attachment', contentType: f.content_type || '', size: f.size || 0 }));
      }
    } catch (err) {
      console.warn('Could not read sent attachments:', err.message);
    }
  }
  return (saved || []).map((f) => ({ ...f, id: '', gone }));
}
