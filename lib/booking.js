/* =========================================================
   Booking rules: time slots, capacity and validation.
   All "today / now" checks use the restaurant's time zone
   (RESTAURANT_TZ), not the server's, so a server hosted in
   another country still gets the dates right.
   ========================================================= */

const pad = (n) => String(n).padStart(2, "0");
const toMinutes = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
const fromMinutes = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[\d\s()-]{7,20}$/;

// Current date + minutes-since-midnight in the restaurant's time zone
function nowIn(timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t).value;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

function isRealDate(value) {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const weekday = (dateStr) => {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

function hoursForDate(settings, dateStr) {
  if (settings.closedDates.includes(dateStr)) return null;
  const h = settings.hours.find((x) => x.day === weekday(dateStr));
  return h && h.open && h.close ? h : null;
}

// Every bookable start time for a date (ignores capacity)
function baseSlots(settings, dateStr, timeZone) {
  const h = hoursForDate(settings, dateStr);
  if (!h) return [];
  const now = nowIn(timeZone);
  const start = toMinutes(h.open);
  let end = toMinutes(h.close);
  if (end <= start) end += 24 * 60; // closes after midnight
  end -= settings.lastBookingBeforeClose;

  const slots = [];
  for (let m = start; m <= end; m += settings.bookingIntervalMinutes) {
    if (dateStr === now.date && m < now.minutes + settings.minNoticeMinutes) continue;
    if (m >= 24 * 60) break; // keep slots on the same calendar day
    slots.push(fromMinutes(m));
  }
  return slots;
}

// Guests already seated during [time, time + turn) on that date
function coversAt(reservations, settings, dateStr, time, ignoreId) {
  const t = toMinutes(time);
  const turn = settings.tableTurnMinutes;
  return reservations
    .filter((r) => r.date === dateStr && r.id !== ignoreId)
    .filter((r) => r.status === "pending" || r.status === "confirmed")
    .filter((r) => {
      const s = toMinutes(r.time);
      return s < t + turn && t < s + turn; // the two sittings overlap
    })
    .reduce((sum, r) => sum + r.guests, 0);
}

function availability(data, dateStr, guests, timeZone) {
  const { settings, reservations } = data;
  return baseSlots(settings, dateStr, timeZone).map((time) => {
    const left = settings.maxCoversPerSlot - coversAt(reservations, settings, dateStr, time);
    return { time, available: left >= guests, seatsLeft: Math.max(0, left) };
  });
}

function dateProblem(settings, dateStr, timeZone) {
  if (!isRealDate(dateStr)) return "Please choose a valid date.";
  const today = nowIn(timeZone).date;
  if (dateStr < today) return "Please choose a date from today onwards.";
  if (dateStr > addDays(today, settings.bookingWindowDays))
    return `We take bookings up to ${settings.bookingWindowDays} days ahead.`;
  if (!hoursForDate(settings, dateStr)) return "We're closed that day — please pick another date.";
  return "";
}

const clean = (v, max) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");

// Validate a booking from the website. Returns { errors, booking }.
function validateBooking(input, data, timeZone) {
  const { settings } = data;
  const errors = {};
  const booking = {
    name: clean(input.name, 80),
    contact: clean(input.contact, 120),
    date: clean(input.date, 10),
    time: clean(input.time, 5),
    guests: Number(input.guests),
    notes: typeof input.notes === "string" ? input.notes.trim().slice(0, 400) : "",
  };

  if (booking.name.length < 2) errors.name = "Please enter your name.";

  if (!booking.contact) errors.contact = "Please enter a phone number or email.";
  else if (!EMAIL_RE.test(booking.contact) && !PHONE_RE.test(booking.contact))
    errors.contact = "Enter a valid phone number or email.";

  const dp = dateProblem(settings, booking.date, timeZone);
  if (dp) errors.date = dp;

  if (!Number.isInteger(booking.guests) || booking.guests < 1)
    errors.guests = "Please choose the number of guests.";
  else if (booking.guests > settings.maxGuestsPerBooking)
    errors.guests = `For more than ${settings.maxGuestsPerBooking} guests, please call us.`;

  if (!TIME_RE.test(booking.time)) errors.time = "Please choose a time.";
  else if (!errors.date && !baseSlots(settings, booking.date, timeZone).includes(booking.time))
    errors.time = "That time isn't available — please choose another.";
  else if (!errors.date && !errors.guests) {
    const left = settings.maxCoversPerSlot - coversAt(data.reservations, settings, booking.date, booking.time);
    if (left < booking.guests) errors.time = "Sorry, that time just filled up — please choose another.";
  }

  return { errors, booking };
}

module.exports = {
  nowIn,
  isRealDate,
  addDays,
  availability,
  validateBooking,
  dateProblem,
  hoursForDate,
  TIME_RE,
  DATE_RE,
};
