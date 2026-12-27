/**
 * Nuovo Luxury — sale → enquiry matching, and the Google Ads offline-sales feed  (v1, 2026-12-22)
 * ------------------------------------------------------------------------------------------
 * LIVES IN: the Balance Sheet Tracker's Apps Script project "shopify order sync", as its own
 * file (Attribution.gs). It reuses getToken_(), SHOP and API_VERSION from shopify-order-sync.gs,
 * so every name here starts with ATTR_ / attr to stay clear of that file's globals.
 *
 * WHY: big jobs are paid through Shopify invoice links emailed to the customer, so Shopify and
 * GA4 record those payments as "direct" or with no source at all. The enquiry form on the site
 * DOES record where the person came from (Leads 2026 sheet, incl. the Google click id), but
 * nothing joined the two. This does, every hour:
 *
 *  1. Attribution tab (this workbook): one row per paid Shopify order since ATTR_FROM, matched
 *     to the customer's enquiry by email, then phone, then full name. Shows the ORIGINAL source
 *     of the enquiry next to the money.
 *  2. offline_conversions tab in the "Nuovo Bing Spend" workbook (the Google Ads account can
 *     already edit that one, and it holds no customer details): invoice-paid sales whose
 *     enquiry came from a Google ad click. The Google Ads script "Nuovo offline sales upload"
 *     (google-ads-offline-conversions.js) uploads them daily as the conversion action
 *     ATTR_CONVERSION_NAME, so Google can see which clicks turned into sales.
 *
 * Website checkouts (sourceName "web") are NOT sent: the Shopify Google tag already reports those,
 * and sending them again would count the sale twice.
 *
 * The Shopify app has no read_customers scope, so only order-level email/phone/billing name are used.
 *
 * SETUP: run syncAttribution once, then setupAttributionTrigger once.
 */

const ATTR_LEADS_ID    = '1gkGep9dJr9JH7YGV69jIXY34nOerKJsgfBKAckPO5Nk';
const ATTR_LEADS_TAB   = 'Leads 2026';
const ATTR_TAB         = 'Attribution';
const ATTR_LEADS_OUT_TAB = 'Leads (matched)';     // read by the analytics dashboard's Leads page
const ATTR_FEED_ID     = '1ntgddBfjOFrPhzt2Zc93t6ZG4EHCLkXnGRyt-mErMo4';   // Nuovo Bing Spend
const ATTR_FEED_TAB    = 'offline_conversions';
const ATTR_CAMPAIGN_TAB = 'campaigns';            // written by the Google Ads script: id, name
const ATTR_FROM        = '2026-06-01';
const ATTR_CONVERSION_NAME = 'Offline sale (Shopify invoice)';
const ATTR_MAX_CLICK_AGE_DAYS = 88;               // Google refuses conversions > 90 days after the click
const ATTR_TZ          = 'Europe/London';
const ATTR_PAID        = ['PAID', 'PARTIALLY_REFUNDED', 'PARTIALLY_PAID'];

function syncAttribution() {
  const orders = attrFetchOrders_();
  const leads = attrReadLeads_();
  const campaigns = attrCampaignNames_();
  const index = attrIndex_(leads);

  const rows = [], feed = [];
  orders.forEach(o => {
    if (ATTR_PAID.indexOf(o.displayFinancialStatus) < 0) return;
    const paidAt = new Date(o.processedAt || o.createdAt);
    const inc = attrMoney_(o.currentTotalPriceSet);
    const ex = attrRound_(inc - attrMoney_(o.currentTotalTaxSet));
    const how = o.sourceName === 'web' ? 'Website checkout' : 'Invoice / manual order';
    const m = attrMatch_(o, index, paidAt);
    const first = m ? m.first : null;
    const click = m ? m.click : null;
    const src = attrSource_(first, o, campaigns);
    if (first) {
      first.orders = (first.orders || []).concat(o.name);
      first.sales = attrRound_((first.sales || 0) + ex);
    }

    let sent = '';
    if (click && click.gclid) {
      const ageDays = (paidAt - click.when) / 86400000;
      if (o.sourceName === 'web') sent = 'no: website checkout, the Google tag counts it';
      else if (o.displayFinancialStatus === 'PARTIALLY_PAID') sent = 'no: not fully paid';
      else if (ageDays > ATTR_MAX_CLICK_AGE_DAYS) sent = 'no: over 90 days after the ad click';
      else if (ageDays < 0) sent = 'no: paid before the enquiry';
      else {
        sent = 'yes';
        feed.push({
          order: o.name, gclid: click.gclid,
          time: Utilities.formatDate(paidAt, ATTR_TZ, 'yyyyMMdd HHmmss') + ' ' + ATTR_TZ,
          value: ex
        });
      }
    }

    rows.push([
      o.name, Utilities.formatDate(paidAt, ATTR_TZ, 'yyyy-MM-dd'), attrCustomer_(o),
      o.lineItems.nodes.length ? o.lineItems.nodes[0].title : '', inc, ex, how,
      m ? m.by : 'no enquiry found',
      first ? Utilities.formatDate(first.when, ATTR_TZ, 'yyyy-MM-dd') : '',
      first ? first.product : '',
      src.source, src.campaign,
      first ? first.lastTouch : '',
      click && click.gclid ? 'yes' : '', first && first.msclkid ? 'yes' : '',
      attrVisit_(o.customerJourneySummary && o.customerJourneySummary.firstVisit),
      sent
    ]);
  });

  attrWriteTab_(rows);
  attrWriteFeed_(feed);
  attrWriteLeadsTab_(leads, campaigns);
  Logger.log(rows.length + ' paid orders, ' + rows.filter(r => r[8]).length +
             ' matched to an enquiry, ' + feed.length + ' in the Google Ads feed');
}

function setupAttributionTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'syncAttribution')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncAttribution').timeBased().everyHours(1).create();
}

// ---------- Shopify ----------
function attrFetchOrders_() {
  const token = getToken_();
  const out = [];
  let cursor = null, pages = 0;
  do {
    const query =
      'query($cursor: String, $q: String) {' +
      '  orders(first: 50, after: $cursor, query: $q, sortKey: CREATED_AT, reverse: true) {' +
      '    pageInfo { hasNextPage endCursor }' +
      '    nodes {' +
      '      name createdAt processedAt displayFinancialStatus email phone sourceName' +
      '      billingAddress { firstName lastName phone }' +
      '      currentTotalPriceSet { shopMoney { amount } }' +
      '      currentTotalTaxSet { shopMoney { amount } }' +
      '      lineItems(first: 1) { nodes { title } }' +
      '      customerJourneySummary {' +
      '        firstVisit { source sourceType utmParameters { source medium campaign } }' +
      '      }' +
      '    }' +
      '  }' +
      '}';
    const res = UrlFetchApp.fetch('https://' + SHOP + '/admin/api/' + API_VERSION + '/graphql.json', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'X-Shopify-Access-Token': token },
      payload: JSON.stringify({ query: query, variables: { cursor: cursor, q: "created_at:>='" + ATTR_FROM + "'" } }),
      muteHttpExceptions: true
    });
    const body = JSON.parse(res.getContentText());
    if (body.errors) throw new Error('Shopify error: ' + JSON.stringify(body.errors));
    const conn = body.data.orders;
    conn.nodes.forEach(n => out.push(n));
    cursor = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
    pages += 1;
  } while (cursor && pages < 30);
  return out;
}

// ---------- Leads sheet ----------
function attrReadLeads_() {
  const values = SpreadsheetApp.openById(ATTR_LEADS_ID).getSheetByName(ATTR_LEADS_TAB).getDataRange().getValues();
  const h = values[0].map(String);
  const col = name => h.indexOf(name);
  const c = {
    ts: col('Timestamp'), name: col('Name'), email: col('Email'), phone: col('Phone'), src: col('Source'),
    product: col('Last Product Viewed'), landing: col('Landing Page'),
    ftS: col('First Touch Source'), ftM: col('First Touch Medium'), ftC: col('First Touch Campaign'),
    lt: col('Last Touch Source'), gclid: col('Google Click Id (gclid)'), msclkid: col('Bing Click Id (msclkid)')
  };
  const get = (r, i) => (i >= 0 && r[i] != null) ? String(r[i]).trim() : '';
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    const when = attrParseDate_(r[c.ts]);
    if (!when) continue;
    // The website adds invisible break points (U+200B) to click ids so the enquiry emails fit a phone.
    let gclid = get(r, c.gclid).replace(/\u200B/g, '');
    if (!gclid) { const mm = get(r, c.landing).match(/[?&]gclid=([^&#]+)/); if (mm) gclid = mm[1]; }
    out.push({
      row: i + 1, when: when, name: get(r, c.name), email: get(r, c.email).toLowerCase(),
      phone: attrPhone_(get(r, c.phone)), formType: get(r, c.src), product: get(r, c.product),
      ftSource: get(r, c.ftS), ftMedium: get(r, c.ftM), ftCampaign: get(r, c.ftC),
      lastTouch: get(r, c.lt), gclid: gclid,
      msclkid: get(r, c.msclkid) || ((get(r, c.landing).match(/[?&]msclkid=([^&#]+)/) || [])[1] || ''),
      landing: get(r, c.landing).replace(/^https?:\/\/[^\/]+/, '').split(/[?#]/)[0] || '/'
    });
  }
  return out;
}

function attrIndex_(leads) {
  const idx = { email: {}, phone: {}, name: {} };
  leads.forEach(l => {
    if (l.email) (idx.email[l.email] = idx.email[l.email] || []).push(l);
    if (l.phone) (idx.phone[l.phone] = idx.phone[l.phone] || []).push(l);
    const n = attrName_(l.name);
    if (n) (idx.name[n] = idx.name[n] || []).push(l);
  });
  return idx;
}

/** Earliest enquiry = original source. The Google click sent to Ads = the latest one before payment. */
function attrMatch_(o, idx, paidAt) {
  const emails = [o.email].filter(Boolean).map(e => e.toLowerCase().trim());
  const phones = [o.phone, o.billingAddress && o.billingAddress.phone]
                   .map(attrPhone_).filter(Boolean);
  let list = null, by = '';
  for (const e of emails) if (idx.email[e]) { list = idx.email[e]; by = 'email'; break; }
  if (!list) for (const p of phones) if (idx.phone[p]) { list = idx.phone[p]; by = 'phone'; break; }
  if (!list) { const n = attrName_(attrCustomer_(o)); if (n && idx.name[n]) { list = idx.name[n]; by = 'name'; } }
  if (!list) return null;
  const sorted = list.slice().sort((a, b) => a.when - b.when);
  const before = sorted.filter(l => l.when - paidAt <= 86400000);
  if (!before.length) return { by: by + ' (enquiry came after this order)', first: null, click: null };
  const first = before[0];
  const clicks = before.filter(l => l.gclid);
  return { by: by, first: first, click: clicks.length ? clicks[clicks.length - 1] : null };
}

function attrSource_(lead, o, campaigns) {
  if (lead) {
    if (lead.ftSource || lead.ftMedium) {
      const id = (lead.ftCampaign.match(/^gads-(\d+)$/) || [])[1];
      return { source: [lead.ftSource, lead.ftMedium].filter(Boolean).join(' / '),
               campaign: id ? (campaigns[id] || lead.ftCampaign) : lead.ftCampaign };
    }
    return { source: 'enquiry with no tracking (' + (lead.formType || 'unknown form') + ')', campaign: '' };
  }
  const v = attrVisit_(o.customerJourneySummary && o.customerJourneySummary.firstVisit);
  return { source: v || (o.sourceName !== 'web' ? 'unknown (paid by invoice / manual order)' : 'unknown'),
           campaign: '' };
}

function attrVisit_(v) {
  if (!v) return '';
  const u = v.utmParameters;
  if (u && (u.source || u.medium)) return [u.source, u.medium].filter(Boolean).join(' / ') + (u.campaign ? ' (' + u.campaign + ')' : '');
  return [v.source, v.sourceType].filter(Boolean).join(' / ');
}

function attrCampaignNames_() {
  const sh = SpreadsheetApp.openById(ATTR_FEED_ID).getSheetByName(ATTR_CAMPAIGN_TAB);
  const map = {};
  if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues()
    .forEach(r => { if (r[0]) map[String(r[0])] = String(r[1]); });
  return map;
}

// ---------- output ----------
/** One row per enquiry, newest first, with the sale it led to. The dashboard's Leads page reads this. */
function attrWriteLeadsTab_(leads, campaigns) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(ATTR_LEADS_OUT_TAB) || ss.insertSheet(ATTR_LEADS_OUT_TAB);
  const head = ['Enquiry time', 'Name', 'Form', 'Product', 'Landing page', 'Source', 'Medium', 'Campaign',
                'Last touch', 'Google click', 'Bing click', 'Orders', 'Sales ex VAT'];
  const rows = leads.slice().sort((a, b) => b.when - a.when).map(l => {
    const id = (l.ftCampaign.match(/^gads-(\d+)$/) || [])[1];
    return [Utilities.formatDate(l.when, ATTR_TZ, 'yyyy-MM-dd HH:mm'), l.name, l.formType, l.product, l.landing,
            l.ftSource, l.ftMedium, id ? (campaigns[id] || l.ftCampaign) : l.ftCampaign, l.lastTouch,
            l.gclid ? 'yes' : '', l.msclkid ? 'yes' : '', (l.orders || []).join(' '), l.sales || ''];
  });
  sh.clearContents();
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  if (rows.length) sh.getRange(2, 1, rows.length, head.length).setNumberFormat('@').setValues(
    rows.map(r => r.map((v, i) => i === 12 && v !== '' ? String(v) : v)));
  sh.setFrozenRows(1);
}

function attrWriteTab_(rows) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(ATTR_TAB) || ss.insertSheet(ATTR_TAB);
  const head = ['Order', 'Paid', 'Customer', 'Product', 'Paid inc VAT', 'Ex VAT', 'How paid', 'Matched by',
                'Enquiry date', 'Enquiry product', 'Original source', 'Campaign', 'Last touch before enquiry',
                'Google click', 'Bing click', 'Shopify first visit', 'Sent to Google Ads'];
  sh.clearContents();
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  if (rows.length) {
    sh.getRange(2, 1, rows.length, head.length).setValues(rows);
    sh.getRange(2, 5, rows.length, 2).setNumberFormat('£#,##0.00');
  }
  sh.setFrozenRows(1);
}

/** Keeps the status the Google Ads script wrote for rows it already uploaded. */
function attrWriteFeed_(feed) {
  const ss = SpreadsheetApp.openById(ATTR_FEED_ID);
  const sh = ss.getSheetByName(ATTR_FEED_TAB) || ss.insertSheet(ATTR_FEED_TAB);
  const head = ['order', 'gclid', 'conversion_name', 'conversion_time', 'value', 'currency', 'status'];
  const status = {};
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues()
    .forEach(r => { if (r[0]) status[r[0] + '|' + r[1]] = r[6]; });
  const rows = feed.map(f => [f.order, f.gclid, ATTR_CONVERSION_NAME, f.time, f.value, 'GBP',
                              status[f.order + '|' + f.gclid] || '']);
  sh.clearContents();
  sh.getRange(1, 1, 1, head.length).setValues([head]);
  if (rows.length) {
    sh.getRange(2, 1, rows.length, head.length).setNumberFormat('@').setValues(rows);
  }
}

// ---------- helpers ----------
function attrParseDate_(v) {
  if (v instanceof Date && !isNaN(v)) return v;
  let s = String(v || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}/.test(s)) s = s.replace(' ', 'T');
  else if (/[A-Za-z]/.test(s)) s = s.replace(/-/g, ' ');
  const d = new Date(s);
  return isNaN(d) ? null : d;
}
function attrPhone_(p) { const d = String(p || '').replace(/\D/g, ''); return d.length >= 9 ? d.slice(-10) : ''; }
function attrName_(n) { const s = String(n || '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
                        return s.split(' ').length >= 2 ? s : ''; }
function attrCustomer_(o) {
  const b = o.billingAddress; return b ? [b.firstName, b.lastName].filter(Boolean).join(' ') : '';
}
function attrMoney_(m) { return m && m.shopMoney ? parseFloat(m.shopMoney.amount) : 0; }
function attrRound_(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }
