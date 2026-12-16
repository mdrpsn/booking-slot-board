/**
 * Booking slot backend: Google Apps Script bound to a Google Sheet.
 * Run setup() once from the editor, then Deploy > Web app (see ../README.md).
 *
 * One row per booking in the Bookings tab, keyed by "YYYY-MM-DD|START_TIME" (several rows can share a key).
 * Booking lifecycle: PENDING (request, no receipt yet) -> SUBMITTED (receipt uploaded) -> APPROVED (booked)
 *                    PENDING or SUBMITTED -> REJECTED (row kept for the owner's records)
 *                    A PENDING request with no receipt after holdMinutes is deleted.
 * Capacity: any number of customers may request the same time. At most `capacity` APPROVED bookings may
 * overlap at any moment (each booking runs from its start time for its service's duration). reserve refuses a
 * time that approved bookings already fill, and approve refuses to go over capacity. Both run under the lock.
 */

var COLS = ['Key', 'BookingId', 'CreatedAt', 'Date', 'Time', 'Start', 'Duration', 'ServiceId', 'Service', 'Price', 'Deposit',
  'Name', 'Mobile', 'Status', 'ExpiresAt', 'ProofUrl', 'ProofAt', 'DecidedAt', 'Token'];
var C = {}; COLS.forEach(function (c, i) { C[c] = i; });
var ACTIVE = { PENDING: 1, SUBMITTED: 1, APPROVED: 1 };

// Defaults match web/config.js. After changing config.js, the admin page offers a one-tap sync.
var DEFAULTS = [
  ['businessName', 'Solana Studio'],
  ['timezone', 'Asia/Manila'],
  ['status', 'OPEN'],
  ['daysAhead', 7],
  ['holdMinutes', 15],
  ['openStart', '9:00 AM'],
  ['openEnd', '7:00 PM'],
  ['timeStep', 30],
  ['capacity', 2],
  ['services', JSON.stringify([
    { id: 'cut', name: 'Signature Haircut and Blow Dry', duration: 60, price: 850, deposit: 200 },
    { id: 'gel', name: 'Gel Manicure and Pedicure', duration: 90, price: 1200, deposit: 300 },
    { id: 'massage', name: 'Hilot Massage', duration: 90, price: 1800, deposit: 500 },
  ])],
];

// ---------- one-time setup (run from the editor) ----------

function setup() {
  var cfg = sheet_('Config', ['Key', 'Value']);
  if (cfg.getLastRow() < 2) {
    cfg.getRange(2, 1, DEFAULTS.length, 2).setNumberFormat('@');
    cfg.getRange(2, 1, DEFAULTS.length, 2).setValues(DEFAULTS.map(function (r) { return [r[0], String(r[1])]; }));
  }
  // Every Bookings cell is plain text: stops Sheets turning dates, times and 0917... numbers into something else.
  sheet_('Bookings', COLS).getRange('A:S').setNumberFormat('@');
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('ADMIN_PIN')) props.setProperty('ADMIN_PIN', String(Math.floor(100000 + Math.random() * 900000)));
  if (!props.getProperty('PROOF_FOLDER_ID')) props.setProperty('PROOF_FOLDER_ID', DriveApp.createFolder('Booking deposit receipts').getId());
  Logger.log('Setup done. Admin PIN = ' + props.getProperty('ADMIN_PIN') +
    '  (change it: Project Settings > Script properties > ADMIN_PIN)');
}

/** Runs on a 5-minute timer (see installKeepWarm): calls the web app so the first visitor rarely meets a cold start. */
function keepWarm() {
  var res = UrlFetchApp.fetch(ScriptApp.getService().getUrl() + '?action=board', { muteHttpExceptions: true });
  Logger.log('keepWarm: HTTP ' + res.getResponseCode());
}

/** Run once from the editor. Safe to re-run: it replaces any earlier keepWarm trigger. */
function installKeepWarm() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'keepWarm') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('keepWarm').timeBased().everyMinutes(5).create();
  Logger.log('keepWarm will run every 5 minutes.');
}

function sheet_(name, header) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
  return sh;
}

// ---------- HTTP entry points ----------

function doGet(e) {
  var p = (e && e.parameter) || {};
  var action = p.action || 'board';
  if (action === 'board') { // served from cache when fresh: no lock, no sheet reads
    var hit = CacheService.getScriptCache().get('board');
    if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);
  }
  return run_(action, p);
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'Bad request' }); }
  return run_(body.action, body);
}

// Looked up at call time (not load time) so a half-pasted file still lets setup() run.
function publicActions_() { return { board: board_, booking: booking_, reserve: reserve_, resume: resume_, proof: proof_ }; }
function adminActions_() { return { adminList: adminList_, adminReceipt: adminReceipt_, approve: approve_, reject: reject_, saveRules: saveRules_ }; }

var READ_ONLY = { board: 1, booking: 1, resume: 1, adminList: 1, adminReceipt: 1 }; // anything else drops the cached board

function run_(action, p) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (err) {
    return json_({ ok: false, error: 'Server busy, please try again.' });
  }
  try {
    var pub = publicActions_(), adm = adminActions_();
    if (pub[action]) {
      var out = pub[action](p);
      if (action === 'board') CacheService.getScriptCache().put('board', JSON.stringify(out), 20);
      return json_(out);
    }
    if (adm[action]) {
      if (!pinOk_(p.pin)) { Utilities.sleep(700); return json_({ ok: false, error: 'Wrong PIN' }); } // slows PIN guessing
      return json_(adm[action](p));
    }
    return json_({ ok: false, error: 'Unknown action' });
  } catch (err) {
    console.error('Action ' + action + ' failed: ' + (err && err.stack || err));
    return json_({ ok: false, error: String(err.message || err) });
  } finally {
    if (!READ_ONLY[action]) CacheService.getScriptCache().remove('board');
    lock.releaseLock();
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function pinOk_(pin) {
  var real = PropertiesService.getScriptProperties().getProperty('ADMIN_PIN');
  return !!real && String(pin || '') === real;
}

// ---------- config ----------

function getConfig_() {
  var rows = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Config').getDataRange().getValues();
  var c = {};
  rows.slice(1).forEach(function (r) { if (r[0] !== '') c[r[0]] = r[1]; });
  return c;
}

function setConfig_(key, value) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Config');
  var rows = sh.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (rows[i][0] === key) { sh.getRange(i + 1, 2).setNumberFormat('@').setValue(String(value)); return; }
  }
  sh.appendRow([key, String(value)]);
}

function parseJson_(s, fallback) { try { return JSON.parse(s); } catch (e) { return fallback; } }

/** Booking rules in the exact shape (and key order) web/api.js rules() builds, so the admin page can compare them. */
function rules_(cfg) {
  return {
    businessName: String(cfg.businessName || ''),
    services: (parseJson_(cfg.services, []) || []).map(function (s) {
      return { id: String(s.id), name: String(s.name), duration: Number(s.duration), price: Number(s.price), deposit: Number(s.deposit) };
    }),
    openStart: cell_(cfg.openStart || '9:00 AM', 'Asia/Manila', 'h:mm a'),
    openEnd: cell_(cfg.openEnd || '7:00 PM', 'Asia/Manila', 'h:mm a'),
    timeStep: Number(cfg.timeStep) || 30,
    capacity: Math.max(1, Number(cfg.capacity) || 1),
    daysAhead: Number(cfg.daysAhead) || 7,
    holdMinutes: Number(cfg.holdMinutes) || 15,
    timezone: String(cfg.timezone || 'Asia/Manila'),
  };
}

// ---------- dates (in the business timezone) ----------

function today_(tz) { return Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd'); }
function nowMinutes_(tz) { return Number(Utilities.formatDate(new Date(), tz, 'H')) * 60 + Number(Utilities.formatDate(new Date(), tz, 'm')); }
function addDays_(ymd, n) {
  var a = ymd.split('-').map(Number);
  return new Date(Date.UTC(a[0], a[1] - 1, a[2] + n)).toISOString().slice(0, 10);
}
/** "1:30 PM" -> 810, or null. */
function toMinutes_(label) {
  var m = /^\s*(\d{1,2}):(\d{2})\s*([AP])\.?M\.?\s*$/i.exec(String(label));
  if (!m) return null;
  return (Number(m[1]) % 12 + (m[3].toUpperCase() === 'P' ? 12 : 0)) * 60 + Number(m[2]);
}
/** 810 -> "1:30 PM" (same format as web/api.js fmtTime). */
function fmtTime_(min) {
  var h = Math.floor(min / 60), m = min % 60;
  return ((h + 11) % 12 + 1) + ':' + (m < 10 ? '0' : '') + m + ' ' + (h < 12 ? 'AM' : 'PM');
}
/** Start times a service of this length can begin at: on the step grid, finishing by closing time. */
function startTimes_(R, duration) {
  var open = toMinutes_(R.openStart), close = toMinutes_(R.openEnd), out = [];
  for (var t = open; t + duration <= close; t += R.timeStep) out.push(t);
  return out;
}
/** Most bookings running at the same moment inside [s, e) on date. items: [{ id, d, s, m }] */
function peak_(items, date, s, e, skipId) {
  var on = items.filter(function (x) { return x.d === date && (skipId == null || x.id !== skipId) && x.s < e && s < x.s + x.m; });
  var pts = [s].concat(on.map(function (x) { return x.s; }).filter(function (p) { return p > s && p < e; }));
  return pts.reduce(function (best, p) {
    return Math.max(best, on.filter(function (x) { return x.s <= p && p < x.s + x.m; }).length);
  }, 0);
}
function interval_(b) { return { id: b.BookingId, d: b.Date, s: Number(b.Start), m: Number(b.Duration) }; }
function approvedPeak_(list, b) {
  var s = Number(b.Start);
  return peak_(list.filter(function (x) { return x.Status === 'APPROVED'; }).map(interval_), b.Date, s, s + Number(b.Duration), b.BookingId);
}

// ---------- bookings data ----------

function bookingsSheet_() { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Bookings'); }

// Cells are text, but an older row typed by hand may hold a real Date: normalise both to strings.
function cell_(v, tz, fmt) { return v instanceof Date ? Utilities.formatDate(v, tz, fmt) : String(v == null ? '' : v); }

function readBookings_(tz) {
  var vals = bookingsSheet_().getDataRange().getValues().slice(1);
  return vals.map(function (r, i) {
    var b = { row: i + 2 };
    COLS.forEach(function (c, j) { b[c] = cell_(r[j], tz, c === 'Time' ? 'h:mm a' : 'yyyy-MM-dd'); });
    return b;
  }).filter(function (b) { return b.BookingId; });
}

function findBooking_(list, id) {
  for (var i = 0; i < list.length; i++) if (list[i].BookingId === String(id)) return list[i];
  return null;
}

function setBooking_(b, fields) {
  var sh = bookingsSheet_();
  Object.keys(fields).forEach(function (k) {
    b[k] = fields[k];
    sh.getRange(b.row, C[k] + 1).setNumberFormat('@').setValue(String(fields[k]));
  });
}

/** Delete holds that never got a receipt in time, freeing their slots. Call under lock. Returns the remaining rows. */
function sweepExpired_(tz) {
  var now = Date.now(), list = readBookings_(tz);
  var dead = list.filter(function (b) { return b.Status === 'PENDING' && Date.parse(b.ExpiresAt) < now; });
  if (!dead.length) return list;
  dead.sort(function (a, b) { return b.row - a.row; }).forEach(function (b) { bookingsSheet_().deleteRow(b.row); }); // bottom-up keeps row numbers valid
  return readBookings_(tz);
}

// ---------- helpers ----------

function clean_(s, max) { return String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').trim().slice(0, max); }

function normMobile_(m) {
  var d = String(m || '').replace(/[\s\-()]/g, '');
  if (/^\+639\d{9}$/.test(d)) return '0' + d.slice(3);
  if (/^639\d{9}$/.test(d)) return '0' + d.slice(2);
  if (/^09\d{9}$/.test(d)) return d;
  return null;
}

/** What a customer may see about their own booking: no name, no number, no receipt. */
function publicView_(b) {
  return { ok: true, bookingId: b.BookingId, date: b.Date, time: b.Time, duration: Number(b.Duration), service: b.Service, price: Number(b.Price),
    deposit: Number(b.Deposit), status: b.Status, expiresAt: b.ExpiresAt, now: new Date().toISOString() };
}

function findByToken_(list, token) {
  if (!token) return null;
  for (var i = 0; i < list.length; i++) if (list[i].Token === token) return list[i];
  return null;
}

// ---------- public actions ----------

/** Public board: start, length and approved flag of each active booking. Never names, numbers or receipts. */
function board_() {
  var R = rules_(getConfig_()), t = today_(R.timezone);
  var busy = sweepExpired_(R.timezone).filter(function (b) { return ACTIVE[b.Status] && b.Date >= t; }).map(function (b) {
    return { d: b.Date, s: Number(b.Start), m: Number(b.Duration), a: b.Status === 'APPROVED' ? 1 : 0 };
  });
  return { ok: true, capacity: R.capacity, busy: busy };
}

function booking_(p) {
  var tz = rules_(getConfig_()).timezone;
  var b = findBooking_(sweepExpired_(tz), p.bookingId);
  if (!b) throw new Error('Booking not found.');
  return publicView_(b);
}

/** The browser sends a random token with each reserve. If the response is lost, the page asks for the booking by token. */
function resume_(p) {
  var tz = rules_(getConfig_()).timezone;
  var b = findByToken_(sweepExpired_(tz), clean_(p.token, 40));
  if (!b) return { ok: false, notFound: true, error: 'No reservation found.' };
  return publicView_(b);
}

function reserve_(p) {
  var cfg = getConfig_(), R = rules_(cfg), tz = R.timezone;
  var list = sweepExpired_(tz), token = clean_(p.token, 40);
  var again = findByToken_(list, token); // a retry of a request that already went through
  if (again) return publicView_(again);
  if (String(cfg.status || 'OPEN') !== 'OPEN') throw new Error('Online booking is paused. Please message us.');

  var svc = R.services.filter(function (s) { return s.id === String(p.serviceId); })[0];
  if (!svc) throw new Error('Please choose a service.');
  var date = clean_(p.date, 10), start = toMinutes_(clean_(p.time, 12)), t = today_(tz);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < t || date > addDays_(t, R.daysAhead - 1) || start === null ||
      startTimes_(R, svc.duration).indexOf(start) < 0) {
    throw new Error('That date or time is not offered.');
  }
  var time = fmtTime_(start);
  if (date === t && start <= nowMinutes_(tz)) throw new Error('That time has already passed. Please pick another time.');

  var name = clean_(p.name, 60), mobile = normMobile_(p.mobile);
  if (name.length < 2) throw new Error('Please enter your name.');
  if (!mobile) throw new Error('Enter a valid PH mobile number (09XXXXXXXXX).');
  var open = list.filter(function (b) { return b.Mobile === mobile && (b.Status === 'PENDING' || b.Status === 'SUBMITTED'); });
  if (open.length >= 2) throw new Error('You already have 2 bookings waiting for payment or review. Please finish those first.');

  var key = date + '|' + time;
  // Checked under the script lock: a time that approved bookings already fill can't be requested.
  if (approvedPeak_(list, { BookingId: '', Date: date, Start: start, Duration: svc.duration }) >= R.capacity) {
    return { ok: false, full: true, error: 'Sorry, ' + time + ' is now fully booked. Please pick another time.' };
  }

  // Leading letter: an all-digit id would be stored by Sheets as a number and never match on lookup.
  var id = 'B' + Utilities.getUuid().replace(/-/g, '').slice(0, 9).toUpperCase();
  var expires = new Date(Date.now() + R.holdMinutes * 60000).toISOString();
  var sh = bookingsSheet_(), row = sh.getLastRow() + 1;
  var values = [key, id, new Date().toISOString(), date, time, start, svc.duration, svc.id, svc.name, svc.price, svc.deposit,
    name, mobile, 'PENDING', expires, '', '', '', token];
  // Text format first, or Sheets turns 2026-12-18 into a date, 9:00 AM into a time and 0917... into 917...
  sh.getRange(row, 1, 1, COLS.length).setNumberFormat('@');
  sh.getRange(row, 1, 1, COLS.length).setValues([values.map(String)]);
  var b = {}; COLS.forEach(function (c, i) { b[c] = String(values[i]); });
  return publicView_(b);
}

function proof_(p) {
  var tz = rules_(getConfig_()).timezone;
  var b = findBooking_(sweepExpired_(tz), p.bookingId);
  if (!b) throw new Error('This hold expired or was cancelled. Please pick a slot again.');
  if (b.Status !== 'PENDING' && b.Status !== 'SUBMITTED') throw new Error('This booking is already ' + b.Status.toLowerCase() + '.');

  var mime = String(p.mime || '');
  if (['image/jpeg', 'image/png', 'image/webp'].indexOf(mime) < 0) throw new Error('Upload a JPG, PNG or WEBP image.');
  var bytes = Utilities.base64Decode(String(p.data || ''));
  if (!bytes.length) throw new Error('The image was empty. Please choose it again.');
  if (bytes.length > 4 * 1024 * 1024) throw new Error('Image too large (max 4 MB).');

  var folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('PROOF_FOLDER_ID'));
  var ext = mime.split('/')[1].replace('jpeg', 'jpg');
  var file = folder.createFile(Utilities.newBlob(bytes, mime, b.Date + '_' + b.Time.replace(/[^\w]+/g, '') + '_' + b.BookingId + '.' + ext));
  setBooking_(b, { Status: 'SUBMITTED', ProofUrl: file.getUrl(), ProofAt: new Date().toISOString() });
  return publicView_(b);
}

// ---------- admin actions ----------

function adminList_() {
  var cfg = getConfig_(), R = rules_(cfg);
  var bookings = sweepExpired_(R.timezone).map(function (b) {
    return { bookingId: b.BookingId, date: b.Date, time: b.Time, start: Number(b.Start), duration: Number(b.Duration), service: b.Service, price: Number(b.Price), deposit: Number(b.Deposit),
      name: b.Name, mobile: b.Mobile, status: b.Status, createdAt: b.CreatedAt, expiresAt: b.ExpiresAt,
      hasProof: !!b.ProofUrl, proofLink: b.ProofUrl, decidedAt: b.DecidedAt };
  });
  return { ok: true, rules: R, bookings: bookings };
}

/** Receipt bytes for the admin preview, so it works without being signed in to Drive in that browser. */
function adminReceipt_(p) {
  var tz = rules_(getConfig_()).timezone;
  var b = findBooking_(readBookings_(tz), p.bookingId);
  if (!b) throw new Error('Booking not found.');
  if (!b.ProofUrl) throw new Error('No receipt uploaded yet.');
  var m = /[-\w]{25,}/.exec(b.ProofUrl);
  if (!m) throw new Error('Receipt link is not a Drive file.');
  var blob = DriveApp.getFileById(m[0]).getBlob();
  return { ok: true, src: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()), link: b.ProofUrl };
}

function approve_(p) {
  var R = rules_(getConfig_()), list = sweepExpired_(R.timezone);
  var b = findBooking_(list, p.bookingId);
  if (!b) throw new Error('Booking not found. The request may have expired.');
  if (b.Status === 'APPROVED') return { ok: true };
  if (b.Status !== 'PENDING' && b.Status !== 'SUBMITTED') throw new Error('Cannot approve a booking that is ' + b.Status.toLowerCase() + '.');
  var n = approvedPeak_(list, b);
  if (n >= R.capacity) {
    throw new Error('Full: ' + n + ' approved booking' + (n === 1 ? '' : 's') + ' already overlap ' + b.Time + ' (capacity ' + R.capacity + '). Reject this one or offer another time.');
  }
  setBooking_(b, { Status: 'APPROVED', DecidedAt: new Date().toISOString() });
  return { ok: true };
}

/** Reject keeps the row (status REJECTED) for the owner's records; the slot is free again at once. */
function reject_(p) {
  var tz = rules_(getConfig_()).timezone;
  var b = findBooking_(sweepExpired_(tz), p.bookingId);
  if (!b) throw new Error('Booking not found.');
  if (b.Status === 'REJECTED') return { ok: true };
  if (b.Status !== 'PENDING' && b.Status !== 'SUBMITTED') throw new Error('Cannot reject a booking that is ' + b.Status.toLowerCase() + '.');
  setBooking_(b, { Status: 'REJECTED', DecidedAt: new Date().toISOString() });
  return { ok: true };
}

/** Copies the booking rules from web/config.js (sent by the admin page) into the Config tab. */
function saveRules_(p) {
  var r = p.rules || {};
  var services = (Array.isArray(r.services) ? r.services : []).map(function (s) {
    var id = clean_(s.id, 30), name = clean_(s.name, 80), dur = Math.floor(Number(s.duration)), price = Number(s.price), deposit = Number(s.deposit);
    if (!id || !name || !(dur >= 5 && dur <= 1440) || !(price >= 0) || !(deposit >= 0)) throw new Error('Each service needs an id, a name, a duration, a price and a deposit.');
    return { id: id, name: name, duration: dur, price: price, deposit: deposit };
  });
  var open = toMinutes_(r.openStart), close = toMinutes_(r.openEnd), step = Math.floor(Number(r.timeStep)), cap = Math.floor(Number(r.capacity));
  var days = Math.floor(Number(r.daysAhead)), hold = Math.floor(Number(r.holdMinutes));
  if (!services.length) throw new Error('config.js needs at least one service.');
  if (open === null || close === null || close <= open) throw new Error('OPEN_HOURS needs a start and a later end, like "9:00 AM" and "7:00 PM".');
  if (!(step >= 5 && step <= 240)) throw new Error('TIME_STEP must be between 5 and 240 minutes.');
  if (!(cap >= 1 && cap <= 50)) throw new Error('CAPACITY must be between 1 and 50.');
  if (!(days >= 1 && days <= 90)) throw new Error('DAYS_AHEAD must be between 1 and 90.');
  if (!(hold >= 5 && hold <= 120)) throw new Error('HOLD_MINUTES must be between 5 and 120.');
  try { Utilities.formatDate(new Date(), String(r.timezone), 'yyyy'); } catch (e) { throw new Error('Unknown timezone: ' + r.timezone); }
  setConfig_('businessName', clean_(r.businessName, 80));
  setConfig_('timezone', String(r.timezone));
  setConfig_('daysAhead', days);
  setConfig_('holdMinutes', hold);
  setConfig_('openStart', fmtTime_(open));
  setConfig_('openEnd', fmtTime_(close));
  setConfig_('timeStep', step);
  setConfig_('capacity', cap);
  setConfig_('services', JSON.stringify(services));
  return { ok: true };
}
