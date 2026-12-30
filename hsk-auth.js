/* ============================================================================
   hsk-auth.js — Google & Facebook sign-in + cross-device sync for the HSK app
   ----------------------------------------------------------------------------
   Guest mode is untouched: nothing in this file runs unless the page loads it
   AND the user taps a sign-in button. No wall, no redirect, no stored session
   unless one already exists.

   What it does
   1. Google sign-in: Firebase popup OAuth (same project the app already uses)
      -> exchanges the Google access token for a Firebase session through the
      Identity Toolkit REST API -> stores it in "hsk-auth-v1" in the exact
      shape the app already reads (idToken / uid / email / expires /
      refreshToken). The app's existing leaderboard + progress code therefore
      keeps working with no changes.
   2. Facebook sign-in: same exchange with a Facebook access token. Needs a
      Facebook app id (see FACEBOOK_APP_ID below); hidden until it is set.
   3. Sync: the app's own bundle already syncs hsk-progress-v1 to
      users/{uid}/data/progress. This module syncs the rest of the study data
      (points, SRS review schedule, finished sessions, achievements) to
      users/{uid}/data/state, merging on every pass: nothing is ever replaced
      with an emptier copy. First sign-in merges what is on the device into the
      account instead of wiping it.
   ============================================================================ */
(function (global) {
  'use strict';

  var FIREBASE = {
    apiKey: 'AIzaSyDzuiGKxiKvfSoJDh44m01GcY_o6M_vc5A',
    authDomain: 'hsk-study-f6906.firebaseapp.com',
    projectId: 'hsk-study-f6906',
    appId: '1:155869245376:web:4cfd8c2e3a8a4b34dfe225'
  };
  var SDK_VERSION = '11.10.0';
  var SDK_APP_NAME = 'hsk-auth-sdk';

  /* Facebook: paste the Facebook app id here once the app exists and the
     Facebook provider is enabled in the Firebase console. While it is empty
     the Facebook button is not shown and signInFacebook() refuses. */
  var FACEBOOK_APP_ID = '';
  var FACEBOOK_VERSION = 'v21.0';

  var SESSION_KEY = 'hsk-auth-v1';        // owned by the app bundle — same shape
  var SYNC_DOC = 'state';                 // users/{uid}/data/state
  var SYNC_KEYS = {
    points: 'hsk-points-v1',
    srs: 'hsk-srs-v2',
    session: 'hsk-session-v1',
    met: 'hsk-met-v1'
  };
  var SYNC_TICK_MS = 60000;
  var RELOAD_GUARD_KEY = 'hskau-reloaded-at';

  /* ---------------------------------------------------------------- helpers */
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function num(v) { v = Number(v); return isFinite(v) ? v : 0; }
  function readJSON(key) {
    try { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; }
    catch (e) { return null; }
  }
  function writeJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); return true; }
    catch (e) { return false; }
  }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  /* ------------------------------------------------------------- session io */
  function getSession() {
    var s = readJSON(SESSION_KEY);
    if (!s || !s.idToken || !s.uid) return null;
    return s;
  }
  function saveSession(d) {
    var s = {
      idToken: d.idToken,
      uid: d.localId,
      email: d.email || '',
      expires: Date.now() + num(d.expiresIn || 3600) * 1000,
      refreshToken: d.refreshToken || ''
    };
    writeJSON(SESSION_KEY, s);
    return s;
  }
  function clearSession() { try { localStorage.removeItem(SESSION_KEY); } catch (e) {} }

  function refreshSession(s) {
    if (!s) return Promise.resolve(null);
    if (s.expires > Date.now() + 60000) return Promise.resolve(s);
    if (!s.refreshToken) return Promise.resolve(null);
    return fetch('https://securetoken.googleapis.com/v1/token?key=' + FIREBASE.apiKey, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(s.refreshToken)
    }).then(function (res) {
      if (!res.ok) return null;
      return res.json().then(function (d) {
        var next = {
          idToken: d.id_token,
          uid: d.user_id,
          email: s.email,
          expires: Date.now() + num(d.expires_in || 3600) * 1000,
          refreshToken: d.refresh_token || s.refreshToken
        };
        writeJSON(SESSION_KEY, next);
        return next;
      });
    }).catch(function () { return null; });
  }

  /* ------------------------------------------------------- identity toolkit */
  function idpSignIn(providerId, accessToken) {
    var body = {
      postBody: 'access_token=' + encodeURIComponent(accessToken) + '&providerId=' + providerId,
      requestUri: location.origin + location.pathname,
      returnSecureToken: true,
      returnIdpCredential: true
    };
    return fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=' + FIREBASE.apiKey, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw authError(data);
        return saveSession(data);
      });
    });
  }

  function authError(data) {
    var code = String((data && data.error && data.error.message) || 'UNKNOWN');
    var e = new Error(code);
    e.code = code;
    return e;
  }

  var MESSAGES = {
    'FEDERATED_USER_ID_ALREADY_LINKED': 'الإيميل ده عليه حساب قديم في التطبيق. سجّل دخولك بيه، وبعدين اربط جوجل.',
    'ACCOUNT_EXISTS_WITH_DIFFERENT_CREDENTIAL': 'الإيميل ده عليه حساب قديم في التطبيق. سجّل دخولك بيه، وبعدين اربط جوجل.',
    'OPERATION_NOT_ALLOWED': 'الدخول بالطريقة دي مش متفعّل. كلّم اللي بيدير التطبيق.',
    'UNAUTHORIZED_DOMAIN': 'الدخول مش متفعّل على العنوان ده.',
    'INVALID_IDP_RESPONSE': 'جوجل رجّع رد مش مفهوم. جرّب تاني.',
    'popup-closed-by-user': 'قفلت نافذة الدخول قبل ما تخلص.',
    'cancelled-popup-request': 'قفلت نافذة الدخول قبل ما تخلص.',
    'popup-blocked': 'المتصفح منع نافذة الدخول. جرّب تاني.',
    'FB_CANCELLED': 'قفلت نافذة فيسبوك قبل ما تخلص.',
    'FACEBOOK_NOT_CONFIGURED': 'دخول فيسبوك لسه مش متفعّل.',
    'network': 'مش عارف أوصل للسيرفر. اتأكد من النت وجرّب تاني.',
    'NO_ACCESS_TOKEN': 'جوجل مردّش بصلاحية دخول. جرّب تاني.'
  };
  function message(err) {
    var code = err && (err.code || err.message) ? String(err.code || err.message) : '';
    if (MESSAGES[code]) return MESSAGES[code];
    if (/network|failed to fetch|load failed/i.test(code)) return MESSAGES.network;
    return 'حصلت مشكلة. جرّب تاني.';
  }

  /* ------------------------------------------------------------ firebase sdk */
  var sdkPromise = null;
  function loadSDK() {
    if (!sdkPromise) {
      sdkPromise = Promise.all([
        import('https://www.gstatic.com/firebasejs/' + SDK_VERSION + '/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/' + SDK_VERSION + '/firebase-auth.js')
      ]).then(function (mods) {
        var appMod = mods[0], authMod = mods[1];
        var app;
        try { app = appMod.getApp(SDK_APP_NAME); }
        catch (e) { app = appMod.initializeApp(FIREBASE, SDK_APP_NAME); }
        return { app: app, auth: authMod.getAuth(app), mods: authMod };
      });
    }
    return sdkPromise;
  }

  function signInGoogle() {
    return loadSDK().then(function (sdk) {
      var provider = new sdk.mods.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      return sdk.mods.signInWithPopup(sdk.auth, provider).then(function (result) {
        var cred = sdk.mods.GoogleAuthProvider.credentialFromResult(result);
        var token = cred && cred.accessToken;
        return sdk.mods.signOut(sdk.auth).catch(function () {}).then(function () {
          if (!token) { var e = new Error('NO_ACCESS_TOKEN'); e.code = 'NO_ACCESS_TOKEN'; throw e; }
          return idpSignIn('google.com', token);
        });
      });
    }).then(afterSignIn);
  }

  var fbPromise = null;
  function loadFacebookSDK() {
    if (fbPromise) return fbPromise;
    fbPromise = new Promise(function (resolve, reject) {
      if (global.FB) return resolve(global.FB);
      global.fbAsyncInit = function () {
        try {
          global.FB.init({ appId: FACEBOOK_APP_ID, cookie: false, xfbml: false, version: FACEBOOK_VERSION });
          resolve(global.FB);
        } catch (e) { reject(e); }
      };
      var js = document.createElement('script');
      js.src = 'https://connect.facebook.net/ar_AR/sdk.js';
      js.async = true;
      js.defer = true;
      js.crossOrigin = 'anonymous';
      js.onerror = function () { reject(new Error('network')); };
      document.body.appendChild(js);
    });
    return fbPromise;
  }

  function signInFacebook() {
    if (!FACEBOOK_APP_ID) {
      var e = new Error('FACEBOOK_NOT_CONFIGURED');
      e.code = 'FACEBOOK_NOT_CONFIGURED';
      return Promise.reject(e);
    }
    return loadFacebookSDK().then(function (FB) {
      return new Promise(function (resolve, reject) {
        FB.login(function (resp) {
          if (resp && resp.status === 'connected' && resp.authResponse) resolve(resp.authResponse);
          else {
            var err = new Error('FB_CANCELLED');
            err.code = 'FB_CANCELLED';
            reject(err);
          }
        }, { scope: 'email,public_profile' });
      });
    }).then(function (authResponse) {
      return idpSignIn('facebook.com', authResponse.accessToken);
    }).then(afterSignIn);
  }

  function afterSignIn(session) {
    emit();
    return syncNow().catch(function () { return { ok: false }; }).then(function (result) {
      if (result && result.reloaded) return session;
      emit();
      return session;
    });
  }

  function signOut() {
    clearSession();
    emit();
    return Promise.resolve(true);
  }

  /* ------------------------------------------------------------- firestore io */
  function docUrl(uid) {
    return 'https://firestore.googleapis.com/v1/projects/' + FIREBASE.projectId +
      '/databases/(default)/documents/users/' + encodeURIComponent(uid) + '/data/' + SYNC_DOC;
  }
  function fsGet(s) {
    return fetch(docUrl(s.uid), { headers: { authorization: 'Bearer ' + s.idToken } }).then(function (res) {
      if (res.status === 404) return null;
      if (!res.ok) throw new Error('firestore-read-' + res.status);
      return res.json().then(function (d) {
        var raw = d && d.fields && d.fields.json ? d.fields.json.stringValue : '';
        if (!raw) return null;
        try { return JSON.parse(raw); } catch (e) { return null; }
      });
    });
  }
  function fsPut(s, obj) {
    return fetch(docUrl(s.uid), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.idToken },
      body: JSON.stringify({
        fields: {
          json: { stringValue: JSON.stringify(obj) },
          updatedAt: { timestampValue: new Date().toISOString() }
        }
      })
    }).then(function (res) { return res.ok; });
  }

  /* ----------------------------------------------------------------- merging
     Every merge is additive: a merge never returns less than either side. */
  function mergeMaxMap(a, b) {
    var out = {}, k;
    a = a && typeof a === 'object' ? a : {};
    b = b && typeof b === 'object' ? b : {};
    for (k in a) if (has(a, k)) out[k] = a[k];
    for (k in b) if (has(b, k)) {
      var av = out[k], bv = b[k];
      if (typeof av === 'number' && typeof bv === 'number') out[k] = Math.max(av, bv);
      else if (av === undefined || av === null || av === '' || av === false) out[k] = bv;
    }
    return out;
  }
  function mergeFlagMap(a, b) {
    var out = {}, k;
    a = a && typeof a === 'object' ? a : {};
    b = b && typeof b === 'object' ? b : {};
    for (k in a) if (has(a, k)) out[k] = a[k];
    for (k in b) if (has(b, k)) out[k] = out[k] || b[k];
    return out;
  }
  function unionList(a, b, cap) {
    var seen = {}, out = [];
    var add = function (v) {
      var key;
      try { key = JSON.stringify(v); } catch (e) { key = String(v); }
      if (!has(seen, key)) { seen[key] = 1; out.push(v); }
    };
    (Array.isArray(a) ? a : []).forEach(add);
    (Array.isArray(b) ? b : []).forEach(add);
    if (cap && out.length > cap) out = out.slice(out.length - cap);
    return out;
  }

  function mergePoints(local, remote) {
    local = local && typeof local === 'object' ? local : {};
    remote = remote && typeof remote === 'object' ? remote : {};
    var nick = (local.nick && String(local.nick).trim()) ? local.nick : (remote.nick || '');
    return {
      total: Math.max(num(local.total), num(remote.total)),
      log: unionList(local.log, remote.log, 300),
      days: mergeMaxMap(local.days, remote.days),
      counts: mergeMaxMap(local.counts, remote.counts),
      claims: mergeMaxMap(local.claims, remote.claims),
      nick: nick
    };
  }

  function mergeSrs(local, remote) {
    local = local && typeof local === 'object' ? local : {};
    remote = remote && typeof remote === 'object' ? remote : {};
    var li = local.items && typeof local.items === 'object' ? local.items : {};
    var ri = remote.items && typeof remote.items === 'object' ? remote.items : {};
    var items = {}, k;
    for (k in li) if (has(li, k)) items[k] = li[k];
    for (k in ri) if (has(ri, k)) {
      var a = items[k], b = ri[k];
      if (!a) { items[k] = b; continue; }
      var sa = num(a.last) || num(a.due), sb = num(b.last) || num(b.due);
      if (sb > sa || (sb === sa && num(b.reps) > num(a.reps))) items[k] = b;
    }
    return { items: items, log: unionList(local.log, remote.log, 500) };
  }

  function mergeSession(local, remote) {
    local = local && typeof local === 'object' ? local : {};
    remote = remote && typeof remote === 'object' ? remote : {};
    return { done: mergeFlagMap(local.done, remote.done) };
  }

  function mergeMet(local, remote) {
    return mergeMaxMap(local, remote);
  }

  var MERGERS = {
    points: mergePoints,
    srs: mergeSrs,
    session: mergeSession,
    met: mergeMet
  };

  function localState() {
    var out = {};
    for (var k in SYNC_KEYS) if (has(SYNC_KEYS, k)) out[k] = readJSON(SYNC_KEYS[k]);
    return out;
  }

  function mergeState(local, remote) {
    var out = {};
    local = local || {};
    remote = remote || {};
    for (var k in MERGERS) if (has(MERGERS, k)) {
      var l = local[k], r = remote[k];
      if (!l && !r) { out[k] = l || r || null; continue; }
      out[k] = MERGERS[k](l, r);
    }
    return out;
  }

  /* --------------------------------------------------------------- syncing */
  var lastSyncAt = 0;
  var lastPushed = '';
  var listeners = [];

  function emit() { listeners.forEach(function (fn) { try { fn(status()); } catch (e) {} }); }
  function onChange(fn) {
    listeners.push(fn);
    try { fn(status()); } catch (e) {}
    return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
  }

  function status() {
    var s = getSession();
    return {
      signedIn: !!s,
      email: s ? s.email : '',
      uid: s ? s.uid : '',
      lastSyncAt: lastSyncAt
    };
  }

  function syncNow() {
    var session = getSession();
    if (!session) return Promise.resolve({ ok: false, reason: 'no-session' });
    return refreshSession(session).then(function (s) {
      if (!s) return { ok: false, reason: 'expired' };
      return fsGet(s).then(function (remote) {
        var local = localState();
        var merged = mergeState(local, remote);
        var changed = [];
        for (var k in SYNC_KEYS) if (has(SYNC_KEYS, k)) {
          if (merged[k] && !same(merged[k], local[k])) { writeJSON(SYNC_KEYS[k], merged[k]); changed.push(k); }
        }
        var payload = {};
        for (var j in SYNC_KEYS) if (has(SYNC_KEYS, j)) {
          payload[j] = merged[j] || readJSON(SYNC_KEYS[j]);
        }
        return fsPut(s, payload).then(function (ok) {
          lastSyncAt = Date.now();
          lastPushed = JSON.stringify(payload);
          emit();
          var result = { ok: !!ok, changed: changed, at: lastSyncAt };
          if (changed.length && shouldReload()) {
            result.reloaded = true;
            setTimeout(function () { location.reload(); }, 350);
          }
          return result;
        });
      });
    }).catch(function (err) {
      return { ok: false, reason: 'error', error: String(err && err.message || err) };
    });
  }

  /* The app keeps its study data in memory and writes it back wholesale, so a
     merge that added data has to land before the app starts: reload once.
     Guarded so it can never loop. */
  function shouldReload() {
    try {
      var last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) || 0);
      if (Date.now() - last < 20000) return false;
      sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
      return true;
    } catch (e) { return false; }
  }

  /* Push only when the device has something new, so a quiet tab costs nothing. */
  function pushIfChanged() {
    var s = getSession();
    if (!s) return;
    var local = localState();
    if (JSON.stringify(local) === lastPushed) return;
    syncNow();
  }

  function startAutoSync() {
    if (!getSession()) return;
    setTimeout(function () { syncNow(); }, 1200);
    setInterval(pushIfChanged, SYNC_TICK_MS);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') pushIfChanged();
    });
  }

  /* ---------------------------------------------------------------- the UI */
  var CSS = '' +
    '.hskau-card{direction:rtl;text-align:right;border:1px solid rgba(0,0,0,.12);border-radius:16px;padding:16px 16px 14px;background:#fff;color:#191210;font-family:inherit;line-height:1.7}' +
    '.hskau-title{margin:0 0 6px;font-size:17px;font-weight:700}' +
    '.hskau-body{margin:0 0 12px;font-size:14px;opacity:.8}' +
    '.hskau-fine{margin:10px 0 0;font-size:12px;opacity:.6}' +
    '.hskau-btn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;box-sizing:border-box;padding:11px 14px;border-radius:12px;border:1px solid rgba(0,0,0,.14);background:#fff;color:#191210;font:inherit;font-size:15px;font-weight:600;cursor:pointer;margin:0 0 8px}' +
    '.hskau-btn:last-of-type{margin-bottom:0}' +
    '.hskau-btn[disabled]{opacity:.5;cursor:default}' +
    '.hskau-btn-fb{background:#1877f2;border-color:#1877f2;color:#fff}' +
    '.hskau-btn-ghost{background:transparent;font-weight:500;border-color:rgba(0,0,0,.14)}' +
    '.hskau-icon{width:18px;height:18px;flex:0 0 18px;display:block}' +
    '.hskau-err{margin:10px 0 0;font-size:13px;color:#a3201a}' +
    '.hskau-ok{margin:10px 0 0;font-size:13px;color:#2f6b4f}' +
    '.hskau-who{margin:0 0 10px;font-size:14px;direction:ltr;text-align:right;opacity:.85;word-break:break-all}' +
    '.hskau-row{display:flex;gap:8px}' +
    '.hskau-row .hskau-btn{margin:0}' +
    '@media (prefers-color-scheme:dark){.hskau-card{background:#1b1714;color:#f4ece6;border-color:rgba(255,255,255,.16)}.hskau-btn{background:#1b1714;color:#f4ece6;border-color:rgba(255,255,255,.22)}.hskau-btn-fb{background:#1877f2;border-color:#1877f2;color:#fff}}';

  var GOOGLE_ICON = '<svg class="hskau-icon" viewBox="0 0 48 48" aria-hidden="true">' +
    '<path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.8 6.1C12.3 13.2 17.6 9.5 24 9.5z"/>' +
    '<path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-2.8-.4-4.1H24v8.4h12.5c-.3 2.1-1.6 5.2-4.6 7.3l7.6 5.9c4.5-4.2 6.6-10.3 6.6-17.5z"/>' +
    '<path fill="#FBBC05" d="M10.4 28.7c-.5-1.5-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C1 16.4 0 20.1 0 24s1 7.6 2.6 10.8l7.8-6.1z"/>' +
    '<path fill="#34A853" d="M24 48c6.2 0 11.4-2 15.2-5.6l-7.6-5.9c-2 1.4-4.7 2.4-7.6 2.4-6.4 0-11.7-3.7-13.6-8.9l-7.8 6.1C6.5 42.6 14.6 48 24 48z"/></svg>';

  var FB_ICON = '<svg class="hskau-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="#fff" d="M22 12a10 10 0 1 0-11.6 9.9v-7h-2.5V12h2.5V9.8c0-2.5 1.5-3.9 3.7-3.9 1.1 0 2.2.2 2.2.2v2.4h-1.2c-1.2 0-1.6.8-1.6 1.6V12h2.7l-.4 2.9h-2.3v7A10 10 0 0 0 22 12z"/></svg>';

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function ensureCSS() {
    if (document.getElementById('hskau-css')) return;
    var st = el('style');
    st.id = 'hskau-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  function fmtTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    } catch (e) { return ''; }
  }

  function mount(container, options) {
    ensureCSS();
    var host = typeof container === 'string' ? document.querySelector(container) : container;
    if (!host) return null;
    var opts = options || {};
    var busy = false;
    var note = null;

    function render() {
      var st = status();
      host.innerHTML = '';
      var card = el('div', 'hskau-card');
      if (!st.signedIn) {
        card.appendChild(el('p', 'hskau-title', 'تقدّمك معاك على كل جهاز'));
        card.appendChild(el('p', 'hskau-body', 'سجّل دخولك بحسابك، وتقدّمك يفضل محفوظ لو مسحت الكاش أو غيّرت الموبايل.'));

        var g = el('button', 'hskau-btn');
        g.type = 'button';
        g.innerHTML = GOOGLE_ICON;
        g.appendChild(el('span', null, 'الدخول بجوجل'));
        g.addEventListener('click', function () { run('google', g); });
        card.appendChild(g);

        if (FACEBOOK_APP_ID || opts.showFacebook) {
          var f = el('button', 'hskau-btn hskau-btn-fb');
          f.type = 'button';
          f.innerHTML = FB_ICON;
          f.appendChild(el('span', null, 'الدخول بفيسبوك'));
          if (!FACEBOOK_APP_ID) {
            f.disabled = true;
            f.title = 'لسه مش متفعّل';
          } else {
            f.addEventListener('click', function () { run('facebook', f); });
          }
          card.appendChild(f);
        }

        card.appendChild(el('p', 'hskau-fine', 'ولو مسجّلتش، التطبيق شغال زي ما هو — التقدّم بيتحفظ على الجهاز ده بس.'));
        card.appendChild(el('p', 'hskau-fine', 'اللي بيتحفظ في حسابك: النقاط، الكلمات اللي عرفتها، ومواعيد المراجعة. اللي بيفضل على الجهاز: الثيم وحجم الخط.'));
      } else {
        card.appendChild(el('p', 'hskau-title', 'تقدّمك متزامن'));
        card.appendChild(el('p', 'hskau-who', st.email || st.uid));
        if (st.lastSyncAt) card.appendChild(el('p', 'hskau-fine', 'آخر مزامنة: ' + fmtTime(st.lastSyncAt)));
        var row = el('div', 'hskau-row');
        var sync = el('button', 'hskau-btn hskau-btn-ghost', 'زامن دلوقتي');
        sync.type = 'button';
        sync.addEventListener('click', function () {
          if (busy) return;
          busy = true;
          sync.disabled = true;
          syncNow().then(function (r) {
            busy = false;
            note = r && r.ok ? 'اتزامن.' : 'المزامنة مش ناجحة دلوقتي.';
            render();
          });
        });
        var out = el('button', 'hskau-btn hskau-btn-ghost', 'خروج');
        out.type = 'button';
        out.addEventListener('click', function () {
          signOut().then(function () { render(); });
        });
        row.appendChild(sync);
        row.appendChild(out);
        card.appendChild(row);
        card.appendChild(el('p', 'hskau-fine', 'التقدّم اللي على الجهاز ده اتحفظ في حسابك.'));
      }
      if (note) {
        card.appendChild(el('p', note.ok === false ? 'hskau-err' : 'hskau-ok', note.text || String(note)));
      }
      host.appendChild(card);
      return card;
    }

    function run(kind, btn) {
      if (busy) return;
      busy = true;
      note = null;
      btn.disabled = true;
      var p = kind === 'google' ? signInGoogle() : signInFacebook();
      p.then(function () {
        busy = false;
        note = { ok: true, text: 'تم الدخول. بنزامن تقدّمك دلوقتي…' };
        render();
      }).catch(function (err) {
        busy = false;
        note = { ok: false, text: message(err) };
        render();
      });
    }

    var off = onChange(function () { if (!busy) render(); });
    render();
    return { render: render, destroy: off };
  }

  /* -------------------------------------------------------------- public API */
  var api = {
    session: getSession,
    isSignedIn: function () { return !!getSession(); },
    signInGoogle: signInGoogle,
    signInFacebook: signInFacebook,
    signOut: signOut,
    syncNow: syncNow,
    mount: mount,
    onChange: onChange,
    status: status,
    mergeState: mergeState,
    config: FIREBASE,
    facebookConfigured: function () { return !!FACEBOOK_APP_ID; }
  };
  global.HSKAuth = api;

  startAutoSync();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {});
  }
})(window);
