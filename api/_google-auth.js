// Shared sign-in check for dashboard API routes that return private data.
// The caller sends the Google access token the dashboard already holds; it must have
// been issued to this dashboard's OAuth client and belong to an email listed in
// PROFIT_ALLOWED_EMAILS. Verified tokens are remembered for up to 5 minutes (and never
// past their own expiry) so a page loading many date ranges doesn't call Google each time.
// (Files starting with "_" in /api are not deployed as routes by Vercel.)

const CLIENT_ID = '697769040212-ne0khk2hhqn2v6cfvvssccju3eurq7i1.apps.googleusercontent.com';
const seen = new Map(); // token -> { email, until }

async function verifyGoogleToken(token) {
  if (!token) return null;
  const hit = seen.get(token);
  if (hit && hit.until > Date.now()) return hit.email;
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(token));
  if (!r.ok) return null;
  const j = await r.json();
  if (j.aud !== CLIENT_ID && j.azp !== CLIENT_ID) return null;
  if (!j.email || String(j.email_verified) !== 'true') return null;
  const allowed = (process.env.PROFIT_ALLOWED_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  if (!allowed.includes(String(j.email).toLowerCase())) return null;
  const left = Math.max(0, Number(j.expires_in) || 0) * 1000;
  if (seen.size > 500) seen.clear();
  seen.set(token, { email: j.email, until: Date.now() + Math.min(5 * 60 * 1000, left) });
  return j.email;
}

function bearer(req) {
  return String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
}

module.exports = { verifyGoogleToken, bearer };
