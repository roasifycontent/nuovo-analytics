/**
 * Nuovo Luxury — upload invoice-paid sales to Google Ads as offline conversions  (v1, 2026-12-22)
 * ------------------------------------------------------------------------------------------
 * WHERE THIS RUNS: Google Ads (account 440-479-144x) → Tools → Bulk actions → Scripts,
 * name "Nuovo offline sales upload", daily. NOT Apps Script: it uses AdsApp.
 *
 * READS: the offline_conversions tab of "Nuovo Bing Spend", filled hourly by the balance
 * sheet's Apps Script (sale-attribution.gs). One row per sale paid through a Shopify invoice
 * link whose enquiry came from a Google ad click (gclid). No customer details in that tab.
 *
 * DOES: uploads every row with a blank status as the conversion action CONVERSION_NAME
 * (Goals → Conversions, "Import from clicks"), then writes "uploaded <date>" in the status
 * column so nothing is sent twice. Google's answer per row is in Tools → Bulk actions → Uploads.
 *
 * ALSO: writes the campaigns tab (id, name) so the Attribution tab can show campaign names
 * instead of the gads-<id> code the enquiry form records.
 */

var SHEET_URL    = 'https://docs.google.com/spreadsheets/d/1ntgddBfjOFrPhzt2Zc93t6ZG4EHCLkXnGRyt-mErMo4/edit';
var FEED_TAB     = 'offline_conversions';
var CAMPAIGN_TAB = 'campaigns';
var CONVERSION_NAME = 'Offline sale (Shopify invoice)';   // must match the conversion action exactly
var LIVE = true;   // false = preview only (shows in Uploads, applies nothing)

function main() {
  var ss = SpreadsheetApp.openByUrl(SHEET_URL);
  writeCampaigns_(ss);

  var sh = ss.getSheetByName(FEED_TAB);
  if (!sh || sh.getLastRow() < 2) { Logger.log('Nothing to upload.'); return; }
  var data = sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues();

  var upload = AdsApp.bulkUploads().newCsvUpload(
    ['Google Click ID', 'Conversion Name', 'Conversion Time', 'Conversion Value', 'Conversion Currency'],
    { moneyInMicros: false });
  upload.forOfflineConversions();
  upload.setFileName('Nuovo offline sales ' + Utilities.formatDate(new Date(), 'Europe/London', 'yyyy-MM-dd'));

  var sent = [];
  data.forEach(function (r, i) {
    var gclid = String(r[1] || ''), status = String(r[6] || '');
    if (!gclid || status) return;
    if (String(r[2]) !== CONVERSION_NAME) return;
    upload.append({
      'Google Click ID': gclid,
      'Conversion Name': CONVERSION_NAME,
      'Conversion Time': String(r[3]),
      'Conversion Value': Number(r[4]),
      'Conversion Currency': String(r[5] || 'GBP')
    });
    sent.push(i);
    Logger.log('Order ' + r[0] + ': ' + r[4] + ' GBP at ' + r[3]);
  });

  if (!sent.length) { Logger.log('No new sales to upload.'); return; }
  if (!LIVE) { upload.preview(); Logger.log('Preview only, ' + sent.length + ' rows.'); return; }
  upload.apply();
  var stamp = 'uploaded ' + Utilities.formatDate(new Date(), 'Europe/London', 'yyyy-MM-dd');
  sent.forEach(function (i) { sh.getRange(i + 2, 7).setValue(stamp); });
  Logger.log('Uploaded ' + sent.length + ' sales.');
}

function writeCampaigns_(ss) {
  var sh = ss.getSheetByName(CAMPAIGN_TAB) || ss.insertSheet(CAMPAIGN_TAB);
  var rows = [];
  var it = AdsApp.search('SELECT campaign.id, campaign.name FROM campaign');
  while (it.hasNext()) {
    var r = it.next();
    rows.push([String(r.campaign.id), r.campaign.name]);
  }
  sh.clearContents();
  sh.getRange(1, 1, 1, 2).setValues([['id', 'name']]);
  if (rows.length) sh.getRange(2, 1, rows.length, 2).setNumberFormat('@').setValues(rows);
}
