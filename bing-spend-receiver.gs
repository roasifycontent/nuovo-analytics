/**
 * Nuovo Luxury — Microsoft Ads spend receiver  (2026-12-08)
 *
 * Lives in the "Nuovo Bing Spend" sheet's Apps Script project, next to
 * mergeLiveIntoHistory. Replaces Windsor.ai, which stopped filling the "live" tab on
 * 30 Nov 2026. A script inside Microsoft Ads (bing-spend-sender.js in the analytics
 * repo) posts the last few weeks of daily spend here once a day; this writes them into
 * the "live" tab, and the existing hourly merge carries them into "history", which is
 * what /api/bing-spend reads.
 *
 * Deployed as a web app (execute as me, anyone can call). There is no password, so it
 * is deliberately narrow: it only accepts {date, spend} rows, only for the last 60
 * days, only sensible amounts, and it can only add or correct days in the "live" tab.
 * It cannot read anything back and cannot delete.
 */

const BR_TAB = 'live';
const BR_MAX_ROWS = 70;
const BR_MAX_DAYS_BACK = 60;
const BR_MAX_SPEND = 50;     // per day, GBP. Real spend has never been above ~£15 a day.
                             // A day above this is skipped (and reported back), not written.

function doPost(e) {
  let out;
  try { out = brHandle_(e); } catch (err) { out = { ok: false, error: String(err && err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function brHandle_(e) {
  const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  const rows = body && body.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > BR_MAX_ROWS) return { ok: false, error: 'bad rows' };

  const today = Utilities.formatDate(new Date(), 'Europe/London', 'yyyy-MM-dd');
  const oldest = Utilities.formatDate(new Date(Date.now() - BR_MAX_DAYS_BACK * 86400000), 'Europe/London', 'yyyy-MM-dd');
  const clean = {}, skipped = [];
  for (let i = 0; i < rows.length; i++) {
    const d = String(rows[i] && rows[i].date || '');
    const s = Number(rows[i] && rows[i].spend);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > today || d < oldest) { skipped.push(d + ': bad date'); continue; }
    if (!isFinite(s) || s < 0 || s > BR_MAX_SPEND) { skipped.push(d + ': spend ' + s + ' outside 0 to ' + BR_MAX_SPEND); continue; }
    clean[d] = Math.round(s * 100) / 100;
  }
  if (!Object.keys(clean).length) return { ok: false, error: 'no usable rows', skipped: skipped };

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = SpreadsheetApp.getActive().getSheetByName(BR_TAB);
    if (!sh) return { ok: false, error: 'no live tab' };
    const last = Math.max(sh.getLastRow(), 1);
    const have = last > 1 ? sh.getRange(2, 1, last - 1, 1).getDisplayValues() : [];
    const rowOf = {};
    have.forEach(function (r, i) { rowOf[String(r[0]).trim()] = i + 2; });
    let updated = 0, added = 0;
    const fresh = [];
    Object.keys(clean).sort().forEach(function (d) {
      if (rowOf[d]) { sh.getRange(rowOf[d], 2).setValue(clean[d]); updated++; }
      else fresh.push([d, clean[d]]);
    });
    if (fresh.length) {
      const start = sh.getLastRow() + 1;
      sh.getRange(start, 1, fresh.length, 1).setNumberFormat('@');   // dates stay as yyyy-MM-dd text
      sh.getRange(start, 1, fresh.length, 2).setValues(fresh);
      added = fresh.length;
    }
    return { ok: true, updated: updated, added: added, skipped: skipped };
  } finally { lock.releaseLock(); }
}

/** Run by hand to see the newest day in the live tab. Writes nothing. */
function brSelfTest() {
  const sh = SpreadsheetApp.getActive().getSheetByName(BR_TAB);
  const v = sh.getRange(sh.getLastRow(), 1, 1, 2).getDisplayValues()[0];
  Logger.log('newest live row: ' + v.join(' = '));
}
