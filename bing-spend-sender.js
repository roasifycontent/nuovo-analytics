/**
 * Nuovo Luxury - daily Microsoft Ads spend to the "Nuovo Bing Spend" Google Sheet.
 *
 * Lives in Microsoft Advertising > Tools > Scripts as "Daily spend to Google Sheet",
 * scheduled daily at 6am (London). Replaces Windsor.ai (stopped 30 Nov 2026).
 * Sends the last 35 days of account spend (one total per day) to the sheet's web app
 * (bing-spend-receiver.gs, deployed "Anyone"), which fills the "live" tab; the sheet's
 * hourly mergeLiveIntoHistory carries it into "history", which /api/bing-spend reads.
 * Resending 35 days every run corrects any day Microsoft revises later, and today's
 * partial figure is corrected by the next morning's run.
 *
 * First run 8 Dec 2026: 8 Nov to 7 Dec total 171.77, matching the Microsoft Ads UI;
 * all spend is Shopping, Performance Max 0.
 *
 * RECEIVER_URL is deliberately NOT kept in this repo. The live copy in Microsoft Ads
 * has it; otherwise get it from the sheet's Apps Script > Deploy > Manage deployments.
 */
var RECEIVER_URL = '';   // the sheet's web app /exec address (kept out of git)
var DAYS = 35;

function pad(n) { return (n < 10 ? '0' : '') + n; }

function spendFor(ymd) {
  var cost = 0;
  var it = AdsApp.campaigns().forDateRange(ymd, ymd).get();
  while (it.hasNext()) cost += it.next().getStats().getCost();
  return Math.round(cost * 100) / 100;
}

function rangeTotal(selector, from, to) {
  var cost = 0, it = selector.forDateRange(from, to).get();
  while (it.hasNext()) cost += it.next().getStats().getCost();
  return Math.round(cost * 100) / 100;
}

function main() {
  var rows = [], now = new Date();
  for (var i = DAYS - 1; i >= 0; i--) {
    var d = new Date(now.getTime() - i * 86400000);
    var ymd = d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate());
    rows.push({ date: ymd.slice(0, 4) + '-' + ymd.slice(4, 6) + '-' + ymd.slice(6), spend: spendFor(ymd) });
  }
  Logger.log(rows.map(function (r) { return r.date + '=' + r.spend; }).join('  '));
  Logger.log('Check 8 Nov to 7 Dec: all campaigns ' + rangeTotal(AdsApp.campaigns(), '20261108', '20261207')
    + ', shopping ' + rangeTotal(AdsApp.shoppingCampaigns(), '20261108', '20261207')
    + ', performance max ' + rangeTotal(AdsApp.performanceMaxCampaigns(), '20261108', '20261207'));
  if (!RECEIVER_URL) { Logger.log('No receiver address set yet, nothing sent.'); return; }
  var r = UrlFetchApp.fetch(RECEIVER_URL, { method: 'POST', contentType: 'application/json',
    payload: JSON.stringify({ rows: rows }), muteHttpExceptions: true });
  Logger.log('Receiver replied ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 500));
}
