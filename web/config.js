// =====================================================================
//  CLIENT SETUP: everything a new client needs is in this one file.
//  Rebrand checklist (about 5 minutes):
//    1. BUSINESS, SUPPORT and PAYMENT_METHODS: name, contact link, GCash/BPI details
//    2. SERVICES and TIME_SLOTS: what they sell and when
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
    subtitle: "Hair, nails and wellness in Quezon City",
    currency: "PHP",
    timezone: "Asia/Manila", // all dates and "today" are computed in this timezone
  },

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
    { id: "massage", name: "Hilot Massage (90 min)", duration: 90, price: 1800, deposit: 500 },
  ],

  // One customer per slot. Space slots by your longest service.
  TIME_SLOTS: ["9:00 AM", "10:30 AM", "12:00 PM", "1:30 PM", "3:00 PM", "4:30 PM", "6:00 PM"],
  // Dates are generated from today, so the board never shows stale dates.
  DAYS_AHEAD: 7,
  HOLD_MINUTES: 15, // unpaid holds free themselves after this

  // Other businesses, same app:
  //   Court rentals: TIME_SLOTS: ["6:00 AM", "7:00 AM", "8:00 AM", ... "9:00 PM"], DAYS_AHEAD: 14
  //   Staycation:    TIME_SLOTS: ["Day Tour 8:00 AM", "Overnight 2:00 PM"], DAYS_AHEAD: 30
  //   Any label works. A clock time inside the label (like "2:00 PM") is used to close
  //   today's slots once that time has passed; labels without a time stay open all day.

  PAYMENT_METHODS: [
    { type: "GCash", accountName: "Solana Studio", number: "0917 555 0142" },
    { type: "BPI", accountName: "Solana Studio Wellness Inc.", number: "1234 5678 90" },
  ],
  // Optional QR Ph image (e.g. "qrph.png" placed in the web/ folder). "" hides it.
  QR_IMAGE: "",
};
