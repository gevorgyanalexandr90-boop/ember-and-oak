# Ember & Oak — website backend

A small, dependency-free Node.js server for the Ember & Oak website. It:

- **Serves the website** (`public/index.html`) and a **staff dashboard** at `/admin`
- **Takes table bookings** from the website, with live availability, so a full time slot can't be double-booked
- Lets staff **confirm / decline / seat / cancel** bookings, add phone bookings, leave staff notes and **export to CSV**
- Lets staff **edit the menu** (dishes, prices, photos, tags, hide/show, categories) and **opening hours, holidays and booking rules** — the website updates instantly
- Optionally **pings you on Telegram** (or Slack/Discord/any webhook) for every new booking

No database or `npm install` needed — just Node.js 18 or newer.

## Run it on your computer

**Windows:** copy `settings.example.bat` to `settings.bat`, set your password in it, then double-click `start.bat`.
It starts the server and opens the admin page. `settings.bat` is git-ignored, so your password never reaches GitHub.

**Any system:**

```bash
cp .env.example .env      # then set ADMIN_PASSWORD
PORT=3010 node server.js  # or: npm start
```

- Website: <http://localhost:3010/>
- Admin: <http://localhost:3010/admin> (log in with `ADMIN_PASSWORD`)
- Tests: `npm test` (end-to-end checks, using a throwaway data folder and a fake database)

## Folder layout

```
server.js          the server: API routes, admin login, static files
api/index.js       entry point when running on Vercel
vercel.json        Vercel settings (static site from public/, /api → server)
lib/booking.js     time slots, capacity and booking validation
lib/store.js       storage: data/db.json locally, Upstash Redis on Vercel
lib/seed.js        starting menu, hours and settings (first run only)
public/index.html  the website, now connected to the API
public/admin.html  the staff dashboard
public/images/     put hero.jpg etc. here
data/db.json       all your data (created on first run) — back it up
```

## How bookings work

1. The guest picks a date; the site asks `/api/availability` which times still have room.
2. **Capacity** = "Seats in the restaurant" (default 40). Each booking holds its seats for "Table time" (default 120 min), so a 19:00 party of 4 also counts against 19:30–20:30.
3. On submit the server re-checks everything (date, opening hours, closed dates, party size, seats left) and saves the booking as **pending** — or **confirmed** if you turn on auto-confirm.
4. The guest gets a reference code like `EO-L2RXYP`; you get a Telegram/webhook message if configured.
5. Pending and confirmed bookings use seats; declined, cancelled and no-show bookings free them.

All dates use `RESTAURANT_TZ`, so it behaves correctly even if the server is in another country.

## Put it online

### Vercel (recommended)

1. Import this GitHub repo in Vercel (**Add New → Project**). No build settings needed — `vercel.json` handles it.
2. **Add a database:** project → **Storage** → **Upstash for Redis** (free plan) → connect it to the project. It adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` automatically. Vercel's disk is wiped on every deploy, so without this nothing could be saved.
3. **Set your password:** project → **Settings → Environment Variables** → add `ADMIN_PASSWORD` (long and private). Optional: `RESTAURANT_TZ` (default `Asia/Yerevan`), `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID`.
4. **Redeploy** (Deployments → ⋯ → Redeploy) so the new settings are used.

The website is then at `https://<project>.vercel.app` and the admin at `/admin`. Every push to GitHub redeploys automatically.

### Render / Railway
1. Push this folder to a GitHub repo (`.env` and `data/` are git-ignored).
2. Create a new *Web Service* from the repo. Start command: `node server.js`.
3. Add the environment variables from `.env.example` (`ADMIN_PASSWORD`, `RESTAURANT_TZ`, `TRUST_PROXY=1`).
4. **Add a persistent disk** mounted at e.g. `/var/data` and set `DATA_DIR=/var/data` — without it, bookings are lost on every redeploy.

**Your own VPS**
Run it with `pm2 start server.js --name ember-oak` (or a systemd service) behind Nginx/Caddy with HTTPS, and set `TRUST_PROXY=1`.

Website hosted separately (e.g. Netlify)? Set `API_BASE` at the top of the APP script in `index.html` to the server's address, and add the site's address to `ALLOWED_ORIGINS`.

## Backups

On Vercel, your data is in the Upstash database (Upstash has its own backups; you can also export bookings as CSV from the admin page).
Locally, everything lives in `data/db.json`. Copy that file somewhere safe regularly (a daily cron job is plenty). To restore, stop the server, put the file back, start it again.

## API

Public:

| Method | Path | What it does |
|---|---|---|
| GET | `/api/health` | Health check |
| GET | `/api/config` | Opening hours, booking rules, currency, today's date |
| GET | `/api/menu` | Categories and visible dishes |
| GET | `/api/availability?date=YYYY-MM-DD&guests=2` | Time slots with `available` and `seatsLeft` |
| POST | `/api/reservations` | Create a booking: `{name, contact, date, time, guests, notes}` → `201` or `422 {errors}` |

Admin (needs the login cookie from `POST /api/admin/login {password}`):

| Method | Path | What it does |
|---|---|---|
| GET | `/api/admin/reservations?from=&to=&status=&q=` | List / filter / search bookings |
| GET | `/api/admin/reservations.csv` | Same, as a spreadsheet |
| POST | `/api/admin/reservations` | Add a phone booking |
| PATCH | `/api/admin/reservations/:id` | Change status, staff note, date, time or guests |
| DELETE | `/api/admin/reservations/:id` | Delete permanently |
| GET | `/api/admin/menu` | Full menu, including hidden dishes |
| POST / PUT / DELETE | `/api/admin/menu/items[/:id]` | Add / edit / delete a dish |
| PUT | `/api/admin/menu/categories` | Rename / reorder / add categories |
| GET / PUT | `/api/admin/settings` | Hours, closed dates, capacity and other rules |

## Security notes

- Admin password is compared in constant time; logins are rate-limited (8 per 15 min per IP).
- Sessions are signed, `HttpOnly`, `SameSite=Strict` cookies (12 h); `Secure` is added automatically over HTTPS.
- All write requests must be JSON, which blocks cross-site form attacks.
- Bookings are rate-limited (5 per 10 min per IP) and have a hidden spam-trap field.
- Everything from guests is validated on the server and shown with `textContent`, never as HTML.
- CSV export guards against spreadsheet formula injection.

## Growing later

- **Email/SMS confirmations to guests:** add a call in `notifyNewBooking()` (server.js) to a service like Resend, Postmark or Twilio, and another when the status changes to `confirmed`.
- **More than one server / heavy traffic:** replace `lib/store.js` with SQLite or Postgres; the rest of the code only uses `read()` and `update()`.
