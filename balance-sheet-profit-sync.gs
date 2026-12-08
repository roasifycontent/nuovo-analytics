/**
 * Nuovo Luxury — Balance Sheet → Profit page cost sync  (2026-12-08)
 *
 * Lives in the Balance Sheet Tracker's Apps Script project, next to the Shopify
 * order sync. Every hour it reads the supplier-cost columns of the 2026 tab and
 * pushes one total per order number to the Profit page's online store, so a cost
 * typed into the sheet shows on analytics.nuovoluxury.co.uk/profit within the hour.
 *
 * Same rules as scripts/sync-sheet-costs.py in the analytics repo (keep them in step):
 *   B customer, C order number, M supplier, P cost ex VAT, Q VAT, R total inc VAT.
 *   A supplier line with no order number belongs to the order above it when the
 *   customer cell is blank or the same; a line for a different customer with no
 *   order number is left out. Stops at the TOTAL row. Refuses to sync if it finds
 *   fewer than 20 orders (the tab probably changed shape).
 *
 * No password is pasted anywhere. The script makes its own key on first run, keeps
 * it in Script Properties, and registers only its fingerprint with the store. The
 * key can replace the sheet-cost list and nothing else.
 *
 * SETUP: run setupProfitSync ONCE (pairing has to be opened on the store side first).
 */

const PS_URL = 'https://miegnvonrezibvnoadsy.supabase.co/rest/v1/rpc/';
const PS_KEY = 'sb_publishable_iyYIxQLg0kSOLL5AvMas0Q_UcccN9Ru'; // publishable, useless on its own
const PS_TAB = '2026';

function psMoney_(v) {
  const s = String(v == null ? '' : v).replace(/[£,\s]/g, '');
  if (s === '' || isNaN(Number(s))) return null;
  return Number(s);
}

function psRound_(n) { return Math.round(n * 100) / 100; }

function psBuild_(rows) {
  const out = {};
  let lastOrder = null, lastCust = null;
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const cust = String(r[1] || '').trim();
    const order = String(r[2] || '').split('.')[0].replace(/\D/g, '');
    if (cust.toUpperCase() === 'TOTAL') break;
    if (order) { lastOrder = order; lastCust = cust || lastCust; }
    else if (cust && lastCust && cust.toLowerCase() !== lastCust.toLowerCase()) { lastOrder = null; lastCust = cust; }
    const ex = psMoney_(r[15]);
    if (ex === null || !lastOrder) continue;
    const vat = psMoney_(r[16]) || 0;
    let inc = psMoney_(r[17]);
    if (inc === null) inc = ex + vat;
    const o = out[lastOrder] || (out[lastOrder] = { ex: 0, vat: 0, inc: 0, suppliers: [], lines: 0 });
    o.ex += ex; o.vat += vat; o.inc += inc; o.lines += 1;
    const sup = String(r[12] || '').trim();
    if (sup && o.suppliers.indexOf(sup) < 0) o.suppliers.push(sup);
  }
  Object.keys(out).forEach(function (k) {
    const o = out[k];
    o.ex = psRound_(o.ex); o.vat = psRound_(o.vat); o.inc = psRound_(o.inc);
    o.suppliers = o.suppliers.join(', ');
  });
  return out;
}

function psToken_() {
  const p = PropertiesService.getScriptProperties();
  let t = p.getProperty('PROFIT_SYNC_KEY');
  if (!t) { t = Utilities.getUuid() + Utilities.getUuid(); p.setProperty('PROFIT_SYNC_KEY', t); }
  return t;
}

function psHex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

function psRpc_(fn, body) {
  const res = UrlFetchApp.fetch(PS_URL + fn, {
    method: 'post', contentType: 'application/json',
    headers: { apikey: PS_KEY, Authorization: 'Bearer ' + PS_KEY },
    payload: JSON.stringify(body), muteHttpExceptions: true,
  });
  return { code: res.getResponseCode(), text: res.getContentText() };
}

/** Runs every hour. Safe to run by hand at any time. */
function syncProfitCosts() {
  const sh = SpreadsheetApp.getActive().getSheetByName(PS_TAB);
  if (!sh) throw new Error('Tab "' + PS_TAB + '" not found');
  const rows = sh.getRange(1, 1, sh.getLastRow(), 19).getDisplayValues();
  const costs = psBuild_(rows);
  const n = Object.keys(costs).length;
  if (n < 20) throw new Error('Only ' + n + ' orders with a cost found, not syncing');
  // Highest order number in column C, so the daily feed check can see whether new
  // Shopify orders are reaching the sheet.
  let maxOrder = 0;
  for (let i = 1; i < rows.length; i++) {
    const o = Number(String(rows[i][2] || '').split('.')[0].replace(/\D/g, ''));
    if (o >= 100000 && o <= 9999999 && o > maxOrder) maxOrder = o;
  }
  const r = psRpc_('profit_sheet_sync', { p_token: psToken_(), p_value: costs, p_max_order: maxOrder || null });
  if (r.code !== 200) throw new Error('Profit sync failed: ' + r.code + ' ' + r.text);
  Logger.log(n + ' orders with a supplier cost, newest order ' + maxOrder + ': ' + r.text);

  // Extras for the Profit page: VAT by quarter, and jobs with no Shopify order number
  // (bank-transfer jobs such as Benton Hall). A failure here never stops the cost sync.
  try {
    const dates = sh.getRange(1, 1, sh.getLastRow(), 19).getValues();
    const extras = { sheet_vat: psVat_(rows, dates), sheet_jobs: psJobs_(rows, dates) };
    Object.keys(extras).forEach(function (k) {
      const x = psRpc_('profit_sheet_extra', { p_token: psToken_(), p_key: k, p_value: extras[k] });
      Logger.log(k + ': ' + x.code + ' ' + x.text);
    });
  } catch (e) {
    Logger.log('Extras not synced: ' + e);
  }
}

// A sheet date (Date object, or text like "16-Oct-2026") as yyyy-MM-dd, or null.
function psYmd_(v, shown) {
  if (v instanceof Date && !isNaN(v)) return Utilities.formatDate(v, 'Europe/London', 'yyyy-MM-dd');
  const s = String(shown || v || '').trim();
  const m = s.match(/^(\d{1,2})[-\/ ]([A-Za-z]{3})[A-Za-z]*[-\/ ](\d{4})$/);
  if (!m) return null;
  const mon = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(m[2].toLowerCase());
  if (mon < 0) return null;
  return m[3] + '-' + ('0' + (mon + 1)).slice(-2) + '-' + ('0' + m[1]).slice(-2);
}
function psQuarter_(ymd) { return ymd.slice(0, 4) + '-Q' + (Math.floor((Number(ymd.slice(5, 7)) - 1) / 3) + 1); }

// VAT by calendar quarter. Sales VAT (column G) counts on the payment date (E);
// purchase VAT (Q) counts on the date the supplier was paid (O). Purchase VAT with no
// paid date is listed separately so it can be chased.
function psVat_(rows, dates) {
  const q = {}, undated = [];
  let lastCust = '';
  const bucket = function (k) { return q[k] || (q[k] = { out: 0, inp: 0, salesInc: 0, costsInc: 0, outLines: 0, inLines: 0 }); };
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (String(r[1] || '').trim().toUpperCase() === 'TOTAL') break;
    lastCust = String(r[1] || '').trim() || lastCust;
    const paidIn = psYmd_(dates[i][4], r[4]), vatOut = psMoney_(r[6]), payIn = psMoney_(r[5]);
    if (paidIn && (vatOut || payIn)) {
      const b = bucket(psQuarter_(paidIn));
      b.out += vatOut || 0; b.salesInc += payIn || 0; b.outLines++;
    }
    const paidOut = psYmd_(dates[i][14], r[14]), vatIn = psMoney_(r[16]), costInc = psMoney_(r[17]);
    if (paidOut && (vatIn || costInc)) {
      const b = bucket(psQuarter_(paidOut));
      b.inp += vatIn || 0; b.costsInc += costInc || 0; b.inLines++;
    } else if (!paidOut && vatIn) {
      undated.push({ row: i + 1, customer: lastCust, supplier: String(r[12] || '').trim(), vat: psRound_(vatIn) });
    }
  }
  Object.keys(q).forEach(function (k) {
    ['out', 'inp', 'salesInc', 'costsInc'].forEach(function (f) { q[k][f] = psRound_(q[k][f]); });
  });
  return { quarters: q, undated: undated };
}

// Jobs paid outside Shopify (no order number in column C). A row with a customer and a
// payment starts a job; the supplier lines under it (same or blank customer, no order
// number) are its costs.
function psJobs_(rows, dates) {
  const jobs = {};
  let cur = null;
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const cust = String(r[1] || '').trim();
    if (cust.toUpperCase() === 'TOTAL') break;
    const order = String(r[2] || '').replace(/\D/g, '');
    if (order) { cur = null; continue; }
    const pay = psMoney_(r[5]), paid = psYmd_(dates[i][4], r[4]);
    if (cust && pay && paid) {
      const key = 'job-' + paid + '-' + cust.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      cur = jobs[key] = {
        customer: cust, description: String(r[3] || '').trim(), date: paid, row: i + 1,
        gross: psRound_(pay), vat: psRound_(psMoney_(r[6]) || 0), fee: psRound_(psMoney_(r[7]) || 0),
        refund: psRound_(psMoney_(r[8]) || 0), ex: 0, costVat: 0, inc: 0, suppliers: [], lines: 0,
      };
    } else if (cust && cur && cust.toLowerCase() !== cur.customer.toLowerCase()) {
      cur = null;
    }
    const ex = psMoney_(r[15]);
    if (cur && ex !== null) {
      const v = psMoney_(r[16]) || 0, inc = psMoney_(r[17]);
      cur.ex += ex; cur.costVat += v; cur.inc += (inc === null ? ex + v : inc); cur.lines++;
      const sup = String(r[12] || '').trim();
      if (sup && cur.suppliers.indexOf(sup) < 0) cur.suppliers.push(sup);
    }
  }
  Object.keys(jobs).forEach(function (k) {
    const j = jobs[k];
    j.ex = psRound_(j.ex); j.costVat = psRound_(j.costVat); j.inc = psRound_(j.inc); j.suppliers = j.suppliers.join(', ');
  });
  return { jobs: jobs };
}

/** Run ONCE: pairs this sheet with the store, sets the hourly timer, does a first sync. */
function setupProfitSync() {
  const r = psRpc_('profit_sheet_register', { p_hash: psHex_(psToken_()) });
  if (r.code !== 200 || r.text.trim() !== 'true') throw new Error('Pairing is not open on the store side: ' + r.code + ' ' + r.text);
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'syncProfitCosts'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncProfitCosts').timeBased().everyHours(1).create();
  syncProfitCosts();
}
