// Customer booking page: service -> date -> start time -> request -> deposit receipt.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var API = window.BookingAPI, CFG = API.cfg, esc = API.esc;
  var state = { serviceId: (CFG.SERVICES[0] || {}).id, date: API.today(), board: null, mine: null, pick: null, skew: 0 };
  var timers = { countdown: null, poll: null, mine: null, retry: null };

  // ---------- small helpers ----------
  function store(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) { /* private mode: page still works, just forgets on reload */ } }
  function stored(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function mmss(ms) { var s = Math.max(0, Math.floor(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function msLeft(b) { return Date.parse(b.expiresAt) - (Date.now() + state.skew); }
  function syncClock(r) { if (r && r.now) state.skew = Date.parse(r.now) - Date.now(); }
  function svc() { return API.service(state.serviceId) || CFG.SERVICES[0]; }
  function activeMine() { return state.mine && (state.mine.status === 'PENDING' || state.mine.status === 'SUBMITTED') ? state.mine : null; }
  // Each request carries a random token, so a lost response can be recovered instead of creating a duplicate.
  function newToken() { var a = new Uint8Array(10); crypto.getRandomValues(a); return 'T' + Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }

  async function recover(token) {
    for (var i = 0; i < 3; i++) {
      var r = await API.call('resume', { token: token });
      if (r.ok) return r;
      if (r.notFound) return { ok: false, error: 'Your request did not go through. Please try again.' };
      await new Promise(function (done) { setTimeout(done, 2000); });
    }
    return { ok: false, network: true, error: 'Still no connection. Reload this page once you are online and we will find your booking.' };
  }

  // ---------- hero + services ----------
  function renderStatic() {
    var B = CFG.BUSINESS, H = CFG.OPEN_HOURS || {};
    document.title = 'Book at ' + B.name;
    document.querySelector('meta[name="theme-color"]').setAttribute('content', API.theme.brand);
    $('bizName').textContent = B.name; $('bizSub').textContent = B.subtitle || '';
    $('bizMark').innerHTML = CFG.LOGO_URL ? '<img src="' + esc(CFG.LOGO_URL) + '" alt="">' : esc((B.name || '?').trim()[0].toUpperCase());
    document.querySelectorAll('[data-biz]').forEach(function (el) { el.textContent = B.name; });
    if (CFG.COVER_IMAGE) { $('heroCover').style.backgroundImage = 'url("' + encodeURI(CFG.COVER_IMAGE) + '")'; $('heroCover').classList.remove('hide'); }
    $('bizLocation').textContent = B.location || '';
    $('bizHours').textContent = 'Open daily, ' + H.start + ' to ' + H.end;
    $('bizTrust').textContent = B.trustLine || '';
    $('bizTrust').classList.toggle('hide', !B.trustLine);
    $('supportLink').textContent = CFG.SUPPORT.label; $('supportLink').href = CFG.SUPPORT.url;
    if (API.offline) $('demoNote').classList.remove('hide');
    $('services').innerHTML = CFG.SERVICES.map(function (s) {
      return '<button type="button" class="svc" role="radio" data-id="' + esc(s.id) + '">' +
        '<span><span class="svc-name">' + esc(s.name) + '</span><span class="svc-dur">' + s.duration + ' min</span></span>' +
        '<span class="svc-price price">' + API.money(s.price) + '</span>' +
        '<span class="svc-dep price">' + API.money(s.deposit) + ' deposit</span><span class="svc-check" aria-hidden="true"></span></button>';
    }).join('');
    paintServices();
  }
  function paintServices() {
    document.querySelectorAll('.svc').forEach(function (b) {
      var on = b.dataset.id === state.serviceId; b.classList.toggle('on', on); b.setAttribute('aria-checked', on);
    });
  }
  $('services').addEventListener('click', function (e) {
    var b = e.target.closest('.svc'); if (!b) return; state.serviceId = b.dataset.id; paintServices(); render();
  });

  // ---------- times ----------
  // Status of one start time for the chosen service. Pending requests never block; approved bookings fill capacity.
  function timeState(date, min) {
    var s = svc(), cap = state.board.capacity || API.capacity(), end = min + s.duration, busy = state.board.busy;
    var approved = API.peak(busy.filter(function (x) { return x.a; }), date, min, end);
    var all = API.peak(busy, date, min, end);
    var m = activeMine(), time = API.fmtTime(min);
    if (m && m.date === date && m.time === time) return { cls: 'hold yours', tag: 'Your request', enabled: m.status === 'PENDING' };
    if (approved >= cap) return { cls: 'full', tag: 'Full', enabled: false };
    if (all >= cap) return { cls: 'hold', tag: 'Requested', enabled: true, busy: true };
    if (cap > 1 && all > 0) return { cls: 'available', tag: (cap - all) + ' left', enabled: true };
    return { cls: 'available', tag: '', enabled: true };
  }
  function openTimes(date) {
    return API.startTimes(svc().duration).filter(function (min) { return !API.isPast(date, min) && timeState(date, min).cls !== 'full'; });
  }
  // Pick a column count that never leaves one tile alone on the last row.
  function cols(n) { var opts = [4, 3, 2]; for (var i = 0; i < opts.length; i++) if (n <= opts[i] || n % opts[i] !== 1) return opts[i]; return 4; }

  function render() {
    var days = API.days(), t = API.today();
    if (days.indexOf(state.date) < 0) state.date = days[0];
    var total = API.startTimes(svc().duration).length;
    $('strip').innerHTML = days.map(function (d) {
      var p = API.fmtDate(d, 'parts'), on = d === state.date;
      var n = state.board ? openTimes(d).length : null;
      var dot = n === null ? '' : n === 0 ? ' none' : n <= Math.max(2, Math.round(total / 4)) ? ' few' : '';
      var label = API.fmtDate(d) + (n === null ? '' : ', ' + (n === 0 ? 'fully booked' : n + ' open times'));
      return '<button type="button" class="day' + (on ? ' on' : '') + '" role="radio" aria-checked="' + on + '" aria-label="' + esc(label) + '" data-date="' + d + '" data-open="' + (n === null ? '' : n) + '">' +
        '<span class="dow">' + (d === t ? 'Today' : p.dow) + '</span><span class="dnum">' + p.day + '</span><span class="avail' + dot + '"></span></button>';
    }).join('');
    $('dateLabel').textContent = API.fmtDate(state.date, 'long') + ' · ' + svc().name + ', ' + svc().duration + ' min';
    if (!state.board) {
      $('slots').innerHTML = '<div class="times" style="grid-template-columns:repeat(4,minmax(0,1fr))">' + '<div class="skeleton"></div>'.repeat(8) + '</div>';
      return;
    }
    var list = API.startTimes(svc().duration).filter(function (min) { return !API.isPast(state.date, min); });
    var periods = [['Morning', 0, 720], ['Afternoon', 720, 1020], ['Evening', 1020, 1440]];
    var html = periods.map(function (p) {
      var mins = list.filter(function (m) { return m >= p[1] && m < p[2]; });
      if (!mins.length) return '';
      return '<div class="period"><div class="period-h">' + p[0] + '</div><div class="times" style="grid-template-columns:repeat(' + cols(mins.length) + ',minmax(0,1fr))">' +
        mins.map(function (min) {
          var st = timeState(state.date, min), time = API.fmtTime(min), k = API.key(state.date, time);
          return '<button type="button" class="slot ' + st.cls + '" data-key="' + esc(k) + '" data-time="' + esc(time) + '"' + (st.busy ? ' data-busy="1"' : '') +
            (st.enabled ? '' : ' disabled') + ' aria-label="' + esc(time + (st.tag ? ', ' + st.tag : ', open')) + '">' +
            '<span class="time">' + esc(time) + '</span>' + (st.tag ? '<span class="tag">' + esc(st.tag) + '</span>' : '') + '</button>';
        }).join('') + '</div></div>';
    }).join('');
    $('slots').innerHTML = html || '<div class="empty">No more times today. Pick another day.</div>';
    $('boardMsg').textContent = list.length && !openTimes(state.date).length ? 'Every time on this day is full. Try another day.' : '';
  }

  async function loadBoard() {
    var r = await API.call('board');
    if (!r.ok) {
      // A failed refresh keeps what is on screen; only a failed first load shows a message, and it retries.
      if (!state.board) {
        $('boardMsg').textContent = r.network ? 'Slow connection, still loading the schedule...' : r.error;
        clearTimeout(timers.retry); timers.retry = setTimeout(loadBoard, 4000);
      }
      return;
    }
    state.board = { busy: Array.isArray(r.busy) ? r.busy : [], capacity: Number(r.capacity) || API.capacity() };
    $('boardMsg').textContent = '';
    render();
  }

  $('strip').addEventListener('click', function (e) {
    var b = e.target.closest('.day'); if (!b) return; state.date = b.dataset.date; render();
  });
  $('slots').addEventListener('click', function (e) {
    var b = e.target.closest('.slot'); if (!b || b.disabled) return;
    if (b.classList.contains('yours')) { if (state.mine && state.mine.status === 'PENDING') openDrawer('pay'); return; }
    state.pick = { date: state.date, time: b.dataset.time, serviceId: state.serviceId, busy: !!b.dataset.busy };
    openDrawer('details');
  });

  // ---------- your booking ticket ----------
  async function refreshMine() {
    var id = stored('booking-id');
    if (!id) { state.mine = null; paintMine(); return; }
    var r = await API.call('booking', { bookingId: id });
    if (r.network) return; // keep what we have; only a definite "not found" forgets it
    if (!r.ok) { state.mine = { gone: true }; store('booking-id', null); paintMine(); render(); return; }
    syncClock(r); state.mine = r; paintMine(); render();
  }
  function paintMine() {
    var m = state.mine, el = $('myBooking'); clearInterval(timers.mine);
    if (!m) { el.classList.add('hide'); return; }
    el.classList.remove('hide');
    if (m.gone) {
      el.className = 'ticket off';
      el.innerHTML = '<div class="ticket-top"><span class="eyebrow">Your request</span><button class="x" id="mineX" aria-label="Dismiss">&times;</button></div>' +
        '<h3>Your earlier request has ended</h3><p class="muted small">No receipt arrived in time. Pick a new time below.</p>';
      $('mineX').onclick = function () { state.mine = null; paintMine(); }; return;
    }
    var look = { PENDING: ['', 'hold', 'Awaiting deposit'], SUBMITTED: ['', 'hold', 'Pending review'], APPROVED: [' ok', 'ok', 'Confirmed'], REJECTED: [' off', 'off', 'Not approved'] }[m.status] || [' off', 'off', m.status];
    var biz = CFG.BUSINESS.name;
    var note = { SUBMITTED: biz + ' is checking your deposit. This page updates by itself.', APPROVED: 'Deposit received. See you then!',
      REJECTED: biz + ' could not confirm this booking. Please message them.' }[m.status] || '';
    el.className = 'ticket' + look[0];
    el.innerHTML = '<div class="ticket-top"><span class="eyebrow">Your booking</span>' +
      (m.status === 'PENDING' ? '<span class="cd-pill cd" id="mineCd"></span>' : '<span class="status ' + look[1] + '">' + look[2] + '</span>') + '</div>' +
      '<h3>' + esc(m.service) + '</h3><div class="when num">' + esc(API.fmtDate(m.date)) + ' · ' + esc(m.time) + '</div>' +
      (note ? '<p class="muted small">' + note + '</p>' : '') +
      (m.status === 'PENDING' ? '<button type="button" class="btn block" id="mineGo">Send deposit and receipt</button>' : '') +
      (m.status === 'APPROVED' || m.status === 'REJECTED' ? '<button type="button" class="btn ghost small" id="mineX" style="margin-top:10px">Dismiss</button>' : '');
    if ($('mineGo')) $('mineGo').onclick = function () { openDrawer('pay'); };
    if ($('mineX')) $('mineX').onclick = function () { store('booking-id', null); state.mine = null; paintMine(); render(); };
    if (m.status === 'PENDING') {
      var tick = function () {
        var ms = msLeft(m);
        if (ms <= 0) { clearInterval(timers.mine); refreshMine(); loadBoard(); return; }
        $('mineCd').textContent = mmss(ms) + ' left';
      };
      tick(); timers.mine = setInterval(tick, 1000);
    }
  }

  // ---------- drawer ----------
  var lastFocus = null;
  function openDrawer(step) {
    lastFocus = document.activeElement;
    $('drawer').classList.remove('hide'); $('backdrop').classList.remove('hide'); document.body.classList.add('lock');
    showStep(step);
  }
  function closeDrawer() {
    $('drawer').classList.add('hide'); $('backdrop').classList.add('hide'); document.body.classList.remove('lock');
    clearInterval(timers.countdown);
    if (lastFocus && lastFocus.focus) lastFocus.focus();
    render();
  }
  function summaryHtml(s, date, time) {
    return '<div><span>Service</span><b>' + esc(s.name) + '</b></div>' +
      '<div><span>When</span><b>' + esc(API.fmtDate(date)) + ', ' + esc(time) + '</b></div>' +
      '<div><span>Price</span><b>' + API.money(s.price) + '</b></div>' +
      '<div><span>Deposit</span><b>' + API.money(s.deposit) + '</b></div>';
  }
  function showStep(step) {
    ['details', 'pay', 'done'].forEach(function (s) { $('step' + s[0].toUpperCase() + s.slice(1)).classList.toggle('hide', s !== step); });
    $('drawerTitle').textContent = { details: 'Request this time', pay: 'Send your deposit', done: 'All set' }[step];
    $('busyNote').classList.toggle('hide', !(step === 'details' && state.pick && state.pick.busy));
    if (step === 'details') {
      $('summary').innerHTML = summaryHtml(API.service(state.pick.serviceId), state.pick.date, state.pick.time); $('summary').classList.remove('hide');
      $('detailsErr').textContent = '';
      setTimeout(function () { $('name').focus(); }, 50);
    }
    if (step === 'pay') showPay();
    if (step === 'done') { $('summary').classList.add('hide'); $('doneRef').textContent = state.mine.bookingId; }
  }

  function resetDrop() {
    $('proof').value = ''; $('drop').classList.remove('has');
    $('dropTitle').textContent = 'Upload your receipt'; $('dropHint').textContent = 'Tap to choose the GCash or BPI screenshot';
    $('dropIcon').innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4"/><path d="m6 10 6-6 6 6"/><path d="M4 20h16"/></svg>';
  }
  $('proof').addEventListener('change', function () {
    var f = $('proof').files[0]; if (!f) { resetDrop(); return; }
    $('drop').classList.add('has'); $('dropTitle').textContent = 'Receipt ready'; $('dropHint').textContent = f.name + ' · tap to change';
    var url = URL.createObjectURL(f), img = new Image();
    img.onload = function () { URL.revokeObjectURL(url); }; img.onerror = function () { URL.revokeObjectURL(url); };
    img.alt = ''; img.src = url; $('dropIcon').innerHTML = ''; $('dropIcon').appendChild(img);
    $('payErr').textContent = '';
  });

  function showPay() {
    var m = state.mine;
    $('summary').innerHTML = summaryHtml({ name: m.service, price: m.price, deposit: m.deposit }, m.date, m.time); $('summary').classList.remove('hide');
    $('dueAmount').textContent = API.money(m.deposit);
    $('balanceNote').textContent = m.price > m.deposit ? 'Balance of ' + API.money(m.price - m.deposit) + ' is paid on the day.' : '';
    $('payRef').textContent = m.bookingId; $('payErr').textContent = '';
    $('payMethods').innerHTML = CFG.PAYMENT_METHODS.map(function (p) {
      return '<div class="paym"><div><span class="paym-type">' + esc(p.type) + '</span><b class="paym-num">' + esc(p.number) + '</b>' +
        '<span class="muted">' + esc(p.accountName) + '</span></div>' +
        '<button type="button" class="btn ghost small" data-copy="' + esc(String(p.number).replace(/\s+/g, '')) + '">Copy number</button></div>';
    }).join('');
    if (CFG.QR_IMAGE) { $('qrImg').src = CFG.QR_IMAGE; $('qrBox').classList.remove('hide'); $('qrImg').onerror = function () { $('qrBox').classList.add('hide'); }; }
    $('sendProof').disabled = false; $('timerBox').classList.remove('over');
    clearInterval(timers.countdown);
    var tick = function () {
      var ms = msLeft(m);
      if (ms <= 0) {
        clearInterval(timers.countdown); $('countdown').textContent = '0:00'; $('timerBox').classList.add('over');
        $('payErr').textContent = 'This request has expired. Close this and pick a time again.'; $('sendProof').disabled = true;
        loadBoard(); return;
      }
      $('countdown').textContent = mmss(ms);
    };
    tick(); timers.countdown = setInterval(tick, 1000);
  }

  $('payMethods').addEventListener('click', async function (e) {
    var b = e.target.closest('[data-copy]'); if (!b) return;
    var ok = await API.copy(b.dataset.copy);
    b.textContent = ok ? 'Copied' : 'Copy number';
    setTimeout(function () { b.textContent = 'Copy number'; }, 2000);
  });

  $('stepDetails').onsubmit = async function (e) {
    e.preventDefault();
    var btn = $('reserveBtn'); btn.disabled = true; $('detailsErr').textContent = '';
    var token = newToken(); store('booking-attempt', token);
    var r = await API.call('reserve', { date: state.pick.date, time: state.pick.time, serviceId: state.pick.serviceId,
      name: $('name').value, mobile: $('mobile').value, token: token });
    if (r.network) { $('detailsErr').textContent = 'Connection problem. Checking whether your request went through...'; r = await recover(token); }
    btn.disabled = false;
    if (!r.ok) {
      if (!r.network) store('booking-attempt', null); // still offline: keep the token so the next page load can find the request
      $('detailsErr').textContent = r.error;
      if (r.full) await loadBoard();
      return;
    }
    store('booking-attempt', null); store('booking-id', r.bookingId); $('stepDetails').reset(); resetDrop();
    syncClock(r); state.mine = r; paintMine(); loadBoard();
    showStep(r.status === 'PENDING' ? 'pay' : 'done');
  };

  // Shrink screenshots in the browser so uploads stay small and fast on mobile data.
  function compress(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var max = 1400, k = Math.min(1, max / Math.max(img.width, img.height));
        var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.8).split(',')[1]);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('That file is not a readable image. Try a screenshot (JPG or PNG).')); };
      img.src = url;
    });
  }

  $('sendProof').onclick = async function () {
    var f = $('proof').files[0]; $('payErr').textContent = '';
    if (!f) { $('payErr').textContent = 'Choose your receipt screenshot first.'; return; }
    if (f.size > 15 * 1024 * 1024) { $('payErr').textContent = 'That file is over 15 MB. Please send a screenshot instead.'; return; }
    var btn = $('sendProof'); btn.disabled = true; btn.textContent = 'Uploading...';
    try {
      var data = await compress(f);
      var r = await API.call('proof', { bookingId: state.mine.bookingId, mime: 'image/jpeg', data: data });
      if (r.network) throw new Error('Connection problem. Your request is safe, tap Submit receipt again.');
      if (!r.ok) throw new Error(r.error);
      state.mine = r; resetDrop(); clearInterval(timers.countdown);
      paintMine(); await loadBoard(); showStep('done');
    } catch (err) { $('payErr').textContent = err.message; }
    btn.disabled = false; btn.textContent = 'Submit receipt';
  };

  $('drawerClose').onclick = closeDrawer;
  $('backdrop').onclick = closeDrawer;
  $('doneBtn').onclick = closeDrawer;
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('drawer').classList.contains('hide')) closeDrawer(); });

  function startPolling() {
    clearInterval(timers.poll);
    timers.poll = setInterval(function () {
      if (document.hidden) return;
      loadBoard();
      if (activeMine()) refreshMine();
    }, 20000);
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { loadBoard(); refreshMine(); } });

  (async function init() {
    renderStatic(); render();
    await loadBoard();
    var token = stored('booking-attempt');
    if (!stored('booking-id') && token) { // a request whose response never arrived: find it on the server
      var r = await recover(token);
      if (r.ok) store('booking-id', r.bookingId);
      if (!r.network) store('booking-attempt', null);
    }
    await refreshMine();
    startPolling();
  })();
})();
