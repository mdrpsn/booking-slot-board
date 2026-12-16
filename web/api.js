// Data layer shared by index.html and admin.html.
// Talks to the Apps Script backend, or to a localStorage fake when API_URL is empty (offline demo).
(function () {
  var CFG = window.BOOKING_CONFIG || {};
  var BIZ = CFG.BUSINESS || {};
  var TZ = BIZ.timezone || 'Asia/Manila';
  var DEMO = !CFG.API_URL;

  // ---------------- theme ----------------
  // Low-saturation palettes. Applied before the page paints (this file loads in <head>).
  var THEMES = {
    botanical: { bg: '#F4F1EC', surface: '#FFFFFF', brand: '#1E352F', 'brand-soft': '#E8EFEA', accent: '#D9CBB8',
      ink: '#1A1D1B', muted: '#6A6F6B', line: '#E4DED5', 'accent-hold': '#9C6B25', 'hold-soft': '#F6ECDC', cream: '#F4EFE6' },
    coastal: { bg: '#F5F3EE', surface: '#FFFFFF', brand: '#1C2A39', 'brand-soft': '#E8EEF2', accent: '#D4CAB8',
      ink: '#1A1F26', muted: '#67707A', line: '#E2DFD8', 'accent-hold': '#946A2C', 'hold-soft': '#F5ECDD', cream: '#F2EEE6' },
    studio: { bg: '#F5F4F2', surface: '#FFFFFF', brand: '#23201E', 'brand-soft': '#F0E7E2', accent: '#A65D43',
      ink: '#1F1C1A', muted: '#6E6862', line: '#E3DFDA', 'accent-hold': '#A65D43', 'hold-soft': '#F5E6DF', cream: '#F3EEE8' },
  };
  var theme = THEMES[CFG.THEME] || THEMES.botanical;
  Object.keys(theme).forEach(function (k) { document.documentElement.style.setProperty('--' + k, theme[k]); });

  // ---------------- calendar helpers (all in the business timezone) ----------------
  function parts(d) {
    var o = {};
    new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d || new Date()).forEach(function (p) { o[p.type] = p.value; });
    return o;
  }
  function today() { var p = parts(); return p.year + '-' + p.month + '-' + p.day; }
  function nowMinutes() { var p = parts(); return Number(p.hour) * 60 + Number(p.minute); }
  function addDays(ymd, n) {
    var a = ymd.split('-').map(Number), d = new Date(Date.UTC(a[0], a[1] - 1, a[2] + n));
    return d.toISOString().slice(0, 10);
  }
  // Dates on the strip: today plus DAYS_AHEAD - 1 more.
  function days() { var t = today(), out = []; for (var i = 0; i < (CFG.DAYS_AHEAD || 7); i++) out.push(addDays(t, i)); return out; }
  // "1:30 PM" -> 810, or null if the text has no clock time.
  function toMinutes(label) {
    var m = /^\s*(\d{1,2}):(\d{2})\s*([AP])\.?M\.?\s*$/i.exec(String(label));
    if (!m) return null;
    return (Number(m[1]) % 12 + (m[3].toUpperCase() === 'P' ? 12 : 0)) * 60 + Number(m[2]);
  }
  // 810 -> "1:30 PM". Labels are what customers see and what the Sheet stores.
  function fmtTime(min) {
    var h = Math.floor(min / 60), m = min % 60;
    return ((h + 11) % 12 + 1) + ':' + String(m).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  function hours() {
    var H = CFG.OPEN_HOURS || {};
    return { open: toMinutes(H.start || '9:00 AM'), close: toMinutes(H.end || '7:00 PM'), step: Number(CFG.TIME_STEP) || 30 };
  }
  // Start times (minutes) a service can begin at: on the step grid, finishing by closing time.
  function startTimes(duration) {
    var h = hours(), out = [];
    for (var t = h.open; t + duration <= h.close; t += h.step) out.push(t);
    return out;
  }
  function isPast(date, min) {
    var t = today();
    return date < t || (date === t && min <= nowMinutes());
  }
  // Most bookings in `items` running at the same moment anywhere inside [s, e) on `date`.
  // items: [{ d: 'YYYY-MM-DD', s: startMinutes, m: durationMinutes }]
  function peak(items, date, s, e, skipId) {
    var on = items.filter(function (x) { return x.d === date && (skipId == null || x.id !== skipId) && x.s < e && s < x.s + x.m; });
    var pts = [s].concat(on.map(function (x) { return x.s; }).filter(function (p) { return p > s && p < e; }));
    return pts.reduce(function (best, p) {
      return Math.max(best, on.filter(function (x) { return x.s <= p && p < x.s + x.m; }).length);
    }, 0);
  }
  function capacity() { return Math.max(1, Number(CFG.CAPACITY) || 1); }
  function fmtDate(ymd, style) {
    var a = ymd.split('-').map(Number), d = new Date(Date.UTC(a[0], a[1] - 1, a[2]));
    if (style === 'parts') return { dow: d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }), day: a[2],
      mon: d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }) };
    var opt = style === 'long' ? { weekday: 'long', month: 'long', day: 'numeric' } : { weekday: 'short', month: 'short', day: 'numeric' };
    return d.toLocaleDateString('en-US', Object.assign({ timeZone: 'UTC' }, opt));
  }
  function money(n) { return (BIZ.currency || 'PHP') + ' ' + Number(n).toLocaleString('en-PH'); }
  function service(id) { return (CFG.SERVICES || []).filter(function (s) { return s.id === id; })[0] || null; }
  function key(date, time) { return date + '|' + time; }
  function rules() {
    var H = CFG.OPEN_HOURS || {};
    return { businessName: BIZ.name || '',
      services: (CFG.SERVICES || []).map(function (s) { return { id: s.id, name: s.name, duration: s.duration, price: s.price, deposit: s.deposit }; }),
      openStart: H.start || '9:00 AM', openEnd: H.end || '7:00 PM', timeStep: Number(CFG.TIME_STEP) || 30, capacity: capacity(),
      daysAhead: CFG.DAYS_AHEAD || 7, holdMinutes: CFG.HOLD_MINUTES || 15, timezone: TZ };
  }

  // ---------------- live backend ----------------
  async function remote(action, payload) {
    var res, ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 30000);
    try {
      if (action === 'board' || action === 'booking') {
        var q = new URLSearchParams({ action: action, bookingId: (payload || {}).bookingId || '' });
        res = await fetch(CFG.API_URL + '?' + q, { signal: ctl.signal });
      } else {
        // text/plain avoids a CORS preflight, which Apps Script can't answer.
        res = await fetch(CFG.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, signal: ctl.signal,
          body: JSON.stringify(Object.assign({ action: action }, payload)) });
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var out = await res.json(); // an Apps Script error page is HTML: json() throws and the caller sees a network error
      if (!out || typeof out.ok !== 'boolean') throw new Error('Unexpected response');
      return out;
    } finally { clearTimeout(timer); }
  }

  // ---------------- offline demo backend ----------------
  var STORE = 'booking-demo-v2';
  var ACTIVE = ['PENDING', 'SUBMITTED', 'APPROVED'];

  function demoReceipt(amount, ref) {
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="560" viewBox="0 0 360 560">' +
      '<rect width="360" height="560" fill="#f2f5fb"/><rect x="20" y="20" width="320" height="520" rx="16" fill="#fff" stroke="#d8dde6"/>' +
      '<rect x="20" y="20" width="320" height="76" rx="16" fill="#1f5fbf"/><rect x="20" y="70" width="320" height="26" fill="#1f5fbf"/>' +
      '<text x="180" y="66" font-family="Arial" font-size="22" font-weight="700" fill="#fff" text-anchor="middle">Sent via GCash</text>' +
      '<text x="180" y="150" font-family="Arial" font-size="15" fill="#5b6472" text-anchor="middle">Amount</text>' +
      '<text x="180" y="190" font-family="Arial" font-size="34" font-weight="700" fill="#141413" text-anchor="middle">PHP ' + amount + '.00</text>' +
      '<text x="44" y="260" font-family="Arial" font-size="15" fill="#5b6472">To</text><text x="316" y="260" font-family="Arial" font-size="15" fill="#141413" text-anchor="end">Solana Studio</text>' +
      '<text x="44" y="300" font-family="Arial" font-size="15" fill="#5b6472">Number</text><text x="316" y="300" font-family="Arial" font-size="15" fill="#141413" text-anchor="end">0917 555 0142</text>' +
      '<text x="44" y="340" font-family="Arial" font-size="15" fill="#5b6472">Ref No.</text><text x="316" y="340" font-family="Arial" font-size="15" fill="#141413" text-anchor="end">' + ref + '</text>' +
      '<text x="180" y="470" font-family="Arial" font-size="13" fill="#9aa1ab" text-anchor="middle">DEMO RECEIPT, NOT A REAL PAYMENT</text></svg>';
    return 'data:image/svg+xml;base64,' + btoa(svg);
  }

  function newId() { return 'B' + Math.random().toString(36).slice(2, 11).toUpperCase(); }
  function makeBooking(date, min, svc, name, mobile, status, extra) {
    return Object.assign({ id: newId(), key: key(date, fmtTime(min)), date: date, time: fmtTime(min), start: min, duration: svc.duration,
      serviceId: svc.id, service: svc.name, price: svc.price, deposit: svc.deposit, name: name, mobile: mobile, status: status,
      createdAt: new Date().toISOString(), expiresAt: '', proofUrl: '', proofAt: '', decidedAt: '', token: '' }, extra || {});
  }
  // Sample data around today and tomorrow, placed relative to opening time so any OPEN_HOURS works.
  function seed() {
    var t = today(), tm = addDays(t, 1), now = Date.now(), h = hours(), S = CFG.SERVICES || [];
    var svc = function (i) { return S[Math.min(i, S.length - 1)]; };
    var at = function (afterOpen) { return Math.min(h.open + afterOpen, h.close - 60); };
    var done = { decidedAt: new Date(now - 1800e3).toISOString() };
    var list = [
      makeBooking(t, at(180), svc(0), 'Bea Santos', '09175550111', 'APPROVED', done),
      makeBooking(t, at(180), svc(0), 'Carla Mendoza', '09175550112', 'APPROVED', done), // with CAPACITY 2 this time is Full
      makeBooking(tm, at(0), svc(1), 'Joy Reyes', '09175550113', 'APPROVED', done),
      makeBooking(tm, at(270), svc(0), 'Patricia Lim', '09175550114', 'APPROVED', done),
    ];
    var p = makeBooking(tm, at(360), svc(1), 'Andrea Villanueva', '09175550115', 'SUBMITTED', { proofAt: new Date(now - 600e3).toISOString() });
    p.proofUrl = demoReceipt(p.deposit, '5012 334 889120');
    list.push(p);
    return { seededOn: t, bookings: list };
  }
  function load() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(STORE)); } catch (e) { s = null; }
    // Re-seed on a new day so the demo board always shows bookings around today.
    if (!s || !Array.isArray(s.bookings) || s.seededOn !== today()) { s = seed(); save(s); }
    return s;
  }
  function save(s) {
    try { localStorage.setItem(STORE, JSON.stringify(s)); }
    catch (e) { throw new Error('Browser storage is full. Open Admin and tap Reset Demo Data.'); }
  }
  function sweep(s) { var now = Date.now(); s.bookings = s.bookings.filter(function (b) { return !(b.status === 'PENDING' && Date.parse(b.expiresAt) < now); }); }
  function find(s, id) { var b = s.bookings.filter(function (x) { return x.id === id; })[0]; if (!b) throw new Error('Booking not found.'); return b; }
  function interval(b) { return { id: b.id, d: b.date, s: b.start, m: b.duration }; }
  function approvedPeak(s, b) {
    return peak(s.bookings.filter(function (x) { return x.status === 'APPROVED'; }).map(interval), b.date, b.start, b.start + b.duration, b.id);
  }
  function normMobile(m) {
    var d = String(m || '').replace(/[\s\-()]/g, '');
    if (/^\+639\d{9}$/.test(d)) return '0' + d.slice(3);
    if (/^639\d{9}$/.test(d)) return '0' + d.slice(2);
    return /^09\d{9}$/.test(d) ? d : null;
  }
  function clean(v, max) { return String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, max); }
  function publicView(b) { // what a customer may see about their own booking: no name, no number, no receipt
    return { ok: true, bookingId: b.id, date: b.date, time: b.time, duration: b.duration, service: b.service, deposit: b.deposit, price: b.price,
      status: b.status, expiresAt: b.expiresAt, now: new Date().toISOString() };
  }
  function fullMsg(time) { return { ok: false, full: true, error: 'Sorry, ' + time + ' is now fully booked. Please pick another time.' }; }

  var demo = {
    // Public board: start time, length and approved flag of each active booking. No names, numbers or receipts.
    board: function (s) {
      var t = today();
      return { ok: true, capacity: capacity(), busy: s.bookings.filter(function (b) { return ACTIVE.indexOf(b.status) >= 0 && b.date >= t; })
        .map(function (b) { return { d: b.date, s: b.start, m: b.duration, a: b.status === 'APPROVED' ? 1 : 0 }; }) };
    },
    booking: function (s, p) { return publicView(find(s, p.bookingId)); },
    resume: function (s, p) {
      var b = p.token && s.bookings.filter(function (x) { return x.token === p.token; })[0];
      return b ? publicView(b) : { ok: false, notFound: true, error: 'No reservation found.' };
    },
    reserve: function (s, p) {
      var again = p.token && s.bookings.filter(function (x) { return x.token === p.token; })[0];
      if (again) return publicView(again); // retry of a request that already went through
      var svc = service(p.serviceId);
      if (!svc) throw new Error('Please choose a service.');
      var min = toMinutes(p.time);
      if (days().indexOf(p.date) < 0 || min === null || startTimes(svc.duration).indexOf(min) < 0) throw new Error('That date or time is not offered.');
      if (isPast(p.date, min)) throw new Error('That time has already passed. Please pick another time.');
      var name = clean(p.name, 60), mobile = normMobile(p.mobile);
      if (name.length < 2) throw new Error('Please enter your name.');
      if (!mobile) throw new Error('Enter a valid PH mobile number (09XXXXXXXXX).');
      var open = s.bookings.filter(function (b) { return b.mobile === mobile && (b.status === 'PENDING' || b.status === 'SUBMITTED'); });
      if (open.length >= 2) throw new Error('You already have 2 bookings waiting for payment or review. Please finish those first.');
      var b = makeBooking(p.date, min, svc, name, mobile, 'PENDING', { token: clean(p.token, 40),
        expiresAt: new Date(Date.now() + (CFG.HOLD_MINUTES || 15) * 60000).toISOString() });
      if (approvedPeak(s, b) >= capacity()) return fullMsg(b.time);
      s.bookings.push(b);
      return publicView(b);
    },
    proof: function (s, p) {
      var b = s.bookings.filter(function (x) { return x.id === p.bookingId; })[0];
      if (!b) throw new Error('This request expired or was cancelled. Please pick a time again.');
      if (b.status !== 'PENDING' && b.status !== 'SUBMITTED') throw new Error('This booking is already ' + b.status.toLowerCase() + '.');
      if (['image/jpeg', 'image/png', 'image/webp'].indexOf(p.mime) < 0) throw new Error('Upload a JPG, PNG or WEBP image.');
      if (!p.data || p.data.length > 6 * 1024 * 1024) throw new Error('Image missing or too large (max 4 MB).');
      b.status = 'SUBMITTED'; b.proofUrl = 'data:' + p.mime + ';base64,' + p.data; b.proofAt = new Date().toISOString();
      return publicView(b);
    },
    adminList: function (s) {
      return { ok: true, demo: true, rules: rules(), bookings: s.bookings.map(function (b) {
        return { bookingId: b.id, date: b.date, time: b.time, start: b.start, duration: b.duration, service: b.service, price: b.price, deposit: b.deposit,
          name: b.name, mobile: b.mobile, status: b.status, createdAt: b.createdAt, expiresAt: b.expiresAt, hasProof: !!b.proofUrl, proofLink: '', decidedAt: b.decidedAt };
      }) };
    },
    adminReceipt: function (s, p) { var b = find(s, p.bookingId); if (!b.proofUrl) throw new Error('No receipt uploaded yet.'); return { ok: true, src: b.proofUrl }; },
    approve: function (s, p) {
      var b = find(s, p.bookingId);
      if (b.status === 'APPROVED') return { ok: true };
      if (b.status !== 'PENDING' && b.status !== 'SUBMITTED') throw new Error('Cannot approve a booking that is ' + b.status.toLowerCase() + '.');
      var n = approvedPeak(s, b);
      if (n >= capacity()) throw new Error('Full: ' + n + ' approved booking' + (n === 1 ? '' : 's') + ' already overlap ' + b.time + ' (capacity ' + capacity() + '). Reject this one or offer another time.');
      b.status = 'APPROVED'; b.decidedAt = new Date().toISOString(); return { ok: true };
    },
    reject: function (s, p) {
      var b = find(s, p.bookingId);
      if (b.status === 'REJECTED') return { ok: true };
      if (b.status !== 'PENDING' && b.status !== 'SUBMITTED') throw new Error('Cannot reject a booking that is ' + b.status.toLowerCase() + '.');
      b.status = 'REJECTED'; b.decidedAt = new Date().toISOString(); return { ok: true };
    },
    saveRules: function () { return { ok: true }; },
    resetDemo: function (s) { var f = seed(); s.seededOn = f.seededOn; s.bookings = f.bookings; return { ok: true }; },
  };
  var ADMIN = ['adminList', 'adminReceipt', 'approve', 'reject', 'saveRules', 'resetDemo'];

  async function call(action, payload) {
    payload = payload || {};
    try {
      if (!DEMO) return await remote(action, payload);
      await new Promise(function (r) { setTimeout(r, 150); }); // feels like a network call in screen recordings
      if (!demo[action]) return { ok: false, error: 'Unknown action' };
      if (ADMIN.indexOf(action) >= 0 && String(payload.pin) !== String(CFG.DEMO_PIN || '1234')) return { ok: false, error: 'Wrong PIN' };
      var s = load(), out;
      sweep(s);
      try { out = demo[action](s, payload); save(s); } catch (e) { out = { ok: false, error: e.message }; }
      return out;
    } catch (e) {
      console.warn('[BookingAPI] ' + action + ' failed:', e && e.message);
      return { ok: false, network: true, error: 'Network problem. Please try again.' };
    }
  }

  // Clipboard with fallbacks: async API, then execCommand, then a prompt the user can copy from.
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* try the older way */ }
    var ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    var ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    if (!ok) window.prompt('Copy this text:', text);
    return ok;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  window.BookingAPI = { call: call, offline: DEMO, cfg: CFG, rules: rules, copy: copy, esc: esc, capacity: capacity, theme: theme,
    today: today, days: days, isPast: isPast, fmtDate: fmtDate, fmtTime: fmtTime, toMinutes: toMinutes, startTimes: startTimes, peak: peak,
    money: money, service: service, key: key };
})();
