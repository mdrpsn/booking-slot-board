// Customer booking page: service -> date -> time slot -> hold -> deposit receipt.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var API = window.BookingAPI, CFG = API.cfg, esc = API.esc;
  var state = { serviceId: (CFG.SERVICES[0] || {}).id, date: API.today(), slots: null, mine: null, pick: null, skew: 0 };
  var timers = { countdown: null, poll: null, mine: null, retry: null };

  // ---------- small helpers ----------
  function store(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) { /* private mode: page still works, just forgets on reload */ } }
  function stored(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function mmss(ms) { var s = Math.max(0, Math.floor(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function msLeft(b) { return Date.parse(b.expiresAt) - (Date.now() + state.skew); }
  function syncClock(r) { if (r && r.now) state.skew = Date.parse(r.now) - Date.now(); }
  // Each reserve carries a random token, so a lost response can be recovered instead of leaving a hold the customer can't reach.
  function newToken() { var a = new Uint8Array(10); crypto.getRandomValues(a); return 'T' + Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }

  async function recover(token) {
    for (var i = 0; i < 3; i++) {
      var r = await API.call('resume', { token: token });
      if (r.ok) return r;
      if (r.notFound) return { ok: false, error: 'Your hold did not go through. Please try again.' };
      await new Promise(function (done) { setTimeout(done, 2000); });
    }
    return { ok: false, network: true, error: 'Still no connection. Reload this page once you are online and we will find your booking.' };
  }

  // ---------- header + services ----------
  function renderStatic() {
    var B = CFG.BUSINESS;
    document.title = 'Book at ' + B.name;
    $('bizName').textContent = B.name; $('bizSub').textContent = B.subtitle || '';
    $('bizMark').textContent = (B.name || '?').trim()[0].toUpperCase();
    $('supportLink').textContent = CFG.SUPPORT.label; $('supportLink').href = CFG.SUPPORT.url;
    if (API.offline) $('demoNote').classList.remove('hide');
    $('services').innerHTML = CFG.SERVICES.map(function (s) {
      return '<button type="button" class="svc" role="radio" data-id="' + esc(s.id) + '">' +
        '<span class="svc-name">' + esc(s.name) + '</span>' +
        '<span class="svc-meta">' + s.duration + ' min &middot; ' + API.money(s.price) + '</span>' +
        '<span class="svc-dep">Deposit ' + API.money(s.deposit) + '</span></button>';
    }).join('');
    paintServices();
  }
  function paintServices() {
    document.querySelectorAll('.svc').forEach(function (b) {
      var on = b.dataset.id === state.serviceId; b.classList.toggle('on', on); b.setAttribute('aria-checked', on);
    });
  }
  $('services').addEventListener('click', function (e) {
    var b = e.target.closest('.svc'); if (!b) return; state.serviceId = b.dataset.id; paintServices();
  });

  // ---------- board ----------
  function slotState(date, time) {
    var st = state.slots ? state.slots[API.key(date, time)] : null;
    if (st === 'BOOKED') return ['booked', 'Booked'];
    if (st === 'REVIEW') return ['hold', 'Pending'];
    if (st === 'HOLD') return ['hold', 'On Hold (15m)'];
    if (API.isPast(date, time)) return ['closed', 'Closed'];
    return ['available', 'Available'];
  }
  function openCount(date) { return CFG.TIME_SLOTS.filter(function (t) { return slotState(date, t)[0] === 'available'; }).length; }

  function render() {
    var days = API.days();
    if (days.indexOf(state.date) < 0) state.date = days[0];
    var t = API.today();
    $('strip').innerHTML = days.map(function (d) {
      var p = API.fmtDate(d, 'parts'), n = state.slots ? openCount(d) : null, on = d === state.date;
      return '<button type="button" class="day' + (on ? ' on' : '') + (n === 0 ? ' full' : '') + '" role="radio" aria-checked="' + on + '" data-date="' + d + '">' +
        '<span class="dow">' + (d === t ? 'Today' : p.dow) + '</span><span class="dnum">' + p.day + '</span><span class="mon">' + p.mon + '</span>' +
        '<span class="open">' + (n === null ? '&nbsp;' : n === 0 ? 'Full' : n + ' open') + '</span></button>';
    }).join('');
    $('dateLabel').textContent = API.fmtDate(state.date);
    var mineKey = state.mine && (state.mine.status === 'PENDING' || state.mine.status === 'SUBMITTED') ? API.key(state.mine.date, state.mine.time) : null;
    $('slots').innerHTML = !state.slots ? '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>'
      : CFG.TIME_SLOTS.map(function (time) {
        var s = slotState(state.date, time), k = API.key(state.date, time), yours = k === mineKey;
        var enabled = s[0] === 'available' || (yours && state.mine.status === 'PENDING');
        return '<button type="button" class="slot ' + s[0] + (yours ? ' yours' : '') + '" data-key="' + esc(k) + '" data-time="' + esc(time) + '"' +
          (enabled ? '' : ' disabled') + ' aria-label="' + esc(time + ', ' + s[1]) + '">' +
          '<span class="time">' + esc(time) + '</span><span class="pill ' + s[0] + '">' + (yours && state.mine.status === 'PENDING' ? 'Your hold' : s[1]) + '</span></button>';
      }).join('');
    $('boardMsg').textContent = state.slots && openCount(state.date) === 0 ? 'No open times on this date. Try another day.' : '';
  }

  async function loadBoard() {
    var r = await API.call('board');
    if (!r.ok) {
      // A failed refresh keeps what is on screen; only a failed first load shows a message, and it retries.
      if (!state.slots) {
        $('boardMsg').textContent = r.network ? 'Slow connection, still loading the schedule...' : r.error;
        clearTimeout(timers.retry); timers.retry = setTimeout(loadBoard, 4000);
      }
      return;
    }
    state.slots = r.slots || {}; render();
  }

  $('strip').addEventListener('click', function (e) {
    var b = e.target.closest('.day'); if (!b) return; state.date = b.dataset.date; render();
  });
  $('slots').addEventListener('click', function (e) {
    var b = e.target.closest('.slot'); if (!b || b.disabled) return;
    if (b.classList.contains('yours') && state.mine && state.mine.status === 'PENDING') { openDrawer('pay'); return; }
    state.pick = { date: state.date, time: b.dataset.time, serviceId: state.serviceId };
    openDrawer('details');
  });

  // ---------- your booking banner ----------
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
      el.innerHTML = '<div class="head-row"><b>Your earlier hold has ended</b><button class="x" id="mineX" aria-label="Dismiss">&times;</button></div>' +
        '<p class="muted small">It expired before a receipt was sent. Pick a new slot below.</p>';
      $('mineX').onclick = function () { state.mine = null; paintMine(); }; return;
    }
    var label = { PENDING: ['hold', 'On hold'], SUBMITTED: ['hold', 'Pending review'], APPROVED: ['booked', 'Confirmed'], REJECTED: ['closed', 'Not approved'] }[m.status] || ['closed', m.status];
    var note = { PENDING: 'Send the deposit and upload your receipt before the hold ends.', SUBMITTED: 'We are checking your deposit. This page updates by itself.',
      APPROVED: 'Deposit received. See you then!', REJECTED: 'We could not verify the deposit. Please message us.' }[m.status] || '';
    el.innerHTML = '<div class="head-row"><b>Your booking</b><span class="pill ' + label[0] + '">' + label[1] + '</span></div>' +
      '<div class="mine-line">' + esc(m.service) + '</div><div class="mine-line"><b>' + esc(API.fmtDate(m.date)) + ' at ' + esc(m.time) + '</b></div>' +
      '<p class="muted small" id="mineNote">' + note + '</p>' +
      (m.status === 'PENDING' ? '<button type="button" class="btn block" id="mineGo">Continue to payment</button>' : '') +
      (m.status === 'APPROVED' || m.status === 'REJECTED' ? '<button type="button" class="btn ghost small" id="mineX">Dismiss</button>' : '');
    if ($('mineGo')) $('mineGo').onclick = function () { openDrawer('pay'); };
    if ($('mineX')) $('mineX').onclick = function () { store('booking-id', null); state.mine = null; paintMine(); render(); };
    if (m.status === 'PENDING') {
      var tick = function () {
        var ms = msLeft(m);
        if (ms <= 0) { clearInterval(timers.mine); refreshMine(); loadBoard(); return; }
        $('mineNote').textContent = mmss(ms) + ' left to send the deposit and upload your receipt.';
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
  function summaryHtml(svc, date, time) {
    return '<div><span class="muted small">Service</span><b>' + esc(svc.name) + '</b></div>' +
      '<div><span class="muted small">When</span><b>' + esc(API.fmtDate(date)) + ', ' + esc(time) + '</b></div>' +
      '<div><span class="muted small">Price</span><b>' + API.money(svc.price) + '</b></div>' +
      '<div><span class="muted small">Deposit</span><b>' + API.money(svc.deposit) + '</b></div>';
  }
  function showStep(step) {
    ['details', 'pay', 'done'].forEach(function (s) { $('step' + s[0].toUpperCase() + s.slice(1)).classList.toggle('hide', s !== step); });
    $('drawerTitle').textContent = { details: 'Reserve this slot', pay: 'Send your deposit', done: 'All set' }[step];
    if (step === 'details') {
      var svc = API.service(state.pick.serviceId);
      $('summary').innerHTML = summaryHtml(svc, state.pick.date, state.pick.time); $('summary').classList.remove('hide');
      $('detailsErr').textContent = ''; $('reserveBtn').textContent = 'Hold this slot for ' + (CFG.HOLD_MINUTES || 15) + ' minutes';
      setTimeout(function () { $('name').focus(); }, 50);
    }
    if (step === 'pay') showPay();
    if (step === 'done') { $('summary').classList.add('hide'); $('doneRef').textContent = state.mine.bookingId; }
  }

  function showPay() {
    var m = state.mine;
    $('summary').innerHTML = summaryHtml({ name: m.service, price: m.price, deposit: m.deposit }, m.date, m.time); $('summary').classList.remove('hide');
    $('dueAmount').textContent = API.money(m.deposit);
    $('balanceNote').textContent = m.price > m.deposit ? 'Balance of ' + API.money(m.price - m.deposit) + ' is paid at the studio.' : '';
    $('payRef').textContent = m.bookingId; $('payErr').textContent = '';
    $('payMethods').innerHTML = CFG.PAYMENT_METHODS.map(function (p) {
      return '<div class="paym"><div><span class="paym-type">' + esc(p.type) + '</span><b class="paym-num">' + esc(p.number) + '</b>' +
        '<span class="muted small">' + esc(p.accountName) + '</span></div>' +
        '<button type="button" class="btn ghost small" data-copy="' + esc(String(p.number).replace(/\s+/g, '')) + '">Copy number</button></div>';
    }).join('');
    if (CFG.QR_IMAGE) { $('qrImg').src = CFG.QR_IMAGE; $('qrBox').classList.remove('hide'); $('qrImg').onerror = function () { $('qrBox').classList.add('hide'); }; }
    $('sendProof').disabled = false; $('timerBox').classList.remove('over');
    clearInterval(timers.countdown);
    var tick = function () {
      var ms = msLeft(m);
      if (ms <= 0) {
        clearInterval(timers.countdown); $('countdown').textContent = '0:00'; $('timerBox').classList.add('over');
        $('payErr').textContent = 'This hold has ended. Close this and pick a slot again.'; $('sendProof').disabled = true;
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
    if (r.network) { $('detailsErr').textContent = 'Connection problem. Checking whether your hold went through...'; r = await recover(token); }
    btn.disabled = false;
    if (!r.ok) {
      if (!r.network) store('booking-attempt', null); // still offline: keep the token so the next page load can find the hold
      $('detailsErr').textContent = r.error;
      if (r.taken) await loadBoard();
      return;
    }
    store('booking-attempt', null); store('booking-id', r.bookingId); $('stepDetails').reset();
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
      if (r.network) throw new Error('Connection problem. Your hold is safe, tap Submit receipt again.');
      if (!r.ok) throw new Error(r.error);
      state.mine = r; $('proof').value = ''; clearInterval(timers.countdown);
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
      if (state.mine && (state.mine.status === 'PENDING' || state.mine.status === 'SUBMITTED')) refreshMine();
    }, 20000);
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { loadBoard(); refreshMine(); } });

  (async function init() {
    renderStatic(); render();
    await loadBoard();
    var token = stored('booking-attempt');
    if (!stored('booking-id') && token) { // a hold whose response never arrived: find it on the server
      var r = await recover(token);
      if (r.ok) store('booking-id', r.bookingId);
      if (!r.network) store('booking-attempt', null);
    }
    await refreshMine();
    startPolling();
  })();
})();
