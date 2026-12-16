// =====================================================================
//  CLIENT SETUP: everything a new client needs is in this one file.
//  Rebrand checklist (about 5 minutes):
//    1. BUSINESS, SUPPORT and PAYMENT_METHODS: name, contact link, GCash/BPI details
//    2. SERVICES, OPEN_HOURS, TIME_STEP and CAPACITY: what they sell, when, how many at once
//    3. API_URL: paste the Apps Script web app URL (leave "" for the offline demo)
//    4. Live mode only: open admin.html once and tap "Sync booking rules" if it asks
// =====================================================================
window.BOOKING_CONFIG = {
  // "" = offline demo: bookings live in this browser only, admin PIN is DEMO_PIN.
  // Paste your Apps Script web app URL here to go live (see README).
  API_URL: "",
  DEMO_PIN: "1234",

  BUSINESS: {
    name: "Solana Studio",
    subtitle: "Hair, nails and wellness",
    location: "Quezon City",
    currency: "PHP",
    timezone: "Asia/Manila", // all dates and "today" are computed in this timezone
    trustLine: "Instant request · GCash / BPI deposit", // small pill in the hero
  },

  // Look and feel. THEME: "botanical" (salons, spas), "coastal" (staycations, resorts),
  // "studio" (courts, barbers). Colors live in THEMES in api.js if a client needs a custom one.
  THEME: "botanical",
  LOGO_URL: "",    // optional square logo in web/ (e.g. "logo.png"); "" shows a monogram
  COVER_IMAGE: "", // optional photo in web/ shown faintly behind the hero; "" for none

  // Shown in the booking drawer and footer. Messenger (https://m.me/yourpage) or Viber link.
  SUPPORT: {
    label: "Message us on Messenger",
    url: "https://m.me/solanastudio.demo",
  },

  // id: short and unique, never change it once bookings exist (the Sheet stores it).
  // duration: minutes. price: full service price. deposit: paid now to reserve the slot.
  SERVICES: [
    { id: "cut", name: "Signature Haircut and Blow Dry", duration: 60, price: 850, deposit: 200 },
    { id: "gel", name: "Gel Manicure and Pedicure", duration: 90, price: 1200, deposit: 300 },
    { id: "massage", name: "Hilot Massage", duration: 90, price: 1800, deposit: 500 },
  ],

  // Customers pick any start time from OPEN_HOURS.start in TIME_STEP minute steps.
  // The service must finish by OPEN_HOURS.end, so long services get fewer start times.
  OPEN_HOURS: { start: "9:00 AM", end: "7:00 PM" },
  TIME_STEP: 30,
  // How many customers can be served at the same time (stylists, therapists, courts).
  // Many customers may request the same time; the owner can approve up to CAPACITY
  // overlapping bookings, and the public page shows "Full" once that many are approved.
  CAPACITY: 2,
  // Dates are generated from today, so the board never shows stale dates.
  DAYS_AHEAD: 7,
  HOLD_MINUTES: 15, // a request with no receipt after this long expires by itself

  // Other businesses, same app:
  //   Court rentals: OPEN_HOURS: { start: "6:00 AM", end: "10:00 PM" }, TIME_STEP: 60, CAPACITY: 3 (courts),
  //                  SERVICES: [{ id: "court1h", name: "Court rental, 1 hour", duration: 60, price: 500, deposit: 250 }]
  //   Nail bar with 4 techs: TIME_STEP: 15, CAPACITY: 4

  PAYMENT_METHODS: [
    { type: "GCash", accountName: "Solana Studio", number: "0917 555 0142" },
    { type: "BPI", accountName: "Solana Studio Wellness Inc.", number: "1234 5678 90" },
  ],
  // Optional QR Ph image (e.g. "qrph.png" placed in the web/ folder). "" hides it.
  QR_IMAGE: "",
};
