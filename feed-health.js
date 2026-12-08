// Red warning strip at the top of a dashboard page when a data feed has stopped
// (Bing spend, Google spend, balance sheet costs, Shopify orders into the sheet).
// Reads /api/feed-health; shows nothing when everything is up to date or the check
// itself can't be reached (so a network blip never hides the page behind a warning).
(function () {
  function show(problems) {
    if (!problems.length || document.getElementById('feed-health-banner')) return;
    var d = document.createElement('div');
    d.id = 'feed-health-banner';
    d.setAttribute('role', 'alert');
    d.style.cssText = 'position:sticky;top:0;z-index:9999;background:#b42318;color:#fff;font:13px/1.45 -apple-system,BlinkMacSystemFont,Segoe UI,Arial,sans-serif;padding:8px 14px;';
    d.innerHTML = '<b>Data feed problem: figures below may be incomplete.</b> ' +
      problems.map(function (p) { return String(p.detail).replace(/[<>&]/g, ''); }).join(' · ');
    document.body.insertBefore(d, document.body.firstChild);
  }
  function check() {
    fetch('/api/feed-health').then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (j && j.checks) show(j.checks.filter(function (c) { return !c.ok; }));
    }).catch(function () {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check); else check();
})();
