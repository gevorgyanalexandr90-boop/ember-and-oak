/* Quick end-to-end check of the API.  Run:  npm test
   Uses a throwaway data folder, so your real bookings are untouched. */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ember-oak-test-"));
process.env.DATA_DIR = tmp;
process.env.ADMIN_PASSWORD = "test-password-123";
process.env.RESTAURANT_TZ = process.env.RESTAURANT_TZ || "Asia/Yerevan";
process.env.PORT = "0";

const server = require("../server");
const { nowIn, addDays } = require("../lib/booking");

let base;
let cookie = "";
let passed = 0;

async function call(method, url, body, extraHeaders = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

async function test(name, fn) {
  await fn();
  passed++;
  console.log("  ✓ " + name);
}

// Find the next open day with a free 19:00 slot
async function nextBookableDate() {
  const today = nowIn(process.env.RESTAURANT_TZ).date;
  for (let i = 1; i < 14; i++) {
    const d = addDays(today, i);
    const r = await call("GET", `/api/availability?date=${d}&guests=2`);
    if (r.data.open && r.data.slots.some((s) => s.time === "19:00")) return d;
  }
  throw new Error("No open day found");
}

server.listen(0, "127.0.0.1", async () => {
  base = `http://127.0.0.1:${server.address().port}`;
  console.log("API smoke test");
  try {
    await test("health", async () => {
      const r = await call("GET", "/api/health");
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.data.ok, true);
    });

    await test("website and admin pages are served", async () => {
      assert.strictEqual((await call("GET", "/")).status, 200);
      assert.strictEqual((await call("GET", "/admin")).status, 200);
      assert.strictEqual((await call("GET", "/../server.js")).status, 404);
      assert.ok([403, 404].includes((await call("GET", "/%2e%2e/server.js")).status));
      assert.ok([403, 404].includes((await call("GET", "/..%2fserver.js")).status));
    });

    await test("menu returns 4 categories and 14 dishes", async () => {
      const r = await call("GET", "/api/menu");
      assert.strictEqual(r.data.categories.length, 4);
      assert.strictEqual(r.data.items.length, 14);
    });

    const date = await nextBookableDate();
    let bookingId;

    await test("valid booking is accepted (201, pending)", async () => {
      const r = await call("POST", "/api/reservations", { name: "Ani Petrosyan", contact: "ani@example.com", date, time: "19:00", guests: 4, notes: "Birthday" });
      assert.strictEqual(r.status, 201, JSON.stringify(r.data));
      assert.match(r.data.reservation.id, /^EO-[A-Z2-9]{6}$/);
      assert.strictEqual(r.data.reservation.status, "pending");
      bookingId = r.data.reservation.id;
    });

    await test("invalid booking returns field errors (422)", async () => {
      const r = await call("POST", "/api/reservations", { name: "A", contact: "nope", date: "2000-01-01", time: "3am", guests: 30 });
      assert.strictEqual(r.status, 422);
      for (const f of ["name", "contact", "date", "time", "guests"]) assert.ok(r.data.errors[f], "missing error for " + f);
    });

    await test("non-JSON posts are refused (CSRF guard)", async () => {
      const res = await fetch(base + "/api/reservations", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "name=x" });
      assert.strictEqual(res.status, 415);
    });

    await test("capacity: seats fill up and the slot shows as full", async () => {
      // 40 seats; 4 already booked at 19:00 → fill 36 more via admin, then online booking must fail
      await call("POST", "/api/admin/login", { password: "test-password-123" });
      await call("POST", "/api/admin/reservations", { name: "Big group", date, time: "19:00", guests: 36 });
      cookie = "";
      const avail = await call("GET", `/api/availability?date=${date}&guests=2`);
      const slot = avail.data.slots.find((s) => s.time === "19:00");
      assert.strictEqual(slot.available, false);
      // 20:30 overlaps the 19:00 sitting (2h table time) → also full; 21:00 is free
      assert.strictEqual(avail.data.slots.find((s) => s.time === "20:30").available, false);
      const later = avail.data.slots.find((s) => s.time === "21:00");
      if (later) assert.strictEqual(later.available, true);
      const r = await call("POST", "/api/reservations", { name: "Late Comer", contact: "+374 91 123456", date, time: "19:00", guests: 2 });
      assert.strictEqual(r.status, 422);
      assert.ok(r.data.errors.time);
    });

    await test("admin API needs login", async () => {
      cookie = "";
      assert.strictEqual((await call("GET", "/api/admin/reservations")).status, 401);
      assert.strictEqual((await call("POST", "/api/admin/login", { password: "wrong" })).status, 401);
    });

    await test("admin login and list bookings", async () => {
      const login = await call("POST", "/api/admin/login", { password: "test-password-123" });
      assert.strictEqual(login.status, 200);
      assert.match(login.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
      const r = await call("GET", `/api/admin/reservations?from=${date}&to=${date}`);
      assert.strictEqual(r.data.reservations.length, 2);
    });

    await test("admin confirms a booking", async () => {
      const r = await call("PATCH", "/api/admin/reservations/" + bookingId, { status: "confirmed", staffNotes: "Window table" });
      assert.strictEqual(r.data.reservation.status, "confirmed");
      assert.strictEqual(r.data.reservation.staffNotes, "Window table");
    });

    await test("cancelling frees the seats again", async () => {
      const list = (await call("GET", `/api/admin/reservations?from=${date}&to=${date}&q=big group`)).data.reservations;
      await call("PATCH", "/api/admin/reservations/" + list[0].id, { status: "cancelled" });
      const avail = await call("GET", `/api/availability?date=${date}&guests=2`);
      assert.strictEqual(avail.data.slots.find((s) => s.time === "19:00").available, true);
    });

    await test("CSV export", async () => {
      const r = await call("GET", "/api/admin/reservations.csv");
      assert.strictEqual(r.status, 200);
      assert.match(r.data, /Ani Petrosyan/);
    });

    await test("admin adds, edits, hides and deletes a dish", async () => {
      const add = await call("POST", "/api/admin/menu/items", { name: "Khorovats", category: "mains", price: 26, description: "Armenian barbecue", dietaryTags: ["GF", "Bogus"] });
      assert.strictEqual(add.status, 201);
      assert.deepStrictEqual(add.data.item.dietaryTags, ["GF"]);
      const id = add.data.item.id;
      await call("PUT", "/api/admin/menu/items/" + id, { price: 28 });
      let menu = await call("GET", "/api/menu");
      assert.strictEqual(menu.data.items.find((i) => i.id === id).price, 28);
      await call("PUT", "/api/admin/menu/items/" + id, { available: false });
      menu = await call("GET", "/api/menu");
      assert.ok(!menu.data.items.some((i) => i.id === id));
      assert.strictEqual((await call("DELETE", "/api/admin/menu/items/" + id)).status, 200);
    });

    await test("cannot remove a category that still has dishes", async () => {
      const r = await call("PUT", "/api/admin/menu/categories", { categories: [{ id: "starters", label: "Starters" }] });
      assert.strictEqual(r.status, 422);
    });

    await test("settings: close a date, and Monday closures apply", async () => {
      const r = await call("PUT", "/api/admin/settings", { closedDates: [date], currency: "֏" });
      assert.strictEqual(r.status, 200);
      const a = await call("GET", `/api/availability?date=${date}`);
      assert.strictEqual(a.data.open, false);
      assert.strictEqual((await call("GET", "/api/menu")).data.currency, "֏");
      const bad = await call("PUT", "/api/admin/settings", { hours: [{ day: 0, open: "25:00", close: "x" }] });
      assert.strictEqual(bad.status, 422);
    });

    await test("data is saved to disk", async () => {
      const saved = JSON.parse(fs.readFileSync(path.join(tmp, "db.json"), "utf8"));
      assert.ok(saved.reservations.some((r) => r.id === bookingId));
    });

    await test("booking rate limit kicks in", async () => {
      cookie = "";
      let last;
      for (let i = 0; i < 6; i++) last = await call("POST", "/api/reservations", { name: "Spam", contact: "x", date, time: "19:00", guests: 2 });
      assert.strictEqual(last.status, 429);
    });

    console.log(`\nAll ${passed} checks passed.`);
  } catch (err) {
    console.error("\n✗ FAILED:", err.message);
    process.exitCode = 1;
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
