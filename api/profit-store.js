// Profit store — keeps the Profit page's manually entered figures (order costs, DDP
// ticks, running costs, VAT/fee settings, manual ad spend) online instead of only in
// one browser's localStorage, so they survive a cleared browser, show on every device,
// and can be filled in from outside the page (e.g. supplier costs from the balance sheet).
//
// Storage: Supabase table `profit_store` (key -> JSON value). Every write first copies
// the previous value into `profit_store_history`, so nothing is ever truly overwritten.
//
// Auth: the caller sends the same Google access token the dashboard already holds.
// It must have been issued to this dashboard's OAuth client and belong to an allowed
// email. The Supabase secret never leaves the server.
//
// Env vars on Vercel: PROFIT_SUPABASE_URL, PROFIT_SUPABASE_KEY (publishable),
// PROFIT_STORE_SECRET, PROFIT_ALLOWED_EMAILS (comma separated).

const CLIENT_ID = '697769040212-ne0khk2hhqn2v6cfvvssccju3eurq7i1.apps.googleusercontent.com';

// Keys this endpoint will store. Mirrors isCostKey() on the Profit page, plus
// `sheet_costs` (supplier costs by order number, synced from the balance sheet).
function isAllowedKey(k) {
  if (typeof k !== 'string' || k.length > 80) return false;
  if (['nuovo_order_costs', 'nuovo_order_ddp', 'nuovo_operating_costs', 'nuovo_fee_config',
    'nuovo_vat_config', 'nuovo_other_label', 'nuovo_value_per_click', 'sheet_costs',
    'nuovo_annotations', 'nuovo_pending_indexation', 'nuovo_alerts'].includes(k)) return true;
  if (/^nuovo_shared_[a-z]+_spend$/.test(k)) return true;
  if (/^nuovo_spend_mode_[a-z]+$/.test(k)) return true;
  if (/^nuovo_microsoft_spend_[\w-]+$/.test(k)) return true;
  if (/^spend_[\w-]+$/.test(k)) return true;
  return false;
}

async function verifyGoogleToken(token) {
  if (!token) return null;
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(token));
  if (!r.ok) return null;
  const j = await r.json();
  if (j.aud !== CLIENT_ID && j.azp !== CLIENT_ID) return null;
  if (!j.email || String(j.email_verified) !== 'true') return null;
  const allowed = (process.env.PROFIT_ALLOWED_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  if (!allowed.includes(String(j.email).toLowerCase())) return null;
  return j.email;
}

async function rpc(fn, body) {
  const url = process.env.PROFIT_SUPABASE_URL + '/rest/v1/rpc/' + fn;
  const key = process.env.PROFIT_SUPABASE_KEY;
  const r = await fetch(url, {
    method: 'POST',
    headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, p_secret: process.env.PROFIT_STORE_SECRET })
  });
  const text = await r.text();
  if (!r.ok) throw new Error('store ' + r.status + ': ' + text.slice(0, 200));
  return text ? JSON.parse(text) : null;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (!process.env.PROFIT_SUPABASE_URL || !process.env.PROFIT_STORE_SECRET) {
      return res.status(503).json({ error: 'store not configured' });
    }
    const auth = req.headers.authorization || '';
    const email = await verifyGoogleToken(auth.replace(/^Bearer\s+/i, ''));
    if (!email) return res.status(401).json({ error: 'sign in required' });

    if (req.method === 'GET') {
      const all = await rpc('profit_store_read', {});
      return res.status(200).json({ ok: true, store: all || {} });
    }
    if (req.method === 'POST') {
      let b = req.body;
      if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
      const ops = b && Array.isArray(b.ops) ? b.ops : null;
      if (!ops || !ops.length || ops.length > 200) return res.status(400).json({ error: 'bad request' });
      for (const op of ops) {
        if (!op || !isAllowedKey(op.key) || op.key === 'sheet_costs') return res.status(400).json({ error: 'key not allowed: ' + (op && op.key) });
        if (op.op !== 'set' && op.op !== 'patch') return res.status(400).json({ error: 'bad op' });
      }
      // Applied in order, so a queued "set" followed by a "patch" lands correctly.
      let at = null;
      for (const op of ops) {
        if (op.op === 'set') {
          at = await rpc('profit_store_write', { p_key: op.key, p_value: op.value === undefined ? null : op.value, p_by: email });
        } else {
          at = await rpc('profit_store_patch', {
            p_key: op.key,
            p_set: op.set && typeof op.set === 'object' ? op.set : {},
            p_unset: Array.isArray(op.unset) ? op.unset.map(String) : [],
            p_by: email
          });
        }
      }
      return res.status(200).json({ ok: true, at, applied: ops.length });
    }
    return res.status(405).json({ error: 'method not allowed' });
  } catch (e) {
    return res.status(502).json({ error: String(e.message || e) });
  }
};
