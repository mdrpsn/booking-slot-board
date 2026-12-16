# Booking Slot Board

A mobile booking page for small PH businesses that take a GCash or BPI deposit before the appointment.
The customer picks a service, a day and a start time, sends the deposit within 15 minutes and uploads the
receipt screenshot. The owner checks the receipt on a PIN-protected admin page, taps Approve, and copies a
ready-made confirmation message for Messenger or Viber.

Several customers can book the same day and even the same time. `CAPACITY` sets how many can be served at once
(stylists, therapists, courts), and the owner can approve up to that many overlapping bookings.

No framework, no paid server: a static site (Cloudflare Pages), Google Apps Script and a Google Sheet.
Fonts load from Google Fonts.

**Live demo:** https://booking-slot-board.pages.dev (owner admin at `/admin.html`, demo PIN 1234). It runs in offline demo
mode, so bookings stay in your own browser.

The demo brand is **Solana Studio**, a made-up salon. Every name, number and receipt in the demo is fictional.

| Booking page | Times | Deposit step | Owner admin |
|---|---|---|---|
| <img src="docs/screenshots/mobile-board.png" width="180" alt="Booking page on a phone"> | <img src="docs/screenshots/mobile-times.png" width="180" alt="Time grid with open, 1 left and full times"> | <img src="docs/screenshots/mobile-drawer.png" width="180" alt="Deposit and receipt upload step"> | <img src="docs/screenshots/mobile-admin.png" width="180" alt="Admin list of bookings"> |

```
request (15 min to send the deposit) -> receipt uploaded -> owner approves -> confirmed
        |                                                       |
  no receipt in time: request expires             owner rejects, or capacity is already full
```

## What it does
- **Service picker** with duration, full price and the deposit for each service.
- **7-day date strip** built from today's date. A dot shows whether a day has open times.
- **Time grid** with every start time in `OPEN_HOURS`, `TIME_STEP` minutes apart, grouped into morning, afternoon
  and evening. A service must end by closing time, so a 90-minute massage starts at 5:30 PM at the latest.
  Open times are plain. Labels appear only when they matter: `1 left`, `Requested` (every free spot already has a
  pending request, but you can still ask), `Full` (approved bookings fill capacity) and `Your request`.
- **Request sheet:** name and mobile number, a 15-minute deposit timer, GCash and BPI details with Copy number
  buttons, an optional QR Ph image, and a receipt upload area that previews the screenshot. Screenshots are
  shrunk in the browser before upload.
- **Booking ticket:** after requesting, the customer's page shows their booking with a countdown, then Pending
  review, then Confirmed. It never shows their name or number.
- **Owner admin:** Pending, Approved and Rejected lists grouped by date and sorted by time, receipt thumbnails that
  open full size, a warning when a request overlaps others or the time is already full, one-tap Approve or Reject,
  and a Copy Confirmed Message button:
  `Hi Maria, your booking at Solana Studio on Friday, December 18 at 9:00 AM for Gel Manicure and Pedicure is confirmed. Deposit received. See you then!`
- **Themes:** `THEME` picks one of three palettes: `botanical` (salons and spas), `coastal` (resorts) or `studio`
  (courts and barbers). Optional `LOGO_URL` and `COVER_IMAGE` for the header.
- **Offline demo:** with `API_URL` empty, the whole flow runs in the browser with sample bookings, so you can
  record a demo right after deploying. Admin has a **Reset Demo Data** button.

## Reliability safeguards
- **No overbooking.** Every write takes an Apps Script `LockService` lock. Approve counts the approved bookings that
  overlap the request, minute for minute across its duration, and refuses once `CAPACITY` is reached. A time that
  approved bookings already fill can't be requested at all.
- **Requests expire.** A request with no receipt after 15 minutes is deleted on the next read. No timer needed.
- **Lost responses on mobile data.** Each request carries a random token. If the reply never arrives, the page asks
  the server for the booking by token instead of creating a second one, and it does the same on the next page load.
- **Cold starts.** The public board is cached for 20 seconds (cleared on any write), a 5-minute keep-warm timer
  pings the app, and the browser times out at 30 seconds and retries quietly.
- **Privacy.** The public board returns only start times, lengths and an approved flag: no names, numbers or
  receipts. Receipts sit in a private Drive folder, and the admin preview loads them through the PIN-protected API.
- **Sheets quirks.** Every Bookings cell is plain text, so `2026-12-18` stays a string, `0917...` keeps its zero and
  typed text can't run as a formula. Booking IDs start with a letter so they never turn into numbers.
- **Abuse limits.** One mobile number can have at most 2 bookings waiting for payment or review. Wrong PINs wait
  0.7 seconds before answering.

## Files
```
web/        index.html + app.js (customers)   admin.html + admin.js (owner)
            api.js (data layer, themes, offline demo)   config.js (client setup)   style.css
backend/    Code.gs   paste into Apps Script
tests/      backend.test.js (Code.gs against fake Google services)
            e2e.js (Playwright, phone + desktop)   serve.js (local static server)
docs/       screenshots, generated by the test
```

## Rebrand for a client (about 5 minutes)
Everything is in `web/config.js`:
1. `BUSINESS`: name, subtitle, location, currency, timezone and the small trust line in the header.
2. `THEME`, plus optional `LOGO_URL` and `COVER_IMAGE` (put the files in `web/`).
3. `SUPPORT`: Messenger (`https://m.me/yourpage`) or Viber link.
4. `SERVICES`: name, duration, price and deposit. Keep each `id` short and never change it once bookings exist.
5. `OPEN_HOURS`, `TIME_STEP`, `CAPACITY`, `DAYS_AHEAD`, `HOLD_MINUTES`. The comments show a court rental setup.
6. `PAYMENT_METHODS` and, optionally, `QR_IMAGE`.
7. `API_URL`: the Apps Script URL from the setup below, or `""` for the offline demo.

In live mode, open the admin page after changing services, hours or capacity. If config.js and the Sheet disagree,
it shows **Sync booking rules to Sheet**. One tap copies the rules over so the server accepts the new options.

## Try it locally
```bash
npm install
npm run serve        # http://127.0.0.1:8765  (admin: /admin.html, demo PIN 1234)
```

## Go live in about 15 minutes

### 1. Google Sheet and Apps Script (8 minutes)
1. Create a new Google Sheet, for example "Solana Studio Bookings".
2. **Extensions > Apps Script.** Delete the sample code, paste all of `backend/Code.gs`, save.
3. Pick `setup` in the function dropdown and click **Run**. Approve the permissions prompt (Sheets and Drive).
   It creates the `Config` and `Bookings` tabs, a private Drive folder called "Booking deposit receipts" and a
   6-digit admin PIN. Open **Execution log** to read the PIN, or set your own in
   **Project Settings > Script properties > `ADMIN_PIN`**.
4. Pick `installKeepWarm` and click **Run** once. It adds the 5-minute keep-warm timer.
5. **Deploy > New deployment > Web app.** Execute as **Me**, access **Anyone**. Deploy and copy the `/exec` URL.
   After any later change to `Code.gs`, use **Deploy > Manage deployments > Edit > New version**, or the live
   URL keeps running the old code.

The `Config` tab holds `businessName`, `timezone`, `status` (set it to anything but `OPEN` to pause bookings),
`daysAhead`, `holdMinutes`, `openStart`, `openEnd`, `timeStep`, `capacity` and `services`. The `Bookings` tab has
one row per booking with a `Key` like `2026-12-18|3:00 PM`, plus `Start` and `Duration` in minutes. Several rows
can share a key.

### 2. Front end on Cloudflare Pages (5 minutes)
1. Paste the `/exec` URL into `API_URL` in `web/config.js`.
2. Cloudflare dashboard > **Workers & Pages > Create > Pages > Upload assets**, then drag in the `web` folder.
   Or from this repo: `npx wrangler pages deploy web --project-name your-project --branch main`.
3. Customer link: `https://your-project.pages.dev/`. Owner link: `https://your-project.pages.dev/admin.html`.

### 3. Dry run (2 minutes)
Request a time on your phone, upload any screenshot, approve it in admin, and check that the ticket on your phone
says Confirmed. Then reject a second test request to see it move to the Rejected tab.

## Day to day
- Share the customer link on your page, in Messenger replies or as a QR at the counter.
- Admin refreshes every 30 seconds. **Pending** shows requests still waiting for a receipt and receipts waiting
  for you. Requests that overlap others carry a note saying how many spots are still free.
- **Approve** when the deposit shows up in GCash or BPI. If the time is already full, Approve is blocked: reject the
  request and message the customer about another time or a refund.
- **Copy Confirmed Message** on an approved booking and paste it to the customer.

## Limits
- Checking the deposit is manual on purpose: you compare the receipt with your GCash or BPI app.
- Customers pay before you approve. If more people request the last spot than you can serve, you refund the
  extra deposits yourself. The `Requested` label warns customers before they pay.
- Capacity treats staff as interchangeable. It does not assign a stylist to each booking.
- The PIN is one shared secret for the owner. Don't reuse a real password. It is sent in the request body,
  never in the URL.
- Apps Script adds 1 to 2 seconds per request and allows about 30 runs at once, which is plenty for one shop.
- To cancel an approved booking, change its `Status` cell to `REJECTED` in the Sheet.

## Tests
`npm test` runs two suites.

`tests/backend.test.js` loads `Code.gs` in Node with in-memory fakes of Sheets, Drive, Lock, Cache and Properties
and checks the server rules: setup, request, same-token retry, receipt upload, PIN refusal, approve up to capacity
and refuse beyond it, Full times refused, board caching and its contents (no names or numbers), expiry, rule sync,
and input validation. The fakes can't prove Google behaves the same, so still do the dry run after every deploy.

`tests/e2e.js` starts a local server and drives the real pages in Chromium at 390x844 and 1280x800: request a
time with one spot left, copy the GCash number, upload a receipt, see `Your request` on your own page and
`Requested` on another visitor's, sign in to admin (wrong PIN first), preview the receipt, approve, copy the
confirmation, see the time turn `Full` with no names, numbers or receipts in the page or the board data, push a
third approval past capacity, expire a request, reject a booking, reset the demo, and fail on any console error,
horizontal scroll or single orphan tile in the time grid.

To run the browser checks against a deployed copy: `BASE_URL=https://your-project.pages.dev node tests/e2e.js`.

**Stack:** vanilla HTML, CSS and JavaScript, Google Apps Script, Google Sheets and Drive, Cloudflare Pages.
**Running cost:** PHP 0.
