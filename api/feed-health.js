// Feed health — is every data feed behind the dashboards still arriving?
//
// WHY THIS EXISTS
// Windsor.ai stopped filling Bing spend on 30 Nov 2026 and nobody noticed for a week;
// the dashboards just showed less spend. This endpoint checks each feed's freshness so
// the dashboards can show a red banner and a morning job can email Max when one stops.
//
// Checks (all times Europe/London):
//   bing    newest day in /api/bing-spend is yesterday or later   (Microsoft Ads script, daily 6am)
//   google  newest day in /api/google-spend is yesterday or later (Google Ads script)
//   sheet   balance sheet → Profit page sync ran in the last 3 hours (Apps Script, hourly)
//   orders  every paid Shopify order older than 3 hours is in the balance sheet
//           (Shopify → sheet Apps Script, hourly, waits 90 min after an order)
//
// Response: { ok, checkedAt, checks: [{ key, name, ok, detail }] }
// Only dates, ages and order numbers are returned: no customer data.

const SUPABASE_URL = 'https://miegnvonrezibvnoadsy.supabase.co';
const SUPABASE_PUBLISHABLE = 'sb_publishable_iyYIxQLg0kSOLL5AvMas0Q_UcccN9Ru'; // public by design
const TZ = 'Europe/London';
const SHOPIFY_API_VERSION = '2026-04';
const SHEET_START_AFTER = 131196; // the Shopify → sheet sync only logs orders above this

function londonYmd(d) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
function ago(ms) {
  const h = Math.round(ms / 3600000);
  return h < 48 ? `${h} hours ago` : `${Math.round(h / 24)} days ago`;
}
function prettyDay(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

async function spendCheck(base, path, key, name, now) {
  const today = londonYmd(now);
  const yesterday = londonYmd(new Date(now.getTime() - 86400000));
  const start = londonYmd(new Date(now.getTime() - 21 * 86400000));
  try {
    const r = await fetch(`${base}${path}?startDate=${start}&endDate=${today}`);
    if (!r.ok) return { key, name, ok: false, detail: `${name} feed is not responding (${r.status})` };
    const j = await r.json();
    const days = Object.keys(j.daily || {}).sort();
    const last = days[days.length - 1];
    if (!last) return { key, name, ok: false, detail: `${name}: no days at all in the last 3 weeks` };
    if (last < yesterday) return { key, name, ok: false, detail: `${name} stopped: newest day is ${prettyDay(last)}` };
    return { key, name, ok: true, detail: `${name} up to date (newest day ${prettyDay(last)})` };
  } catch (e) {
    return { key, name, ok: false, detail: `${name} feed could not be checked: ${e.message}` };
  }
}

async function sheetStatus() {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/feed_health_status`, {
    method: 'POST',
    headers: { apikey: SUPABASE_PUBLISHABLE, Authorization: `Bearer ${SUPABASE_PUBLISHABLE}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!r.ok) throw new Error(`store ${r.status}`);
  return r.json();
}

async function newestPaidOrders(now) {
  const domain = process.env.SHOPIFY_STORE_DOMAIN, token = process.env.SHOPIFY_ACCESS_TOKEN;
  if (!domain || !token) throw new Error('Shopify not configured');
  const since = new Date(now.getTime() - 14 * 86400000).toISOString();
  const query = `query($q:String!){orders(first:50,sortKey:CREATED_AT,reverse:true,query:$q){nodes{name createdAt displayFinancialStatus}}}`;
  const r = await fetch(`https://${domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: { q: `created_at:>='${since}'` } }),
  });
  if (!r.ok) throw new Error(`Shopify ${r.status}`);
  const j = await r.json();
  if (j.errors) throw new Error('Shopify query refused');
  return (j.data.orders.nodes || []).map(o => ({
    number: Number(String(o.name).replace(/\D/g, '')),
    created: new Date(o.createdAt),
    paid: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'PARTIALLY_PAID'].includes(o.displayFinancialStatus),
  }));
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=600'); // CDN: at most one check per 10 min
  const now = new Date();
  const base = `https://${req.headers.host}`;

  const checks = await Promise.all([
    spendCheck(base, '/api/bing-spend', 'bing', 'Microsoft Ads (Bing) spend', now),
    spendCheck(base, '/api/google-spend', 'google', 'Google Ads spend', now),
  ]);

  let status = null;
  try { status = await sheetStatus(); } catch (e) {
    checks.push({ key: 'sheet', name: 'Balance sheet costs sync', ok: false, detail: `Balance sheet sync could not be checked: ${e.message}` });
  }
  if (status) {
    const seen = status.sheet_sync_last_seen ? new Date(status.sheet_sync_last_seen) : null;
    const age = seen ? now - seen : Infinity;
    checks.push(age <= 3 * 3600000
      ? { key: 'sheet', name: 'Balance sheet costs sync', ok: true, detail: `Balance sheet costs synced ${ago(age)}` }
      : { key: 'sheet', name: 'Balance sheet costs sync', ok: false, detail: seen ? `Balance sheet costs last synced ${ago(age)} (should be hourly)` : 'Balance sheet costs have never synced' });

    try {
      const maxOrder = Number(status.sheet_max_order) || 0;
      const orders = await newestPaidOrders(now);
      const missing = orders.filter(o => o.paid && o.number > SHEET_START_AFTER && o.number > maxOrder && now - o.created > 3 * 3600000)
        .map(o => o.number).sort();
      checks.push(missing.length
        ? { key: 'orders', name: 'Shopify orders into the balance sheet', ok: false, detail: `Shopify orders not in the balance sheet after 3 hours: #${missing.join(', #')}` }
        : { key: 'orders', name: 'Shopify orders into the balance sheet', ok: true, detail: `Shopify orders reaching the balance sheet (newest in sheet #${maxOrder})` });
    } catch (e) {
      checks.push({ key: 'orders', name: 'Shopify orders into the balance sheet', ok: false, detail: `Shopify orders could not be checked: ${e.message}` });
    }
  }

  res.status(200).json({ ok: checks.every(c => c.ok), checkedAt: now.toISOString(), checks });
};
