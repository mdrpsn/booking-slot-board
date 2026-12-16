// Runs backend/Code.gs in Node against in-memory fakes of the Google services it uses
// (Sheets, Drive, Lock, Cache, Properties, Utilities). Usage: node tests/backend.test.js
// It checks the server rules; it can't prove Google's own services behave like the fakes,
// so still do one live dry run after deploying (see README).
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

let failures = 0;
const assert = (cond, msg) => { if (cond) console.log('  ok    ' + msg); else { failures++; console.log('  FAIL  ' + msg); } };

// ---------- fakes ----------
function colIndex(letters) { return letters.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0); }
class Range {
  constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
  setValues(vals) { vals.forEach((row, i) => row.forEach((v, j) => this.sheet.set(this.r + i, this.c + j, v))); return this; }
  setValue(v) { this.sheet.set(this.r, this.c, v); return this; }
  getValues() { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sheet.get(this.r + i, this.c + j)); out.push(row); } return out; }
  getValue() { return this.sheet.get(this.r, this.c); }
}
class Sheet {
  constructor(name) { this.name = name; this.rows = []; }
  set(r, c, v) { while (this.rows.length < r) this.rows.push([]); const row = this.rows[r - 1]; while (row.length < c) row.push(''); row[c - 1] = v; }
  get(r, c) { const row = this.rows[r - 1]; return row && row[c - 1] !== undefined ? row[c - 1] : ''; }
  width() { return this.rows.reduce((m, r) => Math.max(m, r.length), 0); }
  getLastRow() { return this.rows.length; }
  getRange(a, c, nr, nc) {
    if (typeof a === 'string') { const m = /^([A-Z]+):([A-Z]+)$/.exec(a); return new Range(this, 1, colIndex(m[1]), 1, colIndex(m[2]) - colIndex(m[1]) + 1); }
    return new Range(this, a, c, nr || 1, nc || 1);
  }
  getDataRange() { return new Range(this, 1, 1, this.rows.length, this.width()); }
  deleteRow(r) { this.rows.splice(r - 1, 1); }
  appendRow(vals) { this.rows.push(vals.slice()); }
}
const sheets = {}, props = {}, cache = {}, files = {};
const ss = { getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = new Sheet(n)) };
function fmt(date, tz, pattern) {
  const p = {}; new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).forEach((x) => { p[x.type] = x.value; });
  if (pattern === 'yyyy-MM-dd') return p.year + '-' + p.month + '-' + p.day;
  if (pattern === 'yyyy') return p.year;
  if (pattern === 'H') return String(Number(p.hour));
  if (pattern === 'm') return String(Number(p.minute));
  if (pattern === 'h:mm a') { const h = Number(p.hour); return ((h + 11) % 12 + 1) + ':' + p.minute + ' ' + (h < 12 ? 'AM' : 'PM'); }
  throw new Error('fake formatDate: unsupported pattern ' + pattern);
}
const serverLog = []; // Code.gs logs every refused action with console.error; keep it out of the test output
const sandbox = {
  console: { log() {}, warn: (m) => serverLog.push(m), error: (m) => serverLog.push(m) }, JSON, Date, Math, Number, String, Array, Object, Error, RegExp, isFinite,
  SpreadsheetApp: { getActiveSpreadsheet: () => ss },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = String(v); } }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: (k) => { delete cache[k]; } }) },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ body: s, setMimeType() { return this; } }) },
  Logger: { log() {} },
  Utilities: {
    formatDate: fmt, getUuid: () => crypto.randomUUID(), sleep() {},
    base64Decode: (s) => Array.from(Buffer.from(s, 'base64')), base64Encode: (b) => Buffer.from(b).toString('base64'),
    newBlob: (bytes, mime, name) => ({ bytes, mime, name }),
  },
  DriveApp: {
    createFolder: () => ({ getId: () => 'FOLDER1' }),
    getFolderById: () => ({ createFile: (blob) => { const id = crypto.randomBytes(17).toString('hex'); files[id] = blob; return { getUrl: () => 'https://drive.google.com/file/d/' + id + '/view?usp=drivesdk' }; } }),
    getFileById: (id) => { const f = files[id]; if (!f) throw new Error('no file'); return { getBlob: () => ({ getContentType: () => f.mime, getBytes: () => f.bytes }) }; },
  },
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'backend', 'Code.gs'), 'utf8'), sandbox, { filename: 'Code.gs' });

// The browser's rules() from config.js + api.js, to check the admin "Sync booking rules" round trip.
const web = { window: {}, document: { documentElement: { style: { setProperty() {} } } }, Intl, Date, Math, Number, String, Array, Object, JSON, console, Promise, setTimeout, clearTimeout };
web.window = web; vm.createContext(web);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'web', 'config.js'), 'utf8'), web);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'web', 'api.js'), 'utf8'), web);
const clientRules = web.BookingAPI.rules();

const post = (body) => JSON.parse(sandbox.doPost({ postData: { contents: JSON.stringify(body) } }).body);
const get = (params) => JSON.parse(sandbox.doGet({ parameter: params }).body);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// ---------- scenario ----------
console.log('Code.gs against in-memory Google services');
sandbox.setup();
const pin = props.ADMIN_PIN;
assert(/^\d{6}$/.test(pin) && sheets.Config && sheets.Bookings, 'setup() creates Config + Bookings tabs and a 6-digit PIN');
const tz = 'Asia/Manila', d = new Date(Date.now() + 86400e3), tomorrow = fmt(d, tz, 'yyyy-MM-dd');

let r = get({ action: 'board' });
assert(r.ok && r.capacity === 2 && r.busy.length === 0, 'empty board: capacity 2, nothing busy');
const reserve = (name, mobile, time, token, extra) => post(Object.assign({ action: 'reserve', date: tomorrow, time, serviceId: 'gel', name, mobile, token }, extra || {}));
const A = reserve('Ana Cruz', '0917 555 0101', '9:00 AM', 'TA');
assert(A.ok && A.status === 'PENDING' && /^B[0-9A-F]{9}$/.test(A.bookingId), 'reserve creates a PENDING booking with a letter-led id');
const row = sheets.Bookings.rows[1];
assert(row[0] === tomorrow + '|9:00 AM' && row[3] === tomorrow && row[12] === '09175550101' && row[5] === '540' && row[6] === '90',
  'Bookings row stores key, text date, start/duration and the mobile with its leading zero');
assert(reserve('Ana Cruz', '0917 555 0101', '9:00 AM', 'TA').bookingId === A.bookingId && sheets.Bookings.rows.length === 2, 'retry with the same token returns the same booking, no new row');
const B = reserve('Ben Diaz', '09175550102', '9:00 AM', 'TB'), C = reserve('Cris Eva', '09175550103', '9:30 AM', 'TC');
assert(B.ok && C.ok, 'more customers can request the same and overlapping times');
r = post({ action: 'proof', bookingId: A.bookingId, mime: 'image/png', data: PNG });
assert(r.ok && r.status === 'SUBMITTED' && /drive\.google\.com\/file\/d\//.test(sheets.Bookings.rows[1][15]), 'proof uploads to Drive and marks the booking SUBMITTED');
assert(post({ action: 'proof', bookingId: B.bookingId, mime: 'image/gif', data: PNG }).error === 'Upload a JPG, PNG or WEBP image.', 'proof refuses other file types');

assert(post({ action: 'adminList', pin: '000000' }).error === 'Wrong PIN', 'admin actions refuse a wrong PIN');
r = post({ action: 'adminList', pin });
assert(r.ok && r.bookings.length === 3 && r.bookings[0].name === 'Ana Cruz' && r.bookings[0].start === 540, 'adminList returns bookings with names and start minutes');
assert(JSON.stringify(r.rules) === JSON.stringify(clientRules), 'Sheet defaults match config.js rules exactly (no sync prompt on a fresh install)');
r = post({ action: 'adminReceipt', pin, bookingId: A.bookingId });
assert(r.ok && r.src.startsWith('data:image/png;base64,'), 'adminReceipt returns the receipt as a data URL');

assert(post({ action: 'approve', pin, bookingId: A.bookingId }).ok, 'approve A');
assert(post({ action: 'approve', pin, bookingId: B.bookingId }).ok, 'approve B (2 of 2 at 9:00 AM)');
r = post({ action: 'approve', pin, bookingId: C.bookingId });
assert(/^Full: 2 approved bookings already overlap 9:30 AM \(capacity 2\)/.test(r.error || ''), 'approving C at 9:30 (overlaps A and B) is refused: ' + r.error);
r = reserve('Dina Fe', '09175550104', '10:00 AM', 'TD');
assert(r.ok === false && r.full === true, 'a time already filled by approved bookings cannot be requested');
assert(reserve('Eli Go', '09175550105', '10:30 AM', 'TE').ok, 'the next free time (10:30 AM, after A and B end) can be requested');

cache.board = JSON.stringify({ ok: true, cached: 1 });
assert(get({ action: 'board' }).cached === 1, 'board is served from cache when present');
delete cache.board;
r = get({ action: 'board' });
const json = JSON.stringify(r);
assert(r.busy.filter((x) => x.a).length === 2 && r.busy.filter((x) => !x.a).length === 2, 'board: 2 approved + 2 pending intervals');
assert(!/Ana|Ben|Cris|Eli|0917|drive\.google/.test(json), 'board has no names, numbers or receipt links');
assert(cache.board, 'board result is cached');
post({ action: 'reject', pin, bookingId: C.bookingId });
assert(!cache.board, 'a write clears the cached board');
r = get({ action: 'board' });
assert(r.busy.length === 3, 'rejected request leaves the board');
r = get({ action: 'booking', bookingId: A.bookingId });
assert(r.ok && r.status === 'APPROVED' && !('name' in r) && !/Ana|0917/.test(JSON.stringify(r)), 'customer status lookup shows status but no name or number');

assert(/not offered/.test(reserve('X Y', '09175550106', '9:10 AM', 'TX').error), 'off-step time refused');
assert(/not offered/.test(reserve('X Y', '09175550106', '6:00 PM', 'TX2').error), 'gel at 6:00 PM would end after 7:00 PM: refused');
assert(/not offered/.test(reserve('X Y', '09175550106', '9:00 AM', 'TX3', { date: '2020-01-01' }).error), 'past date refused');
assert(/valid PH mobile/.test(reserve('X Y', '12345', '11:00 AM', 'TX4').error), 'bad mobile refused');
reserve('Fe Ho', '09175550107', '11:00 AM', 'TF1'); reserve('Fe Ho', '09175550107', '11:30 AM', 'TF2');
assert(/already have 2 bookings/.test(reserve('Fe Ho', '09175550107', '12:00 PM', 'TF3').error || ''), 'one mobile number can have at most 2 open requests');

const before = sheets.Bookings.rows.length;
const E = reserve('Gi Ia', '09175550108', '2:00 PM', 'TG');
sheets.Bookings.rows.find((x) => x[1] === E.bookingId)[14] = new Date(Date.now() - 1000).toISOString();
get({ action: 'board' });
assert(sheets.Bookings.rows.length === before && !sheets.Bookings.rows.some((x) => x[1] === E.bookingId), 'an expired request with no receipt is deleted on the next read');

r = post({ action: 'saveRules', pin, rules: Object.assign({}, clientRules, { capacity: 3, timeStep: 15 }) });
assert(r.ok && get({ action: 'board' }).capacity === 3, 'saveRules updates capacity in the Config tab');
assert(reserve('Jo Ka', '09175550109', '10:15 AM', 'TJ').ok, 'new 15-minute step is accepted after sync');
assert(/CAPACITY/.test(post({ action: 'saveRules', pin, rules: Object.assign({}, clientRules, { capacity: 0 }) }).error || ''), 'saveRules rejects a bad capacity');
assert(post({ action: 'nope' }).error === 'Unknown action' && sandbox.doPost({ postData: { contents: '{bad' } }).body.includes('Bad request'), 'unknown actions and bad JSON get clear errors');

console.log('  (Code.gs logged ' + serverLog.length + ' refused actions, all expected by the checks above)');
console.log('\n' + (failures ? failures + ' check(s) FAILED' : 'All checks passed'));
process.exit(failures ? 1 : 0);
