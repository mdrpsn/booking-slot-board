// End-to-end test of the offline demo over local HTTP, at phone (390x844) and desktop (1280x800).
// Usage: npm test   (or BASE_URL=https://your-site npm test to check a deployed copy; needs `npm install`;
// uses Playwright's bundled Chromium, or set CHROME=/path/to/chrome)
const path = require('path');
const { chromium } = require('playwright');
const { start } = require('./serve');

const PORT = Number(process.env.PORT) || 8765;
const REMOTE = process.env.BASE_URL ? process.env.BASE_URL.replace(/\/$/, '') : '';
const BASE = REMOTE || 'http://127.0.0.1:' + PORT;
const SHOTS = path.join(__dirname, '..', 'docs', 'screenshots');
let failures = 0;
const shot = (p, name, opts) => (REMOTE ? null : p.screenshot(Object.assign({ path: path.join(SHOTS, name) }, opts || {}))); // only local runs refresh README images
const assert = (cond, msg) => { if (cond) console.log('  ok    ' + msg); else { failures++; console.log('  FAIL  ' + msg); } };

async function receiptImage(browser) { // a realistic-looking test receipt, rendered to PNG
  const p = await browser.newPage({ viewport: { width: 360, height: 560 } });
  await p.setContent('<body style="margin:0;font:16px Arial;background:#eef2f8"><div style="margin:20px;background:#fff;border-radius:14px;padding:24px;height:470px">' +
    '<div style="background:#1f5fbf;color:#fff;padding:14px;border-radius:10px;text-align:center;font-weight:700">Test transfer</div>' +
    '<p style="text-align:center;font-size:30px;font-weight:700">PHP 300.00</p><p>To: Solana Studio</p><p>Ref: TEST-0001</p>' +
    '<p style="color:#999;text-align:center;margin-top:120px">PLAYWRIGHT TEST IMAGE</p></div></body>');
  const buf = await p.screenshot(); await p.close(); return buf;
}

async function overflow(page) {
  return page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
}

async function run(browser, label, viewport, mobile, receipt) {
  console.log('\n== ' + label + ' ' + viewport.width + 'x' + viewport.height + ' ==');
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  const errors = [];
  const watch = (p) => {
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    p.on('dialog', (d) => d.accept());
  };
  ctx.on('page', watch);
  const page = await ctx.newPage();
  const clip = () => page.evaluate(() => navigator.clipboard.readText());
  const api = (action, payload) => page.evaluate(([a, p]) => BookingAPI.call(a, p), [action, payload || {}]);

  // ---- public page loads with seeded demo data
  await page.goto(BASE + '/');
  await page.waitForSelector('.slot .time');
  await page.evaluate(() => document.fonts.ready);
  const board0 = await api('board');
  assert(board0.capacity === 2 && board0.busy.filter((x) => x.a).length === 4 && board0.busy.filter((x) => !x.a).length === 1,
    'demo seeded: capacity 2, 4 approved + 1 pending (' + JSON.stringify(board0.busy.map((x) => x.a)) + ')');
  assert(await page.locator('.day').count() === 7, '7-day date strip rendered');
  assert(await page.locator('.svc').count() === 3, '3 services rendered with price and deposit');
  const fonts = await page.evaluate(() => [document.fonts.check('500 20px Fraunces'), document.fonts.check('600 15px "Plus Jakarta Sans"')]);
  assert(fonts[0] && fonts[1], 'Fraunces + Plus Jakarta Sans loaded');
  const orphans = await page.evaluate(() => [...document.querySelectorAll('.times')].filter((g) => {
    const cols = getComputedStyle(g).gridTemplateColumns.split(' ').length, n = g.children.length;
    return n > 1 && n % cols === 1;
  }).length);
  assert(orphans === 0, 'no time group leaves a single tile on its last row');
  await shot(page, mobile ? 'mobile-board.png' : 'desktop-board.png');
  let o = await overflow(page);
  assert(o.sw <= o.cw, 'no horizontal overflow on booking page (scrollWidth ' + o.sw + ' <= clientWidth ' + o.cw + ')');

  // ---- tomorrow at opening time: one approved booking already there, so 1 of 2 spots left
  const pick = await page.evaluate(() => ({ date: BookingAPI.days()[1], time: BookingAPI.fmtTime(BookingAPI.toMinutes(BookingAPI.cfg.OPEN_HOURS.start)) }));
  const key = pick.date + '|' + pick.time, slotSel = '.slot[data-key="' + key + '"]';
  await page.click('.svc[data-id="gel"]');
  await page.click('.day[data-date="' + pick.date + '"]');
  assert((await page.textContent(slotSel)).includes('1 left'), pick.time + ' tomorrow shows "1 left" (1 of 2 spots approved)');
  const plain = await page.locator('.slot.available:not(:has(.tag))').count();
  assert(plain > 0, 'open times show no status label (' + plain + ' plain tiles)');
  if (mobile) { await page.locator('#slots').scrollIntoViewIfNeeded(); await shot(page, 'mobile-times.png'); }
  await page.click(slotSel);
  await page.waitForSelector('#drawer:not(.hide) #stepDetails:not(.hide)');
  assert((await page.textContent('#summary')).includes('PHP 300'), 'drawer shows the PHP 300 deposit for the gel service');
  await page.fill('#name', 'Maria Clara Santos');
  await page.fill('#mobile', '0917 555 0199');
  await page.click('#reserveBtn');
  await page.waitForSelector('#stepPay:not(.hide)');
  const cd = (await page.textContent('#countdown')).trim();
  assert(/^1[45]:\d\d$/.test(cd), '15-minute deposit timer running: ' + cd);
  const ref = (await page.textContent('#payRef')).trim();
  await page.locator('[data-copy]').first().click();
  assert((await clip()) === '09175550142', 'Copy Number puts the GCash number on the clipboard');
  assert((await page.locator('[data-copy]').first().textContent()) === 'Copied', 'Copy button confirms with "Copied"');
  await page.setInputFiles('#proof', { name: 'receipt.png', mimeType: 'image/png', buffer: receipt });
  assert((await page.textContent('#dropTitle')) === 'Receipt ready' && await page.locator('#dropIcon img').count() === 1, 'upload dropzone shows the chosen receipt');
  o = await overflow(page);
  assert(o.sw <= o.cw, 'no horizontal overflow with the sheet open (' + o.sw + ' <= ' + o.cw + ')');
  if (mobile) { await page.waitForTimeout(250); await shot(page, 'mobile-drawer.png'); }
  await page.click('#sendProof');
  await page.waitForSelector('#stepDone:not(.hide)');
  await page.click('#doneBtn');
  await page.waitForSelector(slotSel + '.yours');
  assert((await page.textContent(slotSel)).includes('Your request'), 'own time shows "Your request" after the receipt is sent');
  await page.waitForFunction(() => document.getElementById('myBooking').textContent.includes('Pending review'), null, { timeout: 5000 }).catch(() => {});
  assert((await page.textContent('#myBooking')).includes('Pending review'), 'booking ticket says Pending review');

  // ---- another visitor sees the time as Requested but can still request it.
  // Offline demo data lives in each browser's localStorage, so copy it over to act like one shared backend.
  const visitor = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
  const vp = await visitor.newPage(); watch(vp);
  const syncVisitor = async () => {
    const store = await page.evaluate(() => localStorage.getItem('booking-demo-v2'));
    await vp.goto(BASE + '/'); await vp.evaluate((v) => localStorage.setItem('booking-demo-v2', v), store);
    await vp.reload(); await vp.waitForSelector('.slot .time');
  };
  await syncVisitor();
  await vp.click('.svc[data-id="gel"]'); await vp.click('.day[data-date="' + pick.date + '"]');
  assert((await vp.textContent(slotSel)).includes('Requested') && !(await vp.locator(slotSel).isDisabled()), 'other visitors see "Requested" and can still request it');

  // ---- admin: PIN gate, receipt preview, approve, copy confirmation
  const admin = await ctx.newPage();
  await admin.goto(BASE + '/admin.html');
  await admin.fill('#pin', '0000'); await admin.click('#loginBtn');
  await admin.waitForFunction(() => document.getElementById('loginErr').textContent.length > 0);
  assert((await admin.textContent('#loginErr')).includes('Wrong PIN'), 'wrong PIN refused');
  await admin.fill('#pin', '1234'); await admin.click('#loginBtn');
  await admin.waitForSelector('#panel:not(.hide)');
  const cardSel = '.bk[data-booking="' + ref + '"]';
  assert(await admin.locator(cardSel).count() === 1 && (await admin.textContent(cardSel)).includes('Maria Clara Santos'), 'new booking listed under Pending with name');
  assert((await admin.textContent(cardSel)).includes(pick.time + ' to '), 'admin card shows the time range');
  assert(await admin.locator('.date-h').count() >= 1, 'bookings grouped under date headings');
  await admin.waitForSelector(cardSel + ' .bk-thumb img');
  await admin.click(cardSel + ' .bk-thumb');
  await admin.waitForSelector('#viewer:not(.hide)');
  const nat = await admin.evaluate(() => { const i = document.getElementById('viewerImg'); return i.complete ? i.naturalWidth : -1; });
  assert(nat > 0, 'receipt preview opens with the uploaded image (width ' + nat + 'px)');
  if (mobile) await shot(admin, 'mobile-receipt.png');
  await admin.click('#viewerClose');
  if (mobile) await shot(admin, 'mobile-admin.png');
  o = await overflow(admin);
  assert(o.sw <= o.cw, 'no horizontal overflow on admin (' + o.sw + ' <= ' + o.cw + ')');

  await admin.click(cardSel + ' button[data-a="approve"]');
  await admin.waitForFunction(() => document.getElementById('notice').textContent.startsWith('Approved'));
  await admin.click('[data-tab="approved"]');
  await admin.click(cardSel + ' button[data-a="copy"]');
  const longDate = await admin.evaluate((d) => BookingAPI.fmtDate(d, 'long'), pick.date);
  const expected = 'Hi Maria, your booking at Solana Studio on ' + longDate + ' at ' + pick.time + ' for Gel Manicure and Pedicure is confirmed. Deposit received. See you then!';
  const copied = await admin.evaluate(() => navigator.clipboard.readText());
  assert(copied === expected, 'Copy Confirmed Message: "' + copied + '"');
  if (!mobile) { await admin.evaluate(() => window.scrollTo(0, 0)); await admin.waitForTimeout(100); await shot(admin, 'desktop-admin.png'); }

  // ---- public grid: the time is now Full (2 of 2 approved), zero PII anywhere
  await page.bringToFront();
  await page.reload();
  await page.waitForSelector('.slot .time');
  await page.click('.svc[data-id="gel"]'); await page.click('.day[data-date="' + pick.date + '"]');
  await page.waitForSelector(slotSel + '.full');
  assert((await page.textContent(slotSel)).includes('Full') && await page.locator(slotSel).isDisabled(), 'time shows Full once capacity is approved, and cannot be tapped');
  await page.waitForFunction(() => document.getElementById('myBooking').textContent.includes('Confirmed'), null, { timeout: 5000 }).catch(() => {});
  assert((await page.textContent('#myBooking')).includes('Confirmed'), 'booking ticket now says Confirmed');
  await syncVisitor();
  await vp.click('.svc[data-id="gel"]'); await vp.click('.day[data-date="' + pick.date + '"]');
  assert((await vp.textContent(slotSel)).includes('Full'), 'other visitors see the time as Full too');
  const PII = ['Maria', 'Santos', '0917 555 0199', '09175550199', 'Andrea', 'Villanueva', 'Bea ', '09175550115', 'data:image/jpeg', ';base64,'];
  for (const [who, p] of [['customer page', page], ['new visitor', vp]]) {
    const html = await p.content();
    const boardJson = JSON.stringify(await p.evaluate(() => BookingAPI.call('board')));
    const leaks = PII.filter((s) => html.includes(s) || boardJson.includes(s));
    assert(leaks.length === 0, 'zero PII in ' + who + ' DOM and board data' + (leaks.length ? ': ' + leaks.join(', ') : ''));
  }
  await visitor.close();

  // ---- capacity rules through the API (same rules as Code.gs)
  const cap = await page.evaluate(async ([date, fullTime]) => {
    const A = BookingAPI, call = A.call, pin = '1234';
    const open = A.toMinutes(A.cfg.OPEN_HOURS.start), t2 = A.fmtTime(open + 120);
    const r = (name, mobile, time, token) => call('reserve', { date, time, serviceId: 'gel', name, mobile, token });
    const fullTry = await r('Late One', '09170000001', fullTime, 'TF');
    const a = await r('Cap A', '09170000002', t2, 'TA'), b = await r('Cap B', '09170000003', t2, 'TB'), c = await r('Cap C', '09170000004', t2, 'TC');
    const again = await r('Cap A', '09170000002', t2, 'TA');
    const okA = await call('approve', { pin, bookingId: a.bookingId }), okB = await call('approve', { pin, bookingId: b.bookingId });
    const noC = await call('approve', { pin, bookingId: c.bookingId });
    const offGrid = await r('X Y', '09170000005', A.fmtTime(open + 10), 'TX');
    const late = await r('X Y', '09170000006', A.cfg.OPEN_HOURS.end, 'TY');
    // expire a fresh request by moving its expiry into the past
    const d = await r('Cap D', '09170000007', A.fmtTime(open + 300), 'TD');
    const s = JSON.parse(localStorage.getItem('booking-demo-v2'));
    s.bookings.find((x) => x.id === d.bookingId).expiresAt = new Date(Date.now() - 1000).toISOString();
    localStorage.setItem('booking-demo-v2', JSON.stringify(s));
    const after = (await call('board')).busy.filter((x) => x.d === date && x.s === open + 300).length;
    return { fullTry: fullTry.error, pendingOk: a.ok && b.ok && c.ok, sameId: again.bookingId === a.bookingId, okA: okA.ok, okB: okB.ok, noC: noC.error,
      offGrid: offGrid.error, late: late.error, after, cId: c.bookingId };
  }, [pick.date, pick.time]);
  assert(/fully booked/.test(cap.fullTry || ''), 'a Full time cannot be requested: ' + cap.fullTry);
  assert(cap.pendingOk, '3 customers can request the same time (pending requests never block)');
  assert(cap.sameId, 'retrying a request with the same token returns the same booking (no duplicate)');
  assert(cap.okA && cap.okB && /^Full: 2 approved/.test(cap.noC || ''), 'approve stops at capacity 2: ' + cap.noC);
  assert(/not offered/.test(cap.offGrid || '') && /not offered/.test(cap.late || ''), 'off-step and after-hours times are refused');
  assert(cap.after === 0, 'a request with no receipt expires after 15 minutes');
  await admin.bringToFront();
  await admin.click('#refresh');
  await admin.click('[data-tab="pending"]');
  await admin.waitForSelector('.bk[data-booking="' + cap.cId + '"] .bk-warn.full', { timeout: 5000 }).catch(() => {});
  assert(await admin.locator('.bk[data-booking="' + cap.cId + '"] .bk-warn.full').count() === 1, 'admin flags the over-capacity request as Full');

  // ---- reject the seeded pending booking: it leaves the board and moves to Rejected
  const seeded = admin.locator('.bk', { hasText: 'Andrea Villanueva' });
  const seededId = await seeded.getAttribute('data-booking');
  await seeded.locator('button[data-a="reject"]').click();
  await admin.waitForFunction(() => document.getElementById('notice').textContent.startsWith('Rejected'));
  await admin.click('[data-tab="rejected"]');
  await admin.waitForSelector('.bk[data-booking="' + seededId + '"]', { timeout: 5000 }).catch(() => {});
  assert(await admin.locator('.bk[data-booking="' + seededId + '"]').count() === 1, 'rejected booking moves to the Rejected tab');
  const pendLeft = (await api('board')).busy.filter((x) => !x.a).length;
  assert(pendLeft === 1, 'rejected request no longer counts on the public board (pending left: ' + pendLeft + ', the capacity test request)');

  // ---- reset demo data
  if (!mobile) {
    await admin.click('#resetDemo');
    await admin.waitForFunction(() => document.getElementById('notice').textContent.startsWith('Demo data reset'));
    const r = await api('board');
    assert(r.busy.filter((x) => x.a).length === 4 && r.busy.filter((x) => !x.a).length === 1, 'Reset Demo Data restores the sample bookings');
  }

  assert(errors.length === 0, 'zero console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await ctx.close();
}

(async () => {
  const server = REMOTE ? null : await start(PORT);
  console.log('Testing ' + BASE);
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  try {
    const receipt = await receiptImage(browser);
    await run(browser, 'mobile', { width: 390, height: 844 }, true, receipt);
    await run(browser, 'desktop', { width: 1280, height: 800 }, false, receipt);
  } catch (e) {
    failures++; console.log('  FAIL  crashed: ' + (e && e.stack || e));
  } finally {
    await browser.close(); if (server) server.close();
  }
  console.log('\n' + (failures ? failures + ' check(s) FAILED' : 'All checks passed'));
  process.exit(failures ? 1 : 0);
})();
