// Loaded first in every CueControl page of the demo. Sends the page's server calls to the CueControl server
// running in the demo page (window.parent.__ccDemo) instead of the network.
(function () {
  var host = null;
  try { host = window.parent && window.parent !== window ? window.parent.__ccDemo : null; } catch (e) { host = null; }
  if (!host) { location.replace('../demo.html'); return; }
  var page = location.pathname.split('/').pop() || 'index.html';
  var who = page === 'index.html' ? 'booth' : page === 'backstage.html' ? 'backstage' : 'phone';
  var isServer = function (u) { return /\/(api|peer)\//.test(u.pathname) || /\/ws$/.test(u.pathname); };

  var realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    init = init || {};
    var u = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (!isServer(u)) return realFetch(input, init);
    var headers = {};
    var h = new Headers(init.headers || (typeof input === 'object' && input.headers) || {});
    h.forEach(function (v, k) { headers[k] = v; });
    var body = init.body;
    if (body != null && typeof body !== 'string') body = String(body);
    return host.request({ who: who, method: init.method || 'GET', url: u.pathname.replace(/^.*?(\/(api|peer)\/)/, '$1') + u.search, headers: headers, body: body })
      .then(function (r) { return new Response(r.status === 204 ? null : r.body, { status: r.status, headers: r.headers }); });
  };

  function FakeSocket(url) {
    var self = this;
    this.url = url; this.readyState = 0; this.onopen = this.onmessage = this.onclose = this.onerror = null;
    this._ls = {};
    var u = new URL(url, location.href);
    setTimeout(function () {
      self.readyState = 1;
      self._emit('open', {});
      self._srv = host.socket(who, u.pathname.replace(/^.*\/ws/, '/ws') + u.search, {
        _deliver: function (text) { setTimeout(function () { if (self.readyState === 1) self._emit('message', { data: text }); }, 0); },
        _closed: function (code, reason) { setTimeout(function () { if (self.readyState === 3) return; self.readyState = 3; self._emit('close', { code: code, reason: reason, wasClean: true }); }, 0); },
      });
    }, 0);
  }
  FakeSocket.CONNECTING = 0; FakeSocket.OPEN = 1; FakeSocket.CLOSING = 2; FakeSocket.CLOSED = 3;
  FakeSocket.prototype._emit = function (type, ev) {
    ev.type = type; ev.target = this;
    if (typeof this['on' + type] === 'function') this['on' + type](ev);
    (this._ls[type] || []).forEach(function (fn) { fn(ev); });
  };
  FakeSocket.prototype.addEventListener = function (t, fn) { (this._ls[t] = this._ls[t] || []).push(fn); };
  FakeSocket.prototype.removeEventListener = function (t, fn) { this._ls[t] = (this._ls[t] || []).filter(function (x) { return x !== fn; }); };
  FakeSocket.prototype.send = function () {};
  FakeSocket.prototype.close = function () {
    if (this.readyState === 3) return;
    var srv = this._srv; this.readyState = 3;
    if (srv) srv.close(1000, '');
    this._emit('close', { code: 1000, reason: '', wasClean: true });
  };
  var RealWS = window.WebSocket;
  window.WebSocket = function (url, p) {
    var u = new URL(url, location.href);
    return isServer(u) ? new FakeSocket(url) : new RealWS(url, p);
  };
  Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });

  // Download links (CSV, JSON, PDF) go to the server too.
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var u = new URL(a.getAttribute('href'), location.href);
    if (!isServer(u)) return;
    e.preventDefault();
    window.fetch(u.href).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (d) { throw new Error(d.error || ('Error ' + r.status)); });
      return r.blob().then(function (b) {
        var link = document.createElement('a');
        link.href = URL.createObjectURL(b);
        link.download = a.getAttribute('download') || u.pathname.split('/').pop();
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(function () { URL.revokeObjectURL(link.href); }, 5000);
      });
    }).catch(function (err) { if (typeof window.toast === 'function') window.toast(err.message); else console.warn(err.message); });
  }, true);
})();
