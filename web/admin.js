// Owner admin: PIN gate, bookings grouped by date and time, receipt preview, approve/reject, copy confirmation.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var API = window.BookingAPI, CFG = API.cfg, esc = API.esc;
  var pin = '', tab = 'pending', data = null, receipts = {}, noticeTimer = null;
  try { pin = sessionStorage.getItem('booking-pin') || ''; } catch (e) { pin = ''; }

  $('bizName').textContent = CFG.BUSINESS.name + ' admin';
  $('bizMark').innerHTML = CFG.LOGO_URL ? '<img src="' + esc(CFG.LOGO_URL) + '" alt="">' : esc((CFG.BUSINESS.name || '?').trim()[0].toUpperCase());
  $('bizMeta').textContent = 'Bookings and deposits \u00b7 ' + API.capacity() + ' at a time';
  document.querySelector('meta[name="theme-color"]').setAttribute('content', API.theme.brand);
  document.title = CFG.BUSINESS.name + ' admin';
  if (API.offline) { $('pinHint').textContent = 'Offline demo PIN: ' + (CFG.DEMO_PIN || '1234'); $('resetDemo').classList.remove('hide'); }

  // Status banner for slow actions (Apps Script takes a few seconds). 'busy' stays until replaced, others hide after 6s.
  function notify(text, kind) {
    var n = $('notice'); clearTimeout(noticeTimer);
    n.textContent = text; n.className = 'notice ' + kind;
    if (kind !== 'busy') noticeTimer = setTimeout(function () { n.className = 'notice hide'; }, 6000);
  }
  function act(action, extra) { return API.call(action, Object.assign({ pin: pin }, extra || {})); }
  function startOf(b) { var m = Number(b.start); return isFinite(m) && b.start !== '' ? m : (API.toMinutes(b.time) || 0); }
  function byWhen(a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : startOf(a) - startOf(b); }
  function cap() { return (data && data.rules && Number(data.rules.capacity)) || API.capacity(); }
  function iv(b) { return { id: b.bookingId, d: b.date, s: startOf(b), m: Number(b.duration) || 60 }; }
  // Capacity picture for one pending booking: approved bookings and other open requests that overlap it.
  function overlap(b) {
    var me = iv(b), end = me.s + me.m;
    var approved = API.peak(data.bookings.filter(function (x) { return x.status === 'APPROVED'; }).map(iv), b.date, me.s, end, b.bookingId);
    var others = data.bookings.filter(function (x) { return x.bookingId !== b.bookingId && (x.status === 'PENDING' || x.status === 'SUBMITTED'); })
      .map(iv).filter(function (x) { return x.d === b.date && x.s < end && me.s < x.s + x.m; }).length;
    return { approved: approved, others: others };
  }

  async function load() {
    var r = await act('adminList');
    if (!r.ok) {
      if (r.network && data) { notify('Could not refresh. Check your connection and tap Refresh.', 'bad'); return; }
      $('login').classList.remove('hide'); $('panel').classList.add('hide');
      $('loginErr').textContent = pin ? r.error : '';
      try { sessionStorage.removeItem('booking-pin'); } catch (e) { /* ignore */ }
      return;
    }
    try { sessionStorage.setItem('booking-pin', pin); } catch (e) { /* ignore */ }
    data = r; $('login').classList.add('hide'); $('panel').classList.remove('hide');
    // Live mode: warn when config.js and the Sheet disagree about what can be booked.
    $('rulesCard').classList.toggle('hide', API.offline || JSON.stringify(r.rules) === JSON.stringify(API.rules()));
    render();
  }

  function confirmationText(b) {
    var first = String(b.name).trim().split(/\s+/)[0];
    return 'Hi ' + first + ', your booking at ' + CFG.BUSINESS.name + ' on ' + API.fmtDate(b.date, 'long') + ' at ' + b.time +
      ' for ' + b.service + ' is confirmed. Deposit received. See you then!';
  }

  function render() {
    var all = data.bookings.slice().sort(byWhen), t = API.today();
    var pending = all.filter(function (b) { return b.status === 'PENDING' || b.status === 'SUBMITTED'; });
    var approved = all.filter(function (b) { return b.status === 'APPROVED'; });
    var rejected = all.filter(function (b) { return b.status === 'REJECTED'; });
    var upcoming = approved.filter(function (b) { return b.date >= t; });
    var collected = approved.reduce(function (s, b) { return s + Number(b.deposit || 0); }, 0);
    $('stats').innerHTML = '<div><span>Needs review</span><b>' + pending.filter(function (b) { return b.status === 'SUBMITTED'; }).length + '</b></div>' +
      '<div><span>Upcoming booked</span><b>' + upcoming.length + '</b></div><div><span>Deposits</span><b>' + API.money(collected) + '</b></div>';
    $('cPending').textContent = pending.length; $('cApproved').textContent = approved.length; $('cRejected').textContent = rejected.length;
    document.querySelectorAll('[data-tab]').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === tab); });
    var list = { pending: pending, approved: approved, rejected: rejected, all: all }[tab];
    if (!list.length) { $('list').innerHTML = '<div class="card muted">Nothing here yet.</div>'; return; }
    var html = '', lastDate = '';
    list.forEach(function (b) {
      if (b.date !== lastDate) { lastDate = b.date; html += '<div class="date-h">' + esc(API.fmtDate(b.date, 'long')) + (b.date === t ? ' (today)' : '') + '</div>'; }
      html += card(b);
    });
    $('list').innerHTML = html;
    // Pending receipts load as thumbnails right away; other tabs load on tap.
    if (tab === 'pending') list.forEach(function (b) { if (b.hasProof) thumb(b.bookingId); });
  }

  function card(b) {
    var label = { PENDING: ['hold', 'Awaiting receipt'], SUBMITTED: ['hold', 'Needs review'], APPROVED: ['ok', 'Approved'], REJECTED: ['off', 'Rejected'] }[b.status] || ['off', b.status];
    var end = API.fmtTime(startOf(b) + (Number(b.duration) || 0)), warn = '';
    if (b.status === 'PENDING' || b.status === 'SUBMITTED') {
      var o = overlap(b), c = cap();
      if (o.approved >= c) warn = '<div class="bk-warn full">Full: ' + o.approved + ' of ' + c + ' spots already approved at this time. Approving is blocked.</div>';
      else if (o.others) warn = '<div class="bk-warn">' + o.others + ' other request' + (o.others === 1 ? '' : 's') + ' overlap this time. ' + (c - o.approved) + ' of ' + c + ' spots still free.</div>';
    }
    var extra = b.status === 'PENDING' ? ' &middot; expires ' + new Date(b.expiresAt).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit', timeZone: CFG.BUSINESS.timezone }) : '';
    var btns = '';
    if (b.status === 'PENDING' || b.status === 'SUBMITTED') {
      btns += '<button class="btn small ok" data-a="approve" data-id="' + esc(b.bookingId) + '">Approve</button>' +
        '<button class="btn small bad" data-a="reject" data-id="' + esc(b.bookingId) + '">Reject</button>';
    }
    if (b.status === 'APPROVED') btns += '<button class="btn small" data-a="copy" data-id="' + esc(b.bookingId) + '">Copy Confirmed Message</button>';
    var tel = String(b.mobile).replace(/[^\d+]/g, '');
    return '<div class="bk" data-booking="' + esc(b.bookingId) + '">' +
      '<div><span class="bk-time">' + esc(b.time) + ' to ' + esc(end) + '</span> <span class="status ' + label[0] + '">' + label[1] + '</span></div>' +
      '<div class="bk-who"><b>' + esc(b.name) + '</b> &middot; <a href="tel:' + esc(tel) + '">' + esc(b.mobile) + '</a></div>' +
      '<div class="muted small bk-who">' + esc(b.service) + ' &middot; deposit ' + API.money(b.deposit) + extra + '</div>' +
      (b.hasProof ? '<button class="bk-thumb" data-a="receipt" data-id="' + esc(b.bookingId) + '" aria-label="View receipt for ' + esc(b.name) + '">View receipt</button>'
        : '<div class="bk-thumb" aria-label="No receipt yet">No receipt</div>') +
      warn + (btns ? '<div class="bk-actions">' + btns + '</div>' : '') + '</div>';
  }

  async function getReceipt(id) {
    if (receipts[id]) return receipts[id];
    var r = await act('adminReceipt', { bookingId: id });
    if (!r.ok) throw new Error(r.error);
    receipts[id] = r; return r;
  }
  async function thumb(id) {
    try {
      var r = await getReceipt(id), el = document.querySelector('.bk-thumb[data-id="' + id + '"]');
      if (el) el.innerHTML = '<img src="' + esc(r.src) + '" alt="">';
    } catch (e) { /* the button still opens the viewer, which shows the error */ }
  }
  async function view(id) {
    notify('Loading receipt...', 'busy');
    try {
      var r = await getReceipt(id);
      $('viewerImg').src = r.src; $('viewer').classList.remove('hide');
      $('viewerDrive').classList.toggle('hide', !r.link); if (r.link) $('viewerDrive').href = r.link;
      $('notice').className = 'notice hide';
    } catch (e) { notify(e.message, 'bad'); }
  }
  $('viewerClose').onclick = function () { $('viewer').classList.add('hide'); $('viewerImg').removeAttribute('src'); };
  $('viewer').addEventListener('click', function (e) { if (e.target === $('viewer')) $('viewerClose').click(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('viewer').classList.contains('hide')) $('viewerClose').click(); });

  $('list').addEventListener('click', async function (e) {
    var b = e.target.closest('[data-a]'); if (!b) return;
    var a = b.dataset.a, bk = data.bookings.filter(function (x) { return x.bookingId === b.dataset.id; })[0];
    if (!bk) return;
    if (a === 'receipt') { view(bk.bookingId); return; }
    if (a === 'copy') {
      var ok = await API.copy(confirmationText(bk));
      b.textContent = ok ? 'Copied' : 'Copy Confirmed Message';
      setTimeout(function () { b.textContent = 'Copy Confirmed Message'; }, 2500);
      return;
    }
    if (a === 'approve' && bk.status === 'PENDING' && !confirm('No receipt uploaded yet. Approve anyway?')) return;
    if (a === 'reject' && !confirm('Reject this booking and free ' + bk.time + ' on ' + API.fmtDate(bk.date) + '?')) return;
    var msg = { approve: ['Approving...', 'Approved. Booking confirmed.'], reject: ['Rejecting...', 'Rejected. Its spot is free again.'] }[a];
    document.querySelectorAll('#list button[data-a="approve"], #list button[data-a="reject"]').forEach(function (x) { x.disabled = true; });
    notify(msg[0], 'busy');
    var r = await act(a, { bookingId: bk.bookingId });
    await load(); // report the result only once the list on screen reflects it
    notify(r.ok ? msg[1] : r.error, r.ok ? 'ok' : 'bad');
  });

  document.querySelectorAll('[data-tab]').forEach(function (b) { b.onclick = function () { tab = b.dataset.tab; render(); }; });
  $('refresh').onclick = function () { notify('Refreshing...', 'busy'); load().then(function () { if ($('notice').classList.contains('busy')) $('notice').className = 'notice hide'; }); };
  $('loginBtn').onclick = function () { pin = $('pin').value.trim(); $('loginErr').textContent = ''; load(); };
  $('pin').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('loginBtn').click(); });
  $('syncBtn').onclick = async function () {
    $('syncBtn').disabled = true; notify('Syncing booking rules...', 'busy');
    var r = await act('saveRules', { rules: API.rules() });
    $('syncBtn').disabled = false; notify(r.ok ? 'Booking rules synced.' : r.error, r.ok ? 'ok' : 'bad'); await load();
  };
  $('resetDemo').onclick = async function () {
    if (!confirm('Reset the demo to its sample bookings? Your test bookings will be removed.')) return;
    var r = await act('resetDemo'); receipts = {};
    notify(r.ok ? 'Demo data reset.' : r.error, r.ok ? 'ok' : 'bad'); await load();
  };
  // Quiet refresh every 30s so new receipts show up while the page sits open.
  setInterval(function () {
    if (document.hidden || !data || !$('viewer').classList.contains('hide') || $('notice').classList.contains('busy')) return;
    load();
  }, 30000);
  if (pin) load();
})();
