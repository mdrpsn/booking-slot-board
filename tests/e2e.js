// End-to-end test of the offline demo over local HTTP, at phone (390x844) and desktop (1280x800).
// Usage: npm test   (or BASE_URL=https://your-site npm test to check a deployed copy; needs `npm install`; uses Playwright's bundled Chromium, or set CHROME=/path/to/chrome)
const path = require('path');
const { chromium } = require('playwright');
const { start } = require('./serve');

const PORT = Number(process.env.PORT) || 8765;
const REMOTE = process.env.BASE_URL ? process.env.BASE_URL.replace(/\/$/, '') : '';
const BASE = REMOTE || 'http://127.0.0.1:' + PORT;
const SHOTS = path.join(__dirname, '..', 'docs', 'screenshots');
let failures = 0;
const shot = (p, name) => (REMOTE ? null : p.screenshot({ path: path.join(SHOTS, name) })); // only local runs refresh README images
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
  const W = viewport.width;

  // ---- public board loads with seeded demo data
  await page.goto(BASE + '/');
  await page.waitForSelector('.slot .time');
  const board0 = await page.evaluate(() => BookingAPI.call('board'));
  const vals0 = Object.values(board0.slots);
  assert(vals0.filter((v) => v === 'BOOKED').length === 4 && vals0.filter((v) => v === 'REVIEW').length === 1, 'demo seeded with 4 booked + 1 pending review: ' + JSON.stringify(vals0));
  assert(await page.locator('.day').count() === 7, '7-day date strip rendered');
  assert(await page.locator('.svc').count() === 3, '3 services rendered with deposits');
  if (mobile) await shot(page, 'mobile-board.png');
  else await shot(page, 'desktop-board.png');
  let o = await overflow(page);
  assert(o.sw <= o.cw, 'no horizontal overflow on board (scrollWidth ' + o.sw + ' <= clientWidth ' + o.cw + ')');

  // ---- pick service, date with an open slot, and the first available time
  await page.click('.svc[data-id="gel"]');
  let key = null;
  for (let i = 0; i < 7 && !key; i++) {
    await page.locator('.day').nth(i).click();
    const free = page.locator('.slot.available').first();
    if (await free.count()) { key = await free.getAttribute('data-key'); await free.click(); }
  }
  assert(!!key, 'found and tapped an available slot: ' + key);
  const [date, time] = key.split('|');
  await page.waitForSelector('#drawer:not(.hide) #stepDetails:not(.hide)');
  assert((await page.textContent('#summary')).includes('PHP 300'), 'drawer shows the PHP 300 deposit for the gel service');
  await page.fill('#name', 'Maria Clara Santos');
  await page.fill('#mobile', '0917 555 0199');
  await page.click('#reserveBtn');
  await page.waitForSelector('#stepPay:not(.hide)');
  const cd = (await page.textContent('#countdown')).trim();
  assert(/^1[45]:\d\d$/.test(cd), '15-minute hold timer running: ' + cd);
  const ref = (await page.textContent('#payRef')).trim();
  await page.locator('[data-copy]').first().click();
  assert((await clip()) === '09175550142', 'Copy Number puts the GCash number on the clipboard');
  assert((await page.locator('[data-copy]').first().textContent()) === 'Copied', 'Copy button confirms with "Copied"');
  o = await overflow(page);
  assert(o.sw <= o.cw, 'no horizontal overflow with the drawer open (' + o.sw + ' <= ' + o.cw + ')');
  if (mobile) await shot(page, 'mobile-drawer.png');

  await page.setInputFiles('#proof', { name: 'receipt.png', mimeType: 'image/png', buffer: receipt });
  await page.click('#sendProof');
  await page.waitForSelector('#stepDone:not(.hide)');
  await page.click('#doneBtn');
  const slotSel = '.slot[data-key="' + key + '"]';
  await page.waitForSelector(slotSel + '.hold');
  const slotText = await page.textContent(slotSel);
  assert(/Pending/.test(slotText), 'slot flips to Pending / On Hold after submit: "' + slotText.trim() + '"');
  assert((await page.textContent('#myBooking')).includes('Pending review'), 'customer banner says Pending review');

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
  const longDate = await admin.evaluate((d) => BookingAPI.fmtDate(d, 'long'), date);
  const expected = 'Hi Maria, your booking at Solana Studio on ' + longDate + ' at ' + time + ' for Gel Manicure and Pedicure is confirmed. Deposit received. See you then!';
  const copied = await admin.evaluate(() => navigator.clipboard.readText());
  assert(copied === expected, 'Copy Confirmed Message: "' + copied + '"');
  if (!mobile) await shot(admin, 'desktop-admin.png');

  // ---- public grid shows Booked, zero PII
  await page.bringToFront();
  await page.reload();
  await page.waitForSelector('.slot .time');
  await page.click('.day[data-date="' + date + '"]');
  await page.waitForSelector(slotSel + '.booked');
  assert((await page.textContent(slotSel)).includes('Booked'), 'slot now shows Booked on the public grid');
  await page.waitForFunction(() => document.getElementById('myBooking').textContent.includes('Confirmed'), null, { timeout: 5000 }).catch(() => {});
  assert((await page.textContent('#myBooking')).includes('Confirmed'), 'customer banner now says Confirmed');
  const visitor = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
  const vp = await visitor.newPage(); watch(vp);
  await vp.goto(BASE + '/');
  await vp.waitForSelector('.slot .time');
  const PII = ['Maria', 'Santos', '0917 555 0199', '09175550199', 'Andrea', 'Villanueva', 'Bea Santos', '09175550115', 'data:image/jpeg', ';base64,'];
  for (const [who, p] of [['customer page', page], ['new visitor', vp]]) {
    const html = await p.content();
    const boardJson = JSON.stringify(await p.evaluate(() => BookingAPI.call('board')));
    const leaks = PII.filter((s) => html.includes(s) || boardJson.includes(s));
    assert(leaks.length === 0, 'zero PII in ' + who + ' DOM and board data' + (leaks.length ? ': ' + leaks.join(', ') : ''));
  }
  await visitor.close();

  // ---- reject frees a slot immediately (seeded pending booking)
  await admin.bringToFront();
  await admin.click('[data-tab="pending"]');
  const seeded = admin.locator('.bk', { hasText: 'Andrea Villanueva' });
  const seededId = await seeded.getAttribute('data-booking');
  await seeded.locator('button[data-a="reject"]').click();
  await admin.waitForFunction(() => document.getElementById('notice').textContent.startsWith('Rejected'));
  await admin.click('[data-tab="rejected"]');
  await admin.waitForSelector('.bk[data-booking="' + seededId + '"]', { timeout: 5000 }).catch(() => {});
  assert(await admin.locator('.bk[data-booking="' + seededId + '"]').count() === 1, 'rejected booking moves to the Rejected tab');
  const freed = await page.evaluate(async (id) => {
    const l = await BookingAPI.call('adminList', { pin: '1234' });
    const b = l.bookings.find((x) => x.bookingId === id);
    const board = await BookingAPI.call('board');
    return { key: b.date + '|' + b.time, taken: board.slots[b.date + '|' + b.time] || null };
  }, seededId);
  assert(freed.taken === null, 'rejected slot ' + freed.key + ' is available again');

  // ---- server-side safeguards through the API
  const safe = await page.evaluate(async () => {
    const days = BookingAPI.days(), slots = BookingAPI.cfg.TIME_SLOTS;
    const board = (await BookingAPI.call('board')).slots;
    let k = null;
    for (const d of days) { for (const t of slots) { if (!board[d + '|' + t] && !BookingAPI.isPast(d, t)) { k = [d, t]; break; } } if (k) break; }
    const a = await BookingAPI.call('reserve', { date: k[0], time: k[1], serviceId: 'cut', name: 'Racer One', mobile: '09171111111', token: 'T1' });
    const again = await BookingAPI.call('reserve', { date: k[0], time: k[1], serviceId: 'cut', name: 'Racer One', mobile: '09171111111', token: 'T1' });
    const b = await BookingAPI.call('reserve', { date: k[0], time: k[1], serviceId: 'cut', name: 'Racer Two', mobile: '09172222222', token: 'T2' });
    const bad = await BookingAPI.call('reserve', { date: k[0], time: '3:00 AM', serviceId: 'cut', name: 'X Y', mobile: '09173333333', token: 'T3' });
    // expire the hold by moving its expiry into the past, then ask the board again
    const s = JSON.parse(localStorage.getItem('booking-demo-v1'));
    s.bookings.find((x) => x.id === a.bookingId).expiresAt = new Date(Date.now() - 1000).toISOString();
    localStorage.setItem('booking-demo-v1', JSON.stringify(s));
    const after = (await BookingAPI.call('board')).slots[k.join('|')] || null;
    return { a: a.ok, sameId: again.bookingId === a.bookingId, bOk: b.ok, bErr: b.error, bad: bad.error, after: after };
  });
  assert(safe.a && safe.sameId, 'retrying a reserve with the same token returns the same booking (no duplicate)');
  assert(safe.bOk === false && /just taken/.test(safe.bErr), 'second customer on the same slot is refused: ' + safe.bErr);
  assert(/not offered/.test(safe.bad), 'time not in TIME_SLOTS is refused');
  assert(safe.after === null, 'expired 15-minute hold frees the slot');

  // ---- reset demo data
  if (!mobile) {
    await admin.click('#resetDemo');
    await admin.waitForFunction(() => document.getElementById('notice').textContent.startsWith('Demo data reset'));
    const r = await page.evaluate(() => BookingAPI.call('board'));
    const v = Object.values(r.slots);
    assert(v.filter((x) => x === 'BOOKED').length === 4 && v.filter((x) => x === 'REVIEW').length === 1, 'Reset Demo Data restores the sample bookings');
  }

  assert(errors.length === 0, 'zero console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await ctx.close();
  return W;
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
