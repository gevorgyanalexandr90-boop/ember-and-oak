/* Checks the Vercel setup: Redis storage (against a fake Upstash server),
   a body that the platform already parsed, and the /api/index?__path= rewrite.
   Run: node test/redis.js */
const assert = require("assert");
const http = require("http");

// --- fake Upstash REST server: GET / SET [NX] [PX ms] / DEL ---
const db = new Map();
const upstash = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.headers.authorization !== "Bearer test-token") { res.writeHead(401); return res.end('{"error":"unauthorized"}'); }
    const [cmd, key, value, ...opts] = JSON.parse(body);
    let result = null;
    if (cmd === "GET") result = db.has(key) ? db.get(key) : null;
    else if (cmd === "SET") {
      if (opts.includes("NX") && db.has(key)) result = null;
      else { db.set(key, value); result = "OK"; }
    } else if (cmd === "DEL") result = db.delete(key) ? 1 : 0;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ result }));
  });
});

upstash.listen(0, "127.0.0.1", async () => {
  process.env.KV_REST_API_URL = `http://127.0.0.1:${upstash.address().port}`;
  process.env.KV_REST_API_TOKEN = "test-token";
  process.env.ADMIN_PASSWORD = "redis-test-password";
  process.env.VERCEL = "1";
  const { handler } = require("../server");

  // Call the handler the way Vercel does (body already parsed onto req.body)
  function call(method, url, body, headers = {}) {
    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        if (body !== undefined) req.body = body;
        handler(req, res);
      });
      srv.listen(0, "127.0.0.1", async () => {
        const r = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, {
          method,
          headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
          body: body ? JSON.stringify(body) : undefined,
        });
        const data = await r.json().catch(() => null);
        srv.close();
        resolve({ status: r.status, data, cookie: r.headers.get("set-cookie") });
      });
    });
  }

  try {
    const health = await call("GET", "/api/index?__path=health");
    assert.strictEqual(health.data.storage, "redis");
    const menu = await call("GET", "/api/menu");
    assert.strictEqual(menu.data.items.length, 14);
    assert.ok(db.has("ember-oak:db"), "seed saved to Redis");

    const { nowIn, addDays } = require("../lib/booking");
    let date;
    for (let i = 1; i < 14 && !date; i++) {
      const d = addDays(nowIn("Asia/Yerevan").date, i);
      const a = await call("GET", `/api/availability?date=${d}&guests=2`);
      if (a.data.open && a.data.slots.some((s) => s.time === "19:00")) date = d;
    }

    // 6 parallel bookings of 7 guests at the same time: only 5 fit in 40 seats... (5×7=35, 6th would be 42)
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        call("POST", "/api/reservations", { name: "Guest " + i, contact: `g${i}@example.com`, date, time: "19:00", guests: 7 },
          { "X-Forwarded-For": "10.0.0." + i })
      )
    );
    const ok = results.filter((r) => r.status === 201).length;
    assert.strictEqual(ok, 5, "exactly 5 bookings fit; statuses: " + results.map((r) => r.status));
    const saved = JSON.parse(db.get("ember-oak:db")).reservations.length;
    assert.strictEqual(saved, 5);
    assert.ok(!db.has("ember-oak:lock"), "lock released");

    const login = await call("POST", "/api/admin/login", { password: "redis-test-password" }, { "X-Forwarded-Proto": "https" });
    assert.strictEqual(login.status, 200);
    assert.match(login.cookie, /Secure/);
    const list = await call("GET", "/api/admin/reservations", undefined, { Cookie: login.cookie.split(";")[0] });
    assert.strictEqual(list.data.reservations.length, 5);

    console.log("Vercel/Redis checks passed (storage, parsed body, rewrite, no double-booking under parallel load, login).");
  } catch (err) {
    console.error("✗ FAILED:", err.message);
    process.exitCode = 1;
  } finally {
    upstash.close();
  }
});
