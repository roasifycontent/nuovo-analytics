// Online save for the manual figures typed on the Paid and Performance pages, the
// Changes page notes and the AI page alert settings.
//
// These used to live only in this browser's localStorage. They now go to the same
// online store as the Profit page (/api/profit-store), through the same queue
// (localStorage key nuovo_cloud_pending), so any page can send what another queued.
//  - localStorage stays the working copy, so the page still works offline.
//  - set(key, value) writes locally and queues a save ONLY when the value changed.
//    An empty value ({google:0,bing:0}, 0, '' or null) removes the local copy and
//    stores the empty value online, so a cleared figure is cleared everywhere.
//  - pull() sends anything waiting, uploads what only this browser has, then takes
//    the online copy for every key that has no unsent change. It resolves with the
//    list of keys whose local value changed, so the page can redraw.
(function () {
  var Q = 'nuovo_cloud_pending';
  var busy = false, timer = null, lastPull = 0, match = function () { return false; }, onChange = null;
  // raw keys (notes lists, settings) are stored exactly as given: [] or {x:0} are real values, not "cleared".
  var raw = function () { return false; };

  function getQ() { try { var q = JSON.parse(localStorage.getItem(Q)); return Array.isArray(q) ? q : []; } catch (e) { return []; } }
  function setQ(q) { localStorage.setItem(Q, JSON.stringify(q)); }
  function token() { return localStorage.getItem('nuovo_access_token') || localStorage.getItem('nuovo_token') || null; }
  function status(s) {
    var el = document.getElementById('cloud-status'); if (!el) return;
    var map = { saved: ['Saved online', 'var(--green)'], saving: ['Saving…', 'var(--amber)'], pending: ['Not saved online yet, will retry', 'var(--red)'], off: ['', 'var(--dim)'] };
    var m = map[s] || map.off; el.textContent = m[0]; el.style.color = m[1];
  }
  function isEmpty(v, k) {
    if (k !== undefined && raw(k)) return v == null;
    if (v == null || v === '' || v === 0) return true;
    if (typeof v === 'object') return !Object.keys(v).some(function (k) { return parseFloat(v[k]) > 0; });
    return !(parseFloat(v) > 0) && typeof v !== 'string';
  }
  function readLocal(k) { var raw = localStorage.getItem(k); if (raw == null) return undefined; try { return JSON.parse(raw); } catch (e) { return raw; } }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function writeLocal(k, v) { if (isEmpty(v, k)) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); }
  function queue(op) { var q = getQ(); q.push(op); setQ(q); status('saving'); clearTimeout(timer); timer = setTimeout(flush, 400); }

  function flush() {
    if (busy) return Promise.resolve(false);
    var q = getQ();
    if (!q.length) { status('saved'); return Promise.resolve(true); }
    var tok = token();
    if (!tok) { status('pending'); return Promise.resolve(false); }
    busy = true;
    var batch = q.slice(0, 100);
    return fetch('/api/profit-store', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: JSON.stringify({ ops: batch }) })
      .then(function (r) {
        // 400 = the store refuses this op outright; drop just that one so it cannot block the rest.
        if (r.status === 400) setQ(getQ().slice(1));
        else if (!r.ok) throw new Error('store ' + r.status);
        else setQ(getQ().slice(batch.length));
        busy = false;
        if (getQ().length) return flush();
        status('saved'); return true;
      })
      .catch(function () {
        busy = false; status('pending');
        clearTimeout(timer); timer = setTimeout(flush, 30000);
        return false;
      });
  }

  function set(key, value) {
    var cur = readLocal(key);
    if (isEmpty(value, key)) {
      if (cur === undefined) return;          // nothing stored, nothing to clear
      localStorage.removeItem(key);
      queue({ op: 'set', key: key, value: value == null ? 0 : value });
      return;
    }
    if (cur !== undefined && same(cur, value)) return;
    localStorage.setItem(key, JSON.stringify(value));
    queue({ op: 'set', key: key, value: value });
  }

  function pull() {
    var tok = token();
    if (!tok) { status('off'); return Promise.resolve([]); }
    return flush().then(function () {
      return fetch('/api/profit-store', { headers: { Authorization: 'Bearer ' + tok } });
    }).then(function (r) {
      if (!r.ok) throw new Error('store ' + r.status);
      return r.json();
    }).then(function (j) {
      var store = j.store || {}, changed = [];
      lastPull = Date.now();
      var pending = {}; getQ().forEach(function (o) { pending[o.key] = 1; });
      // 1. Upload what only this browser has.
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (match(k) && !(k in store) && !pending[k]) { var lv = readLocal(k); if (!isEmpty(lv, k)) { queue({ op: 'set', key: k, value: lv }); pending[k] = 1; } }
      }
      // 2. Online copy wins, except keys with changes still waiting to be sent.
      Object.keys(store).forEach(function (k) {
        if (!match(k) || pending[k]) return;
        var v = store[k].value, cur = readLocal(k);
        if (isEmpty(v, k) ? cur === undefined : same(cur, v)) return;
        writeLocal(k, v); changed.push(k);
      });
      if (!getQ().length) status('saved');
      return changed;
    }).catch(function () { status(getQ().length ? 'pending' : 'off'); return []; });
  }

  // Pick up figures typed on another device when the tab is reopened.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && lastPull && Date.now() - lastPull > 60000) {
      pull().then(function (changed) { if (changed.length && onChange) onChange(changed); });
    }
  });

  window.NuovoCloud = {
    // match: which localStorage keys this page owns; changed: called with the keys a later pull changed.
    // rawFn (optional): keys whose empty-looking values ([] or all-zero settings) must be kept as they are.
    init: function (matchFn, changedFn, rawFn) { match = matchFn; onChange = changedFn || null; raw = rawFn || function () { return false; }; },
    set: set, pull: pull, flush: flush
  };
})();
