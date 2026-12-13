/* =========================================================
   Ember & Oak — backend server
   No dependencies: needs only Node.js 18 or newer.

     node server.js          (or: npm start)

   Website:   http://localhost:3000/
   Admin:     http://localhost:3000/admin
   Settings:  .env file (copy .env.example)
   ========================================================= */

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

loadEnvFile(path.join(__dirname, ".env"));

const { createStore } = require("./lib/store");
const B = require("./lib/booking");

/* ---------------------------------------------------------
   CONFIG
   --------------------------------------------------------- */
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const TZ = process.env.RESTAURANT_TZ || "Asia/Yerevan";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const DATA_DIR = path.resolve(__dirname, process.env.DATA_DIR || "data");
const PUBLIC_DIR = path.join(__dirname, "public");
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const SESSION_HOURS = 12;

try {
  new Intl.DateTimeFormat("en", { timeZone: TZ });
} catch {
  console.error(`RESTAURANT_TZ "${TZ}" is not a valid time zone (e.g. Asia/Yerevan).`);
  process.exit(1);
}

const ON_VERCEL = Boolean(process.env.VERCEL);

// Storage: data/db.json on your computer, Upstash Redis on Vercel (see lib/store.js)
let store = null;
let storeError = null;
try {
  store = createStore(DATA_DIR);
} catch (err) {
  storeError = err.message;
  console.error(err.message);
}

// Key that signs admin login cookies. On Vercel (no lasting disk) it is
// derived from ADMIN_PASSWORD unless SESSION_SECRET is set; changing the
// password then also logs everyone out.
const SESSION_SECRET =
  process.env.SESSION_SECRET ||
  (ON_VERCEL || !store
    ? crypto.createHash("sha256").update("ember-oak-session:" + ADMIN_PASSWORD).digest("hex")
    : persistentSecret());

/* ---------------------------------------------------------
   SMALL HTTP HELPERS
   --------------------------------------------------------- */
class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function send(res, status, body, headers = {}) {
  const isString = typeof body === "string" || Buffer.isBuffer(body);
  res.writeHead(status, {
    "Content-Type": isString ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(isString ? body : JSON.stringify(body));
}

async function readJson(req) {
  const type = req.headers["content-type"] || "";
  // Requiring JSON also blocks cross-site form posts (CSRF)
  if (!type.includes("application/json")) throw new HttpError(415, "Send JSON (Content-Type: application/json).");
  // On Vercel the platform has already read the body
  if (req.body !== undefined && typeof req.body !== "string" && !Buffer.isBuffer(req.body)) {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw new HttpError(400, "Invalid JSON.");
    return req.body;
  }
  if (typeof req.body === "string" || Buffer.isBuffer(req.body)) {
    try {
      const parsed = JSON.parse(String(req.body) || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {}
    throw new HttpError(400, "Invalid JSON.");
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 50_000) throw new HttpError(413, "Request too large.");
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
}

function clientIp(req) {
  if (process.env.TRUST_PROXY === "1" || ON_VERCEL) {
    const fwd = req.headers["x-forwarded-for"];
    if (fwd) return fwd.split(",")[0].trim();
  }
  return req.socket.remoteAddress || "unknown";
}

// Simple in-memory rate limiter: max `limit` hits per `windowMs` per key
const hits = new Map();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || entry.reset < now) {
    hits.set(key, { count: 1, reset: now + windowMs });
    return;
  }
  entry.count++;
  if (entry.count > limit) {
    const wait = Math.ceil((entry.reset - now) / 1000);
    throw new HttpError(429, `Too many requests — please try again in ${wait} seconds.`);
  }
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
}, 60_000).unref();

/* ---------------------------------------------------------
   ADMIN AUTH (signed session cookie)
   --------------------------------------------------------- */
const sign = (value) => crypto.createHmac("sha256", SESSION_SECRET).update(value).digest("base64url");

function makeSession() {
  const payload = `${Date.now() + SESSION_HOURS * 3600_000}.${crypto.randomBytes(9).toString("base64url")}`;
  return `${payload}.${sign(payload)}`;
}

function validSession(token) {
  if (!token) return false;
  const i = token.lastIndexOf(".");
  if (i < 0) return false;
  const payload = token.slice(0, i);
  const sig = Buffer.from(token.slice(i + 1));
  const expected = Buffer.from(sign(payload));
  if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) return false;
  return Number(payload.split(".")[0]) > Date.now();
}

function cookies(req) {
  const out = {};
  (req.headers.cookie || "").split(";").forEach((c) => {
    const i = c.indexOf("=");
    if (i > 0) out[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim());
  });
  return out;
}

function sessionCookie(req, value, maxAge) {
  const secure = req.socket.encrypted || req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  return `eo_admin=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}

function passwordMatches(input) {
  if (!ADMIN_PASSWORD || typeof input !== "string") return false;
  const a = crypto.createHash("sha256").update(input).digest();
  const b = crypto.createHash("sha256").update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

function requireAdmin(req) {
  if (!validSession(cookies(req).eo_admin)) throw new HttpError(401, "Please log in.");
}

/* ---------------------------------------------------------
   NOTIFICATIONS (optional): Telegram and/or a webhook
   --------------------------------------------------------- */
async function notifyNewBooking(r) {
  const text =
    `New booking ${r.id}\n` +
    `${r.name} · ${r.guests} guest${r.guests > 1 ? "s" : ""}\n` +
    `${r.date} at ${r.time}\n` +
    `Contact: ${r.contact}` +
    (r.notes ? `\nNotes: ${r.notes}` : "");

  const jobs = [];
  const { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, NOTIFY_WEBHOOK_URL } = process.env;
  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
    jobs.push(
      fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text }),
      })
    );
  }
  if (NOTIFY_WEBHOOK_URL) {
    // "text" works for Slack, "content" for Discord; full data for anything else
    jobs.push(
      fetch(NOTIFY_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, content: text, reservation: r }),
      })
    );
  }
  if (!jobs.length) return;
  // Wait (max 4 s) so the message is sent before a serverless function is paused
  const timeout = new Promise((resolve) => setTimeout(resolve, 4000, "timeout"));
  const results = await Promise.race([Promise.allSettled(jobs), timeout]);
  if (results === "timeout") return console.error("Notification timed out.");
  results.forEach((x) => {
    if (x.status === "rejected") console.error("Notification failed:", x.reason.message);
    else if (!x.value.ok) console.error("Notification failed: HTTP", x.value.status);
  });
}

/* ---------------------------------------------------------
   VALIDATION FOR ADMIN EDITS
   --------------------------------------------------------- */
const DIETARY_TAGS = ["V", "VG", "GF", "Spicy", "Signature"];
const STATUSES = ["pending", "confirmed", "declined", "cancelled", "seated", "no-show"];

function validateMenuItem(input, categories) {
  const errors = {};
  const item = {
    category: String(input.category || ""),
    name: String(input.name || "").trim().slice(0, 80),
    price: Number(input.price),
    description: String(input.description || "").trim().slice(0, 240),
    image: String(input.image || "").trim().slice(0, 1000),
    dietaryTags: Array.isArray(input.dietaryTags) ? input.dietaryTags.filter((t) => DIETARY_TAGS.includes(t)) : [],
    available: input.available !== false,
    sort: Number.isFinite(Number(input.sort)) ? Number(input.sort) : 0,
  };
  if (!categories.some((c) => c.id === item.category)) errors.category = "Choose a category.";
  if (!item.name) errors.name = "Name is required.";
  if (!Number.isFinite(item.price) || item.price < 0) errors.price = "Price must be a number.";
  if (item.image && !/^(https?:\/\/|\/|images\/)/.test(item.image))
    errors.image = "Use a web address (https://…) or a path like images/dish.jpg.";
  return { errors, item };
}

function validateSettings(input, current) {
  const errors = {};
  const s = { ...current };
  const int = (key, min, max) => {
    if (input[key] === undefined) return;
    const n = Number(input[key]);
    if (!Number.isInteger(n) || n < min || n > max) errors[key] = `Must be a whole number from ${min} to ${max}.`;
    else s[key] = n;
  };
  int("bookingIntervalMinutes", 5, 240);
  int("lastBookingBeforeClose", 0, 600);
  int("minNoticeMinutes", 0, 2880);
  int("maxGuestsPerBooking", 1, 100);
  int("maxCoversPerSlot", 1, 2000);
  int("tableTurnMinutes", 15, 600);
  int("bookingWindowDays", 1, 730);

  if (input.currency !== undefined) s.currency = String(input.currency).slice(0, 5);
  if (input.restaurantName !== undefined) s.restaurantName = String(input.restaurantName).trim().slice(0, 80);
  if (input.autoConfirm !== undefined) s.autoConfirm = Boolean(input.autoConfirm);

  if (input.closedDates !== undefined) {
    if (!Array.isArray(input.closedDates) || !input.closedDates.every(B.isRealDate))
      errors.closedDates = "Dates must look like 2026-12-25.";
    else s.closedDates = [...new Set(input.closedDates)].sort();
  }

  if (input.hours !== undefined) {
    const ok =
      Array.isArray(input.hours) &&
      input.hours.length === 7 &&
      input.hours.every(
        (h, i) =>
          h.day === i &&
          ((h.open === null && h.close === null) || (B.TIME_RE.test(h.open) && B.TIME_RE.test(h.close)))
      );
    if (!ok) errors.hours = "Each day needs an opening and closing time (HH:MM), or be marked closed.";
    else s.hours = input.hours.map((h, i) => ({ day: i, label: current.hours[i].label, open: h.open, close: h.close }));
  }
  return { errors, settings: s };
}

function newReservationId(existing) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
  let id;
  do {
    id = "EO-" + Array.from(crypto.randomBytes(6), (b) => alphabet[b % alphabet.length]).join("");
  } while (existing.some((r) => r.id === id));
  return id;
}

function publicConfig(settings) {
  const { hours, currency, bookingIntervalMinutes, lastBookingBeforeClose, maxGuestsPerBooking, closedDates, bookingWindowDays, restaurantName } = settings;
  return {
    restaurantName,
    currency,
    hours,
    bookingIntervalMinutes,
    lastBookingBeforeClose,
    maxGuestsPerBooking,
    closedDates,
    bookingWindowDays,
    timeZone: TZ,
    today: B.nowIn(TZ).date,
  };
}

const csvCell = (v) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/* ---------------------------------------------------------
   ROUTES
   --------------------------------------------------------- */
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "/?$");
  routes.push({ method, re, keys, handler });
};

/* ----- Public API ----- */

route("GET", "/api/health", () => ({ ok: true, storage: store.kind, time: new Date().toISOString() }));

route("GET", "/api/config", async () => publicConfig((await store.read()).settings));

route("GET", "/api/menu", async () => {
  const { settings, categories, menuItems } = await store.read();
  const items = menuItems
    .filter((i) => i.available)
    .sort((a, b) => a.sort - b.sort || a.id - b.id)
    .map(({ available, sort, ...rest }) => rest);
  return { currency: settings.currency, categories, items };
});

route("GET", "/api/availability", async ({ query }) => {
  const data = await store.read();
  const date = query.get("date") || "";
  const guests = Math.max(1, Number(query.get("guests")) || 1);
  const problem = B.dateProblem(data.settings, date, TZ);
  if (problem) return { date, open: false, message: problem, slots: [] };
  return { date, open: true, slots: B.availability(data, date, guests, TZ) };
});

route("POST", "/api/reservations", async ({ req }) => {
  rateLimit("book:" + clientIp(req), 5, 10 * 60_000);
  const input = await readJson(req);

  // Honeypot: the hidden "website" field is only filled in by bots
  if (input.website) return { status: 201, body: { ok: true, reservation: { id: "EO-THANKS" } } };

  // Validate and save in one step, so two people can't take the last seats at once
  const reservation = await store.update((data) => {
    const { errors, booking } = B.validateBooking(input, data, TZ);
    if (Object.keys(errors).length) throw new HttpError(422, "Please check the form.", { errors });
    const now = new Date().toISOString();
    const r = {
      id: newReservationId(data.reservations),
      ...booking,
      status: data.settings.autoConfirm ? "confirmed" : "pending",
      staffNotes: "",
      createdAt: now,
      updatedAt: now,
    };
    data.reservations.push(r);
    return r;
  });

  await notifyNewBooking(reservation);
  const { id, name, date, time, guests, status } = reservation;
  return { status: 201, body: { ok: true, reservation: { id, name, date, time, guests, status } } };
});

/* ----- Admin API ----- */

route("POST", "/api/admin/login", async ({ req }) => {
  if (!ADMIN_PASSWORD) throw new HttpError(503, "Admin is disabled: set ADMIN_PASSWORD (in .env, settings.bat, or Vercel → Settings → Environment Variables).");
  rateLimit("login:" + clientIp(req), 8, 15 * 60_000);
  const { password } = await readJson(req);
  if (!passwordMatches(password)) throw new HttpError(401, "Wrong password.");
  return { body: { ok: true }, headers: { "Set-Cookie": sessionCookie(req, makeSession(), SESSION_HOURS * 3600) } };
});

route("POST", "/api/admin/logout", ({ req }) => ({
  body: { ok: true },
  headers: { "Set-Cookie": sessionCookie(req, "", 0) },
}));

route("GET", "/api/admin/me", ({ req }) => {
  requireAdmin(req);
  return { ok: true, timeZone: TZ, today: B.nowIn(TZ).date };
});

// List bookings. Filters: ?from=YYYY-MM-DD&to=YYYY-MM-DD&status=pending&q=search
async function filterReservations(query) {
  const { reservations } = await store.read();
  const from = query.get("from");
  const to = query.get("to");
  const status = query.get("status");
  const q = (query.get("q") || "").toLowerCase();
  return reservations
    .filter((r) => (!from || r.date >= from) && (!to || r.date <= to))
    .filter((r) => !status || r.status === status)
    .filter((r) => !q || [r.id, r.name, r.contact, r.notes].join(" ").toLowerCase().includes(q))
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

route("GET", "/api/admin/reservations", async ({ req, query }) => {
  requireAdmin(req);
  return { reservations: await filterReservations(query) };
});

route("GET", "/api/admin/reservations.csv", async ({ req, query }) => {
  requireAdmin(req);
  const cols = ["id", "date", "time", "guests", "name", "contact", "status", "notes", "staffNotes", "createdAt"];
  const rows = (await filterReservations(query)).map((r) => cols.map((c) => csvCell(r[c])).join(","));
  return {
    raw: "﻿" + [cols.join(","), ...rows].join("\r\n"),
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="reservations-${B.nowIn(TZ).date}.csv"`,
    },
  };
});

// Staff can add phone bookings too (skips the "too soon" / capacity checks)
route("POST", "/api/admin/reservations", async ({ req }) => {
  requireAdmin(req);
  const input = await readJson(req);
  const r = await store.update((data) => {
    const errors = {};
    const name = String(input.name || "").trim().slice(0, 80);
    const guests = Number(input.guests);
    if (name.length < 2) errors.name = "Name is required.";
    if (!B.isRealDate(input.date)) errors.date = "Valid date required.";
    if (!B.TIME_RE.test(input.time || "")) errors.time = "Time like 19:30 required.";
    if (!Number.isInteger(guests) || guests < 1) errors.guests = "Guests required.";
    if (Object.keys(errors).length) throw new HttpError(422, "Please check the form.", { errors });
    const now = new Date().toISOString();
    const res = {
      id: newReservationId(data.reservations),
      name,
      contact: String(input.contact || "").trim().slice(0, 120),
      date: input.date,
      time: input.time,
      guests,
      notes: String(input.notes || "").trim().slice(0, 400),
      status: STATUSES.includes(input.status) ? input.status : "confirmed",
      staffNotes: String(input.staffNotes || "").trim().slice(0, 400),
      createdAt: now,
      updatedAt: now,
    };
    data.reservations.push(res);
    return res;
  });
  return { status: 201, body: { reservation: r } };
});

route("PATCH", "/api/admin/reservations/:id", async ({ req, params }) => {
  requireAdmin(req);
  const input = await readJson(req);
  const r = await store.update((data) => {
    const res = data.reservations.find((x) => x.id === params.id);
    if (!res) throw new HttpError(404, "Booking not found.");
    if (input.status !== undefined) {
      if (!STATUSES.includes(input.status)) throw new HttpError(422, "Unknown status.");
      res.status = input.status;
    }
    if (input.staffNotes !== undefined) res.staffNotes = String(input.staffNotes).slice(0, 400);
    if (input.date !== undefined) {
      if (!B.isRealDate(input.date)) throw new HttpError(422, "Invalid date.");
      res.date = input.date;
    }
    if (input.time !== undefined) {
      if (!B.TIME_RE.test(input.time)) throw new HttpError(422, "Invalid time.");
      res.time = input.time;
    }
    if (input.guests !== undefined) {
      const g = Number(input.guests);
      if (!Number.isInteger(g) || g < 1) throw new HttpError(422, "Invalid guest count.");
      res.guests = g;
    }
    res.updatedAt = new Date().toISOString();
    return res;
  });
  return { reservation: r };
});

route("DELETE", "/api/admin/reservations/:id", async ({ req, params }) => {
  requireAdmin(req);
  await store.update((data) => {
    const i = data.reservations.findIndex((x) => x.id === params.id);
    if (i < 0) throw new HttpError(404, "Booking not found.");
    data.reservations.splice(i, 1);
  });
  return { ok: true };
});

route("GET", "/api/admin/menu", async ({ req }) => {
  requireAdmin(req);
  const { categories, menuItems, settings } = await store.read();
  return { currency: settings.currency, categories, items: menuItems.sort((a, b) => a.sort - b.sort || a.id - b.id), dietaryTags: DIETARY_TAGS };
});

route("POST", "/api/admin/menu/items", async ({ req }) => {
  requireAdmin(req);
  const input = await readJson(req);
  const item = await store.update((data) => {
    const { errors, item } = validateMenuItem(input, data.categories);
    if (Object.keys(errors).length) throw new HttpError(422, "Please check the form.", { errors });
    item.id = data.menuItems.reduce((m, i) => Math.max(m, i.id), 0) + 1;
    if (input.sort === undefined) item.sort = data.menuItems.reduce((m, i) => Math.max(m, i.sort), 0) + 1;
    data.menuItems.push(item);
    return item;
  });
  return { status: 201, body: { item } };
});

route("PUT", "/api/admin/menu/items/:id", async ({ req, params }) => {
  requireAdmin(req);
  const input = await readJson(req);
  const item = await store.update((data) => {
    const i = data.menuItems.findIndex((x) => x.id === Number(params.id));
    if (i < 0) throw new HttpError(404, "Dish not found.");
    const { errors, item } = validateMenuItem({ ...data.menuItems[i], ...input }, data.categories);
    if (Object.keys(errors).length) throw new HttpError(422, "Please check the form.", { errors });
    data.menuItems[i] = { ...item, id: data.menuItems[i].id };
    return data.menuItems[i];
  });
  return { item };
});

route("DELETE", "/api/admin/menu/items/:id", async ({ req, params }) => {
  requireAdmin(req);
  await store.update((data) => {
    const i = data.menuItems.findIndex((x) => x.id === Number(params.id));
    if (i < 0) throw new HttpError(404, "Dish not found.");
    data.menuItems.splice(i, 1);
  });
  return { ok: true };
});

// Replace the category list: [{ id, label }, …] in tab order
route("PUT", "/api/admin/menu/categories", async ({ req }) => {
  requireAdmin(req);
  const { categories } = await readJson(req);
  const cats = await store.update((data) => {
    if (!Array.isArray(categories) || !categories.length) throw new HttpError(422, "At least one category is needed.");
    const clean = categories.map((c) => ({
      id: String(c.id || c.label || "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
      label: String(c.label || "").trim().slice(0, 40),
    }));
    if (clean.some((c) => !c.id || !c.label)) throw new HttpError(422, "Every category needs a name.");
    if (new Set(clean.map((c) => c.id)).size !== clean.length) throw new HttpError(422, "Category names must be different.");
    const used = new Set(data.menuItems.map((i) => i.category));
    const removed = [...used].filter((id) => !clean.some((c) => c.id === id));
    if (removed.length) throw new HttpError(422, `Move or delete the dishes in "${removed.join(", ")}" first.`);
    data.categories = clean;
    return clean;
  });
  return { categories: cats };
});

route("GET", "/api/admin/settings", async ({ req }) => {
  requireAdmin(req);
  return { settings: (await store.read()).settings, timeZone: TZ };
});

route("PUT", "/api/admin/settings", async ({ req }) => {
  requireAdmin(req);
  const input = await readJson(req);
  const settings = await store.update((data) => {
    const { errors, settings } = validateSettings(input, data.settings);
    if (Object.keys(errors).length) throw new HttpError(422, "Please check the settings.", { errors });
    data.settings = settings;
    return settings;
  });
  return { settings };
});

/* ---------------------------------------------------------
   STATIC FILES (public/)
   --------------------------------------------------------- */
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function serveStatic(req, res, pathname) {
  if (pathname === "/admin") pathname = "/admin.html";
  if (pathname.endsWith("/")) pathname += "index.html";
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, "Bad request");
  }
  const file = path.normalize(path.join(PUBLIC_DIR, decoded));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, "Forbidden");

  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return send(res, 404, "Not found");
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=86400",
    });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

/* ---------------------------------------------------------
   SERVER
   --------------------------------------------------------- */
async function handler(req, res) {
  const url = new URL(req.url, "http://localhost");
  let { pathname } = url;
  // Vercel rewrite fallback: /api/index?__path=menu → /api/menu
  if (url.searchParams.has("__path")) {
    pathname = "/api/" + url.searchParams.get("__path");
    url.searchParams.delete("__path");
  }

  // Security headers for every response
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");

  // CORS — only needed if the website is hosted on a different domain from this API
  const origin = req.headers.origin;
  const isPublicApi = pathname.startsWith("/api/") && !pathname.startsWith("/api/admin");
  // Pages opened on this computer (VS Code Live Server, or as a file) may use the public API too
  const isLocalPage = origin === "null" || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin || "");
  if (origin && isPublicApi && (ALLOWED_ORIGINS.includes(origin) || isLocalPage)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return send(res, 204, "");
  }

  if (!pathname.startsWith("/api/")) {
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed");
    return serveStatic(req, res, pathname);
  }

  if (!store) return send(res, 503, { error: storeError });

  const match = routes
    .map((r) => ({ r, m: r.method === req.method && pathname.match(r.re) }))
    .find((x) => x.m);
  if (!match) {
    const exists = routes.some((r) => r.re.test(pathname));
    return send(res, exists ? 405 : 404, { error: exists ? "Method not allowed." : "Not found." });
  }

  const params = {};
  match.r.keys.forEach((k, i) => (params[k] = decodeURIComponent(match.m[i + 1])));

  try {
    const out = await match.r.handler({ req, res, params, query: url.searchParams });
    if (out && out.raw !== undefined) return send(res, 200, out.raw, out.headers);
    if (out && (out.body !== undefined || out.status)) return send(res, out.status || 200, out.body ?? {}, out.headers);
    return send(res, 200, out ?? {});
  } catch (err) {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message, ...err.extra });
    console.error(err);
    return send(res, 500, { error: "Something went wrong on our side. Please try again." });
  }
}

const server = http.createServer(handler);

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Ember & Oak backend running`);
    console.log(`  Website: http://localhost:${PORT}/`);
    console.log(`  Admin:   http://localhost:${PORT}/admin`);
    console.log(`  Time zone: ${TZ} (today is ${B.nowIn(TZ).date})`);
    if (!ADMIN_PASSWORD) console.warn("  ⚠ ADMIN_PASSWORD is not set — the admin page is disabled.");
    else if (ADMIN_PASSWORD.length < 10) console.warn("  ⚠ ADMIN_PASSWORD is short — use at least 10 characters.");
  });
}

module.exports = server;
module.exports.handler = handler; // used by api/index.js on Vercel

/* ---------------------------------------------------------
   HELPERS
   --------------------------------------------------------- */
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

// Session-signing key: created once and kept in data/.session-secret
function persistentSecret() {
  const file = path.join(DATA_DIR, ".session-secret");
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    const secret = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(file, secret, { mode: 0o600 });
    return secret;
  }
}
