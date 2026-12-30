// Runs before the first paint so saved appearance is applied without flash and login links scrub
// their token from the address bar before React mounts. Served as an external same-origin script
// so the SPA Content-Security-Policy can enforce `script-src 'self'` without `'unsafe-inline'`.
try {
  var saved = JSON.parse(localStorage.getItem('calli.appearance') || '{}');
  var dark = saved.mode === 'dark' || (saved.mode !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  // A saved palette is honoured as-is; nothing saved opens on the default, which is spelled
  // here because this runs before the bundle (it must match DEFAULT_APPEARANCE.palette).
  if (typeof saved.palette === 'string') document.documentElement.setAttribute('data-palette', saved.palette);
  else document.documentElement.setAttribute('data-palette', 'codex');
} catch (e) {}

// A login link carries its token or one-time bootstrap credential in the query, in the fragment's
// own query (this app routes by hash), or bare in the fragment (which never reaches a server).
// Scrub it immediately and pass the initial credential to the app's auth policy.
try {
  (function () {
    var u = new URL(location.href);
    var bootstrap = u.searchParams.get('bootstrap') || '';
    var token = u.searchParams.get('token') || '';
    var scrubbed = u.searchParams.has('bootstrap') || u.searchParams.has('token');
    u.searchParams.delete('bootstrap');
    u.searchParams.delete('token');
    var rawHash = u.hash.charAt(0) === '#' ? u.hash.slice(1) : u.hash;
    var at = rawHash.indexOf('?');
    var route = at === -1 ? rawHash : rawHash.slice(0, at);
    var bare = at === -1 && (route.indexOf('token=') === 0 || route.indexOf('bootstrap=') === 0);
    var params = new URLSearchParams(bare ? rawHash : at === -1 ? '' : rawHash.slice(at + 1));
    if (params.has('bootstrap')) {
      bootstrap = bootstrap || params.get('bootstrap') || '';
      params.delete('bootstrap');
      scrubbed = true;
    }
    if (params.has('token')) {
      token = token || params.get('token') || '';
      params.delete('token');
      scrubbed = true;
    }
    var kept = bare ? params.toString() : route + (params.toString() ? '?' + params.toString() : '');
    if (scrubbed) {
      var rest = u.pathname + u.search + (kept ? '#' + kept : '');
      history.replaceState(null, '', rest || location.pathname);
    }
    if (bootstrap.trim()) {
      var bootVal = bootstrap.trim();
      Object.defineProperty(window, 'takeWorkbenchBootstrap', {
        configurable: true,
        value: function () {
          delete window.takeWorkbenchBootstrap;
          return bootVal;
        },
      });
      return;
    }
    if (!token.trim()) return;
    var tokenVal = token.trim();
    Object.defineProperty(window, 'takeWorkbenchLogin', {
      configurable: true,
      value: function () {
        delete window.takeWorkbenchLogin;
        return tokenVal;
      },
    });
  })();
} catch (e) {}
