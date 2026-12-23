// Theme: dark (default), light, night. ?theme=night in the address picks one and remembers it on this device.
(function () {
  var themes = ['dark', 'night', 'light'];
  var store = { get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } } };
  var q = (location.search.match(/[?&]theme=(\w+)/) || [])[1];
  if (q && themes.indexOf(q) >= 0) store.set('cc_theme', q);
  var t = store.get('cc_theme');
  document.documentElement.setAttribute('data-theme', themes.indexOf(t) >= 0 ? t : 'dark');
  window.ccTheme = {
    next: function () {
      var cur = document.documentElement.getAttribute('data-theme');
      var n = themes[(themes.indexOf(cur) + 1) % themes.length];
      document.documentElement.setAttribute('data-theme', n); store.set('cc_theme', n); return n;
    },
  };
})();
